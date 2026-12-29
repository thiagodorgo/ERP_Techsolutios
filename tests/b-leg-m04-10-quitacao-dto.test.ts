import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M04-10 (alias B-J5-QUITACAO-RECEBIMENTO) — T-QR-02: a LISTA do financeiro passa a dizer de onde veio o título.
// A quitação do pátio grava o recebimento com `sourceType: "impound_process"` e `sourceId` = id do ATO de quitação
// (`charge.service.ts`, passo 5); o DTO de detalhe já emitia os dois campos, a lista os perdia. Errata E2 da crítica
// (critrepl-claude-2155): a lista ganha EXATAMENTE `sourceType` e `sourceId` — nenhum outro campo (allowlist §2.8:
// nada de tenant_id, deleted_at, autor nem segredo). O DTO é função pura: sem banco, sem env.

import { toFinancialTitleDto, toFinancialTitleListDto } from "../src/modules/financial-titles/financial-title.dto.js";
import type { FinancialTitle } from "../src/modules/financial-titles/financial-title.types.js";

const SETTLEMENT_ID = "6f1c2a4e-8b7d-4e21-9c3a-1d2e3f4a5b6c";
const TITLE_ID = "0b9d8c7a-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

function title(over: Partial<FinancialTitle> = {}): FinancialTitle {
  return {
    id: TITLE_ID,
    tenantId: "org-que-nao-pode-vazar",
    direction: "receivable",
    partyType: "other",
    partyName: "Responsável pelo veículo",
    amount: 150,
    currency: "BRL",
    issueDate: new Date("2026-12-19T12:00:00.000Z"),
    dueDate: new Date("2026-12-19T12:00:00.000Z"),
    paidAmount: 150,
    abatementAmount: 0,
    status: "paid",
    competencia: "2026-12",
    sourceType: "impound_process",
    sourceId: SETTLEMENT_ID,
    description: "Débitos de custódia — quitação manual",
    createdBy: "user-que-nao-sai-na-lista",
    updatedBy: "user-que-nao-sai-na-lista",
    createdAt: new Date("2026-12-19T12:00:00.000Z"),
    updatedAt: new Date("2026-12-19T12:00:00.000Z"),
    ...over,
  } as FinancialTitle;
}

// O conjunto de chaves da linha da lista ANTES do bloco (medido em origin/main f0d9fe1c0, `financial-title.dto.ts:68-94`).
const LIST_KEYS_BEFORE = [
  "id",
  "direction",
  "partyType",
  "partyName",
  "document",
  "category",
  "costCenterId",
  "financialCategoryId",
  "amount",
  "currency",
  "dueDate",
  "paidAmount",
  "abatementAmount",
  "openBalanceCents", // B-LEG-M04-07 (07e): saldo da linha pronto do servidor; a tela não subtrai
  "status",
  "competencia",
  "accountId",
  "yardId", // B-J4: a tela precisa saber de que pátio é o título para montar a baixa agrupada
  "workOrderId",
  "parentTitleId",
  "originCategoryId",
  "documentTypeId",
  "installment",
  "overdue",
  "active",
  "createdAt",
];

test("DTO de lista expõe a origem da quitação", () => {
  const dto = toFinancialTitleListDto({ items: [title()], total: 1, limit: 100, offset: 0 } as never);
  const item = dto.items[0] as Record<string, unknown>;
  assert.equal(item.sourceType, "impound_process", "a lista diz que o título veio da quitação do pátio");
  assert.equal(item.sourceId, SETTLEMENT_ID, "o sourceId é o id do ATO de quitação, literal");

  // Título sem origem (legado, lançamento manual): os dois campos existem e valem null — forma estável.
  const plain = toFinancialTitleListDto({ items: [title({ sourceType: undefined, sourceId: undefined })], total: 1, limit: 100, offset: 0 } as never)
    .items[0] as Record<string, unknown>;
  assert.equal(plain.sourceType, null);
  assert.equal(plain.sourceId, null);

  // E2 / §2.8 — só os DOIS campos novos; nada de tenant, autor, exclusão nem descrição na lista.
  assert.deepEqual(Object.keys(item).sort(), [...LIST_KEYS_BEFORE, "sourceType", "sourceId"].sort());
  for (const forbidden of ["tenantId", "tenant_id", "deletedAt", "createdBy", "updatedBy", "description"]) {
    assert.equal(forbidden in item, false, `a lista não expõe ${forbidden}`);
  }
});

test("a lista traz o saldo em aberto da linha, em centavos exatos", () => {
  const balance = (over: Partial<FinancialTitle>) => toFinancialTitleListDto({ items: [title(over)], total: 1, limit: 100, offset: 0 } as never).items[0]?.openBalanceCents;
  assert.equal(balance({ amount: 500, paidAmount: 100, abatementAmount: 50 }), 35000);
  assert.equal(balance({ amount: 0.3, paidAmount: 0.1, abatementAmount: 0 }), 20);
  assert.equal(balance({ amount: 150, paidAmount: 150, abatementAmount: 0 }), 0);
  // Pago mais abatimento acima do nominal: a linha sai crua, igual à soma do recorte (`balanceCents`); o piso zero é da tela.
  assert.equal(balance({ amount: 500, paidAmount: 500, abatementAmount: 50 }), -5000);
  assert.equal(toFinancialTitleDto(title({ amount: 500, paidAmount: 100, abatementAmount: 50 })).openBalanceCents, 35000, "o detalhe manda o mesmo saldo");
});
