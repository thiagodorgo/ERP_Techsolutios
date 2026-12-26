// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, no PostgreSQL, pela rede e com SESSÃO REAL: o
// perfil, a negação individual e o alcance de cada pessoa estão gravados no banco, e a aplicação fala com ele por um papel
// NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento.
//   T-01 os quatro perfis desfazem o próprio ato e refazem; T-02 outra pessoa só com a permissão e o pátio;
//   T-03 a história fica; T-04 ou sai autorizado, ou é desfeito; T-05 atrasado, repetido e portal; T-06 dinheiro igual;
//   T-07 o documento; T-08 os avisos.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, countBlockedStatements, withApplicationName } from "./helpers/pg-barrier.js";
import { PDF_BYTES } from "./helpers/upload-fixtures.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const PASSWORD = "SenhaSaidaPatio!1";
const LEGACY_REASON = "Só eu estava no plantão da noite";
const UNDO_REASON = "Ofício anexado era de outro veículo";
const NOTE = "Observação só da história";
// Autorizar, desfazer, sair e sair para reparo travam o processo lendo a cadeia dele.
const CHAIN_LOCK = "custody_hash_head";

type Reply = { status: number; body: any };
type Person = { readonly tenantId: string; readonly userId: string; readonly email: string; readonly name: string; token?: string };
type ProfileKey = "livre";
type Org = { readonly tenantId: string; readonly account: string; readonly yardX: string; readonly yardY: string; readonly profiles: Record<ProfileKey, string> };
type PersonKey =
  | "liberacao" | "supervisor" | "supervisor2" | "gestorUnidade" | "gestor" | "admin" | "supervisorY" | "porAutoridade" | "negado" | "supervisorB" | "consulta";

if (!connectionString) {
  test("B-AUTORIZACAO-INTERNA-DESFAZER db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  const applicationName = buildApplicationName("desfaz");
  const databaseName = `desfaz_saida_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const storage = mkdtempSync(path.join(tmpdir(), "desfaz-saida-"));
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const targetUrl = target.toString();
  let rootAdmin: any;
  let admin: any;
  let locker: any;
  let role: EphemeralRole | undefined;
  const servers: Server[] = [];
  let openServer: () => Promise<void>;
  let baseUrl = "";
  let a: Org;
  let b: Org;
  let plates = 0;
  let people: Record<PersonKey, Person>;

  const query = async <T = any>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const run = async (sql: string, ...params: unknown[]): Promise<number> => (await admin.$executeRawUnsafe(sql, ...params)) as number;
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await query<{ id: string }>(sql, ...params))[0]!.id;

  before(async () => {
    const { createPgAdapter, createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaClient } = await import("@prisma/client");
    rootAdmin = createPrismaClient(connectionString);
    await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const env = { ...process.env, DATABASE_URL: targetUrl };
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });

    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma", LOG_LEVEL: "silent", JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      JWT_EXPIRES_IN: "60m", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    admin = createPrismaClient(targetUrl);
    locker = createPrismaClient(targetUrl);
    // Nas corridas o teste segura o processo de propósito: numa máquina carregada a espera passa dos 5 s padrão da transação e
    // viraria uma recusa por tempo, que não é o que se mede aqui.
    role = await createEphemeralRole(admin, withApplicationName(targetUrl, applicationName), (url) =>
      new PrismaClient({ adapter: createPgAdapter(url), transactionOptions: { maxWait: 60_000, timeout: 60_000 } }));
    assert.deepEqual(await query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client, applicationName);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } = repositories;
    const c = role.client;
    // O limite de tentativas de login é por porta de entrada: quem entra com muita gente abre outra, em vez de afrouxá-lo.
    openServer = async () => {
      servers.push(createApp(new PrismaCoreSaasService(
        new PrismaCoreSaasStore(c, new TenantRepository(c), new UserRepository(c), new RoleRepository(c), new UserRoleRepository(c), new AuditLogRepository(c)),
        c,
      )).listen(0));
      baseUrl = await getBaseUrl(servers.at(-1)!);
    };
    await openServer();

    a = await seedOrg("a");
    b = await seedOrg("b");
    people = {
      liberacao: await person(a, "Libera", ["legacy_release_operator"], { yard: a.yardX }),
      supervisor: await person(a, "Supervisor Um", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisor2: await person(a, "Supervisor Dois", ["legacy_yard_supervisor"], { yard: a.yardX }),
      gestorUnidade: await person(a, "Gestor Unidade", ["legacy_unit_manager"], { yard: a.yardX }),
      gestor: await person(a, "Gestor", ["manager"]),
      admin: await person(a, "Administrador", ["tenant_admin"]),
      supervisorY: await person(a, "Supervisor Y", ["legacy_yard_supervisor"], { yard: a.yardY }),
      porAutoridade: await person(a, "Por Autoridade", ["legacy_yard_supervisor"], { authority: a.profiles.livre }),
      negado: await person(a, "Negado", ["legacy_yard_supervisor"], { yard: a.yardX }),
      supervisorB: await person(b, "Supervisor B", ["legacy_yard_supervisor"]),
      consulta: await person(a, "Consulta", ["viewer"]),
    };
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:revert'`,
      a.tenantId, people.negado.userId);
  });

  after(async () => {
    try {
      for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } finally {
      delete (globalThis as { prisma?: unknown }).prisma;
      await role?.drop();
      await locker?.$disconnect();
      await admin?.$disconnect();
      await rootAdmin?.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin?.$disconnect();
      rmSync(storage, { recursive: true, force: true });
    }
  });

  // ── semente ──────────────────────────────────────────────────────────────────────────────────────────────────────
  async function seedOrg(tag: string): Promise<Org> {
    const slug = `desfaz-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['patios']) RETURNING id`, slug);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const yard = (name: string) => one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
      tenantId, branch, name, account);
    const profile = (name: string, requirements: readonly unknown[]) => one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, release_requirements)
       VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $3::jsonb) RETURNING id`, tenantId, name, JSON.stringify(requirements));
    return {
      tenantId, account, yardX: await yard("Pátio X"), yardY: await yard("Pátio Y"),
      profiles: {
        livre: await profile("Livre", []),
      },
    };
  }

  async function person(org: Org, name: string, roles: readonly string[], reach: { yard?: string; authority?: string } = {}): Promise<Person> {
    const email = `${name.toLowerCase().replaceAll(" ", ".")}-${randomUUID().slice(0, 8)}@example.invalid`;
    const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, org.tenantId, name, email);
    for (const key of roles) {
      const assigned = await run(
        `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL`,
        org.tenantId, userId, key);
      assert.equal(assigned, 1, `perfil de sistema ${key}`);
    }
    await setReach(org.tenantId, userId, reach);
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    await new LocalAuthCredentialService(new LocalAuthCredentialRepository(admin), {
      findByIdForTenant: (id: string, tenantId: string) =>
        admin.user.findFirst({ where: { id, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    }).createCredentialForUser({ tenant_id: org.tenantId, user_id: userId, email, password: PASSWORD });
    return { tenantId: org.tenantId, userId, email, name };
  }

  async function setReach(tenantId: string, userId: string, reach: { yard?: string; authority?: string }, client: any = admin): Promise<void> {
    await client.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid AND user_id = $2::uuid`, tenantId, userId);
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, jurisdiction_profile_id, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $2::uuid, $2::uuid)`,
      tenantId, userId, reach.yard ? "YARD" : reach.authority ? "AUTHORITY" : "ORGANIZATION", reach.yard ?? null, reach.authority ?? null);
  }

  // ── rede ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function tokenOf(who: Person): Promise<string> {
    if (!who.token) {
      const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
      who.token = (await entrar({ baseUrl } as never, { tenantId: who.tenantId, email: who.email, password: PASSWORD })).accessToken;
    }
    return who.token;
  }

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    const versioned = method === "POST" && /^(\/impound-processes\/[^/]+\/release)\/(recipient|transport|consume|for-repair\/start)$/.exec(route);
    if (versioned) {
      const current = await call(who, "GET", versioned[1]!);
      const version = current.body?.data?.version;
      if (current.status === 200 && typeof version === "string") body = { ...(body as Record<string, unknown>), expected_version: version };
      else if (versioned[2] !== "for-repair/start" || current.status !== 404) throw new Error(`Falha lendo versão: ${current.status}`);
    }
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: { authorization: `Bearer ${await tokenOf(who)}`, ...(form ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  const ok = async (label: string, reply: Promise<Reply>, status: number): Promise<any> => {
    const got = await reply;
    assert.equal(got.status, status, `${label}: ${JSON.stringify(got.body)}`);
    return got.body;
  };
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason];

  async function upload(who: Person, processId: string, documentType: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "documento-com-nome-de-pessoa.pdf");
    form.set("entity_type", "custody_document");
    form.set("entity_id", processId);
    form.set("document_type", documentType);
    return call(who, "POST", "/attachments", form);
  }
  const document = async (processId: string, type = "oficio", who = people.supervisor): Promise<string> =>
    (await ok(`arranjo: anexar ${type}`, upload(who, processId, type), 201)).data.id;
  const approve = (who: Person, processId: string, body: Record<string, unknown>) => call(who, "POST", `/impound-processes/${processId}/release/approve`, body);
  const read = (who: Person, processId: string) => call(who, "GET", `/impound-processes/${processId}/release`);
  const number = { authority_reference: "OF-123/2026" };

  /** Veículo em custódia com uma cobrança; `paid`: já quitada. */
  async function vehicle(options: { org?: Org; profile?: ProfileKey; plate?: string; paid?: boolean } = {}): Promise<string> {
    const org = options.org ?? a;
    const processId = await one(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      org.tenantId, org.profiles[options.profile ?? "livre"], org.yardX, options.plate ?? `DSF${String(++plates).padStart(4, "0")}`);
    await run(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150, 150, 'BRL')`,
      org.tenantId, processId);
    if (options.paid ?? true) await settle(processId);
    return processId;
  }
  const settle = (processId: string) => run(`UPDATE process_charges SET settled_at = now() WHERE process_id = $1::uuid`, processId);
  const recipient = { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" };
  const setRecipient = (processId: string) =>
    ok("quem retira", call(people.liberacao, "POST", `/impound-processes/${processId}/release/recipient`, recipient), 200);
  async function started(options: Parameters<typeof vehicle>[0] = {}): Promise<string> {
    const processId = await vehicle(options);
    await ok("arranjo: abrir a liberação", call(people.liberacao, "POST", `/impound-processes/${processId}/release/start`, recipientForStart), 201);
    await setRecipient(processId);
    return processId;
  }
  const repairStep = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/for-repair/start`, {
    ...recipient, repair_deadline: new Date(Date.now() + 10 * 86_400_000).toISOString(),
  });
  const consume = (processId: string) => call(people.liberacao, "POST", `/impound-processes/${processId}/release/consume`, {});
  const release = async (processId: string): Promise<any> =>
    (await query(`SELECT * FROM impound_releases WHERE process_id = $1::uuid ORDER BY created_at DESC LIMIT 1`, processId))[0];
  // Semeada: registrar pela rota ainda exige alcance da organização inteira, e o perfil do pátio só ganha isso noutro bloco.
  const checkedLegacy = (processId: string, who: Person) => run(
    `INSERT INTO legacy_billed_period_checks (tenant_id, impound_process_id, status, note, checked_by) VALUES ($1::uuid, $2::uuid, 'divergent', 'Semente', $3::uuid)`,
    who.tenantId, processId, who.userId);

  type UndoBody = { reason?: unknown; approved_at?: unknown; client_action_id?: unknown };
  const undo = (who: Person, processId: string, body: UndoBody) => call(who, "POST", `/impound-processes/${processId}/release/approve/undo`, body);
  /** O pedido que a tela manda: a hora da autorização que está na linha e um id novo. */
  const seen = async (processId: string, extra: UndoBody = {}): Promise<UndoBody> => ({
    reason: UNDO_REASON, approved_at: (await release(processId)).authority_approved_at?.toISOString(), client_action_id: randomUUID(), ...extra,
  });
  const history = (processId: string) => query(
    `SELECT u.* FROM release_internal_approval_undos u JOIN impound_releases r ON r.id = u.release_id WHERE r.process_id = $1::uuid ORDER BY u.undone_at, u.id`, processId);
  const undoneEvents = async (who: Person, processId: string): Promise<any[]> =>
    (await ok("lê a linha do tempo", call(who, "GET", `/impound-processes/${processId}/events`), 200)).items.filter((event: any) => event.type === "RELEASE_APPROVAL_UNDONE");
  async function authorized(who: Person, processId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const documentId = await document(processId);
    await ok("arranjo: autorizar", approve(who, processId, { ...number, document_id: documentId, ...extra }), 200);
    return documentId;
  }
  async function repairReady(): Promise<string> {
    const processId = await vehicle();
    await ok("arranjo: preparar o reparo", repairStep(processId), 201);
    return processId;
  }
  const kinds = {
    definitiva: { arrange: () => started(), leave: consume, inYard: "RELEASE_IN_PROGRESS", out: "RELEASED" },
    reparo: { arrange: repairReady, leave: repairStep, inYard: "ACTIVE_CUSTODY", out: "RELEASED_FOR_REPAIR" },
  };
  const processStatus = async (processId: string) => (await query(`SELECT status FROM impound_processes WHERE id = $1::uuid`, processId))[0].status;

  /** Tudo o que um desfazer poderia gravar, nas duas organizações. */
  const snapshot = async () => (await query(
    `SELECT (SELECT md5(string_agg(r::text, '|' ORDER BY r.id)) FROM impound_releases r) AS releases,
            (SELECT md5(string_agg(p::text, '|' ORDER BY p.id)) FROM impound_processes p) AS processes,
            (SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM attachments t) AS attachments,
            (SELECT md5(string_agg(u::text, '|' ORDER BY u.id)) FROM release_internal_approval_undos u) AS undos,
            (SELECT count(*)::int FROM custody_events) AS events,
            (SELECT count(*)::int FROM impound_outbox_events) AS outbox,
            (SELECT count(*)::int FROM notifications) AS notices,
            (SELECT count(*)::int FROM audit_logs WHERE action = 'release.internal_approval_undone') AS audits`))[0];
  const approvers = () => ({ supervisor: people.supervisor, gestorUnidade: people.gestorUnidade, gestor: people.gestor, admin: people.admin });

  /** Segura o processo, deixa os pedidos chegarem à trava na ordem dada e solta. */
  async function whileLocked(processId: string, steps: (tx: any) => Promise<void>): Promise<void> {
    await locker.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE`, processId);
      await steps(tx);
    }, { maxWait: 60_000, timeout: 60_000 });
  }
  /** `waiting` pedidos desta suíte parados na trava do processo. */
  async function blocked(waiting: number, label: string, fragment = CHAIN_LOCK): Promise<void> {
    const deadline = Date.now() + 30_000;
    while ((await countBlockedStatements(admin, { applicationName, fragment })) < waiting) {
      assert.ok(Date.now() < deadline, `${label}: não chegaram ${waiting} pedidos à trava`);
    }
  }

  // ── T-01 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const key of ["supervisor", "gestorUnidade", "gestor", "admin"] as const) {
    for (const [kindName, kind] of Object.entries(kinds)) {
      test(`quem autorizou desfaz, troca o documento e o veiculo sai (${key}, ${kindName})`, async () => {
        const who = people[key];
        const processId = await kind.arrange();
        assert.equal((await ok("lê sem autorização", read(who, processId), 200)).approvalUndo, null);
        const wrong = await authorized(who, processId, { authority_note: NOTE });
        assert.deepEqual((await ok("lê", read(who, processId), 200)).approvalUndo, { allowed: true });

        const good = await seen(processId);
        const before = await snapshot();
        for (const text of [undefined, "", "   ", "ab", "... --- ...", "123", "a".repeat(501), 9]) {
          assert.deepEqual(reason(await undo(who, processId, { ...good, reason: text })), [400, "undo_reason_invalid"], String(text).slice(0, 12));
        }
        for (const approved_at of [undefined, "", "ontem", 7, null]) {
          assert.deepEqual(reason(await undo(who, processId, { ...good, approved_at })), [400, "invalid_approved_at"], String(approved_at));
        }
        for (const client_action_id of [undefined, "abc"]) assert.equal((await undo(who, processId, { ...good, client_action_id })).status, 400);
        assert.deepEqual(await snapshot(), before, "pedido incompleto não grava");

        const undone = await ok("desfaz", undo(who, processId, { ...good, reason: `  ${UNDO_REASON}  ` }), 200);
        assert.deepEqual([undone.data.status, undone.data.authorityApprovedAt, undone.data.approvedWithoutDocument], ["IN_PROGRESS", null, false]);
        const row = await release(processId);
        assert.deepEqual(
          [row.status, row.authority_approved_by, row.authority_approved_at, row.authority_reference, row.authority_note, row.authority_document_id, row.authority_same_person_reason],
          ["IN_PROGRESS", null, null, null, null, null, null]);
        const [line] = await history(processId);
        assert.deepEqual(
          [line.approved_by, line.approved_at.toISOString(), line.authority_reference, line.authority_note, line.document_id, line.undone_by, line.reason],
          [who.userId, good.approved_at, number.authority_reference, NOTE, wrong, who.userId, UNDO_REASON]);
        assert.equal(await processStatus(processId), kind.inYard, "o veículo continua onde estava");
        assert.deepEqual(reason(await kind.leave(processId)), [409, "release_authority_missing"], "sem autorização não sai");

        const right = await document(processId);
        const again = await ok("lê de novo", read(who, processId), 200);
        assert.equal(again.approvalUndo, null);
        assert.deepEqual(again.approval.documents.map((item: any) => item.id).sort(), [wrong, right].sort(), "o documento desfeito pode ser escolhido outra vez");
        await ok("autoriza com o certo", approve(who, processId, { ...number, document_id: right }), 200);
        await ok("e o veículo sai", kind.leave(processId), 200);
        assert.equal(await processStatus(processId), kind.out);

        const [audit, ...others] = await query(`SELECT * FROM audit_logs WHERE action = 'release.internal_approval_undone' AND entity_id = $1`, row.id);
        assert.equal(others.length, 0);
        assert.equal(audit.metadata.ownAct, true);
        assert.match(JSON.stringify(audit), /critical/);
        assert.equal(/OF-123|outro veículo|Observação/.test(JSON.stringify(audit)), false, "a auditoria não leva motivo, número nem nota");
      });
    }
  }

  // ── T-02 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("outra pessoa so com a permissao e o patio", async () => {
    const processId = await started();
    await authorized(people.supervisor, processId);
    const body = await seen(processId);
    const keys = (await query<{ key: string }>(`SELECT key FROM roles WHERE tenant_id IS NULL ORDER BY key`)).map((row) => row.key);
    // Escritas à mão: perfil novo que passe a desfazer o ato de outra pessoa tem de passar por aqui.
    const undoesAny = ["legacy_unit_authority_manager", "legacy_unit_manager", "legacy_yard_supervisor"];
    const onlyOwn = ["manager", "super_admin", "tenant_admin"];
    for (const key of [...undoesAny, ...onlyOwn, "legacy_complement_revert_release"]) assert.ok(keys.includes(key), key);
    const holders = await query<{ key: string }>(
      `SELECT r.key FROM roles r WHERE r.tenant_id IS NULL AND (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = r.id AND p.key IN ('release:revert', 'impound:transition')) = 2 ORDER BY 1`);
    assert.deepEqual(holders.map((row) => row.key), undoesAny, "só estes perfis têm as duas chaves");

    const before = await snapshot();
    for (const [index, key] of keys.filter((candidate) => !undoesAny.includes(candidate)).entries()) {
      if (index % 5 === 0) await openServer();
      const reply = await undo(await person(a, `Papel ${key}`, [key]), processId, body);
      assert.equal(reply.status, 403, key);
      if (onlyOwn.includes(key)) assert.equal(reply.body.error.reason, "release_undo_not_allowed", key);
    }
    for (const who of [people.gestor, people.admin]) {
      assert.deepEqual((await ok("a leitura diz o mesmo", read(who, processId), 200)).approvalUndo, { allowed: false }, who.name);
    }
    // Supervisor com "estornar" negada a ele: segue autorizando, mas não desfaz o ato de outro.
    assert.deepEqual(reason(await undo(people.negado, processId, body)), [403, "release_undo_not_allowed"]);
    assert.deepEqual((await ok("lê", read(people.negado, processId), 200)).approvalUndo, { allowed: false });

    const unknown = await undo(people.supervisor, randomUUID(), body);
    assert.deepEqual(reason(unknown), [404, "process_not_found"]);
    for (const key of ["supervisorY", "porAutoridade", "supervisorB"] as const) assert.deepEqual(await undo(people[key], processId, body), unknown, key);
    assert.deepEqual((await ok("por autoridade ainda lê", read(people.porAutoridade, processId), 200)).approvalUndo, { allowed: false });
    assert.deepEqual(await snapshot(), before, "nenhuma recusa grava");

    // O alcance muda depois do portão da rota e antes da trava: vale o que está gravado na hora de desfazer.
    await openServer();
    const moved = await person(a, "Mudou de pátio", ["legacy_yard_supervisor"], { yard: a.yardX });
    await tokenOf(moved);
    let pending!: Promise<Reply>;
    await whileLocked(processId, async (tx) => {
      pending = undo(moved, processId, body);
      await blocked(1, "o desfazer espera o processo");
      await setReach(a.tenantId, moved.userId, { yard: a.yardY }, tx);
    });
    assert.deepEqual(await pending, unknown, "acesso trocado no meio");
    assert.deepEqual(await history(processId), []);

    // Quem autorizou e perdeu a permissão não desfaz mais; e as duas chaves bastam a quem não é o autor, no próprio pátio.
    const former = await person(a, "Perdeu a chave", ["manager"]);
    const lost = await started();
    await authorized(former, lost);
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:approve'`,
      a.tenantId, former.userId);
    assert.equal((await undo(former, lost, await seen(lost))).status, 403);
    const authorityManager = await person(a, "Gestor de autoridade", ["legacy_unit_authority_manager"], { yard: a.yardX });
    const complemented = await person(a, "Leitura com estorno", ["viewer", "legacy_complement_revert_release"], { yard: a.yardX });
    assert.equal((await undo(complemented, lost, await seen(lost))).status, 403, "estornar sem mover a custódia não basta");
    assert.deepEqual((await ok("lê", read(authorityManager, lost), 200)).approvalUndo, { allowed: true });
    await ok("outra pessoa com as duas chaves", undo(authorityManager, lost, await seen(lost)), 200);
    const [line] = await history(lost);
    assert.deepEqual([line.approved_by, line.undone_by], [former.userId, authorityManager.userId]);
    const [audit] = await query(`SELECT metadata FROM audit_logs WHERE action = 'release.internal_approval_undone' AND entity_id = $1`, line.release_id);
    assert.equal(audit.metadata.ownAct, false);
  });

  // ── T-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("a historia fica e autorizar de novo nao a muda", async () => {
    const processId = await started();
    await checkedLegacy(processId, people.supervisor);
    const expected: unknown[][] = [];
    for (const [index, who] of [people.supervisor, people.gestorUnidade, people.gestor].entries()) {
      const same = who === people.supervisor ? { same_person_reason: LEGACY_REASON } : {};
      const documentId = await document(processId);
      await ok("autoriza", approve(who, processId, { authority_reference: `OF-${index}`, authority_note: `${NOTE} ${index}`, document_id: documentId, ...same }), 200);
      const { authority_approved_at: approvedAt } = await release(processId);
      const kept = await history(processId);
      const why = `Motivo da volta ${index}`;
      await ok("desfaz", undo(who, processId, await seen(processId, { reason: why })), 200);
      const all = await history(processId);
      assert.deepEqual(all.slice(0, index), kept, "as linhas anteriores ficam iguais em todas as colunas");
      const line = all[index];
      const alone = index === 0 ? LEGACY_REASON : null;
      assert.deepEqual(
        [line.approved_by, line.approved_at, line.authority_reference, line.authority_note, line.document_id, line.same_person_reason, line.undone_by, line.reason],
        [who.userId, approvedAt, `OF-${index}`, `${NOTE} ${index}`, documentId, alone, who.userId, why]);
      expected.push([who.name, approvedAt.toISOString(), `OF-${index}`, "oficio", who.name, why, alone]);
    }
    const lines = await history(processId);
    const told = async (who: Person) => (await undoneEvents(who, processId)).map(({ approvalUndo: item }) =>
      [item.approvedByName, item.approvedAt, item.authorityReference, item.documentType, item.undoneByName, item.reason, item.samePersonReason]);
    assert.deepEqual(await told(people.supervisor2), expected);
    assert.deepEqual(await told(people.consulta), expected.map((item) => [...item.slice(0, 5), null, null]), "quem só consulta vê o ato, sem os motivos");

    await authorized(people.gestor, processId);
    assert.deepEqual(await history(processId), lines, "autorizar de novo não toca a história");
    await ok("sai", consume(processId), 200);
    // Pessoa desativada continua com o nome na história.
    await run(`UPDATE users SET status = 'inactive' WHERE id = $1::uuid`, people.gestorUnidade.userId);
    try {
      assert.deepEqual(await told(people.supervisor2), expected, "depois da saída a linha do tempo conta a mesma coisa");
    } finally {
      await run(`UPDATE users SET status = 'active' WHERE id = $1::uuid`, people.gestorUnidade.userId);
    }
    assert.deepEqual(await history(processId), lines);
    const raw = await query(`SELECT payload FROM custody_events WHERE process_id = $1::uuid AND type = 'RELEASE_APPROVAL_UNDONE' ORDER BY seq`, processId);
    assert.deepEqual(raw.map((event) => event.payload), lines.map((line) => ({ undoId: line.id, releaseId: line.release_id })), "a cadeia leva só referências");
    const verified = await ok("confere a cadeia", call(people.admin, "GET", `/impound-processes/${processId}/verify`), 200);
    assert.equal(verified.valid, true, JSON.stringify(verified));

    // Autorização de antes da regra do documento.
    const old = await started();
    await run(`UPDATE impound_releases SET status = 'AUTHORIZED', authority_approved_at = now() - interval '2 days', authority_approved_by = $2::uuid, authority_reference = 'ANTIGA' WHERE process_id = $1::uuid`,
      old, people.gestor.userId);
    await ok("quem estorna desfaz a antiga", undo(people.supervisor, old, await seen(old)), 200);
    const [oldLine] = await history(old);
    assert.deepEqual([oldLine.approved_by, oldLine.document_id, oldLine.authority_reference], [people.gestor.userId, null, "ANTIGA"]);
    const [oldEvent] = await undoneEvents(people.supervisor, old);
    assert.deepEqual([oldEvent.approvalUndo.approvedByName, oldEvent.approvalUndo.documentType], [people.gestor.name, null]);
  });

  // ── T-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const [kindName, kind] of Object.entries(kinds)) {
    test(`ou sai autorizado, ou e desfeito (corrida, ${kindName})`, async () => {
      const outcomes = { left: 0, undone: 0 };
      for (let round = 0; round < 20; round += 1) {
        const processId = await kind.arrange();
        await authorized(people.supervisor, processId);
        const body = await seen(processId);
        const replies: Partial<Record<"undo" | "leave", Promise<Reply>>> = {};
        const order = round % 2 === 0 ? (["leave", "undo"] as const) : (["undo", "leave"] as const);
        // Segura a LIBERAÇÃO: o primeiro já está com a trava do processo e para nela; o segundo espera o processo. Segurar o
        // processo não serviria para a saída definitiva, que o trava e solta antes, ao conferir a cobrança do guincho.
        await locker.$transaction(async (tx: any) => {
          await tx.$queryRawUnsafe(`SELECT id FROM impound_releases WHERE process_id = $1::uuid FOR UPDATE`, processId);
          for (const [index, step] of order.entries()) {
            replies[step] = step === "undo" ? undo(people.supervisor, processId, body) : kind.leave(processId);
            await blocked(1, `rodada ${round}: ${step}`, index === 0 ? "FROM impound_releases" : CHAIN_LOCK);
          }
        }, { maxWait: 60_000, timeout: 60_000 });
        const [undone, left] = [await replies.undo!, await replies.leave!];
        const state = { status: await processStatus(processId), approved: (await release(processId)).authority_approved_at !== null, undos: (await history(processId)).length };
        if (state.status === kind.out) {
          assert.deepEqual([left.status, undone.status, state.approved, state.undos], [200, 409, true, 0], `rodada ${round}: saiu autorizado`);
          outcomes.left += 1;
        } else {
          assert.deepEqual(
            [undone.status, reason(left), state], [200, [409, "release_authority_missing"], { status: kind.inYard, approved: false, undos: 1 }], `rodada ${round}: desfeito`);
          outcomes.undone += 1;
        }
      }
      assert.deepEqual(outcomes, { left: 10, undone: 10 }, "as duas ordens aconteceram de verdade");
    });
  }

  // A saída para outro destino trava o mesmo processo e leva o documento dela: o que ela exige não depende da liberação.
  test("ou sai autorizado, ou e desfeito (corrida com a saida para outro destino)", async () => {
    const outcomes = { exitFirst: 0, undoFirst: 0 };
    for (let round = 0; round < 10; round += 1) {
      const processId = await repairReady();
      await authorized(people.supervisor, processId);
      const own = await document(processId);
      const body = await seen(processId);
      const exit = () => call(people.supervisor, "POST", `/impound-processes/${processId}/exits`, {
        destination_type: "AUTHORITY", destination_ref: "Órgão", exit_at: new Date().toISOString(), reason: "Entrega ao órgão",
        document_id: own, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-SAIDA",
      });
      let undoing!: Promise<Reply>;
      let leaving!: Promise<Reply>;
      const steps = [async () => void (undoing = undo(people.supervisor, processId, body)), async () => void (leaving = exit())];
      if (round % 2 === 1) steps.reverse();
      await whileLocked(processId, async () => {
        for (const [index, step] of steps.entries()) {
          await step();
          await blocked(index + 1, `rodada ${round}`);
        }
      });
      const [undone, left] = [await undoing, await leaving];
      assert.ok(left.status < 300, `rodada ${round}: ${JSON.stringify(left.body)}`);
      assert.equal(await processStatus(processId), "TRANSFERRED_OUT");
      const [lines, row] = [await history(processId), await release(processId)];
      if (undone.status === 200) {
        assert.deepEqual([lines.length, row.authority_approved_at], [1, null], `rodada ${round}: desfeito antes de sair`);
        outcomes.undoFirst += 1;
      } else {
        assert.deepEqual([reason(undone), lines.length, row.status], [[409, "vehicle_already_left"], 0, "AUTHORIZED"], `rodada ${round}: saiu antes`);
        outcomes.exitFirst += 1;
      }
    }
    assert.deepEqual(outcomes, { exitFirst: 5, undoFirst: 5 }, "as duas ordens aconteceram de verdade");
  });

  test("ou sai autorizado, ou e desfeito (depois da saida, bloqueio e anulado)", async () => {
    const refused = async (processId: string, code: string, label: string) => {
      const body = await seen(processId);
      const before = await snapshot();
      assert.deepEqual(reason(await undo(people.supervisor, processId, body)), [409, code], label);
      assert.deepEqual(await snapshot(), before, label);
    };
    const out = await started();
    await authorized(people.supervisor, out);
    await ok("sai", consume(out), 200);
    await refused(out, "release_not_active", "depois da saída definitiva");

    const repair = await repairReady();
    await authorized(people.supervisor, repair);
    await ok("sai para reparo", repairStep(repair), 200);
    assert.deepEqual((await ok("lê", read(people.supervisor, repair), 200)).approvalUndo, { allowed: false }, "com o veículo fora a tela não oferece");
    await refused(repair, "vehicle_already_left", "no reparo");
    await ok("volta", call(people.liberacao, "POST", `/impound-processes/${repair}/release/for-repair/return`, {}), 200);
    await refused(repair, "release_not_active", "depois de voltar do reparo");

    for (const status of ["JUDICIAL_HOLD", "CANCELLED"]) {
      for (const kind of Object.values(kinds)) {
        const held = await kind.arrange();
        await authorized(people.supervisor, held);
        await run(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, held, status);
        await refused(held, "release_not_active", status);
      }
    }
  });

  // ── T-05 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("desfazer atrasado ou repetido nao derruba a nova", async () => {
    const processId = await started();
    await authorized(people.gestor, processId);
    const first = await seen(processId);
    await ok("desfaz", undo(people.gestor, processId, first), 200);
    const after = await snapshot();
    const replay = await ok("o mesmo pedido, sem autorização de pé", undo(people.gestor, processId, first), 200);
    assert.equal(replay.data.status, "IN_PROGRESS");
    assert.deepEqual(await snapshot(), after, "o reenvio não grava, não avisa e não audita");
    for (const changed of [{ reason: "Outro motivo qualquer" }, { approved_at: new Date(0).toISOString() }]) {
      assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, ...changed })), [409, "undo_client_action_payload_mismatch"]);
    }
    const other = await started();
    await authorized(people.gestor, other);
    assert.deepEqual(reason(await undo(people.gestor, other, first)), [409, "undo_client_action_payload_mismatch"], "o mesmo id noutro processo");
    assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, client_action_id: randomUUID() })), [409, "release_authority_missing"]);

    await authorized(people.gestor, processId);
    const standing = await release(processId);
    assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, client_action_id: randomUUID() })), [409, "release_approval_changed"], "aba velha");
    const late = await ok("reenvio do antigo depois da nova", undo(people.gestor, processId, first), 200);
    assert.equal(late.data.status, "AUTHORIZED", "devolve a liberação como está agora");
    assert.deepEqual(await release(processId), standing, "a autorização nova fica inteira");

    for (let round = 0; round < 10; round += 1) {
      const id = await started();
      await authorized(people.supervisor, id);
      const body = await seen(id);
      const replies: Promise<Reply>[] = [];
      await whileLocked(id, async () => {
        for (const [index, who] of [people.supervisor, people.supervisor2].entries()) {
          replies.push(undo(who, id, { ...body, client_action_id: randomUUID() }));
          await blocked(index + 1, "os dois esperam");
        }
      });
      assert.deepEqual((await Promise.all(replies)).map(reason), [[200, undefined], [409, "release_authority_missing"]], `rodada ${round}`);
      assert.equal((await history(id)).length, 1);
    }

    // Portal da autoridade: o ato dela não cai por aqui; depois de desfeita a de dentro, ela pode autorizar.
    const { PrismaAuthorityReleaseApprovalRepository } = await import("../src/modules/authority/authority-release-approval.repository.js");
    const portal = new PrismaAuthorityReleaseApprovalRepository(role!.client);
    const credentialId = await one(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash) VALUES ($1::uuid, 'Órgão', $2, 'scrypt$x') RETURNING id`,
      a.tenantId, `orgao-${randomUUID().slice(0, 8)}`);
    const shared = await started();
    await authorized(people.supervisor, shared);
    await ok("desfaz a de dentro", undo(people.supervisor, shared, await seen(shared)), 200);
    await portal.recordApproval({ tenantId: a.tenantId, releaseId: (await release(shared)).id, credentialId, reference: "OF-PORTAL", occurredAt: new Date() });
    const row = await release(shared);
    assert.deepEqual([row.status, row.authority_credential_id, row.authority_approved_by, row.authority_document_id], ["AUTHORIZED", credentialId, null, null]);
    assert.equal((await ok("lê", read(people.supervisor, shared), 200)).approvalUndo, null, "a do portal não é daqui");
    assert.deepEqual(reason(await undo(people.supervisor, shared, await seen(shared))), [409, "release_approved_in_portal"]);
    assert.deepEqual(await release(shared), row);
    await ok("o cartão do portal continua funcionando", call(people.supervisor, "POST", `/impound-processes/${shared}/release/revert`,
      { reason: "Ordem cancelada", reference: "OF-2", client_action_id: randomUUID() }), 200);
    assert.equal((await release(shared)).status, "REVOKED");
  });

  // ── T-06 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("dinheiro, nota e dossie ficam iguais", async () => {
    const user = people.supervisor.userId;
    const classification = await one(
      `INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
       VALUES ($1::uuid, '06.04', 'Estadia e remoção', false, false, 'ACTIVE', $2::uuid, now(), $2::uuid, $2::uuid) RETURNING id`, a.tenantId, user);
    const taxRule = await one(
      `INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, $3::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', $2::uuid, now(), $2::uuid) RETURNING id`, a.tenantId, user, a.yardX);
    const issuer = await one(
      `INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/desfazer-db', 'ACTIVE', $2::uuid, now(), $2::uuid) RETURNING id`, a.tenantId, user);
    for (const kind of Object.values(kinds)) {
      const processId = await kind.arrange();
      await authorized(people.supervisor, processId);
      const charge = await one(`SELECT id FROM process_charges WHERE process_id = $1::uuid LIMIT 1`, processId);
      await run(
        `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot,
           classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', 'CONFIRMED', 150, 'BRL', 'OWNER', $10::jsonb, $5::uuid, $6::uuid, $7::uuid,
           '{"serviceCode":"06.04"}'::jsonb, $8::uuid, $9, repeat('d', 64), 'PENDING', $8::uuid, $8::uuid)`,
        a.tenantId, processId, charge, a.yardX, classification, taxRule, issuer, user, `ca-${randomUUID()}`, JSON.stringify({ name: "Dono" }));
      const money = async () => (await query(
        `SELECT (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM process_charges c WHERE c.process_id = p.id) AS charges,
                (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM impound_daily_suspensions s WHERE s.process_id = p.id) AS suspensions,
                (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM fiscal_documents f WHERE f.process_id = p.id) AS notes,
                (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM release_requirement_checks k JOIN impound_releases r ON r.id = k.release_id WHERE r.process_id = p.id) AS checks,
                (SELECT jsonb_agg(to_jsonb(r) - 'status' - 'authority_approved_by' - 'authority_approved_at' - 'authority_reference' - 'authority_note'
                         - 'authority_document_id' - 'authority_same_person_reason' - 'updated_at' - 'updated_by' ORDER BY r.id)
                   FROM impound_releases r WHERE r.process_id = p.id) AS dossier,
                to_jsonb(p) - 'custody_seq_head' - 'custody_hash_head' - 'updated_at' AS process
           FROM impound_processes p WHERE p.id = $1::uuid`, processId))[0];
      const before = await money();
      assert.equal(before.notes.length, 1);
      assert.equal(before.dossier.length, 1);
      await ok("com nota emitida também se desfaz", undo(people.supervisor, processId, await seen(processId)), 200);
      assert.deepEqual(await money(), before);
      await authorized(people.gestor, processId);
      assert.deepEqual(await money(), before, "nem ao autorizar de novo");
    }
  });

  // ── T-07 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("o documento da autorizacao desfeita fica e serve de novo", async () => {
    const erase = (who: Person, id: string) => call(who, "DELETE", `/attachments/${id}`);
    const processId = await started();
    const used = await authorized(people.supervisor, processId);
    const never = await document(processId);
    await ok("desfaz", undo(people.supervisor, processId, await seen(processId)), 200);
    const before = await snapshot();
    for (const who of Object.values(approvers())) assert.deepEqual(reason(await erase(who, used)), [409, "attachment_supports_release"], who.name);
    assert.deepEqual(await snapshot(), before);
    await ok("o que nunca foi usado se apaga", erase(people.supervisor, never), 204);
    await ok("o mesmo documento autoriza de novo", approve(people.gestor, processId, { authority_reference: "OF-CERTO", document_id: used }), 200);
    assert.equal((await ok("sai", consume(processId), 200)).data.status, "COMPLETED");
    assert.deepEqual(reason(await erase(people.supervisor, used)), [409, "attachment_supports_release"]);

    // Desfazer e apagar ao mesmo tempo: o documento nunca some.
    for (let round = 0; round < 6; round += 1) {
      const id = await started();
      const documentId = await authorized(people.supervisor, id);
      const body = await seen(id);
      let replies!: Promise<Reply>[];
      await whileLocked(id, async () => {
        const undoing = undo(people.supervisor, id, body);
        await blocked(1, "o desfazer espera");
        replies = [undoing, erase(people.supervisor2, documentId)];
      });
      const [undone, erased] = await Promise.all(replies);
      assert.deepEqual([undone!.status, reason(erased!)], [200, [409, "attachment_supports_release"]], `rodada ${round}`);
    }
  });

  // ── T-08 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("os outros do patio sao avisados uma vez", async () => {
    const noticesOf = (releaseId: string, type: string) => query(
      `SELECT recipient_user_id::text AS id, message, action_url, metadata::text AS metadata FROM notifications WHERE source_id = $1 AND type = $2 ORDER BY 1`, releaseId, type);
    const processId = await started();
    await authorized(people.supervisor, processId);
    const body = await seen(processId);
    await ok("desfaz", undo(people.supervisor, processId, body), 200);
    const { id: releaseId } = await release(processId);
    const sent = await noticesOf(releaseId, "release.approval_undone");
    const ids = sent.map((notice) => notice.id);
    assert.equal(new Set(ids).size, ids.length, "um aviso por pessoa");
    for (const who of [people.supervisor2, people.gestorUnidade, people.gestor, people.admin, people.negado]) assert.ok(ids.includes(who.userId), `${who.name} recebe`);
    for (const who of [people.supervisor, people.supervisorY, people.porAutoridade, people.supervisorB, people.liberacao, people.consulta]) {
      assert.equal(ids.includes(who.userId), false, `${who.name} não recebe`);
    }
    for (const notice of sent) {
      assert.match(notice.message, /^Supervisor Um desfez a autorização de saída do veículo DSF\d{4}\.$/);
      assert.equal(notice.action_url, `/patios/processos/${processId}`);
      assert.equal(/OF-123|outro veículo/.test(notice.message + notice.metadata), false);
    }
    await ok("reenvio", undo(people.supervisor, processId, body), 200);
    assert.deepEqual(await noticesOf(releaseId, "release.approval_undone"), sent, "o reenvio não avisa de novo");

    // Duas autorizações da mesma pessoa na mesma liberação: dois avisos de "conferiu e autorizou".
    const twice = await started();
    await checkedLegacy(twice, people.gestor);
    for (const total of [1, 2]) {
      await authorized(people.gestor, twice, { same_person_reason: LEGACY_REASON });
      const same = await noticesOf((await release(twice)).id, "release.same_person_approval");
      assert.equal(same.filter((notice) => notice.id === people.supervisor.userId).length, total, `${total}ª autorização`);
      await ok("desfaz", undo(people.gestor, twice, await seen(twice)), 200);
    }

    await run(`ALTER TABLE notifications ADD CONSTRAINT aviso_fora_do_ar CHECK (type <> 'release.approval_undone') NOT VALID`);
    try {
      const silent = await started();
      await authorized(people.gestor, silent);
      await ok("sem aviso, o desfazer vale", undo(people.gestor, silent, await seen(silent)), 200);
      assert.equal((await history(silent)).length, 1);
      assert.deepEqual(await noticesOf((await release(silent)).id, "release.approval_undone"), []);
    } finally {
      await run(`ALTER TABLE notifications DROP CONSTRAINT aviso_fora_do_ar`);
    }
  });
}
