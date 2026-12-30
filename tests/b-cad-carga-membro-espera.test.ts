import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

// F12, sem banco: o sistema antigo não diz a função do membro, então ninguém vira membro sem função; espera.
test("F12: a carga não cria membro sem função e registra quem espera", async () => {
  const held: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ id: "equipe-1" }],
    userAccessScope: { count: async () => 0 },
    legacyRecordMap: {
      findFirst: async ({ where }: { where: { source_table: string; source_key: string } }) =>
        where.source_table === "departamentos" ? { target_id: "equipe-1" } : where.source_key === "10" ? { target_id: "usuario-10" } : null,
    },
    team: { findFirst: async () => ({ id: "equipe-1" }), update: async () => ({ id: "equipe-1" }) },
    teamMember: {
      findFirst: async () => null,
      create: async () => assert.fail("membro sem função não pode nascer"),
    },
    legacyImportIssue: { upsert: async ({ create }: { create: { reason: string } }) => void held.push(create.reason) },
  };
  const client = { $transaction: async (work: (t: unknown) => unknown) => work(tx) } as unknown as PrismaClient;

  await new PrismaLegacyImportRepository(client).projectDepartmentTeams("org-1", {
    sourceSystem: "legado-teste",
    importBatchId: "lote-1",
    departmentRows: [{ dt_id: 1, dt_descricao: "Operação" }],
    userRows: [{ us_id: 10, us_id_depto: 1 }, { us_id: 11, us_id_depto: 1 }],
  });

  assert.deepEqual(held.sort(), ["Membro de equipe sem função. Departamento de origem 1, equipe equipe-1.", "Usuário não encontrado. Departamento de origem 1."]);
});

test("P-DEPTO-REPROJECAO-ESCOPO: a carga recusa reclassificar equipe usada no acesso", async () => {
  const tenantId = "org-1";
  const teamId = "equipe-1";
  const team = { id: teamId, type: "operational" };
  const operations: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      assert.match(parts.join("?"), /FROM teams.*FOR UPDATE/s);
      assert.deepEqual(values, [tenantId, teamId]);
      operations.push("lock");
      return [{ id: teamId }];
    },
    legacyRecordMap: { findFirst: async () => ({ target_id: teamId }) },
    team: {
      findFirst: async () => team,
      update: async ({ data }: { data: { type: string } }) => Object.assign(team, data),
    },
    userAccessScope: {
      count: async ({ where }: { where: object }) => {
        assert.deepEqual(where, { tenant_id: tenantId, team_id: teamId, scope_type: "TEAM" });
        operations.push("count");
        return 1;
      },
    },
  };
  const client = { $transaction: async (work: (t: unknown) => unknown) => work(tx) } as unknown as PrismaClient;
  const repository = new PrismaLegacyImportRepository(client);

  await assert.rejects(repository.projectDepartmentTeams(tenantId, {
    sourceSystem: "legado-teste",
    importBatchId: "lote-1",
    departmentRows: [{ dt_id: 1, dt_descricao: "Operação" }],
    userRows: [],
  }), { reason: "team_in_access_scope", statusCode: 409 });
  assert.equal(team.type, "operational");
  assert.deepEqual(operations, ["lock", "count"]);
});
