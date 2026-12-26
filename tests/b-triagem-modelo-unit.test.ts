import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { runRemovalUnit } from "../src/modules/authority/authority-removal-unit.js";

test("triagem: a escrita do modelo limpo remove o modelo legado sem apagar os demais dados", async () => {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const tx = { $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => { queries.push({ sql: sql.join("?"), values }); return 1; } };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  await runRemovalUnit(client, "org", async (unit) => unit.saveTriage("pedido", "operador", {
    ownerName: "Pessoa", plate: "ABC1D23", vehicleModel: null, vehicleColor: "Prata", address: null,
    city: null, state: null, latitude: null, longitude: null, yardId: null, serviceCatalogId: null,
  }));
  const escrita = queries.find((item) => item.sql.includes("UPDATE authority_removal_requests"));
  assert.ok(escrita);
  assert.match(escrita.sql, /vehicle_detail\s*=\s*CASE\s+WHEN\s+\?::text\s+IS\s+NULL\s+AND\s+jsonb_typeof\(vehicle_detail\)\s*=\s*'object'\s+THEN\s+vehicle_detail\s*-\s*'model'\s+ELSE\s+vehicle_detail\s+END/s);
  assert.ok(escrita.values.includes(null));
});
