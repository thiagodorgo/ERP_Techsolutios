import assert from "node:assert/strict";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

// F12, sem banco: o sistema antigo não diz a função do membro, então ninguém vira membro sem função; espera.
test("F12: a carga não cria membro sem função e registra quem espera", async () => {
  const held: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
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
