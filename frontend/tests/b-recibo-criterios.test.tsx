import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adaptSettlementReceipt } from "../src/modules/patios/release/release.adapter";
import { ReciboFolha } from "../src/modules/patios/release/components/ReciboQuitacao";

const base = {
  version: 2, id: "r1", processId: "p1", currency: "BRL", paidAmount: "5.97", paidAt: "2026-12-12T12:00:00.000Z",
  issuedAt: "2026-12-12T12:00:00.000Z", paymentMethod: "pix", partyName: "PROPRIETÁRIO FICTÍCIO", reversal: null,
  entry: { date: null, time: null, timezone: "America/Sao_Paulo" }, vehicle: { plate: "TST0A00", model: "MODELO", color: "PRATA" },
  billingPeriod: { start: "2026-12-10", end: "2026-12-15" },
  lines: [
    { chargeId: "1", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-10", quantity: "1", unitAmount: "1.00", amount: "0.99" },
    { chargeId: "2", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-11", quantity: "1", unitAmount: "1.00", amount: "0.98" },
    { chargeId: "3", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-12", quantity: "1", unitAmount: "2.00", amount: "2.00" },
    { chargeId: "4", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-14", quantity: "1", unitAmount: "1.00", amount: "1.00" },
    { chargeId: "5", kind: "ADDITIONAL", kindLabel: "Adicional", refDate: "2026-12-15", quantity: "1", unitAmount: "1.00", amount: "1.00" },
  ],
};

function rows(snapshot: unknown): string[][] {
  const receipt = adaptSettlementReceipt({ data: snapshot });
  const html = renderToStaticMarkup(createElement(ReciboFolha, { receipt, logoUrl: null }));
  const body = html.match(/<tbody>(.*?)<\/tbody>/)?.[1] ?? "";
  return [...body.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => cell[1].replace(/\u00a0|&#xA0;/g, " ")),
  );
}

test("CA-8: diárias consecutivas de mesmo valor somam os centavos reais e preservam as demais linhas", () => {
  const result = rows({ ...base, dailyGroupingVersion: 1 });
  assert.equal(result.length, 4);
  assert.deepEqual(result[0], ["Diária", "Diária", "2", "R$ 1,00", "R$ 1,97", "10/12/2026 a 11/12/2026"]);
  assert.equal(result[1][4], "R$ 2,00", "valor diferente abre linha");
  assert.equal(result[2][5], "14/12/2026", "dia pulado abre linha");
  assert.equal(result[3][1], "Adicional");
});

test("CA-9: retrato antigo sem marcador mantém cada diária individual", () => {
  const result = rows(base);
  assert.equal(result.length, 5);
  assert.equal(result[0][4], "R$ 0,99");
  assert.equal(result[1][4], "R$ 0,98");
});

test("CA-8: ordem dos IDs não impede juntar dias seguidos", () => {
  const result = rows({ ...base, dailyGroupingVersion: 1, lines: [base.lines[1], base.lines[4], base.lines[0], base.lines[2], base.lines[3]] });
  assert.equal(result.length, 4);
  assert.deepEqual(result[0].slice(2), ["2", "R$ 1,00", "R$ 1,97", "10/12/2026 a 11/12/2026"]);
  assert.equal(result[1][1], "Adicional");
});
