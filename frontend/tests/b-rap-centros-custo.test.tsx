import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { canAccessCostCenters } from "../src/layouts/appSidebarNav";
import { CostCenterFormModal } from "../src/modules/registry/cost-centers/components/CostCenterFormModal";
import { isProtectedCostCenterError } from "../src/modules/registry/cost-centers/cost-centers.errors";
import {
  createCostCenter,
  EMPTY_COST_CENTER_PAGINATION,
  listCostCenters,
  updateCostCenter,
} from "../src/modules/registry/cost-centers/cost-centers.service";
import type { CostCenterItem } from "../src/modules/registry/cost-centers/cost-centers.types";
import { CostCentersContent } from "../src/modules/registry/cost-centers/pages/CostCentersPage";
import { ApiError } from "../src/services/api/client";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CENTER: CostCenterItem = {
  id: "cc-1",
  name: "Operação de remoção",
  description: "Custos diretamente ligados à remoção",
  isActive: true,
  createdAt: "2026-12-19T12:00:00.000Z",
};

function renderContent(overrides: Partial<React.ComponentProps<typeof CostCentersContent>> = {}) {
  return renderToStaticMarkup(
    <CostCentersContent
      items={[]}
      pagination={EMPTY_COST_CENTER_PAGINATION}
      source="api"
      loading={false}
      error={null}
      stale={false}
      canRead
      canCreate
      canUpdate
      expandedId={null}
      onExpandedChange={() => undefined}
      onCreate={() => undefined}
      onEdit={() => undefined}
      onToggle={() => undefined}
      onRefresh={() => undefined}
      {...overrides}
    />,
  );
}

test("T-01/T-03 renderiza lista, vazio honesto e detalhe abaixo da linha", () => {
  assert.match(renderContent(), /Nenhum centro de custo cadastrado/);
  const html = renderContent({
    items: [CENTER],
    pagination: { limit: 20, offset: 0, total: 1 },
    expandedId: CENTER.id,
  });
  assert.match(html, /Operação de remoção/);
  assert.match(html, /Custos diretamente ligados à remoção/);
  assert.match(html, /1 registro/);
});

test("T-02 guarda dupla e ações ficam ocultas sem as permissões exigidas", () => {
  assert.match(renderContent({ canRead: false }), /Acesso não permitido/);
  assert.doesNotMatch(renderContent({ canCreate: false }), /Novo centro de custo/);
  assert.doesNotMatch(renderContent({ items: [CENTER], expandedId: CENTER.id, canUpdate: false }), /Editar/);

  const app = readFileSync(path.join(ROOT, "frontend/src/App.tsx"), "utf8");
  assert.match(app, /path="\/cadastros\/centros-de-custo"[\s\S]{0,500}cost_centers:read[\s\S]{0,250}screen:registry\.costCenters/);
  const navigation = readFileSync(path.join(ROOT, "frontend/src/navigation/tenantNavigation.ts"), "utf8");
  assert.match(navigation, /tenant-registry-cost-centers[\s\S]{0,400}cost_centers:read[\s\S]{0,200}screen:registry\.costCenters/);
  assert.equal(canAccessCostCenters([]), false);
  assert.equal(canAccessCostCenters(["cost_centers:read"]), false);
  assert.equal(canAccessCostCenters(["screen:registry.costCenters"]), false);
  assert.equal(canAccessCostCenters(["cost_centers:read", "screen:registry.costCenters"]), true);
});

test("T-03 mock de runtime é vazio e paginação não fabrica linhas", async () => {
  process.env.VITE_USE_MOCKS = "true";
  try {
    const data = await listCostCenters({});
    assert.deepEqual(data, { items: [], pagination: EMPTY_COST_CENTER_PAGINATION, source: "mock" });
  } finally {
    process.env.VITE_USE_MOCKS = "";
  }
  const service = readFileSync(path.join(ROOT, "frontend/src/modules/registry/cost-centers/cost-centers.service.ts"), "utf8");
  const page = readFileSync(path.join(ROOT, "frontend/src/modules/registry/cost-centers/pages/CostCentersPage.tsx"), "utf8");
  assert.match(service, /return \{ items: \[\], pagination: EMPTY_COST_CENTER_PAGINATION, source: "mock" \}/);
  assert.match(page, /onRowClick=\{\(item\) => props\.onExpandedChange/);
});

test("T-04 POST/PATCH enviam somente campos públicos e nunca DELETE", async () => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { pathname: "/cadastros/centros-de-custo" }, localStorage: { getItem: () => null } } });
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ data: CENTER }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await createCostCenter({}, { name: CENTER.name, description: CENTER.description, isActive: true });
    await updateCostCenter({}, CENTER.id, { name: "Operação", description: null, isActive: false });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls.map((call) => call.init.method), ["POST", "PATCH"]);
  for (const call of calls) {
    assert.equal((call.init.headers as Record<string, string>)["X-Screen-Path"], "/cadastros/centros-de-custo");
    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ["description", "isActive", "name"]);
    assert.equal("systemKey" in body, false);
  }
});

test("T-04 modal paisagem mantém campos e rodapé de ações no DOM", () => {
  const html = renderToStaticMarkup(
    <CostCenterFormModal center={null} context={{}} onClose={() => undefined} onSaved={() => undefined} />,
  );
  assert.match(html, /ui-modal--lg/);
  assert.match(html, /Nome \*/);
  assert.match(html, /Descrição/);
  assert.match(html, /Ativo/);
  assert.match(html, /Cancelar[\s\S]*Registrar/);
});

test("T-05 409 protegido usa status/reason e preserva mensagem segura", () => {
  assert.equal(isProtectedCostCenterError(new ApiError(409, "Conflito", "COST_CENTER_PROTECTED", "system_cost_center_immutable")), true);
  assert.equal(isProtectedCostCenterError(new ApiError(409, "Conflito", "COST_CENTER_PROTECTED", "outro")), false);
  assert.match(renderContent({ error: "Não foi possível carregar os centros de custo." }), /Tentar novamente/);
});

test("T-06 rota, navegação e sidebar registram o caminho sem fail-open", () => {
  const sidebar = readFileSync(path.join(ROOT, "frontend/src/layouts/appSidebarNav.ts"), "utf8");
  assert.match(sidebar, /Centros de Custo[\s\S]{0,150}\/cadastros\/centros-de-custo/);
  assert.match(sidebar, /MVP_NAV_PATHS[\s\S]*\/cadastros\/centros-de-custo/);
});
