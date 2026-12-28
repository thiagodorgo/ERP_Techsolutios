import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApiError } from "../src/services/api/client";
import { EntryDetail } from "../src/modules/finance/entries/components/EntryDetail";
import { TitleDetail } from "../src/modules/finance/entries/components/TitleDetail";
import { financeErrorMessage } from "../src/modules/finance/entries/finance-errors";
import type { FinancialEntry } from "../src/modules/finance/entries/financial-entries.types";
import { buildPatchFinancialTitlePayload } from "../src/modules/finance/titles/financial-titles.service";
import type { FinancialTitle } from "../src/modules/finance/titles/financial-titles.types";

// B-J4-FINANCEIRO-DIA — estorno/exclusão/edição no Financeiro (CA-02..CA-06): os botões do detalhe do lançamento e do
// título seguem a permissão efetiva e o estado do registro (conciliado, baixa ativa, terminal); o patch de edição nunca
// leva imutáveis; e os erros do servidor viram a frase amigável. Testes SSR/node:test puros, sem DOM (padrão de
// finance-baixa.smoke.test.tsx). CA-01 (403 no estorno) e CA-07 (revogação durável) vivem em tests/ (backend).

const ENTRY: FinancialEntry = {
  id: "e-1",
  accountId: "acc-1",
  titleId: "t-1",
  direction: "in",
  amount: 120,
  currency: "BRL",
  paymentMethod: "pix",
  category: null,
  financialCategoryId: null,
  occurredAt: "2026-11-05T12:00:00.000Z",
  competencia: "2026-11",
  description: null,
  reversalOf: null,
  reconciled: false,
  divergenceType: null,
  reconciliationRef: null,
  reconciledAt: null,
  reconciledBy: null,
  active: true,
  createdAt: "2026-11-05T12:00:00.000Z",
  updatedAt: "2026-11-05T12:00:00.000Z",
};

const TITLE: FinancialTitle = {
  id: "t-1",
  direction: "receivable",
  partyType: "customer",
  partyName: "Transportes Alfa",
  document: "NF 1001",
  category: "Serviços",
  description: null,
  amount: 1500,
  currency: "BRL",
  issueDate: null,
  dueDate: "2026-10-10",
  paidAmount: 0,
  openBalance: 1500,
  status: "open",
  competencia: "2026-10",
  accountId: null,
  workOrderId: null,
  overdue: false,
  active: true,
  createdAt: "2026-10-01T12:00:00.000Z",
};

function entryHtml(over: Partial<FinancialEntry>): string {
  return renderToStaticMarkup(
    <EntryDetail
      entry={{ ...ENTRY, ...over }}
      accountName="Banco do Brasil"
      canReconcile={over.reconciled ? false : true}
      canUnreconcile={false}
      canReverse={true}
      canDelete={true}
      busy={false}
      message={null}
      onReconcile={() => {}}
      onUnreconcile={() => {}}
      onReverse={() => {}}
      onDelete={() => {}}
    />,
  );
}

function titleHtml(over: Partial<FinancialTitle>, canUpdate = true, canDelete = true): string {
  return renderToStaticMarkup(
    <TitleDetail
      title={{ ...TITLE, ...over }}
      canPay={false}
      canUpdate={canUpdate}
      canDelete={canDelete}
      onPay={() => {}}
      onUpdate={() => {}}
      onDelete={() => {}}
    />,
  );
}

const ENTRIES_SERVICE = readFileSync(new URL("../src/modules/finance/entries/financial-entries.service.ts", import.meta.url), "utf8");
const TITLES_SERVICE = readFileSync(new URL("../src/modules/finance/titles/financial-titles.service.ts", import.meta.url), "utf8");
const PAGE = readFileSync(new URL("../src/modules/finance/pages/FinanceiroPage.tsx", import.meta.url), "utf8");

test("[CA-02] lançamento conciliado mantém Estornar/Excluir desabilitados e mostra a frase", () => {
  // Conciliado: Estornar/Excluir renderizam desabilitados (sem ícone de ação), com a frase da trava.
  const reconciled = entryHtml({ reconciled: true });
  assert.match(reconciled, /<button[^>]*disabled[^>]*>Estornar<\/button>/);
  assert.match(reconciled, /<button[^>]*disabled[^>]*>Excluir<\/button>/);
  assert.match(reconciled, /Este lançamento está conciliado\./);

  // Aberto: Estornar/Excluir renderizam ATIVOS (sem disabled) e a frase desaparece.
  const openEntry = entryHtml({ reconciled: false });
  assert.match(openEntry, /<button[^>]*>.*Estornar<\/button>/);
  assert.match(openEntry, /<button[^>]*>.*Excluir<\/button>/);
  assert.doesNotMatch(openEntry, /<button[^>]*disabled[^>]*>Estornar<\/button>/);
  assert.doesNotMatch(openEntry, /<button[^>]*disabled[^>]*>Excluir<\/button>/);
  assert.doesNotMatch(openEntry, /Este lançamento está conciliado\./);
});

test("[CA-03] excluir lançamento usa DELETE lógico e some do extrato", () => {
  // DELETE lógico no serviço (M-03) e, na página, o extrato é RELIDO após a exclusão (o lançamento some).
  assert.match(ENTRIES_SERVICE, /deleteFinancialEntry[\s\S]*?method: "DELETE"/);
  assert.match(ENTRIES_SERVICE, /reverseFinancialEntry[\s\S]*?\/reverse[\s\S]*?method: "POST"/);
  assert.match(PAGE, /deleteOneEntry[\s\S]*?actions\.deleteEntry\(entry\.id, reason\)[\s\S]*?refreshEntries\(true\), refreshAggregates\(true\)/);
});

test("[CA-04] excluir título com baixa ativa é bloqueado", () => {
  // Baixa ativa (paidAmount > 0, título ainda aberto): Excluir desabilitado com a frase; sem Editar quando canUpdate=false.
  const blocked = titleHtml({ paidAmount: 500, status: "partially_paid" }, false, true);
  assert.match(blocked, /<button[^>]*disabled[^>]*>Excluir<\/button>/);
  assert.match(blocked, /Há uma baixa ativa neste título\. Estorne a baixa antes de excluir o título\./);
  assert.doesNotMatch(blocked, /<button[^>]*>Editar<\/button>/);

  // Sem baixa ativa: Excluir ativo (sem disabled). DELETE no serviço (M-04).
  const free = titleHtml({ paidAmount: 0, status: "open" }, false, true);
  assert.match(free, /<button[^>]*>Excluir<\/button>/);
  assert.doesNotMatch(free, /Há uma baixa ativa neste título\./);
  assert.match(TITLES_SERVICE, /deleteFinancialTitle[\s\S]*?method: "DELETE"/);
});

test("[CA-05] editar título nunca envia imutáveis; título pago/abatido rejeitado pelo servidor", () => {
  // M-05: o payload descarta os 5 imutáveis mesmo quando o chamador os passa, e deixa passar os 7 editáveis.
  assert.deepEqual(
    buildPatchFinancialTitlePayload({
      status: "paid",
      paid_amount: 1,
      competencia: "2026-11",
      direction: "payable",
      party_type: "supplier",
      party_name: "Transportes Beta",
      document: "NF 2001",
      category: "Peças",
      description: "parafusos",
      amount: 850,
      due_date: "2026-11-20",
      account_id: "acc-1",
    }),
    {
      party_name: "Transportes Beta",
      document: "NF 2001",
      category: "Peças",
      description: "parafusos",
      amount: 850,
      due_date: "2026-11-20",
      account_id: "acc-1",
    },
  );
  assert.match(TITLES_SERVICE, /TITLE_PATCH_IMMUTABLE_FIELDS = new Set\(\["status", "paid_amount", "competencia", "direction", "party_type"\]\)/);

  // Título pago/abatido é REJEITADO pelo servidor — a tela traduz a razão para a frase amigável.
  assert.match(financeErrorMessage(new ApiError(422, "x", "FINANCIAL_TITLE_UNPROCESSABLE", "title_already_paid")), /Este título já está quitado\./);
  assert.match(financeErrorMessage(new ApiError(422, "x", "FINANCIAL_TITLE_UNPROCESSABLE", "title_cancelled")), /Este título foi cancelado e não recebe baixa\./);
  assert.match(
    financeErrorMessage(new ApiError(422, "x", "FINANCIAL_TITLE_UNPROCESSABLE", "title_has_pending_cheque")),
    /Há um cheque vinculado aguardando compensação\./,
  );
});

test("[CA-06] botões seguem a permissão efetiva; super_admin/platform_admin sem Estornar", () => {
  // EntryDetail só renderiza Estornar quando canReverse=true (permissão efetiva — nunca o nome do papel).
  const withReverse = renderToStaticMarkup(
    <EntryDetail
      entry={ENTRY}
      accountName="Banco do Brasil"
      canReconcile
      canUnreconcile={false}
      canReverse
      canDelete={false}
      busy={false}
      message={null}
      onReconcile={() => {}}
      onUnreconcile={() => {}}
      onReverse={() => {}}
      onDelete={() => {}}
    />,
  );
  const withoutReverse = renderToStaticMarkup(
    <EntryDetail
      entry={ENTRY}
      accountName="Banco do Brasil"
      canReconcile
      canUnreconcile={false}
      canReverse={false}
      canDelete={false}
      busy={false}
      message={null}
      onReconcile={() => {}}
      onUnreconcile={() => {}}
      onReverse={() => {}}
      onDelete={() => {}}
    />,
  );
  assert.match(withReverse, /<button[^>]*>.*Estornar<\/button>/);
  assert.doesNotMatch(withoutReverse, /Estornar<\/button>/);

  // M-06: na página o gate do estorno é a permissão efetiva; super_admin/platform_admin saem do catálogo (comentário),
  // e o atributo `reverse:` não é calculado pelo NOME do papel.
  assert.match(PAGE, /reverse: can\("financial_entries:reverse"\)/);
  assert.match(PAGE, /super_admin\/platform_admin ficam sem ela/);
  assert.doesNotMatch(PAGE, /reverse:\s*[^\n]*(?:super_admin|platform_admin|tenant_admin|legacy_finance)/);
});