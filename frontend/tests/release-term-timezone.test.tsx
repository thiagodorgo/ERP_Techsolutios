import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TermoLiberacaoFolha } from "../src/modules/patios/release/components/TermoLiberacaoFolha";
import { adaptReleaseTerm } from "../src/modules/patios/release/release.adapter";
import type { ReleaseTerm } from "../src/modules/patios/release/release.types";
import { adaptJudicialTerm, toJudicialReleaseTerm, type JudicialTermSource } from "../src/modules/patios/processes/judicial-release-term";

process.env.TZ = "UTC";
const fixture = JSON.parse(readFileSync(new URL("./fixtures/impressos/release.json", import.meta.url), "utf8"));
const base = (Object.values(fixture.cases)[0] as { term: ReleaseTerm }).term;

function term(timeZone: string, amount: ReleaseTerm["amount"], kind: ReleaseTerm["kind"] = "STANDARD"): ReleaseTerm {
  return { ...base, kind, yard: { ...base.yard, city: "Cidade fictícia", ...{ timeZone } }, amount, charges: null };
}

test("T-FUSO-1: o adaptador preserva o fuso enviado pelo servidor", () => {
  const adapted = adaptReleaseTerm({ data: term("Pacific/Kiritimati", { receivedTotal: "0.00", paidAt: null, releasedAt: null }) });
  assert.ok(adapted);
  assert.equal((adapted.yard as { timeZone?: string }).timeZone, "Pacific/Kiritimati");
});

test("T-FUSO-2: recebimento e local/data usam o dia anterior no pátio", () => {
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, { term: term("America/Manaus", {
    receivedTotal: "10.00", paidAt: "2027-01-01T02:10:00.000Z", releasedAt: "2027-01-01T02:20:00.000Z",
  }) }));
  assert.match(html, /Data do Recebimento: 31\/12\/2026/);
  assert.match(html, /Cidade fictícia, 31 de Dezembro de 2026/);
});

test("T-FUSO-3: saída e local/data podem pertencer ao dia seguinte no pátio", () => {
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, { term: term("Pacific/Kiritimati", {
    receivedTotal: "0.00", paidAt: null, releasedAt: "2026-12-31T12:20:00.000Z",
  }) }));
  assert.match(html, /Data da Saída: 01\/01\/2027/);
  assert.match(html, /Cidade fictícia, 01 de Janeiro de 2027/);
});

test("T-FUSO-4: reparo imprime também a hora do pátio", () => {
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, { term: term("America/Manaus", {
    receivedTotal: "0.00", paidAt: null, releasedAt: "2027-01-01T02:20:30.000Z",
  }, "FOR_REPAIR") }));
  assert.match(html, /Data da Saída: 31\/12\/2026 às 22:20:30/);
});

test("T-FUSO-5: sem saída, a data de hoje também usa o fuso do pátio", () => {
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, {
    term: term("America/Manaus", { receivedTotal: "0.00", paidAt: null, releasedAt: null }),
    today: new Date("2027-01-01T02:20:00.000Z"),
  }));
  assert.match(html, /Cidade fictícia, 31 de Dezembro de 2026/);
});

test("T-FUSO-6: o termo judicial leva o fuso à folha e à entrada", () => {
  const judicial = toJudicialReleaseTerm({
    snapshot: {
      vehiclePlate: "ABC1D23", vehicleBrand: "Marca", vehicleModel: "Modelo",
      enteredAt: "2027-01-01T02:20:00.000Z", officerName: "Oficial fictício", officerFunctionalId: "TESTE",
      yardName: "Pátio fictício", courtCaseNumber: "TESTE", courtName: "Vara fictícia", orderReference: "TESTE",
      debtOpenAmount: "0.00", exitAt: "2027-01-01T02:20:00.000Z",
    },
    process: null, letterhead: null,
    yard: { timezone: "America/Manaus", addressCity: "Cidade fictícia" } as JudicialTermSource["yard"],
  });
  assert.equal(judicial.vehicle.enteredDate, "31/12/2026");
  assert.equal(judicial.vehicle.enteredTime, "22:20");
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, { term: judicial, judicial: true, judicialBalance: "0.00" }));
  assert.match(html, /Data da Saída: 31\/12\/2026/);
});

test("T-FUSO-7: retrato judicial mantém seu fuso mesmo sem acesso ao cadastro do pátio", () => {
  const snapshot = adaptJudicialTerm({ data: { documentId: "documento", documentType: "JUDICIAL_RELEASE_TERM", payload: {
    vehiclePlate: "ABC1D23", vehicleBrand: "Marca", vehicleModel: "Modelo", enteredAt: "2027-01-01T02:20:00.000Z",
    officerName: "Oficial fictício", officerFunctionalId: "TESTE", yardName: "Pátio fictício",
    courtCaseNumber: "TESTE", courtName: "Vara fictícia", orderReference: "TESTE", debtOpenAmount: "0.00",
    exitAt: "2027-01-01T02:20:00.000Z", timeZone: "America/Manaus",
  } } }, "documento");
  assert.ok(snapshot);
  const judicial = toJudicialReleaseTerm({ snapshot, process: null, letterhead: null, yard: null });
  assert.equal(judicial.vehicle.enteredDate, "31/12/2026");
  assert.equal(judicial.vehicle.enteredTime, "22:20");
  const html = renderToStaticMarkup(createElement(TermoLiberacaoFolha, { term: judicial, judicial: true, judicialBalance: "0.00" }));
  assert.match(html, /Data da Saída: 31\/12\/2026/);
});
