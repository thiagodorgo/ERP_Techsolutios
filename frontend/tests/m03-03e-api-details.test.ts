import assert from "node:assert/strict";
import test from "node:test";

process.env.VITE_USE_MOCKS = "false";

const { ApiError, apiRequest } = await import("../src/services/api/client");
const UUID = "550e8400-e29b-41d4-a716-446655440000";

async function capture(status: number, error: Record<string, unknown>): Promise<ApiError> {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;
  try {
    await apiRequest("/probe", { token: "test-token" });
    assert.fail("a chamada deveria falhar");
  } catch (value) {
    assert.ok(value instanceof ApiError);
    return value;
  }
}

test("T-E15 details só por allowlist", async (t) => {
  await t.test("inteiro e UUID válidos passam", async () => {
    const error = await capture(422, { code: "CHARGE_INVALID", reason: "no_current_tariff", details: { itemIndex: 1, serviceCatalogId: UUID } });
    assert.deepEqual(error.details, { itemIndex: 1, serviceCatalogId: UUID });
  });
  for (const [label, details] of [
    ["negativo", { itemIndex: -1 }],
    ["fração", { itemIndex: 1.5 }],
    ["texto", { itemIndex: "1" }],
    ["chave estranha", { itemIndex: 1, token: "não-vazar" }],
    ["UUID inválido", { itemIndex: 1, serviceCatalogId: "não-é-uuid" }],
  ] as const) {
    await t.test(label, async () => assert.equal((await capture(422, { code: "CHARGE_INVALID", details })).details, undefined));
  }
  await t.test("status e código diferentes preservam erro antigo sem details", async () => {
    assert.equal((await capture(409, { code: "CHARGE_INVALID", details: { itemIndex: 1 } })).details, undefined);
    const old = await capture(422, { code: "OTHER", reason: "old", details: { itemIndex: 1 } });
    assert.equal(old.details, undefined);
    assert.equal(old.reason, "old");
  });
});
