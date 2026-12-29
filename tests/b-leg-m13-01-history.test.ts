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

test("T-19: consumidor prova cópia nominal, pendência, versão divergente e lote incompleto no SQL", async () => {
  let sql = "";
  const tx = {
    async $queryRaw(strings: TemplateStringsArray) {
      sql = strings.join("?");
      return [{ id: "titulo-pendente" }];
    },
  } as unknown as Prisma.TransactionClient;

  const ids = await readUnconfirmedM04TitleIds(tx, "00000000-0000-4000-8000-000000000000");
  assert.deepEqual(ids, ["titulo-pendente"]);

  // Cópia nominal no vivo: o título entra pelo mapa 1:1 E pelo lançamento m04, deduplicado pela UNIÃO
  // (uma ocorrência promovida já representada no vivo entra uma vez pelo vínculo nominal). UNION ALL
  // duplicaria a mesma ocorrência e quebraria o contrato do produtor.
  assert.ok(sql.includes("UNION"), "imported_titles deve unir as duas origens sem duplicar o mesmo id");
  assert.ok(!sql.includes("UNION ALL"), "a união nominal deve deduplicar (nunca UNION ALL)");
  assert.ok(sql.includes("t.launch_id = l.id"), "o lançamento m04 liga ao título pelo vínculo nominal launch_id");

  // Linha pendente: o comprovado (proven) sai; o que não está em proven segue como pendência.
  assert.ok(sql.includes("NOT EXISTS"), "a saída exclui apenas o comprovado (proven) e preserva a pendência");

  // Versão divergente: compatibilidade exige o par (source_table, payload_schema_version) do contrato.
  assert.ok(sql.includes("h.payload_schema_version"), "a evidência é julgada pela versão publicada do payload");

  // Lote incompleto: o efeito só conta com lote concluído (finished_at + checkpoint complete + não dry_run).
  assert.ok(sql.includes("b.finished_at IS NOT NULL"), "lote sem fim não comprova efeito financeiro");
  assert.ok(sql.includes("b.checkpoint->'complete' = 'true'::jsonb"), "checkpoint completo é exigido");
  assert.ok(sql.includes("NOT b.dry_run"), "lote seco não comprova efeito financeiro");
});
