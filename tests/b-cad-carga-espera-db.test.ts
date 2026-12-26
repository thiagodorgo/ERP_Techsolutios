import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_IMPORT_SCOPES } from "../src/modules/legacy-import/legacy-import.types.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

// F12: na carga do legado o cadastro incompleto ESPERA (hold_missing_criteria), nunca some calado, e rodar de
// novo não duplica a espera.
const url = process.env.DATABASE_URL;

test("F12: filial, setor, unidade e departamento sem os dados obrigatórios ficam em espera", { skip: !url }, async () => {
  const client = createPrismaClient(url!);
  try {
    const tenant = await client.tenant.create({ data: { name: "Carga em espera", slug: `carga-${randomUUID()}` } });
    const repository = new PrismaLegacyImportRepository(client);
    const batch = await repository.createBatch(tenant.id, {
      sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
    });
    const base = { sourceSystem: "legado-teste", importBatchId: batch.id };
    const branches = { ...base, sectorRows: [{ st_id: 1, st_descricao: "Sem empresa", st_empresa: 0 }], uopRows: [] };
    const departments = { ...base, departmentRows: [{ dt_id: 1, dt_descricao: "Operação" }], userRows: [] };

    for (let run = 0; run < 2; run += 1) {
      await repository.projectBranches(tenant.id, branches);
      await repository.projectDepartmentTeams(tenant.id, departments);
    }

    const issues = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id }, orderBy: { source_table: "asc" } });
    assert.deepEqual(issues.map((i) => [i.source_table, i.issue_code]), [
      ["departamentos", "hold_missing_criteria"],
      ["setores", "hold_missing_criteria"],
    ]);
    assert.equal(await client.team.count({ where: { tenant_id: tenant.id } }), 0);
  } finally {
    await client.$disconnect();
  }
});

test("F12: membro de equipe já cadastrada não nasce sem função; a carga registra a espera", { skip: !url }, async () => {
  const client = createPrismaClient(url!);
  try {
    const tenant = await client.tenant.create({ data: { name: "Carga de membro", slug: `carga-${randomUUID()}` } });
    const repository = new PrismaLegacyImportRepository(client);
    const batch = await repository.createBatch(tenant.id, {
      sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
    });
    await client.team.create({ data: { tenant_id: tenant.id, name: "Operação", type: "administrative" } });
    const user = await client.user.create({ data: { tenant_id: tenant.id, name: "Pessoa", email: `${randomUUID()}@example.test` } });
    await client.legacyRecordMap.create({
      data: {
        tenant_id: tenant.id, source_system: "legado-teste", source_table: "usuarios", source_key: "10",
        source_key_normalized: "10", target_model: "User", target_id: user.id, relation_type: "1:1", import_batch_id: batch.id,
      },
    });
    const input = {
      sourceSystem: "legado-teste", importBatchId: batch.id,
      departmentRows: [{ dt_id: 1, dt_descricao: "Operação" }],
      userRows: [{ us_id: 10, us_id_depto: 1 }, { us_id: 11, us_id_depto: 1 }],
    };

    for (let run = 0; run < 2; run += 1) await repository.projectDepartmentTeams(tenant.id, input);

    assert.equal(await client.teamMember.count({ where: { tenant_id: tenant.id } }), 0);
    const issues = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id }, orderBy: { reason: "asc" } });
    assert.deepEqual(issues.map((i) => [i.source_table, i.issue_code, i.reason]), [
      ["usuarios", "hold_missing_criteria", "Membro de equipe sem função."],
      ["usuarios", "hold_missing_criteria", "Usuário não encontrado."],
    ]);
  } finally {
    await client.$disconnect();
  }
});

test("F12: vínculo retido não é aplicado e guarda a equipe no resultado", async () => {
  const { applyLegacyDepartmentTeams } = await import("../src/modules/legacy-import/importers/departments.import.js");
  const calls: Array<{ teamSourceKey: string; teamId: string; userSourceKey: string }> = [];
  const result = await applyLegacyDepartmentTeams({
    departmentRows: [{ dt_id: 1, dt_descricao: "Equipe 1" }, { dt_id: 2, dt_descricao: "Equipe 2" }],
    userRows: [{ us_id: 10, us_id_depto: 1 }, { us_id: 10, us_id_depto: 2 }],
    resolveUserId: async () => "user-10",
    target: {
      ensureTeam: async ({ sourceKey }) => ({ id: `team-${sourceKey}` }),
      ensureMember: async ({ teamSourceKey, teamId, userSourceKey }) => {
        calls.push({ teamSourceKey, teamId, userSourceKey });
        return teamSourceKey === "1" ? "created" : "held";
      },
    },
  });
  assert.deepEqual(calls, [
    { teamSourceKey: "1", teamId: "team-1", userSourceKey: "10" },
    { teamSourceKey: "2", teamId: "team-2", userSourceKey: "10" },
  ]);
  assert.deepEqual(result.members, [{ teamSourceKey: "1", userSourceKey: "10", userId: "user-10" }]);
  assert.deepEqual(result.heldMemberships, [{ teamSourceKey: "2", teamId: "team-2", userSourceKey: "10", userId: "user-10" }]);
});

async function fixtureTwoTeams() {
  const client = createPrismaClient(url!);
  const tenant = await client.tenant.create({ data: { name: "Carga de vínculos", slug: `carga-${randomUUID()}` } });
  const repository = new PrismaLegacyImportRepository(client);
  const batch = await repository.createBatch(tenant.id, {
    sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
  });
  for (const name of ["Equipe 1", "Equipe 2"]) {
    await client.team.create({ data: { tenant_id: tenant.id, name, type: "administrative" } });
  }
  const user = await client.user.create({ data: { tenant_id: tenant.id, name: "Pessoa", email: `${randomUUID()}@example.test` } });
  await client.legacyRecordMap.create({ data: {
    tenant_id: tenant.id, source_system: "legado-teste", source_table: "usuarios", source_key: "10",
    source_key_normalized: "10", target_model: "User", target_id: user.id, relation_type: "1:1", import_batch_id: batch.id,
  } });
  const input = {
    sourceSystem: "legado-teste", importBatchId: batch.id,
    departmentRows: [{ dt_id: 1, dt_descricao: "Equipe 1" }, { dt_id: 2, dt_descricao: "Equipe 2" }],
    userRows: [{ us_id: 10, us_id_depto: 1 }, { us_id: 10, us_id_depto: 2 }],
  };
  return { client, tenant, repository, batch, input, user };
}

test("F12: dois vínculos da mesma pessoa não colidem e repetição do lote não duplica", { skip: !url }, async () => {
  const { client, tenant, repository, input } = await fixtureTwoTeams();
  try {
    for (let run = 0; run < 2; run += 1) {
      assert.deepEqual(await repository.projectDepartmentTeams(tenant.id, input), { total: 2, created: 0, existing: 0, held: 2 });
    }
    const issues = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } });
    assert.equal(issues.length, 2);
    assert.equal(new Set(issues.map((issue) => issue.source_key_ref)).size, 2);
  } finally {
    await client.$disconnect();
  }
});

test("F12: outro lote reutiliza a pendência e decisão não é reaberta", { skip: !url }, async () => {
  const { client, tenant, repository, input, user } = await fixtureTwoTeams();
  try {
    const oneTeam = { ...input, departmentRows: input.departmentRows.slice(0, 1), userRows: input.userRows.slice(0, 1) };
    await repository.projectDepartmentTeams(tenant.id, oneTeam);
    const issue = await client.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } });
    const newBatch = () => repository.createBatch(tenant.id, {
      sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
    });
    const second = await newBatch();
    await repository.projectDepartmentTeams(tenant.id, { ...oneTeam, importBatchId: second.id });
    assert.equal(await client.legacyImportIssue.count({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } }), 1);
    await client.legacyImportIssue.update({ where: { tenant_id_id: { tenant_id: tenant.id, id: issue.id } }, data: { state: "resolved", resolution_note: "Decisão de teste.", resolved_by: user.id, resolved_at: new Date() } });
    const third = await newBatch();
    await repository.projectDepartmentTeams(tenant.id, { ...oneTeam, importBatchId: third.id });
    const all = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } });
    assert.equal(all.length, 1);
    assert.equal(all[0]?.state, "resolved");
  } finally {
    await client.$disconnect();
  }
});

test("F12: decisão preservada no mesmo lote também não reabre em lote novo", { skip: !url }, async () => {
  const { client, tenant, repository, input, user } = await fixtureTwoTeams();
  try {
    const oneTeam = { ...input, departmentRows: input.departmentRows.slice(0, 1), userRows: input.userRows.slice(0, 1) };
    await repository.projectDepartmentTeams(tenant.id, oneTeam);
    const issue = await client.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } });
    await client.legacyImportIssue.update({ where: { tenant_id_id: { tenant_id: tenant.id, id: issue.id } }, data: { state: "resolved", resolution_note: "Decisão de teste.", resolved_by: user.id, resolved_at: new Date() } });
    await repository.projectDepartmentTeams(tenant.id, oneTeam);
    assert.equal((await client.legacyImportIssue.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenant.id, id: issue.id } } })).state, "resolved");
    const nextBatch = await repository.createBatch(tenant.id, {
      sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
    });
    await repository.projectDepartmentTeams(tenant.id, { ...oneTeam, importBatchId: nextBatch.id });
    const all = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id, issue_code: "hold_missing_criteria" } });
    assert.equal(all.length, 1);
    assert.equal(all[0]?.state, "resolved");
  } finally {
    await client.$disconnect();
  }
});

test("F12: equipe em espera não é duplicada em lote novo", { skip: !url }, async () => {
  const client = createPrismaClient(url!);
  try {
    const tenant = await client.tenant.create({ data: { name: "Equipe em espera", slug: `carga-${randomUUID()}` } });
    const repository = new PrismaLegacyImportRepository(client);
    const newBatch = () => repository.createBatch(tenant.id, {
      sourceSnapshot: `snap-${randomUUID()}`, extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: LEGACY_IMPORT_SCOPES[0],
    });
    const first = await newBatch();
    const second = await newBatch();
    const projection = { sourceSystem: "legado-teste", departmentRows: [{ dt_id: 1, dt_descricao: "Equipe pendente" }], userRows: [] };
    await repository.projectDepartmentTeams(tenant.id, { ...projection, importBatchId: first.id });
    await repository.projectDepartmentTeams(tenant.id, { ...projection, importBatchId: second.id });
    const issues = await client.legacyImportIssue.findMany({ where: { tenant_id: tenant.id, source_table: "departamentos", issue_code: "hold_missing_criteria" } });
    assert.equal(issues.length, 1);
    assert.equal(await client.team.count({ where: { tenant_id: tenant.id } }), 0);
  } finally {
    await client.$disconnect();
  }
});
