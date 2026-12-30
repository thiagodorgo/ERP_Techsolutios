import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adaptSettlementReceipt } from "../src/modules/patios/release/release.adapter";
import { ReciboFolha } from "../src/modules/patios/release/components/ReciboQuitacao";

const base = {
  version: 2, id: "r1", processId: "p1", currency: "BRL", paidAmount: "6.00", paidAt: "2026-12-12T12:00:00.000Z",
  issuedAt: "2026-12-12T12:00:00.000Z", paymentMethod: "pix", partyName: "PROPRIETÁRIO FICTÍCIO", reversal: null,
  entry: { date: null, time: null, timezone: "America/Sao_Paulo" }, vehicle: { plate: "TST0A00", model: "MODELO", color: "PRATA" },
  billingPeriod: { start: "2026-12-10", end: "2026-12-15" },
  lines: [
    { chargeId: "1", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-10", quantity: "1", unitAmount: "1.00", amount: "1.00" },
    { chargeId: "2", kind: "DAILY", kindLabel: "Diária", refDate: "2026-12-11", quantity: "1", unitAmount: "1.00", amount: "1.00" },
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

test("CA-8: diárias consecutivas de mesmo nome e valor viram uma linha e preservam as demais", () => {
  const result = rows({ ...base, dailyGroupingVersion: 1 });
  assert.equal(result.length, 4);
  assert.deepEqual(result[0], ["Diária", "Diária", "2", "R$ 1,00", "R$ 2,00", "10/12/2026 a 11/12/2026"]);
  assert.equal(result[1][4], "R$ 2,00", "valor diferente abre linha");
  assert.equal(result[2][5], "14/12/2026", "dia pulado abre linha");
  assert.equal(result[3][1], "Adicional");
});

test("CA-9: retrato antigo sem marcador mantém cada diária individual", () => {
  const result = rows(base);
  assert.equal(result.length, 5);
  assert.equal(result[0][4], "R$ 1,00");
  assert.equal(result[0][5], "10/12/2026");
  assert.equal(result[1][5], "11/12/2026");
});

test("CA-8: ordem dos IDs não impede juntar dias seguidos", () => {
  const result = rows({ ...base, dailyGroupingVersion: 1, lines: [base.lines[1], base.lines[4], base.lines[0], base.lines[2], base.lines[3]] });
  assert.equal(result.length, 4);
  assert.deepEqual(result[0].slice(2), ["2", "R$ 1,00", "R$ 2,00", "10/12/2026 a 11/12/2026"]);
  assert.equal(result[1][1], "Adicional");
});

const daily = (chargeId: string, day: number, unitAmount: string, amount = unitAmount, description: string | null = null) =>
  ({ chargeId, kind: "DAILY", kindLabel: "Diária", description, refDate: `2026-12-${day}`, quantity: "1.00", unitAmount, amount });
const grouped = (lines: readonly unknown[], paidAmount: string) => rows({ ...base, dailyGroupingVersion: 1, paidAmount, lines });
const cents = (money: string) => Number(money.replace(/\D/g, ""));

test("mesmo valor e nomes diferentes ficam em duas linhas", () => {
  const result = grouped([daily("1", 10, "50.00", "50.00", "Diária de moto"), daily("2", 11, "50.00", "50.00", "Diária de carro")], "100.00");
  assert.deepEqual(result.map((row) => [row[0], row[2], row[5]]), [["Diária de moto", "1", "10/12/2026"], ["Diária de carro", "1", "11/12/2026"]]);
});

test("diária com desconto fica em linha própria e nunca entra no grupo", () => {
  const result = grouped([daily("1", 10, "50.00"), daily("2", 11, "50.00"), daily("3", 12, "50.00", "40.00"), daily("4", 13, "50.00"), daily("5", 14, "50.00")], "240.00");
  assert.deepEqual(result.map((row) => [row[2], row[4], row[5]]), [
    ["2", "R$ 100,00", "10/12/2026 a 11/12/2026"],
    ["1", "R$ 40,00", "12/12/2026"],
    ["2", "R$ 100,00", "13/12/2026 a 14/12/2026"],
  ]);
});

test("dois dias com o mesmo desconto também não se juntam", () => {
  const result = grouped([daily("1", 10, "50.00", "40.00"), daily("2", 11, "50.00", "40.00")], "80.00");
  assert.equal(result.length, 2);
});

test("o total impresso é a soma das linhas e o valor pago, ao centavo", () => {
  const cases: readonly [string, readonly ReturnType<typeof daily>[], number, string][] = [
    ["diárias cheias", [daily("1", 10, "33.33"), daily("2", 11, "33.33"), daily("3", 12, "33.33")], 1, "99.99"],
    ["falha de um dia no meio", [daily("1", 10, "33.33"), daily("2", 11, "33.33"), daily("4", 13, "33.33")], 2, "99.99"],
    ["valores diferentes", [daily("1", 10, "33.33"), daily("2", 11, "33.33"), daily("3", 12, "0.10"), daily("4", 13, "0.20")], 3, "66.96"],
    ["com desconto no meio", [daily("1", 10, "33.33"), daily("2", 11, "33.33", "0.01"), daily("3", 12, "33.33")], 3, "66.67"],
  ];
  for (const [label, lines, count, paid] of cases) {
    for (const marker of [1, undefined]) {
      const receipt = adaptSettlementReceipt({ data: { ...base, dailyGroupingVersion: marker, paidAmount: paid, lines } });
      const html = renderToStaticMarkup(createElement(ReciboFolha, { receipt, logoUrl: null }));
      const result = rows({ ...base, dailyGroupingVersion: marker, paidAmount: paid, lines });
      assert.equal(result.length, marker ? count : lines.length, label);
      assert.equal(result.reduce((sum, row) => sum + cents(row[4]), 0), cents(paid), label);
      const printed = html.replace(/\u00a0|&#xA0;/g, " ").match(/Valor Recebido (R\$ [\d.,]+)/)?.[1] ?? "";
      assert.equal(cents(printed), cents(paid), label);
    }
  }
});

test("T-N9-impressão: o ajuste negativo mantém o sinal e fecha o total impresso", () => {
  const snapshot = {
    ...base, dailyGroupingVersion: 1, paidAmount: "89.99",
    lines: [
      { ...base.lines[4], amount: "0.00" },
      { chargeId: "5", kind: "ADJUSTMENT", kindLabel: "Ajuste", description: "Ajuste a favor do cliente", amount: "-10.01" },
      { ...base.lines[4], chargeId: "6", amount: "100.00" },
    ],
  };
  const receipt = adaptSettlementReceipt({ data: snapshot });
  assert.equal(new Set(receipt.lines.map((line) => line.key)).size, 3);
  const result = rows(snapshot);
  assert.deepEqual(result.map((row) => [row[0], row[4]]), [
    ["Adicional", "R$ 0,00"], ["Ajuste a favor do cliente", "-R$ 10,01"], ["Adicional", "R$ 100,00"],
  ]);
  assert.equal(result.reduce((sum, row) => sum + (row[4].startsWith("-") ? -1 : 1) * cents(row[4]), 0), 8999);
  assert.throws(() => adaptSettlementReceipt({ data: { ...snapshot, paidAmount: "-89.99" } }));
  assert.throws(() => adaptSettlementReceipt({ data: { ...snapshot, lines: [{ ...snapshot.lines[0], amount: "-1.00" }] } }));
});

test("o recibo distingue o proprietário do pagador", () => {
  const receipt = adaptSettlementReceipt({
    data: { ...base, ownerName: "PESSOA PROPRIETÁRIA", partyName: "PESSOA PAGADORA" },
  });
  const html = renderToStaticMarkup(createElement(ReciboFolha, { receipt, logoUrl: null }));
  assert.match(html, /Proprietário:<\/[^>]+><[^>]+>PESSOA PROPRIETÁRIA/);
  assert.match(html, /Recebemos de PESSOA PAGADORA/);
});
