import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { consumeNavigationAllowance } from "../src/modules/mobile-navigation/navigation-limits.js";

test("C-NAV-01: orçamento global zero ou inválido recusa antes de consultar Redis", async () => {
  let calls = 0;
  const redis = { command: async () => { calls++; return 1; } };
  for (const dailyGlobalCap of [0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(await consumeNavigationAllowance(redis, "org", "user", "wo", {
      dailyTenantCap: 10, dailyGlobalCap, minIntervalSeconds: 30,
    }), "daily_cap", `teto global ${dailyGlobalCap}`);
  }
  assert.equal(calls, 0);
});

test("C-NAV-02: virada do ano em São Paulo separa data e expiração do orçamento", async () => {
  const calls: string[][] = [];
  const redis = { command: async (...args: string[]) => { calls.push(args); return 1; } };
  const limits = { dailyTenantCap: 5, dailyGlobalCap: 20, minIntervalSeconds: 30 };
  for (const at of ["2027-01-01T02:59:59.500Z", "2027-01-01T03:00:00.000Z"]) {
    assert.equal(await consumeNavigationAllowance(redis, "org", "user", "wo", limits, new Date(at)), "granted");
  }
  assert.deepEqual(calls.map(args => [args[3], args[4], args[8]]), [
    ["mobile-navigation:daily:2026-12-31:org", "mobile-navigation:daily:2026-12-31:global", "1"],
    ["mobile-navigation:daily:2027-01-01:org", "mobile-navigation:daily:2027-01-01:global", "86400"],
  ]);
});

test("C-NAV-03: receita só autoriza implantação do Valhalla junto com Traccar", async () => {
  const guide = await readFile(new URL("../docs/navegacao-servidor-aberto.md", import.meta.url), "utf8");
  assert.match(guide, /mesma máquina do Traccar/i);
  assert.match(guide, /implantado junto com ele/i);
});
