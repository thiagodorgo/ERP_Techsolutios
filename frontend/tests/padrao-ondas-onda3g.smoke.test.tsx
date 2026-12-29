import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToString } from "react-dom/server";

import { PlatformApisPage } from "../src/modules/platform/pages/PlatformApisPage";
import { PlatformAuditPage } from "../src/modules/platform/pages/PlatformAuditPage";
import { PlatformPlansModulesPage } from "../src/modules/platform/pages/PlatformPlansModulesPage";
import { PlatformSettingsPage } from "../src/modules/platform/pages/PlatformSettingsPage";

// B-PADRAO-ONDAS-WEB 3G — telas só de aviso: a isenção de "carregando, erro, sem acesso e desatualizado" da catraca
// vale porque não há fonte de dado. Se uma delas ganhar dado, este teste cai e a isenção tem de sair.
const PARADAS = [
  ["PlatformPlansModulesPage", PlatformPlansModulesPage, "/platform/plans-modules"],
  ["PlatformAuditPage", PlatformAuditPage, "/platform/audit"],
  ["PlatformApisPage", PlatformApisPage, "/platform/apis"],
  ["PlatformSettingsPage", PlatformSettingsPage, "/platform/settings"],
] as const;

test("a catraca isenta exatamente as quatro paradas", async () => {
  const census = await import("../../scripts/padrao-telas-census.mjs");
  assert.deepEqual([...census.PARADAS_HONESTAS].sort(), PARADAS.map(([, , rota]) => rota).sort());
});

for (const [nome, Page] of PARADAS) {
  test(`${nome}: cabeçalho da biblioteca, painel de aviso e nenhuma fonte de dado`, () => {
    const html = renderToString(<Page />);
    assert.match(html, /data-state="empty"/);
    assert.doesNotMatch(html, /<button|<input|<table|pat-kpi/);
    const fonte = fs.readFileSync(fileURLToPath(new URL(`../src/modules/platform/pages/${nome}.tsx`, import.meta.url)), "utf8");
    const imports = [...fonte.matchAll(/^import[^;]*from\s+"([^"]+)"/gm)].map((m) => m[1]);
    assert.deepEqual(imports, ["../../../components/patterns"], "só a biblioteca: sem serviço, sem hook de dado");
    assert.doesNotMatch(fonte, /useEffect|useState|apiRequest|fetch\(/);
  });
}
