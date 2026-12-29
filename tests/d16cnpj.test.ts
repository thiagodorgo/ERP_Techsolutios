import test from "node:test";
import assert from "node:assert/strict";
import { lookupReceita, usage, project } from "../src/modules/branches/branch-receita.js";

test("T-R4 invalid DV and T-R7 missing configuration", async () => {
  assert.equal((await lookupReceita({tenantId:"test",userId:"test"}, "00000000000000")).status, 422);
  assert.equal((await lookupReceita({tenantId:"test",userId:"test"}, "11222333000181", {})).status, 503);
});
test("T-R9 projection and T-R10 threshold", () => {
  assert.equal(JSON.stringify(project({ legalName:"ABC", extra:"private" })).includes("private"), false);
  assert.equal(usage(8,10).nearLimit, true);
  assert.equal(usage(7,10).nearLimit, false);
});
