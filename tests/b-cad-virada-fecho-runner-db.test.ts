import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

test("T-19-db · CA-F10-5: prévia conserva as tabelas e divergência por tipo deixa o lote retomável", async (t) => {
  assert.ok(process.env.DATABASE_URL, "T-19 exige PostgreSQL migrado");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const slug = `virada-fecho-${randomUUID()}`;
  const tenant = await db.tenant.create({ data: { slug, name: "Virada de cadastros" } });
  const where = { tenant_id: tenant.id };
  const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenant.id, work);
  t.after(async () => {
    try {
      await inTenant(async (tx) => {
        await tx.legacyImportTenantLease.deleteMany({ where });
        await tx.legacyImportIssue.deleteMany({ where });
        await tx.legacyRecordMap.deleteMany({ where });
        await tx.auditLog.deleteMany({ where });
        await tx.historicalRecord.deleteMany({ where });
        await tx.legacyImportBatch.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.userAccessScope.deleteMany({ where });
        await tx.yard.deleteMany({ where });
        await tx.yardGroup.deleteMany({ where });
        await tx.financialAccount.deleteMany({ where });
        await tx.legacyImportTenantBranchBinding.deleteMany({ where });
        await tx.branch.deleteMany({ where });
        await tx.user.deleteMany({ where });
      });
      await db.tenant.delete({ where: { id: tenant.id } });
    } finally {
      await db.$disconnect();
    }
  });

  const { actor, branch, group, account } = await inTenant(async (tx) => {
    const branch = await tx.branch.create({ data: { ...where, code: "F01", name: "Filial", kind: "FILIAL" } });
    const group = await tx.yardGroup.create({ data: { ...where, name: "Grupo" } });
    const account = await tx.financialAccount.create({ data: { ...where, name: "Conta" } });
    const actor = await tx.user.create({ data: { ...where, name: "Operador", email: `${slug}@example.invalid`, status: "active" } });
    await tx.userAccessScope.create({ data: {
      ...where, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id,
    } });
    return { actor, branch, group, account };
  });
  const blank = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  const user = (key: string, email: string): LegacyUserRow => ({
    ...blank, us_id: key, us_patio: "7", us_empresa: "10", us_empresa_acesso: "10",
    us_nome: "Pessoa sintética", us_email: email, us_status: "S", us_nivel: "P1",
  });
  const authority = { ...user("43", "autoridade@example.invalid"), us_cod: "ficha-em-revisao", us_autoridade: "1" };
  const alias = { ...user("44", "alias@example.invalid"), us_cod: "ficha-em-revisao" };
  const tables = [
    { name: "patios", keyColumns: ["pa_id"], rows: [
      { pa_id: "007", pa_empresa: "10", pa_descricao: "Pátio A", pa_endereco: "Rua A" },
      { pa_id: "8", pa_empresa: "10", pa_descricao: "Pátio excluído", pa_endereco: "Rua B" },
    ] },
    { name: "usuarios", keyColumns: ["us_id"], rows: [user("41", "entrada@example.invalid"), user("42", "inválido"), authority, alias] },
    { name: "veiculos", keyColumns: ["ve_id"], rows: [{ ve_id: 71, ve_patio: 7 }, { ve_id: 81, ve_patio: 8 }] },
  ];
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, actorUserId: actor.id, sourceSystem: "patio_legacy", sourceSnapshot: slug,
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    targetYardLegacyId: "7", sourceOrganizationMapVersion: "aprovado-v1", sourceOrganizationMap: { "10": branch.id },
    tables, manifest: { patios: 2, usuarios: 4, veiculos: 2 },
    columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]!).map((column) => ({
      table: name, column, itemId: `${name}.${column}`, description: "", usage: "", destination: "historical_record",
    }))),
    yardProjection: { criteriaByCompany: new Map([["10", {
      yardGroupId: group.id, financialAccountId: account.id, cityIbgeCode: "3550308", zipCode: "01001-000",
      timezone: "America/Sao_Paulo",
    }]]) },
    userProjection: {
      cutoverAt: new Date("2026-12-27T12:00:00Z"), businessTimeZone: "America/Sao_Paulo",
      profileMap: syntheticLegacyProfileMap([{ legacyProfileKey: "P1", categories: "CONS" }]),
      activityByUser: new Map([["41", {
        occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: "evento-41", unambiguous: true,
      }], ["42", {
      occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: "evento-42", unambiguous: true,
    }], ["44", {
        occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: "evento-44", unambiguous: true,
      }]]),
      yardLegacyIdsBySector: new Map(), chosenYardLegacyIdsByUser: new Map(),
    },
  };
  const query = { where, orderBy: { id: "asc" as const } };
  const readDomain = () => inTenant(async (tx) => ({
    archive: await tx.historicalRecord.findMany(query),
    maps: await tx.legacyRecordMap.findMany(query),
    yards: await tx.yard.findMany(query),
    users: await tx.user.findMany(query),
    issues: await tx.legacyImportIssue.findMany(query),
  }));
  const readControl = () => inTenant(async (tx) => ({
    batches: await tx.legacyImportBatch.findMany(query),
    leases: await tx.legacyImportTenantLease.findMany({ where }),
    bindings: await tx.legacyImportTenantBranchBinding.findMany({ where }),
    audit: await tx.auditLog.findMany(query),
  }));

  const repository = createPrismaLegacyImportRepositoryWithYards(db);
  const runner = new LegacyImportBatchRunner(repository);
  const [domainBefore, controlBefore] = await Promise.all([readDomain(), readControl()]);
  const preview = await runner.preview(input);
  assert.deepEqual(preview.map((table) =>
    [table.sourceTable, table.sourceCount, "wouldCreateCount" in table ? table.wouldCreateCount : table.wouldArchiveCount, table.holdCount]), [
    ["patios", 1, 1, 0], ["usuarios", 4, 1, 3], ["veiculos", 1, 1, 0],
  ]);
  const projectedUsers = preview.find(({ sourceTable }) => sourceTable === "usuarios");
  assert.deepEqual(projectedUsers?.holds.map((hold) => "reason" in hold ? hold.reason : undefined), [
    "email_invalid", "authority_without_recent_proof", "authority_without_recent_proof",
  ]);
  assert.deepEqual(await readDomain(), domainBefore);
  assert.deepEqual(await readControl(), controlBefore);

  const twoYards = await repository.previewYards!(tenant.id, {
    sourceSystem: input.sourceSystem, actorUserId: actor.id, patios: tables[0]!.rows,
    validatedBranchByCompany: new Map([["10", branch.id]]),
    criteriaByCompany: input.yardProjection!.criteriaByCompany,
  });
  assert.equal(twoYards.destinations.size, 2);
  assert.ok(twoYards.destinations.get("007"));
  assert.equal(twoYards.destinations.get("8"), null);
  assert.deepEqual(twoYards.summary.holds.map(({ field }) => field), ["shared_account_confirmation_required"]);
  assert.deepEqual(await readDomain(), domainBefore);
  assert.deepEqual(await readControl(), controlBefore);

  const collisionTables = tables.map((table) => table.name === "usuarios"
    ? { ...table, rows: [user("41", actor.email), user("42", "invalid"), authority, alias] }
    : table);
  const collision = await runner.preview({ ...input, tables: collisionTables });
  const collisionUsers = collision.find(({ sourceTable }) => sourceTable === "usuarios");
  assert.equal(collisionUsers?.holdCount, 4);
  assert.match(JSON.stringify(collisionUsers?.holds), /email_conflicts_with_current_user/);
  assert.ok(!JSON.stringify(collision).includes(actor.email));
  assert.deepEqual(await readDomain(), domainBefore);
  assert.deepEqual(await readControl(), controlBefore);

  const readOutcomes = repository.readYardArchiveOutcomes;
  repository.readYardArchiveOutcomes = async (...args) => (await readOutcomes(...args)).map((outcome) =>
    ({ ...outcome, sourceTable: "patios" }));
  try {
    await assert.rejects(runner.run(input), { reason: "legacy_import_count_mismatch", sourceTable: "patios" });
  } finally {
    repository.readYardArchiveOutcomes = readOutcomes;
  }
  const { batches: [failed], leases } = await readControl();
  assert.ok(failed);
  assert.equal(failed.state, "failed");
  assert.ok(failed.finished_at instanceof Date && Number.isFinite(failed.finished_at.getTime()));
  assert.equal(failed.rows_read, failed.rows_written + failed.rows_held + failed.rows_skipped_structure_only);
  assert.equal((failed.checkpoint as { nextTableIndex: number }).nextTableIndex, 3);
  assert.deepEqual(leases, []);

  const afterFailure = await readDomain();
  assert.deepEqual(afterFailure.archive.map(({ source_table, source_key }) => `${source_table}:${source_key}`).sort(),
    ["patios:007", "usuarios:41", "usuarios:42", "usuarios:43", "veiculos:71"]);
  assert.deepEqual(afterFailure.maps.filter(({ target_model }) => target_model !== "HistoricalRecord")
    .map(({ source_table, source_key, target_model }) => `${source_table}:${source_key}:${target_model}`).sort(),
    ["patios:007:Yard", "usuarios:41:User"]);
  assert.equal(afterFailure.yards.length, 1);
  assert.equal(afterFailure.users.length, 2);
  assert.ok(afterFailure.issues.some(({ source_key_ref, issue_code, state }) =>
    source_key_ref === legacyIssueKeyRef("patio_legacy", "usuarios", "42") &&
    issue_code === "hold_missing_criteria" && state === "open"));

  const controlAfterFailure = await readControl();
  const resumedPreview = await runner.preview({ ...input, existingBatchId: failed.id });
  const resumedUsers = resumedPreview.find(({ sourceTable }) => sourceTable === "usuarios");
  assert.equal(resumedUsers?.holdCount, 3);
  assert.deepEqual(await readDomain(), afterFailure);
  assert.deepEqual(await readControl(), controlAfterFailure);

  const changedTables = tables.map((table) => table.name === "usuarios"
    ? { ...table, rows: [user("41", "outra@example.invalid"), user("42", "inválido"), authority, alias] }
    : table);
  await assert.rejects(
    runner.preview({ ...input, tables: changedTables, existingBatchId: failed.id }),
    { message: "legacy_user_cutover_replay_divergence" },
  );
  assert.deepEqual(await readControl(), controlAfterFailure);

  const done = await runner.run({ ...input, existingBatchId: failed.id });
  assert.equal(done.id, failed.id);
  assert.equal(done.state, "done");
  assert.ok(done.finished_at);
  assert.deepEqual((done.checkpoint as { countsByType: unknown }).countsByType, [
    { sourceTable: "patios", sourceCount: 1, enteredCount: 1, holdCount: 0 },
    { sourceTable: "usuarios", sourceCount: 4, enteredCount: 1, holdCount: 3 },
    { sourceTable: "veiculos", sourceCount: 1, enteredCount: 1, holdCount: 0 },
  ]);
  assert.deepEqual(await readDomain(), afterFailure);
  const waiting = afterFailure.issues.find(({ source_key_ref }) =>
    source_key_ref === legacyIssueKeyRef("patio_legacy", "usuarios", "42"),
  );
  assert.ok(waiting);
  const approved = { ...input, reference: "referencia-sintetica", sourceOrganizationMap: input.sourceOrganizationMap!,
    sourceOrganizationMapVersion: input.sourceOrganizationMapVersion! };
  const completion = new PrismaLegacyImportIssueRepository(db, {
    async findApproval() { return approved; },
    async readSnapshot() { return approved; },
  });
  const operator = { tenantId: tenant.id, userId: actor.id, explicitPermissions: true, roles: ["tenant_admin"], permissions: [
    "legacy_import:read", "legacy_import:read_holds", "legacy_import:run", "legacy_import:hold_resolve", "users.manage",
  ] } as const;
  const issues = new LegacyImportIssuesService(completion, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  }, { listYardBranches: async () => [] });
  const offered = await issues.listWithSummary(operator, { batchId: failed.id });
  assert.deepEqual(offered.data.find(({ id }) => id === waiting.id)?.completion?.fields, ["email"]);
  const denied = await issues.listWithSummary({ ...operator, permissions: ["legacy_import:read", "legacy_import:read_holds"] }, { batchId: failed.id });
  assert.equal(denied.data.find(({ id }) => id === waiting.id)?.completion, undefined);

  assert.equal(offered.data.find(({ id }) => id === waiting.id)?.completion?.yardName, "Pátio A");
  const withoutManage = { ...operator, permissions: ["legacy_import:read", "legacy_import:read_holds",
    "legacy_import:run", "legacy_import:hold_resolve"] as const };
  const restricted = await issues.listWithSummary(withoutManage, { batchId: failed.id });
  assert.equal(restricted.data.find(({ id }) => id === waiting.id)?.completion, undefined);
  await assert.rejects(issues.completeUser(withoutManage, waiting.id, { email: "recuperado@example.invalid" }), { statusCode: 403 });
  const beforeCompletion = await readControl();
  await assert.rejects(issues.completeUser(operator, waiting.id, { email: actor.email }), {
    reason: "email_conflicts_with_current_user",
  });
  assert.deepEqual(await readDomain(), afterFailure);
  assert.deepEqual(await readControl(), beforeCompletion);

  // A conta corrigida continua exigindo atividade recente para entrar.
  const corrected = await issues.completeUser(operator, waiting.id, { email: "recuperado@example.invalid" });
  assert.ok(corrected);
  assert.deepEqual(await issues.completeUser(operator, waiting.id, { email: "recuperado@example.invalid" }), corrected);
  const afterCompletion = await readDomain();
  assert.equal(afterCompletion.users.length, afterFailure.users.length + 1);
  assert.deepEqual(afterCompletion.archive, afterFailure.archive);
  assert.equal(afterCompletion.issues.find(({ id }) => id === waiting.id)?.state, "resolved");
});
