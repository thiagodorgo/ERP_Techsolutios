import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { GroupPanelOrganizationDetail } from "../src/modules/group-panel/components/GroupPanelOrganizationDetail";
import type { GroupPanelOrganization, GroupPanelScope, GroupPanelSummary } from "../src/modules/group-panel/group-panel.types";
(globalThis as { React?: typeof React }).React = React;
const ORGANIZATION: GroupPanelOrganization = {
  id: "group-yard-demo", name: "Pátio de demonstração",
  finance: { status: "sem_permissao", summary: null, receivedVariationPct: null, paidVariationPct: null },
  operations: { status: "sem_permissao", summary: null },
  staff: { status: "ok", summary: { activeUsers: 3, byProfile: [{ profile: "admin", count: 1 }, { profile: "dispatcher", count: 2 }], inServiceNow: 1 } },
};
const SCOPE: GroupPanelScope = { inGroup: true, overLimit: false, omittedCount: 0, organizations: [{ id: ORGANIZATION.id, name: ORGANIZATION.name, finance: false, operations: false, staff: true }] };
const SUMMARY: GroupPanelSummary = { generatedAt: "2026-06-01T12:00:00Z", coverage: { complete: true, included: 1, failed: [], reason: null, withoutAccess: [] }, consolidated: null, organizations: [ORGANIZATION] };
test("grupo: perfis ficam no detalhe e os atalhos conservam o alcance informado", () => {
  const html = renderToString(<GroupPanelOrganizationDetail organization={ORGANIZATION} coverage={SUMMARY.coverage} busy={false} message={null} onShortcut={() => undefined} />);
  assert.match(html, /<details><summary class="pat-link">Ver por perfil<\/summary>/);
  assert.match(html, /Quem tem dois perfis conta em cada perfil/);
  assert.match(html, /Ver os usuários/);
  assert.doesNotMatch(html, /Abrir o Financeiro deste pátio|Ver os chamados/);
});
import { WorkOrdersKpiGrid } from "../src/modules/work-orders/pages/views/work-orders.shared";
test("OS: até quatro indicadores e o recorte de conclusão continua disponível", () => {
  const html = renderToString(<WorkOrdersKpiGrid kpis={{ abertas: 4, andamento: 2, atrasadas: 1, concluidas: 3, semTecnico: 1, atrasadasEmCampo: 1, slaVencido: 1, sla1h: 1 }} skeleton={false} degraded={false} extra onFilter={() => undefined} />);
  assert.equal((html.match(/class="pat-kpi pat-kpi--clickable"/g) ?? []).length, 4);
  assert.match(html, /SLA vencido/);
  assert.match(html, /aria-label="Concluídas: 3 — filtrar a lista"/);
});
