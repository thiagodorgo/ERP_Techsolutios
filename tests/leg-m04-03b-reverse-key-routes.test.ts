import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { FINANCIAL_ENTRY_PERMISSIONS } from "../src/modules/financial-entries/financial-entry.routes.js";

test("T5: catálogo conserva reverse exatamente onde existe update e o portão real usa reverse", async () => {
  assert.equal((FINANCIAL_ENTRY_PERMISSIONS as Record<string, string>).reverse, "financial_entries:reverse");
  assert.equal(PERMISSION_CATALOG.includes("financial_entries:reverse" as never), true);
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const revoked = role === "super_admin" || role === "platform_admin";
    assert.equal(
      permissions.includes("financial_entries:reverse" as never),
      permissions.includes("financial_entries:update") && !revoked,
      `reverse conserva update${revoked ? " (revogado por B-J4)" : ""} em ${role}`,
    );
  }
  assert.equal(LEGACY_ACCESS_ROLE_PERMISSIONS.legacy_finance.includes("financial_entries:reverse" as never), true);

  const event = JSON.parse(await readFile(new URL("./fixtures/census-contracts/rbac/changes/b-leg-m04-03b-financial-entries-reverse.json", import.meta.url), "utf8"));
  assert.equal(event.operations.length, 5);
  assert.deepEqual([...new Set(event.operations.map((item: { kind: string }) => item.kind))], ["grant"]);
  assert.equal(event.operations.every((item: { permission: string; after: string }) => item.permission === "financial_entries:reverse" && item.after === "financial_entries:update"), true);

  const routes = await readFile(new URL("../src/modules/financial-entries/financial-entry.routes.ts", import.meta.url), "utf8");
  assert.match(routes, /"\/financial-entries\/:financialEntryId\/reverse"[\s\S]*?requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.reverse\)/);
  assert.match(routes, /"\/financial-titles\/:financialTitleId\/pay"[\s\S]*?requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.create\)/);
  for (const [role, permissions] of Object.entries({ ...ROLE_PERMISSIONS, ...LEGACY_ACCESS_ROLE_PERMISSIONS })) {
    const revoked = role === "super_admin" || role === "platform_admin";
    assert.equal(
      permissions.includes("financial_entries:reverse" as never),
      permissions.includes("financial_entries:update" as never) && !revoked,
      `reverse conserva update${revoked ? " (revogado por B-J4)" : ""} em ${role}`,
    );
  }
});
