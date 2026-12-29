import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { toLegacyArchiveRecordDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { legacyM05TaxReader } from "../src/modules/legacy-import/legacy-import-m05-tax-reader.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { cleanupIdentityFixture, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M05-05 -db exige DATABASE_URL em Postgres próprio ou no CI");
{
  let admin: PrismaClient;
  let role: EphemeralRole;
  let tenantA: string;
  let tenantB: string;
  let batchId: string;
  const sourceSystem = `m05-synthetic-${randomUUID()}`;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const slugA = `d0505a-${randomUUID().slice(0, 12)}`;
    const slugB = `d0505b-${randomUUID().slice(0, 12)}`;
    tenantA = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slugA,
    ))[0]!.id;
    tenantB = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slugB,
    ))[0]!.id;
    batchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantA,
    ))[0]!.id;
    role = await createEphemeralRole(admin, connectionString);
  });

  after(async () => {
    if (!admin) return;
    await admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.historicalLink.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await role?.drop();
    await admin.$disconnect();
  });

  const row = (table: typeof LEGACY_M05_TABLES[number], key: string, extra: Record<string, unknown> = {}) => ({
    ...Object.fromEntries([
      ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
      ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
    ].map((field) => [field, null])),
    [LEGACY_M05_KEY_COLUMNS[table]]: key,
    ...extra,
  });
  const inventory = () => LEGACY_M05_TABLES.flatMap((table) => [
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ].map((column) => ({ itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "" })));
  const input = (): M05ArchiveInput => ({
    sourceSystem, importBatchId: batchId, inventory: inventory(), paidYardSourceKeys: ["1"],
    rows: {
      patios: [row("patios", "1", { pa_perc: "0", pa_s2p_id: "old-id" }), row("patios", "2", { pa_perc: "101" })],
      patio_split: [row("patio_split", "3", { ps_patio: "1", ps_id_pessoa: "7", ps_nome_pessoa: "Teste", ps_perc: "40" })],
      itens_planilha_setor_split: [row("itens_planilha_setor_split", "4", { ips_patio: "1", ips_perc: "80" })],
      pessoas: [row("pessoas", "5", { pe_percentual: "25" })],
    },
  });
  const snapshot = async () => ({
    records: await admin.historicalRecord.count({ where: { tenant_id: tenantA } }),
    maps: await admin.legacyRecordMap.count({ where: { tenant_id: tenantA } }),
    issues: await admin.legacyImportIssue.count({ where: { tenant_id: tenantA } }),
    batch: await admin.legacyImportBatch.findUnique({ where: { id: batchId }, select: { rows_read: true, rows_written: true, rows_held: true, checkpoint: true } }),
  });

  const clock = () => new Date("2026-12-18T15:00:00.000Z");
  const organizationScope = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } };
  const payouts = () => new PayoutService(new RlsPrismaPayoutRepository(role.client as PrismaClient), clock, organizationScope);
async function organization(label: string, options: { readonly profile: "platform" | "card" | "none"; readonly confirmed?: boolean }) {
  const suffix = randomUUID().slice(0, 8);
  const group = randomUUID();
  const source = randomUUID();
  const tenant = randomUUID();
  const user = randomUUID();
  const yard = randomUUID();
  await admin.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo m0505 ${label} ${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6)",
    source, `Fonte m0505 ${label}`, `m0505f-${label}-${suffix}`, tenant, `Organização m0505 ${label}`, `m0505-${label}-${suffix}`);
  await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4)", user, tenant, `Usuária ${label}`, `m0505-${label}-${suffix}@example.test`);
  await admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by,updated_at) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid,now())", tenant, user);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant, userId: user, actorUserId: user, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await admin.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$3::uuid,'2026-01-01'),($2::uuid,$3::uuid,'2026-01-01')", source, tenant, group);
  await admin.$executeRawUnsafe("INSERT INTO economic_group_fiscal_sources (group_id,source_tenant_id) VALUES ($1::uuid,$2::uuid)", group, source);
  const fixtureBranchId = await insertFilialSql(admin, tenant);
  await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address, branch_id) VALUES ($1::uuid,$2::uuid,$3,'Endereço sintético', $4::uuid)", yard, tenant, `Pátio ${label}`, fixtureBranchId);
  const approver = randomUUID();
  await admin.$executeRawUnsafe(
    `INSERT INTO fiscal_tax_rules (tenant_id,economic_group_id,yard_id,scope_type,tax_level,tax_code,rate_percent,regime,status,effective_from,approved_by,approved_at,created_by)
     VALUES ($1::uuid,NULL,$2::uuid,'YARD','MUNICIPAL','ISS',5,'1','ACTIVE','2026-01-01',$5::uuid,now(),$5::uuid),
            ($3::uuid,$4::uuid,NULL,'GROUP','STATE','ICMS',12,'1','ACTIVE','2026-01-01',$5::uuid,now(),$5::uuid)`,
    tenant, yard, source, group, approver,
  );
  const batch = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'finance') RETURNING id`, tenant,
  ))[0]!.id;
  const sourceSystem = `m05-draft-${label}-${suffix}`;
  for (const key of ["1", "3"]) {
    await admin.legacyRecordMap.create({ data: {
      tenant_id: tenant, source_system: sourceSystem, source_table: "patios", source_key: key, source_key_normalized: key,
      target_model: "Yard", target_id: yard, relation_type: "1:1", import_batch_id: batch,
    } });
  }
  const actor = { tenantId: tenant, userId: user };
  const recipient = await payouts().createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId: yard, displayName: `Recebedor ${label}`, paymentAccountRef: `conta-opaca-${label}` });
  if (options.confirmed) await payouts().confirmRecipientAccount(actor, recipient.id);
  const profile = options.profile === "none"
    ? null
    : options.profile === "platform" && !options.confirmed
    ? await new RlsPrismaPayoutRepository(role.client as PrismaClient).publishYardPayoutProfile({
        tenantId: tenant, yardId: yard, actorId: user, occurredAt: new Date(), receiptMode: "PLATFORM_ACCOUNT",
        shares: [{ recipientId: recipient.id, percentage: "100" }],
      }) // Perfil histórico anterior à validação de publicação.
    : await payouts().publishYardPayoutProfile(actor, options.profile === "platform"
      ? { yardId: yard, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.id, percentage: "100" }] }
      : { yardId: yard, receiptMode: "CARD_MACHINE_MANUAL", shares: [] });
  return { tenant, user, yard, batch, sourceSystem, actor, recipient, profile, fixtureBranchId };
}

function draftInput(org: Awaited<ReturnType<typeof organization>>, rows: Array<Record<string, unknown>>): M05ArchiveInput {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  return {
    sourceSystem: org.sourceSystem, importBatchId: org.batch, actorUserId: org.user,
    sourceOrganizationMap: { empresa: org.fixtureBranchId },
    inventory: LEGACY_M05_TABLES.flatMap((source) => {
      const s = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
      return [...s.payloadFields, ...s.redactedFields].map((column) => ({ itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "" }));
    }),
    rows: { patios: rows.map((row) => ({ ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])), pa_empresa: "empresa", pa_iss: "5", pa_icms: "12", ...row })) },
  };
}

  test("T-G01-FABRICA -db: projeção fiscal usa o leitor da fábrica de produção", async () => {
    const org = await organization("fabricafiscal", { profile: "platform", confirmed: true });
    const repository = createPrismaLegacyImportRepositoryWithYards(role.client as PrismaClient);
    const projection = draftInput(org, [
      { pa_id: "1", pa_perc: "75,25", pa_iss: "5,000000", pa_icms: "12,000000" },
      { pa_id: "3", pa_perc: "75,25", pa_iss: "5,000001", pa_icms: "12,000000" },
    ]);
    const result = await repository.projectM05Archive(org.tenant, projection);
    assert.deepEqual(result.payoutDecisions, [
      { kind: "draft", sourceKey: "1", yardId: org.yard, profileId: org.profile!.id },
    ]);
    const drafts = await admin.payoutRule.findMany({
      where: { tenant_id: org.tenant },
      select: { status: true, profile_id: true },
    });
    assert.deepEqual(drafts, [{ status: "DRAFT", profile_id: org.profile!.id }]);
    const mismatch = await admin.legacyImportIssue.findFirstOrThrow({
      where: { tenant_id: org.tenant, import_batch_id: org.batch, issue_code: "M05_E06",
        source_key_ref: legacyIssueKeyRef(org.sourceSystem, "patios", "3") },
    });
    assert.equal(mismatch.severity, "blocking");
    const original = await admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: org.tenant, source_system: org.sourceSystem, source_table: "patios", source_key: "3" },
    });
    assert.equal((original.payload as Record<string, unknown>).pa_iss, "5,000001");
    await repository.projectM05Archive(org.tenant, projection);
    assert.equal(await admin.payoutRule.count({ where: { tenant_id: org.tenant } }), 1);
  });

  test("T-REP-RESUMO: conta DRAFT criada, sem contar decisão repetida", async () => {
    const org = await organization("summary", { profile: "platform", confirmed: false });
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient, clock, legacyM05TaxReader);
    const projection = {
      ...draftInput(org, [{ pa_id: "1", pa_empresa: "1", pa_perc: "75,25" }, { pa_id: "3", pa_empresa: "1", pa_perc: "75,25" }]),
      sourceOrganizationMap: { "1": org.fixtureBranchId },
    };
    await repository.projectM05Archive(org.tenant, projection);
    const checkpoint = (await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: org.batch } })).checkpoint as { m05PayoutSummary: { draftsCreated: number } };
    assert.equal(checkpoint.m05PayoutSummary.draftsCreated, 1);
    assert.equal(await admin.payoutRule.count({ where: { tenant_id: org.tenant, status: "DRAFT" } }), 1);
    await repository.projectM05Archive(org.tenant, projection);
    assert.deepEqual((await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: org.batch } })).checkpoint, checkpoint);
  });

  test("T-REP-RESUMO e T-REP-RESUMO-REPLAY: resumo atômico, sem origem e preservado", async () => {
    await admin.legacyImportBatch.update({ where: { id: batchId }, data: { checkpoint: { marker: 42 } } });
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    await repository.projectM05Archive(tenantA, input());
    const checkpoint = (await admin.legacyImportBatch.findUniqueOrThrow({ where: { id: batchId } })).checkpoint;
    assert.deepEqual(checkpoint, {
      marker: 42,
      m05PayoutSummary: {
        version: 1, rowsRead: 5, rowsArchived: 5, draftsCreated: 0,
        issuesByCode: { M05_E01: 1, M05_E02: 1, M05_E03: 1, M05_E04: 5, M05_E05: 1, M05_E06: 1 },
      },
    });
    const before = await snapshot();
    await repository.projectM05Archive(tenantA, input());
    assert.deepEqual(await snapshot(), before);
    await assert.rejects(repository.projectM05Archive(tenantA, {
      ...input(), rows: { patios: [row("patios", "101"), row("patios", "102", { pa_empresa: "unmapped" })] },
    }), /unmapped_empresa/);
    assert.deepEqual(await snapshot(), before);
  });

  test("T-01/T-04/T-05/T-06 -db: repositório grava acervo, mapas e sete esperas sob papel RLS", async () => {
    const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName,
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    const first = await repository.projectM05Archive(tenantA, input());
    assert.equal(first.archived, 5);
    assert.deepEqual(first.tables.filter((table) => table.sourceTable === "perc_rateio_contas" || table.sourceTable === "rateio_contas")
      .map((table) => [table.sourceTable, table.sourceKeys.length, table.structureOnlyKeys.length]),
      [["perc_rateio_contas", 0, 0], ["rateio_contas", 0, 0]]);
    const records = await admin.historicalRecord.findMany({ where: { tenant_id: tenantA, source_system: sourceSystem } });
    assert.equal(records.length, 5);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantA, source_system: sourceSystem } }), 5);
    const issues = await admin.legacyImportIssue.findMany({ where: { tenant_id: tenantA, import_batch_id: batchId } });
    assert.deepEqual(new Set(issues.map((issue) => issue.issue_code)), new Set([
      "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06", "M05_E07",
    ]));
    assert.equal(records.find((item) => item.source_table === "patio_split")?.record_class, "test");
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: tenantB } }), 0);
    const hidden = await withTenantRls(role.client as PrismaClient, tenantB, (tx) => tx.historicalRecord.count());
    assert.equal(hidden, 0);
    const beforeReplay = await snapshot();
    await repository.projectM05Archive(tenantA, input());
    assert.deepEqual(await snapshot(), beforeReplay);
  });

  test("T-04/T-06 -db: erro após a primeira linha reverte acervo, mapa, issue e contador", async () => {
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    const beforeError = await snapshot();
    await assert.rejects(repository.projectM05Archive(tenantA, {
      ...input(), rows: { patios: [
        row("patios", "101", { pa_perc: "0", pa_s2p_id: "old-id" }),
        row("patios", "102", { pa_empresa: "unmapped" }),
      ] },
    }), /unmapped_empresa/);
    assert.deepEqual(await snapshot(), beforeError);
  });

  test("N1 -db: reprocesso com original mudado recusa source_record_changed e preserva o guardado", async () => {
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    await repository.projectM05Archive(tenantA, input());
    const saved = await admin.historicalRecord.findUnique({ where: { tenant_id_source_table_source_key: { tenant_id: tenantA, source_table: "patios", source_key: "1" } } });
    assert.ok(saved);
    const base = input();
    const changed = {
      ...base,
      rows: {
        ...base.rows,
        patios: base.rows.patios!.map((item) => (
          String(item[LEGACY_M05_KEY_COLUMNS.patios]) === "1" ? { ...item, pa_descricao: "original mudado" } : item
        )),
      },
    };
    await assert.rejects(repository.projectM05Archive(tenantA, changed), /source_record_changed:patios:1/);
    const after = await admin.historicalRecord.findUnique({ where: { tenant_id_source_table_source_key: { tenant_id: tenantA, source_table: "patios", source_key: "1" } } });
    assert.equal(after!.integrity_sha256, saved!.integrity_sha256);
    assert.equal((after!.payload as Record<string, unknown>).pa_descricao, null);
  });

  test("T-46 E02 -db: só teste encerra, percentual inválido na mesma linha bloqueia", async () => {
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(
      readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8")
        .trimEnd().split(/\r?\n/).slice(1).map((line) => {
          const fields = line.split(";");
          return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
        }),
    );
    // Manifesto M14 completo e vazio para isolar as ocorrências da projeção M05.
    const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
      name, keyColumns: [columns.find(({ table }) => table === name)!.column], rows: [],
    }));
    const run = (sourceKey: string, percent: string) => runner.run({
      tenantId: tenantA, sourceSystem, sourceSnapshot: `m05-e02-${sourceKey}`,
      extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
      columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
      sourceOrganizationMapVersion: "synthetic-v1", sourceOrganizationMap: {},
      m05Projection: {
        inventory: inventory(),
        rows: { patio_split: [row("patio_split", sourceKey, { ps_nome_pessoa: "Teste", ps_perc: percent })] },
      },
    });
    const issuesFor = (id: string) => admin.legacyImportIssue.findMany({
      where: { tenant_id: tenantA, import_batch_id: id },
      select: { issue_code: true, severity: true, source_key_ref: true },
      orderBy: { issue_code: "asc" },
    });

    const closed = await run("46", "40");
    assert.equal(closed.state, "done");
    assert.deepEqual(await issuesFor(closed.id), [{
      issue_code: "M05_E02", severity: "info", source_key_ref: legacyIssueKeyRef(sourceSystem, "patio_split", "46"),
    }]);
    const saved = await admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: tenantA, import_batch_id: closed.id, source_table: "patio_split", source_key: "46" },
    });
    const dto = toLegacyArchiveRecordDto(saved);
    assert.equal(dto.recordClass, "test");
    assert.equal(dto.payload.ps_nome_pessoa, "Teste");
    assert.equal(dto.payload.ps_perc, "40");

    await assert.rejects(run("47", "101"), /legacy_import_blocking_issues_open/);
    const blocked = await admin.legacyImportBatch.findFirstOrThrow({
      where: { tenant_id: tenantA, source_snapshot: "m05-e02-47" },
    });
    assert.equal(blocked.state, "failed");
    const ref = legacyIssueKeyRef(sourceSystem, "patio_split", "47");
    assert.deepEqual(await issuesFor(blocked.id), [
      { issue_code: "M05_E02", severity: "info", source_key_ref: ref },
      { issue_code: "M05_E06", severity: "blocking", source_key_ref: ref },
    ]);
  });

  test("T-05 HTTP -db: E02 fecha com auditoria somente para original de teste", async () => {
    const [{ createApp }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, { MemoryCoreSaasAdapter }, { LegacyImportIssuesService }, { PrismaLegacyImportIssueRepository }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/legacy-import/legacy-import-issues.service.js"), import("../src/modules/legacy-import/legacy-import-issues-prisma.repository.js"),
    ]);
    const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
    const tenant = { ...core.createTenant({ name: "Organização sintética T05", modules: [] }), id: randomUUID() };
    core.registerProvisionedTenant(tenant);
    // A identidade é semeada no BANCO (padrão das suítes HTTP -db, tests/b-cadf15-http-db.test.ts): com
    // CORE_SAAS_PERSISTENCE=prisma (job backend-postgres-part) o portão confere a sessão viva no banco
    // (organização e usuário ativos, ids UUID) e o contexto RBAC persistente resolve as permissões do papel
    // no banco. Identidade só em memória (id usr_N, sem linha em users) recebe 401 antes de chegar à decisão de E02.
    const userId = randomUUID();
    const userEmail = `t05-${randomUUID()}@example.invalid`;
    const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
    const token = await signAccessToken({ tenant_id: tenant.id, user_id: userId, email: userEmail, roles: ["tenant_admin"] });
    await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)", tenant.id, "T05", `t05-${randomUUID()}`);
    await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'active')", userId, tenant.id, "Usuário sintético", userEmail);
    const dbRole = await admin.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: `Admin T05 ${userId.slice(0, 8)}`, scope: "tenant" } });
    for (const key of ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve", "payouts:reconcile"]) {
      const permission = await ensurePermission(admin, key);
      await admin.rolePermission.create({ data: { role_id: dbRole.id, permission_id: permission.id } });
    }
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: userId, role_id: dbRole.id } });
    const batch = await admin.legacyImportBatch.create({ data: { tenant_id: tenant.id, source_snapshot: "t05", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" } });
    const source = `t05-${randomUUID()}`;
    let server: import("node:http").Server | undefined;
    try {
      await new PrismaLegacyImportRepository(role.client as PrismaClient).projectM05Archive(tenant.id, {
        sourceSystem: source, importBatchId: batch.id, inventory: inventory(),
        rows: { patio_split: [
          row("patio_split", "t05", { ps_nome_pessoa: "Teste", ps_perc: "40" }),
          row("patio_split", "real", { ps_nome_pessoa: "Pessoa sintética", ps_perc: "60" }),
        ] },
      });
      const issue = await admin.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenant.id, import_batch_id: batch.id, issue_code: "M05_E02" } });
      const original = await admin.historicalRecord.findFirstOrThrow({
        where: { tenant_id: tenant.id, import_batch_id: batch.id, source_table: "patio_split", source_key: "t05" },
      });
      assert.equal(original.record_class, "test");
      const service = new LegacyImportIssuesService(new PrismaLegacyImportIssueRepository(role.client as PrismaClient), organizationScope, { listYardBranches: async () => [] });
      server = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyImportIssuesService: async () => service }).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const address = server.address() as import("node:net").AddressInfo;
      const decide = (state: "resolved" | "accepted") => fetch(`http://127.0.0.1:${address.port}/api/v1/legacy-import/issues/${issue.id}/resolve`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ state, resolution_note: "Decisão sintética." }),
      });
      const auditWhere = { tenant_id: tenant.id, entity: "legacy_import_issue", entity_id: issue.id, action: "legacy_import.issue.decided" };
      for (const key of ["missing", "real"]) {
        const unproven = await admin.legacyImportIssue.update({
          where: { id: issue.id },
          data: { source_key_ref: legacyIssueKeyRef(source, "patio_split", key) },
        });
        const response = await decide("accepted");
        assert.equal(response.status, 409);
        assert.equal((await response.json()).error.reason, "test_recipient_archive_proof_required");
        assert.deepEqual(await admin.legacyImportIssue.findUnique({ where: { id: issue.id } }), unproven);
        assert.equal(await admin.auditLog.count({ where: auditWhere }), 0);
      }
      await admin.legacyImportIssue.update({ where: { id: issue.id }, data: { source_key_ref: issue.source_key_ref } });

      const resolved = await decide("resolved");
      assert.equal(resolved.status, 200, await resolved.text());
      const decided = await admin.legacyImportIssue.findUniqueOrThrow({ where: { id: issue.id } });
      assert.equal(decided.state, "resolved");
      assert.equal(decided.resolved_by, userId);
      assert.equal(decided.resolution_note, "Decisão sintética.");
      assert.deepEqual(await admin.historicalRecord.findUnique({ where: { id: original.id } }), original);
      assert.equal(await admin.payoutRule.count({ where: { tenant_id: tenant.id } }), 0);
      const replay = await decide("resolved");
      assert.equal(replay.status, 409);
      const entries = await admin.auditLog.findMany({ where: auditWhere });
      assert.equal(entries.length, 1);
      const [entry] = entries;
      assert.equal(entry?.actor_user_id, userId);
      assert.deepEqual(entry?.metadata, {
        issue_code: "M05_E02",
        previous_state: "open",
        next_state: "resolved",
        historical_record_id: original.id,
        reconciliation_decision: "preserve_test_outside_financial_totals",
      });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.historicalLink.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.historicalRecord.deleteMany({ where: { tenant_id: tenant.id } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenant.id } });
      // A identidade semeada no banco sai pelo arnês das suítes -db (papéis, vínculos, usuários, auditoria, organização).
      await cleanupIdentityFixture(admin, [tenant.id]);
    }
  });

  test("N3 -db: mapa operacional em outra organização não satisfaz o hasMap de A", async () => {
    const batchB = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantB,
    ))[0]!.id;
    await admin.legacyRecordMap.create({
      data: {
        tenant_id: tenantB, source_system: sourceSystem, source_table: "patios", source_key: "99",
        source_key_normalized: "99", target_model: "Branch", target_id: randomUUID(),
        relation_type: "1:1", import_batch_id: batchB,
      },
    });
    const repository = new PrismaLegacyImportRepository(admin);
    await repository.projectM05Archive(tenantA, {
      ...input(), rows: { patios: [row("patios", "99", { pa_perc: "10" })] },
    });
    const ref = legacyIssueKeyRef(sourceSystem, "patios", "99");
    const e04 = await admin.legacyImportIssue.count({
      where: { tenant_id: tenantA, import_batch_id: batchId, source_table: "patios", source_key_ref: ref, issue_code: "M05_E04" },
    });
    assert.equal(e04, 1);
  });
}
