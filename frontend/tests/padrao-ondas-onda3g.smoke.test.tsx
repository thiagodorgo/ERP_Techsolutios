import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToString } from "react-dom/server";

import { renderWithoutAccess } from "./helpers/render-with-access";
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
] as const;

test("a catraca isenta exatamente as três paradas", async () => {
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

// Configurações ganhou dado (o mapa do app por grupo econômico): saiu da isenção e passa pela catraca inteira.
// O aviso das opções globais continua, e quem não administra a plataforma não recebe o cartão nem o pedido dele.
test("PlatformSettingsPage: fora da isenção; sem acesso, só o aviso", async () => {
  const census = await import("../../scripts/padrao-telas-census.mjs");
  assert.equal(census.PARADAS_HONESTAS.includes("/platform/settings"), false);
  const html = renderWithoutAccess(<PlatformSettingsPage />);
  assert.match(html, /data-state="empty"/);
  assert.doesNotMatch(html, /<button|<input|<table|pat-kpi|Mapa do app/);
});
