import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "T-16 exige PostgreSQL migrado");
const db = createPrismaClient(databaseUrl);
after(() => db.$disconnect());

async function fixture(t: TestContext) {
  const slug = `patio-runner-${randomUUID()}`;
  const tenantId = (await db.tenant.create({ data: { name: "Carga de pátios", slug } })).id;
  const where = { tenant_id: tenantId };
  const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenantId, work);

  t.after(async () => {
    await inTenant(async (tx) => {
      await tx.legacyImportIssue.deleteMany({ where });
      await tx.legacyRecordMap.deleteMany({ where });
      await tx.auditLog.deleteMany({ where });
      await tx.yard.deleteMany({ where });
      await tx.historicalRecord.deleteMany({ where });
      await tx.legacyImportBatch.deleteMany({ where });
      await tx.userAccessScope.deleteMany({ where });
      await tx.yardGroup.deleteMany({ where });
      await tx.financialAccount.deleteMany({ where });
      await tx.legacyImportTenantBranchBinding.deleteMany({ where });
      await tx.branch.deleteMany({ where });
      await tx.user.deleteMany({ where });
    });
    await db.tenant.delete({ where: { id: tenantId } });
  });

  const { actorUserId, branchId, yardGroupId, activeAccountId, inactiveAccountId } = await inTenant(async (tx) => {
    const branch = await tx.branch.create({ data: { ...where, code: "F01", name: "Filial ativa", kind: "FILIAL" } });
    const group = await tx.yardGroup.create({ data: { ...where, name: "Grupo ativo" } });
    const actor = await tx.user.create({ data: {
      ...where, name: "Operador", email: `${slug}@example.invalid`, status: "active",
    } });
    await tx.userAccessScope.create({ data: {
      ...where, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id,
    } });
    const acctA = await tx.financialAccount.create({ data: { ...where, name: "Conta A" } });
    const acctB = await tx.financialAccount.create({ data: { ...where, name: "Conta B" } });
    return { actorUserId: actor.id, branchId: branch.id, yardGroupId: group.id, activeAccountId: acctA.id, inactiveAccountId: acctB.id };
  });

  const rows = [
    { pa_id: "007", pa_empresa: "10", pa_descricao: "Incompleto", pa_endereco: null, pa_apagado: "N" },
    { pa_id: "008", pa_empresa: "10", pa_descricao: "Ativo", pa_endereco: "Rua A", pa_apagado: "N" },
    { pa_id: "009", pa_empresa: "20", pa_descricao: "Inativo", pa_endereco: "Rua B", pa_apagado: "S" },
    { pa_id: "010", pa_empresa: "10", pa_descricao: "Conta compartilhada", pa_endereco: "Rua C", pa_apagado: "N" },
    { pa_id: "011", pa_empresa: "30", pa_descricao: "Sem filial", pa_endereco: "Rua D", pa_apagado: "N" },
  ];
  const emptyTables = Array.from({ length: 26 }, (_, index) => ({
    name: `fixture_${index}`, keyColumns: ["id"], rows: [],
  }));
  const tables = [{ name: "patios", keyColumns: ["pa_id"], rows }, ...emptyTables];
  const criteria = { yardGroupId, cityIbgeCode: "3550308", zipCode: "01001-000", timezone: "America/Sao_Paulo" };
  const input: RunLegacyImportInput = {
    tenantId, actorUserId, sourceSystem: "legacy-synthetic", sourceSnapshot: slug,
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    sourceOrganizationMapVersion: "approved-v1", sourceOrganizationMap: { "10": branchId, "20": branchId },
    branchProjection: { sectorRows: [], uopRows: [] },
    yardProjection: { criteriaByCompany: new Map([
      ["10", { ...criteria, financialAccountId: activeAccountId }],
      ["20", { ...criteria, financialAccountId: inactiveAccountId }],
    ]) },
    tables,
    columns: tables.flatMap(({ name }) => (name === "patios" ? Object.keys(rows[0]!) : ["id"])
      .map((column) => ({ table: name, column, itemId: `${name}.${column}`, description: column, usage: "", destination: "historical_record" }))),
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
  };
  const origins = { ...where, source_system: input.sourceSystem, source_table: "patios" };
  const readState = () => inTenant(async (tx) => ({
    archives: await tx.historicalRecord.findMany({ where: origins, orderBy: { source_key: "asc" } }),
    maps: await tx.legacyRecordMap.findMany({ where: { ...origins, target_model: "Yard" }, orderBy: { source_key: "asc" } }),
    yards: await tx.yard.findMany({ where, orderBy: { name: "asc" } }),
    issues: await tx.legacyImportIssue.findMany({ where: { ...where, source_table: "patios" }, orderBy: { id: "asc" } }),
    accountAuditCount: await tx.auditLog.count({ where }),
  }));
  const issueRef = (key: string) => legacyIssueKeyRef(input.sourceSystem, "patios", key);
  return { input, rows, inTenant, readState, issueRef };
}

test("T-16-db: runner Prisma arquiva por origem, cria ativo e inativo, conserva as esperas e repete os IDs", async (t) => {
  const { input, rows, readState, issueRef } = await fixture(t);
  const runner = new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(db));
  const batch = await runner.run(input);
  assert.equal(batch.state, "done");

  const state = await readState();
  assert.deepEqual(state.archives.map(({ source_key, payload, import_batch_id }) => [source_key, payload, import_batch_id]),
    rows.map((row) => [row.pa_id, row, batch.id]));
  const yardById = new Map(state.yards.map((yard) => [yard.id, yard]));
  assert.equal(state.yards.length, 2);
  assert.deepEqual(state.maps.map((map) => [
    map.source_key, yardById.get(map.target_id)?.name, yardById.get(map.target_id)?.active, map.import_batch_id,
  ]), [
    ["008", "Ativo", true, batch.id],
    ["009", "Inativo", false, batch.id],
  ]);
  assert.deepEqual(new Map(state.issues.map((issue) => [
    issue.source_key_ref, [issue.issue_code, issue.severity, issue.state, issue.reason, issue.import_batch_id],
  ])), new Map([
    [issueRef("007"), ["hold_missing_criteria", "review", "open", "Falta o campo address.", batch.id]],
    [issueRef("010"), ["hold_missing_criteria", "review", "open", "shared_account_confirmation_required", batch.id]],
    [issueRef("011"), ["hold_missing_criteria", "review", "open", "Falta o campo branch_id.", batch.id]],
  ]));

  const replay = await runner.run({ ...input, existingBatchId: batch.id });
  assert.equal(replay.id, batch.id);
  assert.deepEqual(replay.checkpoint, batch.checkpoint);
  assert.deepEqual(await readState(), state);
});

test("T-16-db: falha ao gravar o mapa desfaz a projeção, preserva o acervo e permite retomar do checkpoint", async (t) => {
  const { input, rows, inTenant, readState } = await fixture(t);
  const mappingFailure = new Error("falha injetada na gravação do segundo mapa de pátio");
  let attemptedMap = false;
  const faultyClient = db.$extends({
    query: {
      legacyRecordMap: {
        create({ args, query }) {
          if (args.data.target_model === "Yard" && args.data.source_key === "009") {
            attemptedMap = true;
            throw mappingFailure;
          }
          return query(args);
        },
      },
    },
  });
  const faultyRunner = new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(faultyClient as unknown as PrismaClient));
  await assert.rejects(faultyRunner.run(input), { message: mappingFailure.message });
  assert.equal(attemptedMap, true);

  const failed = await inTenant((tx) => tx.legacyImportBatch.findFirstOrThrow({
    where: { tenant_id: input.tenantId, source_snapshot: input.sourceSnapshot },
  }));
  assert.equal(failed.state, "failed");
  assert.deepEqual(failed.checkpoint, { nextTableIndex: input.tables.length, lastTable: input.tables.at(-1)?.name });

  const rolledBack = await readState();
  assert.deepEqual(rolledBack.archives.map(({ source_key, import_batch_id }) => [source_key, import_batch_id]),
    rows.map(({ pa_id }) => [pa_id, failed.id]));
  assert.deepEqual(rolledBack.maps, []);
  assert.deepEqual(rolledBack.yards, []);
  assert.deepEqual(rolledBack.issues, []);
  assert.equal(rolledBack.accountAuditCount, 0);

  const cleanRunner = new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(db));
  const resumed = await cleanRunner.run({ ...input, existingBatchId: failed.id });
  assert.equal(resumed.id, failed.id);
  assert.equal(resumed.state, "done");
  const recovered = await readState();
  assert.deepEqual(recovered.archives, rolledBack.archives);
  assert.equal(recovered.maps.length, 2);
  assert.equal(recovered.yards.length, 2);
  assert.equal(recovered.issues.length, 3);
});
