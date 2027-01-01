import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

// Só inicializa o módulo; todas as operações são interceptadas pelo cliente abaixo.
process.env.DATABASE_URL ??= "postgresql://fixture:fixture@127.0.0.1:1/fixture";

test("P-M11-08A consulta Prisma por id conserva a fonte selecionada", async () => {
  const { PrismaLegacyArchiveReadRepository } = await import("../src/modules/legacy-archive/legacy-archive-prisma.repository.js");
  const calls: Prisma.HistoricalRecordFindFirstArgs[] = [];
  const transaction = {
    $executeRaw: async () => 0,
    historicalRecord: {
      findFirst: async (input: Prisma.HistoricalRecordFindFirstArgs) => {
        calls.push(input);
        return null;
      },
    },
  };
  const client = {
    $transaction: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> =>
      work(transaction as unknown as Prisma.TransactionClient),
  } as unknown as PrismaClient;
  const repository = new PrismaLegacyArchiveReadRepository(client);
  for (const source of ["usuarios", "perfil"] as const) {
    const result = await repository.findById("10000000-0000-4000-8000-000000000001", "30000000-0000-4000-8000-000000000011", source);
    assert.equal(result, null);
    assert.equal(calls.at(-1)?.where?.source_table, source);
    assert.equal(calls.at(-1)?.where?.id, "30000000-0000-4000-8000-000000000011");
  }
  assert.equal(calls.length, 2);
});
