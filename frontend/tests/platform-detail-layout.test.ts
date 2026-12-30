import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("A ficha de organização usa estilos compartilhados por classe", () => {
  const source = readFileSync(new URL("../src/modules/platform/pages/PlatformTenantDetailPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /style=\{/);
});

test("A cobrança usa cabeçalho e estados da biblioteca", () => {
  for (const file of ["cloud-billing/pages/PlatformCloudBillingPage", "billing-operations/pages/PlatformBillingOpsPage"]) {
    const source = readFileSync(new URL("../src/modules/platform/" + file + ".tsx", import.meta.url), "utf8");
    assert.match(source, /<PageHeader/);
    assert.match(source, /<StaleDataBanner/);
  }
});
