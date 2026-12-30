import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import type { RollbackCurrent } from "../src/modules/platform/legacy-cutover/legacy-cutover.types";
import { LegacyRollbackDialog } from "../src/modules/platform/legacy-cutover/components/LegacyRollbackDialog";

// B-LEG-M14-11 (T5) — o modal paisagem da volta: cabeçalho, rodapé e ações sempre
// visíveis (fora do miolo que rola), 2 colunas e o marcador `ui-modal--landscape`.

const current: RollbackCurrent = {
  state: { phase: "AFTER_OPEN", status: "REENTRY_PENDING", captured: 2, confirmed: 1 },
  events: [
    { kind: "PLATFORM_APPROVED", when: null, decision: null, destinationConfirmed: false },
    { kind: "GROUP_APPROVED", when: null, decision: null, destinationConfirmed: false },
    { kind: "REENTRY_PENDING", when: null, decision: "KEEP_ERP_CONFIRMED", destinationConfirmed: true },
    { kind: "REENTRY_PENDING", when: null, decision: "REENTER_OLD", destinationConfirmed: false },
  ],
  pending: null,
  operationsUnavailableForOperator: false,
};

function render(): string {
  return renderToString(<LegacyRollbackDialog open current={current} onClose={() => undefined} />);
}

/** O texto como a pessoa lê: o React separa número e rótulo com `<!-- -->`, que não aparece na tela. */
function visibleText(html: string): string {
  return html.replaceAll("<!-- -->", "").replace(/<[^>]+>/g, "\n");
}

test("T5: o modal é paisagem, com cabeçalho/rodapé fixos e ações à vista", () => {
  const html = render();
  assert.match(html, /ui-modal--landscape/);
  assert.match(html, /role="dialog"/);
  assert.ok(html.includes("Detalhes da volta"));
  // Ação de fechar no cabeçalho e no rodapé, sempre visíveis (não ficam dentro do miolo que rola).
  assert.equal((html.match(/aria-label="Fechar"/g) ?? []).length, 1);
  assert.ok(html.includes("Fechar"));
  // Rodapé fixo com a contagem e a ação.
  assert.match(html, /ui-modal__footer/);
  assert.match(visibleText(html), /2 capturados · 1 confirmados/);
});

test("T5: o modal separa carimbos, fatos com destino e conciliação", () => {
  const html = render();
  assert.ok(html.includes("Carimbos"));
  assert.ok(html.includes("Fatos capturados e destinos"));
  assert.ok(html.includes("Bloqueios"));
  assert.ok(html.includes("Conciliação"));
  // Fatos com decisão aparecem com o rótulo do destino, não o termo técnico.
  assert.ok(html.includes("Manter no ERP (efeito confirmado)"));
  assert.ok(html.includes("Reentrar no sistema antigo"));
  assert.doesNotMatch(html, />\s*KEEP_ERP_CONFIRMED\s*</);
  assert.doesNotMatch(html, />\s*REENTER_OLD\s*</);
  assert.match(html, /data-reconciled="pending"/);
});

test("T5: o modal fechado não renderiza nada", () => {
  const html = renderToString(<LegacyRollbackDialog open={false} current={current} onClose={() => undefined} />);
  assert.equal(html, "");
});