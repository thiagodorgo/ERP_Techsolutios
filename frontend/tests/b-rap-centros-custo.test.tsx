import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { canAccessFinancialClassifications } from "../src/layouts/appSidebarNav";
import { tenantNavigation } from "../src/navigation/tenantNavigation";

// D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO (decisoes-dono.md:2199, 20/12): fica só a tela
// "Cadastros > Classificações do financeiro" (#1001); "Cadastros > Centros de custo" (#987) vira redirecionamento.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OLD_PATH = "/cadastros/centros-de-custo";
const NEW_PATH = "/cadastros/classificacoes-financeiras";
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

test("T-01 o caminho antigo de Centros de custo redireciona para Classificações do financeiro", () => {
  const app = read("frontend/src/App.tsx");
  assert.match(app, /path="\/cadastros\/centros-de-custo" element=\{<Navigate to="\/cadastros\/classificacoes-financeiras" replace \/>\}/);
  assert.doesNotMatch(app, /CostCentersPage/);
  assert.equal(existsSync(path.join(ROOT, "frontend/src/modules/registry/cost-centers")), false);
});

test("T-02 Centros de custo sai do menu lateral e da navegação; a tela única fica", () => {
  const sidebar = read("frontend/src/layouts/appSidebarNav.ts");
  assert.doesNotMatch(sidebar, /\/cadastros\/centros-de-custo/);
  assert.match(sidebar, /Classificações do financeiro[\s\S]{0,120}\/cadastros\/classificacoes-financeiras/);
  const paths = tenantNavigation.map((item) => item.path);
  assert.equal(paths.includes(OLD_PATH), false);
  assert.equal(paths.filter((item) => item === NEW_PATH).length, 1);
  assert.equal(new Set(tenantNavigation.map((item) => item.id)).size, tenantNavigation.length, "ids de menu únicos");
});

test("T-03 quem lê centros de custo entra pela chave da tela única, nunca pela chave antiga", () => {
  assert.equal(canAccessFinancialClassifications(["cost_centers:read", "screen:registry.financialClassifications"]), true);
  assert.equal(canAccessFinancialClassifications(["cost_centers:read", "screen:registry.costCenters"]), false);
  assert.equal(canAccessFinancialClassifications(["cost_centers:read"]), false);
});
