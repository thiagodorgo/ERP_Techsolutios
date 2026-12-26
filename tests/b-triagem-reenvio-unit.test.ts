import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { runRemovalUnit } from "../src/modules/authority/authority-removal-unit.js";

test("reenvio de pedido novo mantém o identificador original no conteúdo, sem reutilizar a chave única", async () => {
  let values: unknown[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (_sql: TemplateStringsArray, ...args: unknown[]) => { values = args; return [{ id: "pedido" }]; },
  };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  await runRemovalUnit(client, "org", async (unit) => unit.insert({
    rawInput: { fields: { freeText: "novo" }, truncated: [], hash: "hash" }, sourceActionId: "acao-original",
    clientActionId: undefined, requestedAt: new Date("2026-01-01T00:00:00Z"),
    yardId: null, mergedIntoId: null, removalServiceCatalogId: null,
  } as never));
  const raw = values.find((value) => typeof value === "string" && value.startsWith('{"fields"'));
  assert.equal(typeof raw, "string");
  assert.equal(JSON.parse(raw as string).clientActionId, "acao-original");
});
