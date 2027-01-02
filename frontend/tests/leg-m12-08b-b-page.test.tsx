import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import {
  adaptClassificationList,
  adaptUsageReport,
  findSimilarNames,
  formatCents,
} from "../src/modules/registry/financial-classifications/financial-classifications.adapter";
import { FinancialClassificationModal } from "../src/modules/registry/financial-classifications/components/FinancialClassificationModal";
import { FinancialClassificationsContent } from "../src/modules/registry/financial-classifications/pages/FinancialClassificationsPage";
import {
  buildClassificationListPath,
  buildUsagePath,
} from "../src/modules/registry/financial-classifications/financial-classifications.service";
import type {
  ClassificationItem,
  ClassificationUsage,
} from "../src/modules/registry/financial-classifications/financial-classifications.types";

const center: ClassificationItem = {
  id: "cc-1",
  type: "costCenter",
  name: "Frota de guinchos",
  description: "Peças e serviços",
  isActive: true,
  isGlobal: false,
  createdAt: "2026-12-01T00:00:00.000Z",
};

const usage: ClassificationUsage = {
  id: center.id,
  name: center.name,
  isActive: true,
  isGlobal: false,
  openTitleCount: 14,
  openAmountCents: "900719925474099301",
  lastUsedAt: "2026-12-19T10:00:00.000Z",
  usedLast90Days: true,
  monthlySeries: [
    { month: "2026-10", openAmountCents: "100" },
    { month: "2026-11", openAmountCents: "200" },
    { month: "2026-12", openAmountCents: "300" },
  ],
  averageOpenAmountCents: "200",
};

test("T-B1 classificações financeiras ocultam entrada, rota, abas e ações pelo mesmo predicado do servidor", async () => {
  const { canAccessFinancialClassifications } = await import("../src/layouts/appSidebarNav");
  const { filterNavigationItems } = await import("../src/navigation/types");
  const { tenantNavigation } = await import("../src/navigation/tenantNavigation");
  const { getMenuForCurrentUser } = await import("../../src/modules/navigation/navigation.service");
  const visiblePaths = (permissions: string[]) =>
    filterNavigationItems({ roles: ["Gestor Operacional"], permissions, mode: "operation", scope: "tenant", tenantStatus: "active" }, tenantNavigation)
      .flatMap((item) => [item.path, ...(item.children?.map((child) => child.path) ?? [])]);

  assert.equal(visiblePaths([]).includes("/cadastros/classificacoes-financeiras"), false);
  assert.equal(canAccessFinancialClassifications(["cost_centers:read"]), false);
  assert.equal(canAccessFinancialClassifications(["financial_categories:read"]), false);
  assert.equal(canAccessFinancialClassifications(["screen:registry.financialClassifications"]), false);
  assert.equal(canAccessFinancialClassifications(["cost_centers:read", "screen:registry.financialClassifications"]), true);
  assert.equal(canAccessFinancialClassifications(["financial_categories:read", "screen:registry.financialClassifications"]), true);

  const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(appSource, /path="\/cadastros\/classificacoes-financeiras"\s+element=\{<FinancialSharedReadRoute screen="classifications"><FinancialClassificationsPage \/><\/FinancialSharedReadRoute>\}/);
  assert.match(appSource, /screen === "classifications" && canAccessFinancialClassifications\(permissions\)\) return children/);

  const serverMenuPaths = (enabledModules: string[]) =>
    getMenuForCurrentUser({
      userId: "user-t-b1",
      tenantId: "tenant-t-b1",
      roles: ["tenant_admin"],
      permissions: ["cost_centers:read", "screen:registry.financialClassifications"],
      enabledModules,
    }).map((item) => item.path);
  assert.equal(serverMenuPaths(["master_data"]).includes("/cadastros/classificacoes-financeiras"), false);
  assert.equal(serverMenuPaths(["master_data", "finance"]).includes("/cadastros/classificacoes-financeiras"), true);

  const centerOnly = renderContent(["cost_centers:read"]);
  assert.match(centerOnly, /Centros de custo/);
  assert.doesNotMatch(centerOnly, /Origens das contas|Históricos bancários/);
  assert.doesNotMatch(centerOnly, /Novo centro de custo/);
});

test("T-B2 três abas usam busca, situação e paginação do servidor com cartões e estados completos", () => {
  assert.equal(
    buildClassificationListPath("origin", { search: "guincho", status: "inactive", limit: 20, offset: 40 }),
    "/financial-categories?kind=ORIGEM&search=guincho&is_active=false&limit=20&offset=40",
  );
  const list = adaptClassificationList({ items: [{ id: "o-1", kind: "ORIGEM", name: "Guincho", isActive: false, isGlobal: true, createdAt: center.createdAt }], pagination: { limit: 20, offset: 40, total: 41 } }, "origin");
  assert.equal(list.pagination.total, 41);
  const html = renderContent(["cost_centers:read", "cost_centers:create", "cost_centers:update"]);
  for (const text of ["Ativos", "Inativos", "Em uso em contas abertas", "Sem uso há 90 dias", "14", "Tentar novamente"]) assert.match(html, new RegExp(text));
  assert.match(html, /aria-expanded="false"/);
});

test("T-B3 criar editar inativar reativar e conflito respeitam create update global e protegido", () => {
  assert.deepEqual(findSimilarNames("  FROTA  ", [center, { ...center, id: "cc-2", name: "Tecnologia" }]), ["Frota de guinchos"]);
  const createHtml = renderToString(<FinancialClassificationModal type="costCenter" item={null} items={[center]} context={{}} onClose={() => undefined} onSaved={() => undefined} />);
  assert.match(createHtml, /Novo centro de custo/);
  assert.match(createHtml, /Nome \*/);
  assert.doesNotMatch(createHtml, /Ativo/);
  const globalHtml = renderContent(["financial_categories:read", "financial_categories:update"], { ...center, type: "origin", isGlobal: true });
  assert.doesNotMatch(globalHtml, />Editar</);
  assert.doesNotMatch(globalHtml, /Inativar|Reativar/);
});

test("T-B4 agregados preservam centavos string série média uso e links filtrados", async () => {
  const { toClassificationUsageReportDto } = await import("../../src/modules/registry/financial-classifications/financial-classifications.dto");
  const serverDto = toClassificationUsageReportDto({
    months: ["2026-10", "2026-11", "2026-12"],
    items: [{
      id: "cc-big",
      name: "Centro exato",
      isActive: true,
      isGlobal: false,
      openTitleCount: 14,
      openAmountCents: "900719925474099301",
      lastUsedAt: new Date("2026-12-19T10:00:00.000Z"),
      usedLast90Days: true,
      monthlySeries: [{ month: "2026-12", openAmountCents: "900719925474099301" }],
      averageOpenAmountCents: "900719925474099301",
    }],
  });
  assert.equal(serverDto.items[0].openAmountCents, "900719925474099301");
  assert.equal(serverDto.items[0].usedLast90Days, true);
  const adapted = adaptUsageReport({ data: { months: ["2026-10", "2026-11", "2026-12"], items: [usage] } });
  assert.equal(adapted.items[0].openAmountCents, "900719925474099301");
  assert.equal(formatCents(adapted.items[0].openAmountCents), "R$ 9.007.199.254.740.993,01");
  assert.equal(buildUsagePath("origin"), "/financial-categories/origin-usage");
  const html = renderContent(["cost_centers:read"], center, usage, center.id);
  assert.match(html, /R\$[^<]*9\.007\.199\.254\.740\.993,01/);
  assert.match(html, /14/);
  assert.match(html, /Média de 3 meses/);
});

test("T-B5 tela aprovada usa shell de produção e preserva ações nas três aparências", async () => {
  const html = renderContent(["cost_centers:read", "cost_centers:create", "cost_centers:update"]);
  assert.match(html, /Classificações do financeiro/);
  const css = await readFile(new URL("../src/styles/ondas-web.css", import.meta.url), "utf8");
  assert.match(html, /<button[^>]*role="tab"[^>]*class="[^"]*pat-financial-classifications-style-76e36f0c"|<button[^>]*class="[^"]*pat-financial-classifications-style-76e36f0c"[^>]*role="tab"/);
  assert.match(css, /\.pat-financial-classifications-style-76e36f0c \{ min-height: 44px; \}/);
  assert.match(html, /Nova centro de custo|Novo centro de custo/);
  assert.doesNotMatch(html, /sidebar|background:#|color:#/i);
});

function renderContent(permissions: string[], item: ClassificationItem = center, itemUsage: ClassificationUsage = usage, expandedId: string | null = null): string {
  return renderToString(
    <MemoryRouter><FinancialClassificationsContent
      type="costCenter"
      permissions={permissions}
      items={[item]}
      usageItems={[itemUsage]}
      pagination={{ limit: 20, offset: 0, total: 1 }}
      loading={false}
      refreshing={false}
      error="falha medida"
      stale={false}
      search=""
      status="all"
      filter="all"
      expandedId={expandedId}
      onTypeChange={() => undefined}
      onSearchChange={() => undefined}
      onStatusChange={() => undefined}
      onFilterChange={() => undefined}
      onOffsetChange={() => undefined}
      onToggleRow={() => undefined}
      onRetry={() => undefined}
      onCreate={() => undefined}
      onEdit={() => undefined}
      onToggleActive={() => undefined}
    /></MemoryRouter>,
  );
}

test("classificações: na primeira carga a contagem diz que está carregando, e o gráfico vazio fala a língua do negócio", () => {
  const noop = () => undefined;
  const view = (loading: boolean) => renderToString(
    <MemoryRouter><FinancialClassificationsContent type="costCenter" permissions={["cost_centers:read"]} items={[]} usageItems={[]}
      pagination={{ limit: 20, offset: 0, total: 0 }} loading={loading} refreshing={false} error={null} stale={false} search="" status="all" filter="all" expandedId={null}
      onTypeChange={noop} onSearchChange={noop} onStatusChange={noop} onFilterChange={noop} onOffsetChange={noop} onToggleRow={noop}
      onRetry={noop} onCreate={noop} onEdit={noop} onToggleActive={noop} /></MemoryRouter>,
  );
  assert.match(view(true), /Carregando…/);
  assert.doesNotMatch(view(true), /0 registro/);
  assert.match(view(false), /0 registros/);
  assert.doesNotMatch(view(false), /servidor/);
});
