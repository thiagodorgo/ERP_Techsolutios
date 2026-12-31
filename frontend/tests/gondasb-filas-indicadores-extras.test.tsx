import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Clock } from "lucide-react";
import { ExitIndicatorRow } from "../src/modules/patios/processes/components/aparencias/exitQueue.shared";

const indicators: React.ComponentProps<typeof ExitIndicatorRow>["indicators"] =
  (["all", "month", "authority", "yard", "termPending", "newPassage"] as const).map((key) => ({
    key, icon: Clock, tone: "blue" as const, hint: "Leitura de teste",
  }));

for (const disabled of [false, true]) {
  test(`filas: recortes sem dado mantêm nomes de negócio depois dos quatro cartões (indisponível=${disabled})`, () => {
    const html = renderToStaticMarkup(<ExitIndicatorRow queue="other_destinations" indicators={indicators}
      counts={{ all: 12, month: 3, authority: 2, yard: 1 }} focus={null}
      onFocus={() => assert.fail("renderizar não aplica filtro")}
      onClearFocus={() => assert.fail("renderizar não limpa filtro")}
      today={new Date("2026-12-01T12:00:00Z")} disabled={disabled} />);
    assert.match(html, /<span>Termo de liberação a imprimir · —<\/span>/);
    assert.match(html, /<span>Nova passagem a confirmar · —<\/span>/);
    assert.doesNotMatch(html, /termPending|newPassage/);
    assert.equal((html.match(/class="pat-kpi(?: |")/g) ?? []).length, 4);
  });
}
