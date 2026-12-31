import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Clock } from "lucide-react";
import { ExitIndicatorRow } from "../src/modules/patios/processes/components/aparencias/exitQueue.shared";

const indicators: React.ComponentProps<typeof ExitIndicatorRow>["indicators"] =
  (["all", "month", "authority", "yard", "newPassage"] as const).map((key) => ({
    key, icon: Clock, tone: "blue" as const, hint: "Leitura de teste",
  }));

for (const disabled of [false, true]) {
  test(`filas: recortes sem dado mantêm nomes de negócio depois dos quatro cartões (indisponível=${disabled})`, () => {
    const html = renderToStaticMarkup(<ExitIndicatorRow queue="other_destinations" indicators={indicators}
      counts={{ all: 12, month: 3, authority: 2, yard: 1 }} focus={null}
      onFocus={() => assert.fail("renderizar não aplica filtro")}
      onClearFocus={() => assert.fail("renderizar não limpa filtro")}
      today={new Date("2026-12-01T12:00:00Z")} disabled={disabled} />);
    assert.match(html, /<span>Nova passagem a confirmar · —<\/span>/);
    assert.doesNotMatch(html, /termPending|newPassage/);
    assert.equal((html.match(/class="pat-kpi(?: |")/g) ?? []).length, 4);
  });
}

test("ordens judiciais: o cartão do termo a imprimir mostra o número do servidor", () => {
  const html = renderToStaticMarkup(<ExitIndicatorRow queue="judicial"
    indicators={[{ key: "termPending", icon: Clock, tone: "amber", hint: "termo ainda não impresso" }]}
    counts={{ termPending: 3 }} focus={null} onFocus={() => {}} onClearFocus={() => {}} today={new Date("2026-12-01T12:00:00Z")} disabled={false} />);
  assert.match(html, /Termo de liberação a imprimir/);
  assert.match(html, />3</);
  assert.doesNotMatch(html, /Sem dado do servidor/);
});
