import assert from "node:assert/strict";
import test from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// B-LEG-M13-01 (01c): filtros da aba do Financeiro levados ao relatório. B-LEG-M07-02 (02c): valor com nota na lista,
// notas do processo no detalhe e fechamento somado no servidor.
import { adaptNfseProcessTotals } from "../src/modules/finance/fiscal-documents/fiscal-documents.adapter";
import { financialReportLink } from "../src/modules/finance/pages/financeiro.report-link";
import { FinanceiroReportButton } from "../src/modules/finance/pages/views/FinanceiroReportButton";
import { NfseLinesDetail } from "../src/modules/patios/processes/components/NfseListPanel";
import { adaptProcessNfse } from "../src/modules/patios/processes/nfse-list";
import { PROCESS_COLUMN_OPTIONS } from "../src/modules/patios/processes/processes.list";

const h = React.createElement;
const base = { tab: "rec", target: null, search: "", today: "2026-12-29" } as const;
const hrefOf = (input: Parameters<typeof financialReportLink>[0]) => {
  const link = financialReportLink(input);
  assert.ok("href" in link, "o atalho devia estar liberado");
  return new URL(link.href, "http://x");
};

test("relatório: aba, período do indicador, busca e centro de custo vão no endereço", () => {
  const overdue = hrefOf({ ...base, target: "venc", search: " guincho ", costCenterId: "cc-1" });
  assert.equal(overdue.pathname, "/relatorios/financeiro");
  assert.match(overdue.search, /1900-01-01/);
  assert.match(overdue.search, /2026-12-28/);
  assert.match(overdue.search, /guincho/);
  assert.match(overdue.search, /cc-1/);
  assert.match(hrefOf({ ...base, tab: "pag", target: "sem7" }).search, /2026-12-30.*2027-01-05/);
  assert.notEqual(hrefOf({ ...base, tab: "pag" }).search, hrefOf(base).search);
});

test("relatório: filtro que ele não tem bloqueia e diz qual é", () => {
  for (const [input, name] of [
    [{ ...base, target: "parcial" }, "pagamento parcial"],
    [{ ...base, withoutCostCenter: true }, "sem centro de custo"],
    [{ ...base, tab: "pag", fleet: true }, "Frota"],
    [{ ...base, target: "titulo:abc" }, "um título só"],
  ] as const) {
    const link = financialReportLink(input);
    assert.ok("blocked" in link && link.blocked.includes(name), name);
    const html = renderToStaticMarkup(h(FinanceiroReportButton, { link, onOpen: () => undefined }));
    assert.match(html, /disabled=""/);
    assert.ok(html.includes(name));
  }
});

const row = {
  worst: "stuck", withNote: 1, confirmed: 0, stuckDays: 4, noNoteReason: null, withNoteAmount: "120.00",
  lines: [
    { chargeId: "c1", description: "Remoção", amount: "120.00", situation: "stuck", number: null, daysInProcessing: 4 },
    { chargeId: "c2", description: "Diária de pátio", amount: "40.00", situation: "none", number: null, daysInProcessing: null },
    { chargeId: "c3", description: "torta", amount: "1", situation: "confirmed" },
    { chargeId: "c4", description: "inventada", amount: "1.00", situation: "outra" },
  ],
};

test("lista: valor com nota e linhas vêm do servidor; linha fora do contrato não entra", () => {
  const nfse = adaptProcessNfse(row)!;
  assert.equal(nfse.withNoteAmount, "120.00");
  assert.deepEqual(nfse.lines.map((line) => line.chargeId), ["c1", "c2"]);
  assert.equal(adaptProcessNfse({ ...row, withNoteAmount: 120 })!.withNoteAmount, null);
  assert.ok(PROCESS_COLUMN_OPTIONS.some((column) => column.key === "fiscalAmount" && column.label === "Valor com nota"));
});

test("detalhe da linha: cada serviço com valor, situação e dias parados", () => {
  const html = renderToStaticMarkup(h(NfseLinesDetail, { lines: adaptProcessNfse(row)!.lines }));
  assert.match(html, /Notas deste processo/);
  assert.match(html, /Remoção[^<]*120,00[^<]*Parada na prefeitura[^<]*há 4 dia/);
  assert.match(html, /Diária de pátio[^<]*40,00[^<]*Não gera nota/);
});

test("fechamento do processo: só afirma o quitado quando o servidor fecha a conta", () => {
  const data = { withNoteCount: 1, withNoteTotal: "120.00", settledTotal: "160.00", reconciled: true, lines: [{ situation: "stuck" }, { situation: "none" }] };
  assert.deepEqual(adaptNfseProcessTotals({ data }), { withNote: 1, withNoteTotal: "120.00", settledTotal: "160.00" });
  assert.equal(adaptNfseProcessTotals({ data: { ...data, reconciled: false } }).settledTotal, null);
  assert.throws(() => adaptNfseProcessTotals({ data: {} }));
});
