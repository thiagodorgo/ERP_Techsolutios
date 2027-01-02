import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { parseDashboardSummary } from "../src/modules/dashboard/dashboard.adapter";
import { DashboardViewB } from "../src/modules/dashboard/views/DashboardViewB";
import { buildDashModel } from "./helpers/dashboard-aparencias.fixture";

const event = (eventType: string, message?: string) =>
  parseDashboardSummary({ recentEvents: [{ id: "e", eventType, message, createdAt: "2027-01-02T12:00:00Z" }] }).recentEvents[0]!;

test("painel: as mensagens gravadas pelo aplicativo e pelo servidor aparecem em português", () => {
  const cases = {
    "Mobile accepted dispatch.": "Técnico aceitou o despacho.",
    "Mobile technician en route.": "Técnico a caminho.",
    "Mobile arrived on site.": "Técnico chegou ao local.",
    "Mobile started work order.": "Técnico iniciou o serviço.",
    "Mobile paused work order.": "Técnico pausou o serviço.",
    "Mobile requested approval.": "Técnico pediu aprovação.",
    "Mobile completed work order.": "Técnico concluiu o serviço.",
    "Mobile cancelled work order.": "Técnico cancelou o serviço.",
    "Mobile updated work order status.": "Técnico atualizou a situação do serviço.",
    "Mobile definiu viatura/equipe.": "Técnico definiu a viatura ou a equipe.",
    "Ordem de servico criada.": "Ordem de serviço criada.",
    "Ordem de servico concluida.": "Ordem de serviço concluída.",
    "Ordem de servico atribuida.": "Ordem de serviço atribuída.",
    "Quilometragem da ordem de servico atualizada.": "Quilometragem da ordem de serviço atualizada.",
  };
  for (const [stored, shown] of Object.entries(cases)) assert.equal(event("work_order_status_changed", stored).message, shown);
  assert.equal(event("work_order_status_changed", "Cliente pediu para esperar.").message, "Cliente pediu para esperar.", "texto escrito por pessoa não muda");
});

test("painel: todo tipo de evento da OS tem nome em português", () => {
  for (const type of ["work_order_checklist_added", "work_order_checklist_removed", "work_order_checklists_cleared", "work_order_checklist_run_deferred",
    "work_order_checklist_missing_at_dispatch", "work_order_approval_requested", "work_order_closed", "work_order_mileage_updated",
    "work_order_unable_to_start", "work_order_updated", "work_order_yard_arrival", "work_order_yard_changed"]) {
    assert.doesNotMatch(event(type).eventLabel, /^(Checklist|Checklists|Approval|Closed|Mileage|Unable|Updated|Yard)\b/, type);
  }
  assert.equal(event("work_order_checklist_added").eventLabel, "Vistoria incluída");
});

const render = (permissions?: readonly string[], overrides: object = {}) => {
  const { model } = buildDashModel(overrides, permissions);
  return renderToString(<DashboardViewB {...model} />);
};
const BLOCKS = ["Volume de ordens de serviço", "Campo agora", "Despachos ativos", "Status de campo"];

test("painel: o perfil de pátio não vê os quatro quadros que não pode abrir", () => {
  const html = render(["dashboard:read"]);
  for (const title of BLOCKS) assert.doesNotMatch(html, new RegExp(title), title);
  assert.doesNotMatch(html, /Acesso não permitido/);
  assert.match(html, /Carteira ativa por etapa/);
  for (const title of BLOCKS) assert.match(render(), new RegExp(title), title);
});

test("painel: recusa do servidor some com o quadro; falha continua à vista", () => {
  const refused = render(undefined, { dispatches: { status: "forbidden", items: [] } });
  assert.doesNotMatch(refused, /Despachos ativos/);
  assert.match(refused, /Status de campo/);
  const failed = render(undefined, { dispatches: { status: "error", items: [] } });
  assert.match(failed, /Despachos ativos/);
  assert.match(failed, /Não foi possível carregar os despachos/);
});

test("painel: falha das localizações ou do volume mantém o quadro e avisa", () => {
  const field = render(undefined, { locations: { status: "error", items: [] } });
  assert.match(field, /Campo agora/);
  assert.match(field, /Status de campo/);
  assert.match(field, /Não foi possível carregar as localizações/);
  const volume = render(undefined, { series: { status: "error", items: [], source: "fallback" } });
  assert.match(volume, /Volume de ordens de serviço/);
  assert.match(volume, /Não foi possível carregar o gráfico/);
});

test("painel: sem acesso à localização, a carteira é o último quadro e ocupa a faixa toda", () => {
  const html = render(["dashboard:read", "work_orders:read", "field_dispatch:read"]);
  assert.match(html, /Volume de ordens de serviço/);
  assert.doesNotMatch(html, /Campo agora/);
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const wide = css.slice(css.indexOf("@media (max-width: 1340px) {\n  .apardash-b-ana"));
  assert.match(wide.slice(0, wide.indexOf("\n}")), /\.apardash-b-vol \+ \.pat-card:last-child \{ grid-column: 1 \/ -1; \}/);
});
