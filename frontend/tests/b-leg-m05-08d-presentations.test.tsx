import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";

(globalThis as { React?: typeof React }).React = React;

const BASE = { total: 0, items: [] };

test("M05-08d T-F01: a série mensal vem do servidor; ponto ilegível derruba a série inteira", async () => {
  const { adaptPresentationsResponse } = await import("../src/modules/patios/presentations/presentations.adapter");
  const good = adaptPresentationsResponse({ ...BASE, summary: { overdueWithoutNotice: 1, monthly: [{ month: "2026-11", onTime: 3, late: 1 }] } });
  assert.deepEqual(good.monthly, [{ month: "2026-11", onTime: 3, late: 1 }]);
  for (const monthly of [undefined, "x", [{ month: "2026-13", onTime: 1, late: 0 }], [{ month: "2026-11", onTime: 1, late: 0 }, { month: "2026-12", onTime: null, late: 0 }]]) {
    assert.equal(adaptPresentationsResponse({ ...BASE, summary: { monthly } }).monthly, undefined);
  }
});

test("M05-08d T-F01: gráfico com fonte; sem série diz Sem dados e nunca desenha zero inventado", async () => {
  const { ApresentacoesView } = await import("../src/modules/patios/presentations/components/ApresentacoesView");
  const model = (list: object) => ({
    list: { items: [], total: 0, ...list }, counts: { vencidas: 0, "no-prazo": 0, "sem-notificacao": 0, apresentados: 0, anuladas: 0 }, status: "ready" as const, stale: false, lastUpdatedAt: null,
    target: null, page: 1, pageSize: 25, openKey: null, onTarget: () => undefined, onPage: () => undefined, onPageSize: () => undefined, onToggle: () => undefined, onRetry: () => undefined, renderDetail: () => null,
  });
  const html = renderToString(<ApresentacoesView model={model({ monthly: [{ month: "2026-11", onTime: 3, late: 1 }] })} />);
  assert.match(html, /Fonte: apresentações baixadas/);
  assert.match(html, /nov\/26 no prazo/);
  assert.match(html, /nov\/26 atrasadas/);
  const empty = renderToString(<ApresentacoesView model={model({})} />);
  assert.match(empty, /Sem dados/);
  assert.doesNotMatch(empty, /no prazo<\/span>/);
});

test("M05-08d T-F08: o histórico e a folha impressa dizem a proveniência do registro importado", async () => {
  const { adaptPresentationHistory } = await import("../src/modules/patios/presentations/presentations.adapter");
  const events = adaptPresentationHistory({ data: { versions: [], acts: [
    { kind: "PRESENTED", occurredAt: null, reason: null, proofId: null, originLabel: "importado do sistema antigo" },
    { kind: "NOTIFIED", occurredAt: "2026-01-02T10:00:00.000Z", reason: null, proofId: "p1" },
  ] } });
  assert.equal(events?.find((event) => event.kind === "PRESENTED")?.originLabel, "importado do sistema antigo");
  assert.equal("originLabel" in (events?.find((event) => event.kind === "NOTIFIED") ?? {}), false);
  const { RepairTermSheet } = await import("../src/modules/patios/presentations/components/RepairTermPrint");
  const item = { id: "a", processId: "b", releaseId: null, dueAt: "2026-12-20T15:00:00.000Z", version: 1, presentedAt: null, voidedAt: null, voidReason: null, state: "OPEN" as const, overdue: false, vehicle: { plate: "TST1A23", brand: null, model: null, color: null }, notification: null };
  const printed = renderToString(<RepairTermSheet item={item} term={null} letterhead={{ status: "unavailable" } as never} originLabel="importado do sistema antigo" />);
  assert.match(printed, /Origem do registro:<\/strong> <!-- -->importado do sistema antigo/);
  assert.doesNotMatch(renderToString(<RepairTermSheet item={item} term={null} letterhead={{ status: "unavailable" } as never} />), /Origem do registro/);
});
