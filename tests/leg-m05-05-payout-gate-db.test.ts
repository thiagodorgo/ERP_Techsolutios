import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  dropHarnessObjects,
  expectAllFulfilled,
  expectRejected,
  runHarnessDdl,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedOrSettled,
  waitForOwnBlockedStatement,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { LegacyImportIssueError, LegacyImportIssuesService, legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M05-05 F2a (EM-1130) — o portão de repasse da decisão da pendência M05_E07, em PostgreSQL REAL.
//
// A propriedade (P-EM-1130, §T-22-db): decidir uma M05_E07 exige, DENTRO da transação de `resolveIssue` e sob RLS,
//   (1) a permissão `payouts:reconcile` do ator (lida das claims pelo serviço e entregue como booleano ao repositório)
//       — sem ela, 403 `payouts_reconcile_required` e NADA gravado;
//   (2) resolver o acervo → EXATAMENTE um Yard via `legacy_record_maps` (hash SQL igual ao `legacyIssueKeyRef`) —
//       zero ou dois+ mapas, 409 `payout_profile_yard_unresolved`;
//   (3) existir EXATAMENTE um perfil ACTIVE do Yard, travado `FOR SHARE` dentro do tx — ausente, 409 `payout_profile_missing`;
//   (4) as partes do perfil valerem (PLATFORM_ACCOUNT soma 100; CARD_MACHINE_MANUAL sem partes);
// e a escrita da decisão é CAS sobre `state='open'` (uma única decisão vence; a segunda sai 409 `issue_already_decided`),
// com a auditoria no MESMO tx. Duas corridas provam que o portão lê a verdade de transação e não de snapshot:
//   (h) o arquivador vence antes → o resolver (FOR SHARE) bloqueia, relê e sai 409 com a pendência aberta;
//   (i) o resolver segura o perfil FOR SHARE enquanto grava a auditoria (gatilho com advisory lock) → o arquivador
//       bloqueia atrás dele; solta → resolver 200 + 1 auditoria, arquivador completa.
//
// Arnês: base PRÓPRIA (template0 + `migrate deploy`), papel efêmero NOSUPERUSER NOBYPASSRLS é o que se mede (o drill do
// B-O6R-06), dono da base só semeia e lê. application_name ÚNICO por suíte; vencedor e perdedor são desambiguados por
// `blockedBy: pid` / fragmento de query / fila de advisory lock. Nunca relógio como sincronização.
// -----------------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL;
const applicationName = buildApplicationName("leg-m05-05-payout-gate");

const BASE_PERMISSIONS = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"] as const;
const PAYOUTS_RECONCILE_PERMISSION = "payouts:reconcile";

type Actor = { tenantId: string; userId: string; roles: string[]; permissions: string[]; explicitPermissions: boolean };
type Seed = {
  tenantId: string;
  userId: string;
  batchId: string;
  yardId: string;
  issueId: string;
  sourceKeyRef: string;
  sourceSystem: string;
  sourceKey: string;
  recipientIds: string[];
  profileId: string | null;
};
type Winner = { pid: number; release: () => void; done: SettledOutcome<unknown> };

const actorFor = (tenantId: string, userId: string, extra: readonly string[] = []): Actor => ({
  tenantId,
  userId,
  roles: ["tenant_admin"],
  permissions: [...BASE_PERMISSIONS, ...extra],
  explicitPermissions: true,
});
const plain = (s: Seed) => actorFor(s.tenantId, s.userId) as never;
const reconciler = (s: Seed) => actorFor(s.tenantId, s.userId, [PAYOUTS_RECONCILE_PERMISSION]) as never;
const resolveBody = () => ({ state: "resolved" as const, resolutionNote: "Resolvido no teste T-22-db" });

function describeOutcome(outcome: SettledOutcome<unknown>): string {
  if (outcome.status === "fulfilled") return `fulfilled(${JSON.stringify(outcome.value)})`;
  const reason = outcome.reason as { statusCode?: number; reason?: string; message?: string };
  return `rejected(${reason?.statusCode ?? "?"} ${reason?.reason ?? reason?.message ?? String(outcome.reason)})`;
}

function expectIssueError(outcome: SettledOutcome<unknown>, statusCode: number, reason: string, label: string): void {
  const err = expectRejected(outcome, label);
  assert.ok(err instanceof LegacyImportIssueError, `${label}: esperava LegacyImportIssueError, veio ${String(err)}`);
  assert.equal((err as LegacyImportIssueError).statusCode, statusCode, `${label}: statusCode`);
  assert.equal((err as LegacyImportIssueError).reason, reason, `${label}: reason`);
}

async function expectResolveRejects(promise: Promise<unknown>, statusCode: number, reason: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    if (!(err instanceof LegacyImportIssueError)) return false;
    return err.statusCode === statusCode && err.reason === reason;
  });
}

if (!connectionString) {
  test("leg-m05-05-payout-gate-db exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  // ANTES de qualquer import da aplicação: o modo e a tag da suíte (src/database/prisma.ts lê a URL no import).
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  before(async () => {
    harness = await bootstrap(connection);
  });
  after(async () => {
    await harness?.close();
  });

  for (const code of ["M05_E01", "M05_E02", "M05_E03", "M05_E05", "M05_E06"]) {
    test(`T-REP-F3-GATE-db ${code}: sem permissão mantém pendência e auditoria`, async () => {
      const s = await seedFull(`f3-${code}`);
      await k.owner.$executeRawUnsafe(`UPDATE legacy_import_issues SET issue_code = $1 WHERE tenant_id = $2::uuid AND id = $3::uuid`, code, s.tenantId, s.issueId);
      const before = await k.one(`SELECT * FROM legacy_import_issues WHERE tenant_id = $1::uuid AND id = $2::uuid`, s.tenantId, s.issueId);
      await expectResolveRejects(k.service.resolve(plain(s), s.issueId, resolveBody()), 403, "payouts_reconcile_required");
      assert.deepEqual(await k.one(`SELECT * FROM legacy_import_issues WHERE tenant_id = $1::uuid AND id = $2::uuid`, s.tenantId, s.issueId), before);
      assert.equal((await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId)).length, 0);
    });
  }

  test("T-REP-F3-GATE-db E01 com permissão decide sem perfil ativo", async () => {
    const s = await seedFull("f3-e01-positive");
    await k.owner.$executeRawUnsafe(`UPDATE legacy_import_issues SET issue_code = 'M05_E01' WHERE tenant_id = $1::uuid AND id = $2::uuid`, s.tenantId, s.issueId);
    assert.equal(s.profileId, null);
    assert.equal((await k.service.resolve(reconciler(s), s.issueId, resolveBody())).state, "resolved");
    assert.equal((await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId)).length, 1);
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (a)
  test("T-22-db (a) sem payouts:reconcile → 403 payouts_reconcile_required e nada gravado", async () => {
    const s = await seedFull("a", { withProfile: true });
    await expectResolveRejects(k.service.resolve(plain(s), s.issueId, resolveBody()), 403, "payouts_reconcile_required");
    const issue = await k.one(`SELECT state, resolution_note, resolved_by FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "open");
    assert.equal(issue.resolution_note, null);
    assert.equal(issue.resolved_by, null);
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 0);
    const profile = await k.one(`SELECT status FROM yard_payout_profiles WHERE id = $1::uuid`, s.profileId);
    assert.equal(profile.status, "ACTIVE");
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (b)
  test("T-22-db (b) permissão + pátio mapeado + sem perfil (dois recebedores soltos) → 409 payout_profile_missing", async () => {
    const s = await seedFull("b", { recipientCount: 2 });
    assert.equal(s.profileId, null);
    assert.equal(s.recipientIds.length, 2);
    await expectResolveRejects(k.service.resolve(reconciler(s), s.issueId, resolveBody()), 409, "payout_profile_missing");
    const issue = await k.one(`SELECT state, resolution_note, resolved_by FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "open");
    assert.equal(issue.resolution_note, null);
    assert.equal(issue.resolved_by, null);
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 0);
    const profiles = await k.one(`SELECT count(*)::int AS n FROM yard_payout_profiles WHERE tenant_id = $1::uuid AND yard_id = $2::uuid`, s.tenantId, s.yardId);
    assert.equal(profiles.n, 0);
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (c)
  test("T-22-db (c) permissão + perfil PLATFORM_ACCOUNT 60/40 → 200 resolved + 1 auditoria", async () => {
    const s = await seedFull("c", { withProfile: true });
    const dto = await k.service.resolve(reconciler(s), s.issueId, resolveBody());
    assert.equal(dto.state, "resolved");
    assert.equal(dto.resolutionNote, "Resolvido no teste T-22-db");
    assert.equal(dto.resolvedBy, s.userId);
    const audits = await k.rows(`SELECT action, entity, entity_id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0], { action: "legacy_import.issue.decided", entity: "legacy_import_issue", entity_id: s.issueId });
    const issue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "resolved");
  });

  test("T-22-db (c) perfil CARD_MACHINE_MANUAL sem partes → 200 resolved", async () => {
    const s = await seedFull("c-card", { withProfile: true, receiptMode: "CARD_MACHINE_MANUAL" });
    const dto = await k.service.resolve(reconciler(s), s.issueId, resolveBody());
    assert.equal(dto.state, "resolved");
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 1);
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (e)
  test("T-22-db (e) pátio sem mapa Yard → 409 payout_profile_yard_unresolved e nada gravado", async () => {
    const s = await seedFull("e1", { withMap: false });
    await expectResolveRejects(k.service.resolve(reconciler(s), s.issueId, resolveBody()), 409, "payout_profile_yard_unresolved");
    const issue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "open");
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 0);
  });

  test("T-22-db (e) dois mapas Yard para a mesma origem → 409 payout_profile_yard_unresolved", async () => {
    const s = await seedFull("e2");
    const yard2 = await seedYard(s.tenantId, "e2-segundo");
    await seedMap(s.tenantId, s.batchId, s.sourceSystem, s.sourceKey, yard2);
    await expectResolveRejects(k.service.resolve(reconciler(s), s.issueId, resolveBody()), 409, "payout_profile_yard_unresolved");
    const issue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "open");
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 0);
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (f)
  test("T-22-db (f) hash SQL = legacyIssueKeyRef com acento → 200 resolved", async () => {
    const s = await seedFull("f", { withProfile: true, sourceSystem: "Sistema Legado Ficcional", sourceKey: "Pátio Ação 1" });
    const dto = await k.service.resolve(reconciler(s), s.issueId, resolveBody());
    assert.equal(dto.state, "resolved");
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (g)
  test("T-22-db (g) org B com mesma chave/pátio/perfil, A sem perfil → A 409 payout_profile_missing e B intacto", async () => {
    const a = await seedFull("g-a");
    const bTenantId = await seedTenant("g-b");
    const bUserId = await seedUser(bTenantId, "g-b");
    const bBatchId = await seedBatch(bTenantId, "g-b");
    const bYardId = await seedYard(bTenantId, "g-b");
    const bKeyRef = legacyIssueKeyRef(a.sourceSystem, "patios", a.sourceKey);
    await seedHistorical(bTenantId, bBatchId, a.sourceSystem, a.sourceKey);
    await seedMap(bTenantId, bBatchId, a.sourceSystem, a.sourceKey, bYardId);
    const bIssueId = await seedIssue(bTenantId, bBatchId, bKeyRef, "g-b");
    const bRecipientId = await seedRecipient(bTenantId, bYardId, bUserId, "g-b-r0");
    const bProfileId = await seedActiveProfile(bTenantId, bYardId, bUserId, "PLATFORM_ACCOUNT", [bRecipientId], ["100.000000"]);

    await expectResolveRejects(k.service.resolve(reconciler(a), a.issueId, resolveBody()), 409, "payout_profile_missing");

    const aIssue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, a.issueId);
    assert.equal(aIssue.state, "open");
    const bIssue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, bIssueId);
    assert.equal(bIssue.state, "open");
    const bProfile = await k.one(`SELECT status FROM yard_payout_profiles WHERE id = $1::uuid`, bProfileId);
    assert.equal(bProfile.status, "ACTIVE");
    const bAudits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, bTenantId);
    assert.equal(bAudits.length, 0);
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (h)
  test("T-22-db (h) corrida: arquivador vence antes → resolver bloqueia no FOR SHARE, relê e sai 409; pendência aberta", async (t) => {
    const s = await seedFull("h", { withProfile: true });
    const winner = await holdArchived(s);
    const { barrier, won, lost } = await raceAgainstWinner(
      winner,
      () => k.service.resolve(reconciler(s), s.issueId, resolveBody()),
      "resolver atrás do arquivador do perfil",
    );
    t.diagnostic(`[h] barreira=${barrier} | arquivador=${describeOutcome(won)} | resolver=${describeOutcome(lost)}`);
    assert.match(barrier, /^bloqueado:/, "o resolver tinha de esperar o arquivador");
    expectAllFulfilled([won], "arquivador");
    expectIssueError(lost, 409, "payout_profile_missing", "resolver");
    const issue = await k.one(`SELECT state, resolution_note, resolved_by FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
    assert.equal(issue.state, "open");
    assert.equal(issue.resolution_note, null);
    assert.equal(issue.resolved_by, null);
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 0);
    const profile = await k.one(`SELECT status FROM yard_payout_profiles WHERE id = $1::uuid`, s.profileId);
    assert.equal(profile.status, "ARCHIVED");
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (i)
  test("T-22-db (i) corrida: decisão segura o perfil FOR SHARE ao gravar a auditoria → arquivador bloqueia; depois 200 + 1 auditoria", async () => {
    const s = await seedFull("i", { withProfile: true });
    await comTravaNoAudit(s.issueId, async (soltar) => {
      const resolver = captureSettled(k.service.resolve(reconciler(s), s.issueId, resolveBody()));
      await waitForOwnAdvisoryWaiters(k.owner, { applicationName, lockKey: chaveCompartilhada(), minWaiters: 1, label: "resolver preso no INSERT de auditoria" });
      const archiver = captureSettled(
        k.owner.$transaction(
          async (tx: any) => {
            await tx.$queryRawUnsafe(
              `UPDATE yard_payout_profiles SET status = 'ARCHIVED' WHERE tenant_id = $1::uuid AND yard_id = $2::uuid AND status = 'ACTIVE'`,
              s.tenantId,
              s.yardId,
            );
          },
          { timeout: 60_000, maxWait: 10_000 },
        ),
      );
      await waitForOwnBlockedStatement(k.owner, { applicationName, fragment: "yard_payout_profiles", label: "arquivador atrás do FOR SHARE do resolver" });
      await soltar();
      const resolved = await resolver;
      const archived = await archiver;
      expectAllFulfilled([resolved, archived], "resolver + arquivador");
      const audits = await k.rows(`SELECT id, entity_id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
      assert.equal(audits.length, 1);
      assert.equal(audits[0].entity_id, s.issueId);
      const issue = await k.one(`SELECT state FROM legacy_import_issues WHERE id = $1::uuid`, s.issueId);
      assert.equal(issue.state, "resolved");
      const profile = await k.one(`SELECT status FROM yard_payout_profiles WHERE id = $1::uuid`, s.profileId);
      assert.equal(profile.status, "ARCHIVED");
    });
  });

  // ------------------------------------------------------------------------------------------------- T-22-db (j)
  test("T-22-db (j) segunda decisão da mesma pendência → 409 issue_already_decided e segue 1 auditoria", async () => {
    const s = await seedFull("j", { withProfile: true });
    const dto = await k.service.resolve(reconciler(s), s.issueId, resolveBody());
    assert.equal(dto.state, "resolved");
    await expectResolveRejects(k.service.resolve(reconciler(s), s.issueId, resolveBody()), 409, "issue_already_decided");
    const audits = await k.rows(`SELECT id FROM audit_logs WHERE tenant_id = $1::uuid`, s.tenantId);
    assert.equal(audits.length, 1);
  });
}

// ------------------------------------------------------------------------------------------------- arnês

type GateKit = {
  owner: any;
  role: EphemeralRole;
  service: LegacyImportIssuesService;
  one: (sql: string, ...args: unknown[]) => Promise<any>;
  rows: (sql: string, ...args: unknown[]) => Promise<any[]>;
  targetUrl: string;
  close: () => Promise<void>;
};

let harness: GateKit | undefined;

const k = new Proxy({} as GateKit, {
  get(_target, prop: keyof GateKit) {
    assert.ok(harness, "arnês não inicializado");
    return harness[prop];
  },
});

// A chave de advisory lock do caso (i) vive no arnês do gatilho; exposta aqui só para a espera escopada casar.
let advisoryKey = "";
const chaveCompartilhada = () => advisoryKey;

async function bootstrap(connection: string): Promise<GateKit> {
  const { PrismaClient } = await import("@prisma/client");
  const admin = new PrismaClient({ adapter: createPgAdapter(connection) });
  const base = decodeURIComponent(new URL(connection).pathname.replace(/^\//, "")) || "postgres";
  const databaseName = `${base}_leg0505_gate_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  const url = new URL(connection);
  url.pathname = `/${databaseName}`;
  const targetUrl = url.toString();
  const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: targetUrl },
    stdio: "pipe",
    timeout: 600_000,
  });
  const owner = new PrismaClient({ adapter: createPgAdapter(targetUrl) });
  const role = await createEphemeralRole(owner, targetUrl);
  await assertApplicationNamePropagated(owner, applicationName);
  await assertApplicationNamePropagated(role.client, applicationName);
  const service = new LegacyImportIssuesService(
    new PrismaLegacyImportIssueRepository(role.client as never),
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    { listYardBranches: async () => [] },
  );
  const one = async (sql: string, ...args: unknown[]) => ((await owner.$queryRawUnsafe(sql, ...args)) as any[])[0];
  const rows = async (sql: string, ...args: unknown[]) => (await owner.$queryRawUnsafe(sql, ...args)) as any[];
  assert.deepEqual(await one(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), {
    rolsuper: false,
    rolbypassrls: false,
  });
  return {
    owner,
    role,
    service,
    one,
    rows,
    targetUrl,
    async close() {
      await role.drop();
      await owner.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    },
  };
}

// ------------------------------------------------------------------------------------------------- semente

async function seedTenant(tag: string): Promise<string> {
  const slug = `leg0505-${tag}-${randomUUID().slice(0, 8)}`;
  return (await k.one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)).id as string;
}

async function seedUser(tenantId: string, tag: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Operador ${tag}`,
      `leg0505-${tag}-${randomUUID().slice(0, 8)}@example.com`,
    )
  ).id as string;
}

async function seedBatch(tenantId: string, tag: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, $2, '1', '1', '1', 'finance') RETURNING id`,
      tenantId,
      `snap-${tag}-${randomUUID().slice(0, 8)}`,
    )
  ).id as string;
}

async function seedYard(tenantId: string, tag: string): Promise<string> {
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(k.owner, tenantId);
  return (
    await k.one(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $4::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Pátio ${tag}`,
      `Endereço ${tag}`,
      branchId,
    )
  ).id as string;
}

async function seedRecipient(tenantId: string, yardId: string, userId: string, tag: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO payout_recipients (tenant_id, yard_id, display_name, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $4::uuid) RETURNING id`,
      tenantId,
      yardId,
      `Recebedor ${tag}`,
      userId,
    )
  ).id as string;
}

async function seedHistorical(tenantId: string, batchId: string, sourceSystem: string, sourceKey: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO historical_records (tenant_id, source_system, source_table, source_key, record_class, period_state, payload, payload_schema_version, import_batch_id)
       VALUES ($1::uuid, $2, 'patios', $3, 'historical', 'open', '{}'::jsonb, 'patios@1', $4::uuid) RETURNING id`,
      tenantId,
      sourceSystem,
      sourceKey,
      batchId,
    )
  ).id as string;
}

async function seedMap(tenantId: string, batchId: string, sourceSystem: string, sourceKey: string, yardId: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO legacy_record_maps (tenant_id, source_system, source_table, source_key, source_key_normalized, target_model, target_id, relation_type, import_batch_id)
       VALUES ($1::uuid, $2, 'patios', $3, $3, 'Yard', $4::uuid, '1:1', $5::uuid) RETURNING id`,
      tenantId,
      sourceSystem,
      sourceKey,
      yardId,
      batchId,
    )
  ).id as string;
}

async function seedIssue(tenantId: string, batchId: string, sourceKeyRef: string, tag: string): Promise<string> {
  return (
    await k.one(
      `INSERT INTO legacy_import_issues (tenant_id, import_batch_id, source_table, source_key_ref, issue_code, severity, state, reason)
       VALUES ($1::uuid, $2::uuid, 'patios', $3, 'M05_E07', 'blocking', 'open', $4) RETURNING id`,
      tenantId,
      batchId,
      sourceKeyRef,
      `Pendência M05_E07 ${tag}`,
    )
  ).id as string;
}

async function seedActiveProfile(
  tenantId: string,
  yardId: string,
  userId: string,
  receiptMode: string,
  recipientIds: readonly string[],
  pcts: readonly string[],
): Promise<string> {
  return k.owner.$transaction(
    async (tx: any) => {
      const profile = ((
        await tx.$queryRawUnsafe(
          `INSERT INTO yard_payout_profiles (tenant_id, yard_id, receipt_mode, status, version, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE', 1, $4::uuid, $4::uuid) RETURNING id`,
          tenantId,
          yardId,
          receiptMode,
          userId,
        )
      ) as any[])[0];
      for (let i = 0; i < recipientIds.length; i += 1) {
        await tx.$queryRawUnsafe(
          `INSERT INTO yard_payout_profile_shares (tenant_id, profile_id, recipient_id, percentage, entered_profile_at, entry_seq)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::numeric, now(), $5::bigint)`,
          tenantId,
          profile.id,
          recipientIds[i],
          pcts[i],
          i + 1,
        );
      }
      return profile.id as string;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}

async function seedFull(
  tag: string,
  options: {
    withProfile?: boolean;
    receiptMode?: "PLATFORM_ACCOUNT" | "CARD_MACHINE_MANUAL";
    sharePcts?: readonly string[];
    recipientCount?: number;
    withMap?: boolean;
    sourceSystem?: string;
    sourceKey?: string;
  } = {},
): Promise<Seed> {
  const sourceSystem = options.sourceSystem ?? "Sistema Legado Ficcional";
  const sourceKey = options.sourceKey ?? `Pátio Ação ${tag}`;
  const withMap = options.withMap ?? true;
  const tenantId = await seedTenant(tag);
  const userId = await seedUser(tenantId, tag);
  const batchId = await seedBatch(tenantId, tag);
  const yardId = await seedYard(tenantId, tag);
  const sourceKeyRef = legacyIssueKeyRef(sourceSystem, "patios", sourceKey);
  await seedHistorical(tenantId, batchId, sourceSystem, sourceKey);
  if (withMap) await seedMap(tenantId, batchId, sourceSystem, sourceKey, yardId);
  const issueId = await seedIssue(tenantId, batchId, sourceKeyRef, tag);
  const recipientIds: string[] = [];
  for (let i = 0; i < (options.recipientCount ?? 0); i += 1) {
    recipientIds.push(await seedRecipient(tenantId, yardId, userId, `${tag}-solto-${i}`));
  }
  let profileId: string | null = null;
  if (options.withProfile) {
    const receiptMode = options.receiptMode ?? "PLATFORM_ACCOUNT";
    const pcts = receiptMode === "PLATFORM_ACCOUNT" ? (options.sharePcts ?? ["60.000000", "40.000000"]) : [];
    const profileRecipientIds: string[] = [];
    for (let i = 0; i < pcts.length; i += 1) {
      profileRecipientIds.push(await seedRecipient(tenantId, yardId, userId, `${tag}-parte-${i}`));
    }
    recipientIds.push(...profileRecipientIds);
    profileId = await seedActiveProfile(tenantId, yardId, userId, receiptMode, profileRecipientIds, pcts);
  }
  return { tenantId, userId, batchId, yardId, issueId, sourceKeyRef, sourceSystem, sourceKey, recipientIds, profileId };
}

// ------------------------------------------------------------------------------------------------- corridas

function barrierGate() {
  let ready!: () => void;
  let go!: () => void;
  const isReady = new Promise<void>((resolve) => (ready = resolve));
  const mayGo = new Promise<void>((resolve) => (go = resolve));
  return { ready, go, isReady, mayGo };
}

/** O VENCEDOR de (h): arquiva o perfil numa transação aberta do dono e informa o próprio pid; o perdedor o encontra travado. */
async function holdArchived(s: Seed): Promise<Winner> {
  const gate = barrierGate();
  let pid = 0;
  const done = captureSettled(
    k.owner.$transaction(
      async (tx: any) => {
        const rows = (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`) as Array<{ pid: number }>;
        pid = Number(rows[0]!.pid);
        await tx.$queryRawUnsafe(
          `UPDATE yard_payout_profiles SET status = 'ARCHIVED' WHERE tenant_id = $1::uuid AND yard_id = $2::uuid AND status = 'ACTIVE'`,
          s.tenantId,
          s.yardId,
        );
        gate.ready();
        await gate.mayGo;
      },
      { maxWait: 10_000, timeout: 60_000 },
    ),
  );
  await Promise.race([
    gate.isReady,
    done.then((outcome) => {
      throw new Error(`o arquivador terminou antes da barreira: ${describeOutcome(outcome)}`);
    }),
  ]);
  return { pid, release: gate.go, done };
}

/** Perdedor contra um vencedor: barreira causal (atrás do pid do vencedor) ou resolvido; depois solta o vencedor. */
async function raceAgainstWinner(
  winner: Winner,
  act: () => Promise<unknown>,
  label: string,
): Promise<{ barrier: string; won: SettledOutcome<unknown>; lost: SettledOutcome<unknown> }> {
  const lost = captureSettled(act());
  let barrier: string;
  try {
    barrier = await waitForOwnBlockedOrSettled(k.owner, { applicationName, blockedBy: winner.pid, loser: lost, label });
  } finally {
    winner.release();
  }
  const won = await winner.done;
  return { barrier, won, lost: await lost };
}

// ------------------------------------------------------------------------------------------------- T-22-db (i) — gatilho com advisory lock

/**
 * Uma trava consultiva segura por uma conexão do TESTE (na MESMA base própria) e um gatilho de auditoria que a pede.
 * Quem decide a pendência passa pelo gatilho e fica preso — segurando o `FOR SHARE` do perfil — até `soltar()`.
 * A espera é medida por `waitForOwnAdvisoryWaiters`/`waitForOwnBlockedStatement` (só conexões desta suíte).
 */
async function comTravaNoAudit(issueId: string, corpo: (soltar: () => Promise<void>) => Promise<void>): Promise<void> {
  const { Client } = await import("pg");
  const chave = `leg0505_gate_${randomUUID().replaceAll("-", "")}`;
  advisoryKey = chave;
  const nome = `leg0505_gate_trg_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const trava = new Client({ connectionString: k.targetUrl });
  await trava.connect();
  let solta = false;
  const soltar = async () => {
    if (solta) return;
    solta = true;
    await trava.query("SELECT pg_advisory_unlock(hashtext($1))", [chave]);
  };
  try {
    await trava.query("SELECT pg_advisory_lock(hashtext($1))", [chave]);
    let erroDoCorpo: unknown;
    // A trava é solta ANTES de o gatilho cair (evita o ciclo DROP TRIGGER × quem está preso).
    await runHarnessDdl(
      k.owner,
      `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM pg_advisory_xact_lock(hashtext('${chave}')); RETURN NEW; END $f$`,
    );
    try {
      await runHarnessDdl(
        k.owner,
        `CREATE TRIGGER ${nome} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.entity_id = '${issueId}') EXECUTE FUNCTION ${nome}()`,
      );
      try {
        await corpo(soltar);
      } finally {
        await soltar();
      }
    } catch (error) {
      erroDoCorpo = error;
    } finally {
      await dropHarnessObjects(k.owner, erroDoCorpo, [
        `DROP TRIGGER IF EXISTS ${nome} ON audit_logs`,
        `DROP FUNCTION IF EXISTS ${nome}()`,
      ]);
    }
    if (erroDoCorpo !== undefined) throw erroDoCorpo;
    const gatilhos = await k.one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = $1`, nome);
    const funcoes = await k.one(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = $1`, nome);
    assert.deepEqual([gatilhos.n, funcoes.n], [0, 0], `o gatilho ${nome} sobrou no catálogo`);
  } finally {
    await soltar().catch(() => undefined);
    await trava.end();
  }
}
