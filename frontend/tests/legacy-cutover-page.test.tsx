import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import type { LegacyCutoverData, RollbackCurrent } from "../src/modules/platform/legacy-cutover/legacy-cutover.types";
import { LegacyCutoverScreen } from "../src/modules/platform/legacy-cutover/pages/LegacyCutoverPage";

// B-LEG-M14-11 (T5) — os estados obrigatórios do console da volta (uma aparência): carregando,
// vazio, erro, acesso não permitido, desatualizado e cada fase, sem inventar progresso.

const current: RollbackCurrent = {
  state: { phase: "AFTER_OPEN", status: "WRITES_FROZEN", captured: 2, confirmed: 0 },
  events: [
    { kind: "REQUESTED", when: "2027-01-01T00:00:00.000Z", decision: null, destinationConfirmed: false },
    { kind: "PLATFORM_APPROVED", when: null, decision: null, destinationConfirmed: false },
    { kind: "REENTRY_PENDING", when: null, decision: "KEEP_ERP_CONFIRMED", destinationConfirmed: false },
    { kind: "REENTRY_PENDING", when: null, decision: "REENTER_OLD", destinationConfirmed: false },
  ],
  pending: { code: "legacy_rollback_finance_pending", message: "Há pagamento ou documento fiscal pós-abertura." },
  operationsUnavailableForOperator: false,
};

function render(data: LegacyCutoverData, loading = false, dialog: React.ReactNode = null): string {
  return renderToString(
    <LegacyCutoverScreen
      loading={loading}
      data={data}
      onRetry={() => undefined}
      onRefresh={() => undefined}
      onOpenDetails={() => undefined}
      dialog={dialog}
    />,
  );
}

test("T5: estados mandatórios — carregando, vazio, erro e acesso não permitido", () => {
  const loading = render({ source: "api", current: null, forbidden: false, stale: false, failure: null }, true);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /ui-skeleton/);

  const empty = render({ source: "api", current: null, forbidden: false, stale: false, failure: null });
  assert.ok(empty.includes("Nenhuma volta em andamento"));
  assert.match(empty, /role="status"/);

  const error = render({ source: "fallback", current: null, forbidden: false, stale: false, failure: "unavailable" });
  assert.ok(error.includes("Não foi possível carregar o estado da volta"));
  assert.ok(error.includes("Tentar de novo"));
  assert.match(error, /role="alert"/);

  const forbidden = render({ source: "fallback", current: null, forbidden: true, stale: false, failure: null });
  assert.ok(forbidden.includes("Acesso não permitido"));
});

test("T5: estado corrente mostra fase, estado, contagem e o bloqueio do servidor", () => {
  const html = render({ source: "api", current, forbidden: false, stale: false, failure: null });
  assert.ok(html.includes("Depois da abertura"));
  assert.match(html, /data-status="WRITES_FROZEN"/);
  assert.ok(html.includes("Escritas congeladas"));
  assert.match(html, /data-captured="2\/0"/);
  assert.match(html, /data-pending="legacy_rollback_finance_pending"/);
  assert.ok(html.includes("Há pagamento ou documento fiscal pós-abertura."));
  assert.ok(html.includes("Ver detalhes da volta"));
  // A atualização parte de um botão próprio (background): é ele que marca o dado
  // desatualizado quando a atualização falha, sem apagar o último estado confirmado.
  assert.match(html, /data-refresh="true"/);
  assert.ok(html.includes("Atualizar"));
});

test("T5: dados desatualizados preservam o estado confirmado e avisam", () => {
  const html = render({ source: "api", current, forbidden: false, stale: true, failure: null });
  assert.ok(html.includes("Dados desatualizados"));
  assert.ok(html.includes("Escritas congeladas"));
});

test("T5: efeitos confirmados são classificados sem reemissão (pacote de reentrada)", () => {
  const withConfirmed = { ...current, state: { ...current.state, captured: 3, confirmed: 3 } };
  const html = render({ source: "api", current: withConfirmed, forbidden: false, stale: false, failure: null });
  assert.match(html, /data-captured="3\/3"/);
  assert.match(html, /Efeitos confirmados sem reemissão/);
});