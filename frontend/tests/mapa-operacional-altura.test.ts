import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// P-MAPA-FAIXA-VAZIA — a tela do mapa anula o respiro do cartão com margem negativa; a altura tem de somar os dois
// lados anulados, senão sobra uma faixa vazia sob a legenda (medido em 1366x768: 48 px).
test("a altura do mapa cobre o respiro que a margem negativa anula", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/\.opmap-page\s*\{[^}]*\}/g)].map((match) => match[0]);
  const negative = rules.filter((rule) => /margin:\s*calc\(var\(--space-(\d+)\) \* -1\)/.test(rule));
  assert.equal(negative.length, 2);
  for (const rule of negative) {
    const space = /margin:\s*calc\(var\((--space-\d+)\) \* -1\)/.exec(rule)![1];
    assert.ok(rule.includes(`height: calc(100% + var(${space}) * 2);`), rule);
  }
});
