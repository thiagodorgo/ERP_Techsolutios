import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { APPEARANCE_SCREENS } from "../src/modules/appearance/appearance.registry";
import { RemovalCallsPanel } from "../src/modules/dispatch/dispatch-console.appearance";
import type { ConsoleBlockState } from "../src/modules/dispatch/dispatch-console.logic";
import type { AuthorityRemovalCall } from "../src/modules/dispatch/dispatch-console.service";

const call: AuthorityRemovalCall = { id: "call-a", status: "OPEN", identifier: "CH-A", requestedAt: "2026-12-19T20:00:00Z", origin: "Autoridade", yardName: "Pátio A", vehiclePlate: "ABC1D23" };

function render(appearance: "A" | "B" | "C", block: ConsoleBlockState<readonly AuthorityRemovalCall[]>) {
  return renderToString(
    <RemovalCallsPanel appearance={appearance} canRead canReceive block={block} expandedCallId={null} receivingCallId={null} message={null} onExpand={() => undefined} onReceive={() => undefined} onRetry={() => undefined} />,
  );
}

test("B-J5 CA-06: A B C compartilham modelo e estados", () => {
  const screen = APPEARANCE_SCREENS.find((candidate) => candidate.key === "despachos");
  assert.deepEqual(screen?.options.map((option) => option.label), ["Padrão com BI", "Analítica", "Quadro por etapa"]);

  const ready: ConsoleBlockState<readonly AuthorityRemovalCall[]> = { status: "ready", data: [call], error: null, stale: false, lastUpdatedAt: "2026-12-19T20:00:00Z" };
  for (const appearance of ["A", "B", "C"] as const) {
    const html = render(appearance, ready);
    assert.match(html, new RegExp(`data-aparencia="${appearance}"`));
    assert.match(html, /CH-A/);
    assert.match(html, /Pátio A/);
  }

  const states: Array<ConsoleBlockState<readonly AuthorityRemovalCall[]>> = [
    { status: "loading", data: null, error: null, stale: false, lastUpdatedAt: null },
    { status: "empty", data: [], error: null, stale: false, lastUpdatedAt: "2026-12-19T20:00:00Z" },
    { status: "error", data: null, error: "falhou", stale: false, lastUpdatedAt: null },
    { status: "forbidden", data: null, error: "sem acesso", stale: false, lastUpdatedAt: null },
    { status: "ready", data: [call], error: "falhou", stale: true, lastUpdatedAt: "2026-12-19T20:00:00Z" },
  ];
  const expected = ["loading", "empty", "error", "forbidden", "stale"];
  for (const appearance of ["A", "B", "C"] as const) {
    states.forEach((state, index) => {
      const html = render(appearance, state);
      // fix981-claude-1025 (conf981 ponto 12): cada estado tem o SEU marcador no contêiner do bloco (o 1º data-state;
      // o StatePanel interno pode repetir o próprio), não basta "algum estado".
      const found = html.match(/data-state="([a-z]+)"/)?.[1];
      assert.equal(found, expected[index], `${appearance}: ${state.status}${state.stale ? "+stale" : ""} → ${expected[index]}`);
      for (const other of expected.filter((value) => value !== expected[index])) {
        assert.doesNotMatch(html, new RegExp(`data-state="${other}"`), `${appearance}: ${state.status} não emite ${other}`);
      }
    });
    const stale = render(appearance, states[4]!);
    assert.match(stale, /CH-A/, "desatualizado mantém o último dado bom");
    assert.match(render(appearance, states[2]!), /Tentar novamente/, "erro oferece nova tentativa");
  }
  const pageSource = readFileSync(new URL("../src/modules/dispatch/pages/DispatchConsolePage.tsx", import.meta.url), "utf8");
  assert.equal((pageSource.match(/useScreenAppearance\("despachos"\)/g) ?? []).length, 1);
});
