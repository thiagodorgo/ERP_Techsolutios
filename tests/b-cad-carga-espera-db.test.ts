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
