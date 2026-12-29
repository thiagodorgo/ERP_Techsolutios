import assert from "node:assert/strict";
import test from "node:test";

import { M04_FINANCIAL_REPORT_CONTRACT as contract, m04ReportDecimalToCents } from "../src/modules/legacy-import/m04-financial-report.contract.js";
import { FINANCIAL_VIEW_PROFILES } from "../src/modules/reports/report.types.js";

test("C-1301-H1: a versão M04 fixa família, data e unidade de cada vista", () => {
  assert.equal(contract.version, "m04-financial-report@1");
  assert.deepEqual(contract.evidenceVersions, { contas: "m04_fin_contas@1", conta_corrente: "m04_fin_conta_corrente@1" });
  assert.deepEqual(Object.entries(contract.views).map(([key, view]) => [key, view.direction, view.paid, view.date, view.cents]), [
    ["payable_open", "payable", false, "dueDate", "amountCents"],
    ["payable_paid", "payable", true, "paymentDate", "paidCents"],
    ["receivable_open", "receivable", false, "dueDate", "amountCents"],
    ["receivable_paid", "receivable", true, "paymentDate", "paidCents"],
  ]);
  for (const key of Object.keys(contract.views) as (keyof typeof contract.views)[]) {
    const view = contract.views[key];
    assert.equal(view.date, FINANCIAL_VIEW_PROFILES[key].dateField);
    assert.equal(view.cents, FINANCIAL_VIEW_PROFILES[key].totalField === "amount" ? "amountCents" : "paidCents");
  }
  assert.equal(m04ReportDecimalToCents("90071992547409.93"), 9007199254740993n);
  assert.equal(m04ReportDecimalToCents("5.1"), 510n);
  assert.throws(() => m04ReportDecimalToCents("0.001"), /legacy_m04_invalid_report_amount/);
});
import { readUnconfirmedM04TitleIds } from "../src/modules/reports/report.history.repository.js";
import type { Prisma } from "@prisma/client";

test("T-20: lote operacional concluído sem G não comprova efeito financeiro", async () => {
  const tx = {
    async $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join("?");
      assert.match(sql, /WHERE effect\.finished\s+(?:--[^\n]*\n\s*)?AND FALSE\b/, "o SQL deve exigir G além do fechamento operacional");
      return [{ id: "titulo-importado-pendente" }];
    },
  } as unknown as Prisma.TransactionClient;
  assert.deepEqual(await readUnconfirmedM04TitleIds(tx, "00000000-0000-4000-8000-000000000000"), ["titulo-importado-pendente"]);
});
