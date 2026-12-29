import "dotenv/config";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { Prisma, type PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import {
  fiscalMembershipDay,
  listFiscalConfigurationInTransaction,
  RlsPrismaFiscalRepository,
} from "../src/modules/fiscal/fiscal-prisma.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor, FiscalConfiguration } from "../src/modules/fiscal/fiscal.types.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { legacyM05TaxReader } from "../src/modules/legacy-import/legacy-import-m05-tax-reader.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M05-05 F2b — T-07 (-db), T-13TX, T-14TX e T-15TX. Postgres próprio; o importador e a porta fiscal rodam sob
// papel NOSUPERUSER NOBYPASSRLS; o administrador só semeia e mede. Relógio FIXO: o dia de negócio é 18/12/2026.
const NOW = new Date("2026-12-18T15:00:00.000Z");
const clock = () => NOW;
const DAY = fiscalMembershipDay(NOW);

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M05-05 -db exige DATABASE_URL em Postgres próprio ou no CI");

let admin: PrismaClient;
let role: EphemeralRole;
const created = { tenants: [] as string[], groups: [] as string[] };

before(async () => {
  admin = createPrismaClient(connectionString);
  role = await createEphemeralRole(admin, connectionString);
  const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName,
  );
  assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
});

after(async () => {
  if (!admin) return;
  const tenants = created.tenants;
  // Teardown em ordem de dependência; as linhas imutáveis de perfil/regra ficam com o banco descartável.
  await admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: tenants } } });
  await role?.drop();
  await admin.$disconnect();
});

type Scenario = Awaited<ReturnType<typeof scenario>>;

async function scenario(options: { readonly sourceLeft?: boolean; readonly groupDeleted?: boolean } = {}) {
  const suffix = randomUUID().slice(0, 8);
  const group = randomUUID();
  const source = randomUUID();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  created.tenants.push(source, tenantA, tenantB);
  created.groups.push(group);
  await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo m0505 ${suffix}`);
  for (const [id, label] of [[source, "f"], [tenantA, "a"], [tenantB, "b"]] as const) {
    await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)", id, `Organização m0505 ${label}`, `m0505-${label}-${suffix}`);
  }
  await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4)", userA, tenantA, "Usuária sintética A", `m0505-a-${suffix}@example.test`);
  await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenantA, userA);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenantA, userId: userA, actorUserId: userA, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await admin.$executeRawUnsafe(
    "INSERT INTO economic_group_members (tenant_id,group_id,valid_from,valid_to) VALUES ($1::uuid,$2::uuid,'2026-01-01',$3::date)",
    source, group, options.sourceLeft ? "2026-12-01" : null,
  );
  await admin.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$2::uuid,'2026-01-01')", tenantA, group);
  await admin.$executeRawUnsafe("INSERT INTO economic_group_fiscal_sources (group_id,source_tenant_id) VALUES ($1::uuid,$2::uuid)", group, source);
  const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA);
  const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB);
  await admin.$executeRawUnsafe(
    "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$5::uuid,'Pátio sintético A','Endereço sintético A'),($3::uuid,$4::uuid,$6::uuid,'Pátio sintético B','Endereço sintético B')",
    yardA, tenantA, yardB, tenantB, branchA, branchB,
  );
  const approver = randomUUID();
  const insertRule = async (values: { tenant: string; scope: "YARD" | "GROUP"; yard?: string; level: "MUNICIPAL" | "STATE"; code: string; rate: string; status?: string }) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO fiscal_tax_rules (tenant_id,economic_group_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,effective_from,approved_by,approved_at,created_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7::numeric,'1',$8,'2026-01-01',$9::uuid,now(),$9::uuid) RETURNING id`,
      values.tenant, values.scope === "GROUP" ? group : null, values.yard ?? null, values.scope, values.level, values.code, values.rate,
      values.status ?? "ACTIVE", approver,
    );
    return rows[0]!.id;
  };
  const yardIss = await insertRule({ tenant: tenantA, scope: "YARD", yard: yardA, level: "MUNICIPAL", code: "ISS", rate: "5" });
  const groupIss = await insertRule({ tenant: source, scope: "GROUP", level: "MUNICIPAL", code: "ISS", rate: "2" });
  const groupIcms = await insertRule({ tenant: source, scope: "GROUP", level: "STATE", code: "ICMS", rate: "12.5" });
  // B tem regra própria do pátio dela, com outra taxa; nunca pode decidir A.
  await insertRule({ tenant: tenantB, scope: "YARD", yard: yardB, level: "MUNICIPAL", code: "ISS", rate: "9" });

  const batch = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'finance') RETURNING id`, tenantA,
  ))[0]!.id;
  const sourceSystem = `m05-fiscal-${suffix}`;
  await admin.legacyRecordMap.create({
    data: {
      tenant_id: tenantA, source_system: sourceSystem, source_table: "patios", source_key: "1", source_key_normalized: "1",
      target_model: "Yard", target_id: yardA, relation_type: "1:1", import_batch_id: batch,
    },
  });
  const payouts = new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), clock, {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const actor = { tenantId: tenantA, userId: userA };
  const recipient = await payouts.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yardA, displayName: "Recebedor sintético", paymentAccountRef: "conta-opaca-a" });
  await payouts.confirmRecipientAccount(actor, recipient.id);
  const profile = await payouts.publishYardPayoutProfile(actor, {
    yardId: yardA, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }],
  });
  // Grupo apagado depois de semeado: a fonte deixa de valer (o banco impede dois vínculos ativos ao mesmo tempo,
  // por isso o caso "ambíguo" do serviço não tem como existir aqui e a paridade de erro usa fonte e grupo inválidos).
  if (options.groupDeleted) await admin.$executeRawUnsafe("UPDATE economic_groups SET deleted_at = now() WHERE id = $1::uuid", group);
  const fiscalActor: FiscalActor = {
    tenantId: tenantA, userId: userA, email: `m0505-a-${suffix}@example.test`, authType: "jwt", roles: ["manager"], permissions: ["fiscal_config:read"],
  };
  return { group, source, tenantA, tenantB, userA, yardA, yardB, yardIss, groupIss, groupIcms, batch, sourceSystem, profile, fiscalActor, branchA };
}

function patio(key: string, iss: string | null, icms: string | null): Record<string, unknown> {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  return {
    ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])),
    pa_id: key, pa_perc: "75,25", pa_iss: iss, pa_icms: icms,
  };
}

function input(s: Scenario, iss: string | null, icms: string | null): M05ArchiveInput {
  return {
    sourceSystem: s.sourceSystem, importBatchId: s.batch, actorUserId: s.userA, sourceOrganizationMap: { empresa: s.branchA },
    inventory: LEGACY_M05_TABLES.flatMap((source) => {
      const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
      return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({ itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "" }));
    }),
    rows: { patios: [{ ...patio("1", iss, icms), pa_empresa: "empresa" }] },
  };
}

async function state(s: Scenario) {
  const rules = await admin.$queryRawUnsafe<Array<{ digest: string; n: bigint }>>(
    "SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY id), '')) AS digest, count(*) AS n FROM fiscal_tax_rules t WHERE tenant_id = ANY($1::uuid[])",
    [s.source, s.tenantA, s.tenantB],
  );
  return {
    drafts: await admin.payoutRule.count({ where: { tenant_id: s.tenantA, profile_id: s.profile.id } }),
    records: await admin.historicalRecord.count({ where: { tenant_id: s.tenantA, source_system: s.sourceSystem } }),
    e06: await admin.legacyImportIssue.count({ where: { tenant_id: s.tenantA, import_batch_id: s.batch, issue_code: "M05_E06" } }),
    issues: await admin.legacyImportIssue.count({ where: { tenant_id: s.tenantA, import_batch_id: s.batch } }),
    batchRows: await admin.historicalRecord.count({ where: { tenant_id: { in: [s.source, s.tenantB] } } }),
    fiscalRules: `${rules[0]!.n}:${rules[0]!.digest}`,
  };
}

const importer = () => new PrismaLegacyImportRepository(role.client as PrismaClient, clock, legacyM05TaxReader);

test("T-07 -db: pátio antes de grupo, ICMS herdado do grupo, decimal exato; sem escrita em FiscalTaxRule", async () => {
  const s = await scenario();
  const before = await state(s);
  // ISS do pátio (5) vence o do grupo (2); ICMS vem do grupo (12,5). Vazio herda.
  await importer().projectM05Archive(s.tenantA, input(s, "5,000000", ""));
  const ok = await state(s);
  assert.deepEqual([ok.drafts, ok.e06, ok.records], [1, 0, 1]);
  assert.equal(ok.fiscalRules, before.fiscalRules, "o M05 não cria nem altera FiscalTaxRule");
  const draft = await admin.payoutRule.findFirstOrThrow({ where: { tenant_id: s.tenantA, profile_id: s.profile.id } });
  assert.deepEqual([draft.status, draft.recipient_id, draft.percentage], ["DRAFT", null, null]);
});

test("T-07 -db: valor do grupo quando o pátio tem regra própria, ICMS divergente e taxa da organização B não criam DRAFT", async () => {
  for (const [iss, icms, label] of [["2", "", "ISS do grupo"], ["5", "12,51", "ICMS divergente"], ["9", "", "taxa de B"], ["5,001", "", "milésimo"]] as const) {
    const s = await scenario();
    const before = await state(s);
    await importer().projectM05Archive(s.tenantA, input(s, iss, icms));
    const after = await state(s);
    assert.deepEqual([after.drafts, after.e06, after.records], [0, 1, 1], label);
    assert.equal(after.fiscalRules, before.fiscalRules, label);
    assert.equal(after.batchRows, before.batchRows, `${label}: nada gravado em outra organização`);
  }
});

test("T-07 -db: regra do pátio inativa cai para a do grupo; sem regra nenhuma não cria DRAFT", async () => {
  const s = await scenario();
  await admin.$executeRawUnsafe("UPDATE fiscal_tax_rules SET status='RETIRED' WHERE id=$1::uuid", s.yardIss);
  await importer().projectM05Archive(s.tenantA, input(s, "2", ""));
  assert.equal((await state(s)).drafts, 1, "sem a do pátio, herda o ISS do grupo (2)");
  const t = await scenario();
  await admin.$executeRawUnsafe("UPDATE fiscal_tax_rules SET status='RETIRED' WHERE id = ANY($1::uuid[])", [t.yardIss, t.groupIss]);
  await importer().projectM05Archive(t.tenantA, input(t, "", ""));
  assert.deepEqual([(await state(t)).drafts, (await state(t)).e06], [0, 1]);
});

async function waitBlockedBy(blockerPid: number, label: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const rows = await admin.$queryRawUnsafe<Array<{ n: bigint }>>(
      "SELECT count(*) AS n FROM pg_stat_activity WHERE usename = $1 AND $2::int = ANY(pg_blocking_pids(pid))",
      role.roleName, blockerPid,
    );
    if (Number(rows[0]!.n) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`barreira não alcançada: ${label}`);
}

// Segura `table` em ACCESS EXCLUSIVE numa transação do administrador; quando o M05 fica bloqueado por ela, roda
// `during` (que confirma junto com a trava) e solta. Devolve o resultado do M05.
async function behindLock<T>(table: string, during: (tx: Prisma.TransactionClient) => Promise<void>, run: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let locked!: (pid: number) => void;
  const lockedPid = new Promise<number>((resolve) => { locked = resolve; });
  const holder = admin.$transaction(async (tx) => {
    const pid = (await tx.$queryRawUnsafe<Array<{ pid: number }>>("SELECT pg_backend_pid() AS pid"))[0]!.pid;
    await tx.$executeRawUnsafe(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    locked(pid);
    await gate;
    await during(tx);
  }, { timeout: 30_000, maxWait: 10_000 });
  const pid = await lockedPid;
  const work = run();
  const outcome = work.then(() => undefined, () => undefined);
  await Promise.race([waitBlockedBy(pid, table), outcome]);
  release();
  await holder;
  return work;
}

test("T-13TX -db: atualização confirmada ANTES da consulta fiscal não entra na decisão (snapshot RepeatableRead)", async () => {
  const s = await scenario();
  // O M05 fixa o snapshot no primeiro comando; a leitura fiscal fica presa atrás da trava; enquanto isso a regra do
  // pátio muda de 5 para 3 e confirma. Em RepeatableRead o M05 decide com 5 (DRAFT); em ReadCommitted, ou com a
  // leitura fiscal fora da transação, decidiria com 3 (E06, sem DRAFT).
  await behindLock(
    "fiscal_tax_rules",
    async (tx) => { await tx.$executeRawUnsafe("UPDATE fiscal_tax_rules SET rate_percent = 3 WHERE id = $1::uuid", s.yardIss); },
    () => importer().projectM05Archive(s.tenantA, input(s, "5", "")),
  );
  const after = await state(s);
  assert.deepEqual([after.drafts, after.e06], [1, 0], "a decisão usou a versão do snapshot (5)");
  const rate = await admin.fiscalTaxRule.findUniqueOrThrow({ where: { id: s.yardIss }, select: { rate_percent: true } });
  assert.equal(rate.rate_percent.toString(), "3", "a atualização concorrente confirmou de verdade");
});

test("T-13TX -db: atualização tardia, depois da consulta fiscal, também não muda a decisão", async () => {
  const s = await scenario();
  await behindLock(
    "payout_rules",
    async (tx) => { await tx.$executeRawUnsafe("UPDATE fiscal_tax_rules SET rate_percent = 3 WHERE id = $1::uuid", s.yardIss); },
    () => importer().projectM05Archive(s.tenantA, input(s, "5", "")),
  );
  const after = await state(s);
  assert.deepEqual([after.drafts, after.e06], [1, 0]);
});

function normalized(configuration: FiscalConfiguration) {
  const byId = <T extends { id: string }>(rows: readonly T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  return {
    serviceClassifications: byId(configuration.serviceClassifications),
    taxRules: byId(configuration.taxRules),
    issuerSettings: byId(configuration.issuerSettings),
  };
}

async function viaPort(tenantId: string): Promise<FiscalConfiguration> {
  return (role.client as PrismaClient).$transaction(async (tx) => {
    await setTenantRlsContext(tx, tenantId);
    return listFiscalConfigurationInTransaction(tx, tenantId, DAY);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

async function outcome(run: () => Promise<FiscalConfiguration>): Promise<unknown> {
  try {
    return { ok: normalized(await run()) };
  } catch (error) {
    return { error: (error as { code?: string; reason?: string }).code ?? (error as Error).message };
  }
}

test("T-14TX -db: paridade completa com FiscalService.list(ator) no mesmo dia, inclusive herança e erros", async () => {
  const service = new FiscalService(new RlsPrismaFiscalRepository(role.client as PrismaClient, clock));
  const s = await scenario();
  const port = await outcome(() => viaPort(s.tenantA));
  const listed = await outcome(() => service.list(s.fiscalActor));
  assert.deepEqual(port, listed);
  const rules = (port as { ok: FiscalConfiguration }).ok.taxRules.map((rule) => rule.id).sort();
  assert.deepEqual(rules, [s.yardIss, s.groupIss, s.groupIcms].sort(), "local do pátio + as duas herdadas do grupo, nada de B");
  for (const [label, options] of [["fonte saiu do grupo", { sourceLeft: true }], ["grupo apagado", { groupDeleted: true }]] as const) {
    const t = await scenario(options);
    const a = await outcome(() => viaPort(t.tenantA));
    const b = await outcome(() => service.list(t.fiscalActor));
    assert.deepEqual(a, b, label);
    assert.ok((a as { error?: string }).error, `${label}: falha nos dois caminhos`);
  }
  const lone = await outcome(() => viaPort(s.tenantB));
  assert.deepEqual(lone, await outcome(() => service.list({ ...s.fiscalActor, tenantId: s.tenantB })), "sem grupo: só o local");
});

test("T-15TX -db: herança pela fonte sob RLS restaura o contexto antes de gravar; fonte inválida falha fechada", async () => {
  const s = await scenario();
  await importer().projectM05Archive(s.tenantA, input(s, "", "12,5"));
  const ok = await state(s);
  assert.deepEqual([ok.drafts, ok.e06], [1, 0], "ICMS herdado da fonte (12,5) e DRAFT gravada em A");
  assert.equal(ok.batchRows, 0, "nada gravado na fonte nem em B");
  const t = await scenario({ sourceLeft: true });
  const before = await state(t);
  await assert.rejects(importer().projectM05Archive(t.tenantA, input(t, "", "")), (error: unknown) =>
    (error as { code?: string }).code === "FISCAL_GROUP_SOURCE_INVALID");
  assert.deepEqual(await state(t), before, "erro aborta tudo: sem acervo, sem issue, sem DRAFT");
});
