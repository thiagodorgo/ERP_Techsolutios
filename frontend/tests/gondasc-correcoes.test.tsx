import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { DashboardViewB } from "../src/modules/dashboard/views/DashboardViewB";
import { buildDashModel, GESTOR } from "./helpers/dashboard-aparencias.fixture";
import { GroupPanelOrganizationDetail } from "../src/modules/group-panel/components/GroupPanelOrganizationDetail";
import type { GroupPanelOrganization } from "../src/modules/group-panel/group-panel.types";
(globalThis as { React?: typeof React }).React = React;

test("B1: gráfico de concluídas fica fora do botão e do posicionamento dos cartões", () => {
  const html = renderToString(<DashboardViewB {...buildDashModel({}, GESTOR).model} />).replace(/<!-- -->/g, "");
  assert.match(html, /class="ondas-dashboard-concluidas"><button[^>]*>Concluídas: [^<]+<\/button><span class="apardash-spark">/);
});

test("C5: detalhe mostra totais em aberto além dos vencidos, preservando a indisponibilidade", () => {
  const organization = { id: "yard", name: "Pátio", finance: { status: "ok", summary: { receivable: { openAmount: 1234, overdueAmount: 12, overdueCount: 1 }, payable: { openAmount: 5678, overdueAmount: 34, overdueCount: 1 }, settledThisMonth: { competencia: "2026-06", inflow: 0, outflow: 0 }, cheques: { pendingReceivedAmount: 0, pendingReceivedCount: 0 }, cash: { totalBalance: 0, accountCount: 0 } }, receivedVariationPct: null, paidVariationPct: null }, operations: { status: "sem_permissao", summary: null }, staff: { status: "sem_permissao", summary: null } } as unknown as GroupPanelOrganization;
  const render = (value = organization) => renderToString(<GroupPanelOrganizationDetail organization={value} coverage={{ complete: true, included: 1, failed: [], reason: null, withoutAccess: [] }} busy={false} message={null} onShortcut={() => undefined} />);
  const html = render();
  assert.match(html, /A receber/); assert.match(html, /1\.234,00/);
  assert.match(html, /A pagar/); assert.match(html, /5\.678,00/);
  assert.match(html, /Vencidos a receber/); assert.match(html, /Vencidos a pagar/);
  assert.doesNotMatch(render({ ...organization, finance: { ...organization.finance, status: "sem_permissao", summary: null } }), /1\.234,00|5\.678,00/);
});
