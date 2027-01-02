// Ensaio de 02/01 (D22): o comprovante escreve Renavam, pontua CPF e CNPJ e não deixa o nome do órgão cobrir o rótulo "DRV:".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { TermoLiberacaoFolha } from "../src/modules/patios/release/components/TermoLiberacaoFolha";
import type { ReleaseTerm } from "../src/modules/patios/release/release.types";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/impressos/release.json", import.meta.url), "utf8")) as { cases: Record<string, { term: ReleaseTerm }> };
const BASE = Object.values(fixture.cases)[0]!.term;
const sheet = (vehicle: Partial<ReleaseTerm["vehicle"]>, recipient: Partial<ReleaseTerm["recipient"]> = {}) =>
  renderToString(<TermoLiberacaoFolha term={{ ...BASE, vehicle: { ...BASE.vehicle, ...vehicle }, recipient: { ...BASE.recipient, ...recipient } }} />);
const field = (html: string, key: string) => new RegExp(`<text([^>]*data-termo="${key}"[^>]*)>([^<]*)</text>`).exec(html)!;

test("D22: Renavam com a grafia certa", () => {
  const html = sheet({});
  assert.equal(field(html, "label:renavam")[2], "Renavam:");
  assert.doesNotMatch(html, /Renavan/);
});

test("D22: CPF e CNPJ pontuados; oculto, estrangeiro e incompleto saem como vieram", () => {
  const html = sheet({ ownerDocument: "12345678000195" }, { document: "90000050512", documentKind: "CPF_CNPJ" });
  assert.equal(field(html, "value:ownerDocument")[2], "12.345.678/0001-95");
  assert.equal(field(html, "value:recipientDocument")[2], "900.000.505-12");
  assert.equal(field(sheet({ ownerDocument: "***.505-12" }), "value:ownerDocument")[2], "***.505-12");
  assert.equal(field(sheet({ ownerDocument: "12345" }), "value:ownerDocument")[2], "12345");
  assert.equal(field(sheet({}, { document: "90000050512", documentKind: "FOREIGN" }), "value:recipientDocument")[2], "90000050512");
});

test("D22: nome comprido do órgão cabe antes do DRV; nome curto fica no tamanho do molde", () => {
  const long = field(sheet({ origin: "Departamento Fictício de Trânsito e Transportes" }), "value:origin")[1]!;
  const limit = Number(/textLength="([\d.]+)"/.exec(long)?.[1]);
  assert.ok(70 + limit < 190, "termina antes do rótulo DRV:, que começa em 190");
  assert.doesNotMatch(field(sheet({ origin: "Órgão" }), "value:origin")[1]!, /textLength/);
});
