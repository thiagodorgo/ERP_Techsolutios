import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import type { M04ArchiveProjectionInput } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

// Carga financeira M04: cada tentativa abre a própria transação da unidade; a carga só de arquivo não repete.
// O efeito único no banco se prova em tests/legacy-import-m04-money-retry-db.test.ts.

const identidade = { sourceSystem: "s", sourceSnapshot: "a", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance" };
const cursor = { identity: "id", nextUnitIndex: 0, applied: 0, replayed: 0, retained: 0, divergent: 0 };
const lote = (nextUnitIndex: number) => ({
  id: "lote", source_system: "s", source_snapshot: "a", extractor_version: "1", transformer_version: "1", dictionary_version: "1",
  scope: "finance", checkpoint: { m04: { ...cursor, nextUnitIndex, applied: nextUnitIndex } },
});

/** Só a transação da unidade leva orçamento de tempo; a leitura do lote, não. É assim que o dublê as separa. */
function montar(falhas: number, code: string) {
  let transacoes = 0;
  const cliente = {
    async $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options?: { readonly timeout?: number }): Promise<unknown> {
      if (options?.timeout === undefined) {
        return work({
          $executeRaw: async () => 1,
          legacyImportBatch: { findFirst: async () => lote(0), findUnique: async () => lote(0) },
        } as unknown as Prisma.TransactionClient);
      }
      transacoes += 1;
      if (transacoes <= falhas) throw Object.assign(new Error(code), { code });
      return lote(1);
    },
  } as unknown as PrismaClient;
  const repositorio = new PrismaLegacyImportRepository(cliente, undefined, undefined, undefined, undefined, undefined, () => null);
  const carregar = (financialMoney?: true) => repositorio.projectM04Batch("11111111-1111-4111-8111-111111111111", {
    ...identidade, importBatchId: "lote", financialMoney, prepared: { units: [[{}]], initial: cursor },
  } as unknown as M04ArchiveProjectionInput, { batchId: "lote", ownerToken: "dono", generation: 1n });
  return { carregar, transacoes: () => transacoes };
}

test("dinheiro: conflito que o banco desfez abre outra transação e conclui uma vez", async () => {
  for (const code of ["40P01", "40001", "P2034"]) {
    const { carregar, transacoes } = montar(2, code);
    const lido = await carregar(true);
    assert.deepEqual({ transacoes: transacoes(), checkpoint: lido.checkpoint }, { transacoes: 3, checkpoint: lote(1).checkpoint }, code);
  }
});

test("dinheiro: sem fim vira 409 depois de 3; prazo e chave repetida não se repetem", async () => {
  const semFim = montar(99, "40P01");
  await assert.rejects(semFim.carregar(true), (error: { reason?: unknown; statusCode?: unknown }) =>
    error.reason === "ledger_conflict_retry" && error.statusCode === 409);
  assert.equal(semFim.transacoes(), 3);
  for (const code of ["P2028", "P2002", "55P03"]) {
    const { carregar, transacoes } = montar(99, code);
    await assert.rejects(carregar(true), { code });
    assert.equal(transacoes(), 1, code);
  }
});

test("carga só de arquivo não repete", async () => {
  const { carregar, transacoes } = montar(1, "40P01");
  await assert.rejects(carregar(), { code: "40P01" });
  assert.equal(transacoes(), 1);
});
