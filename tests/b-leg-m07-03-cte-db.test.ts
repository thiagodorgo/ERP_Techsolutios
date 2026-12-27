import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { parseCteIssueBody } from "../src/modules/fiscal/fiscal-document.validators.js";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("T-03 trajeto validado preserva cidade, UF e IBGE no JSON do PostgreSQL", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória");
  const client = createPrismaClient(process.env.DATABASE_URL);
  try {
    const input = { recipientRole: "OWNER", client_action_id: "action-123", origin: { city: "Campinas", uf: "SP", ibge: "3509502" }, destination: { city: "Curitiba", uf: "PR", ibge: "4106902" } };
    const parsed = parseCteIssueBody(input);
    const rows = await client.$queryRaw<Array<{ snapshot: unknown }>>`SELECT ${JSON.stringify(parsed)}::jsonb AS snapshot`;
    assert.deepEqual(rows[0]?.snapshot, parsed);
  } finally {
    await client.$disconnect();
  }
});
