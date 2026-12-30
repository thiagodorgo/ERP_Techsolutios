import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("A ficha de organização usa estilos compartilhados por classe", () => {
  const source = readFileSync(new URL("../src/modules/platform/pages/PlatformTenantDetailPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /style=\{/);
});
