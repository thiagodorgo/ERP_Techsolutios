import assert from "node:assert/strict";
import test from "node:test";

test("triagem: aplicação carrega em memória sem DATABASE_URL", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const { createApp } = await import("../src/app.js");
  assert.equal(typeof createApp, "function");
});
