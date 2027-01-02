import { maskName } from "../parties/party.dto.js";
import { installmentLabel } from "./financial-title.installments.js";
import type { FinancialTitleHistoryItem } from "./financial-title-change.repository.js";
import type { FinancialTitle, ListFinancialTitleResult, PartyBridgeResult } from "./financial-title.types.js";
import { isTitleOverdue } from "./financial-title.validators.js";

// B-LEG-M04-01 — entidade da pessoa criada/reusada no cadastro rápido, devolvida junto do título para o
// formulário em curso manter o vínculo sem perder dado. Mesma exposição do cadastro de cliente/fornecedor
// (id/nome/documento são dado de negócio do PRÓPRIO tenant; nada de tenant_id/segredo). `created` distingue
// cadastro novo de reuso determinístico por documento.
export function toPartyBridgeDto(party: PartyBridgeResult, personal: boolean) {
  return {
    type: party.type,
    id: party.id,
    name: personal ? party.name : maskName(party.name),
    document: party.document ?? null,
    created: party.created,
  };
}

/**
 * O Financeiro geral vê inteiro o nome de quem recebe, só nas contas a pagar. Quem decide é o serviço, pelo ator; sem a
 * marca, o nome sai em iniciais. Documento, contato e descrição seguem a regra de dado pessoal.
 */
export type TitleAsRead = FinancialTitle & { readonly showsPayeeName?: true };

const partyNameOf = (title: TitleAsRead, personal: boolean) =>
  personal || (title.direction === "payable" && title.showsPayeeName === true) ? title.partyName : maskName(title.partyName);

// §2.8 — a resposta OMITE tenant_id (resolvido pelo ator) e deleted_at (só expõe `active`). amount/
// paid_amount saem como number. direction/party_type/status/competencia são valores de NEGÓCIO (não
// segredo/UUID) → OK expor. `overdue` é DERIVADO no backend (a UI não recalcula).
export function toFinancialTitleDto(title: TitleAsRead, personal = false) {
  return {
    id: title.id,
    direction: title.direction,
    partyType: title.partyType,
    partyId: title.partyId ?? null,
    partyName: partyNameOf(title, personal),
    document: title.document ?? null,
    category: title.category ?? null,
    costCenterId: title.costCenterId ?? null,
    financialCategoryId: title.financialCategoryId ?? null,
    description: personal ? title.description ?? null : "Título",
    amount: title.amount,
    currency: title.currency,
    issueDate: title.issueDate.toISOString(),
    dueDate: title.dueDate.toISOString(),
    paidAmount: title.paidAmount,
    ...reductionOf(title),
    openBalanceCents: titleOpenBalanceCents(title), // o mesmo saldo da lista: a tela mostra, não calcula
    status: title.status,
    competencia: title.competencia,
    accountId: title.accountId ?? null,
    yardId: title.yardId ?? null, // patio no detalhe
    workOrderId: title.workOrderId ?? null,
    serviceQuoteId: title.serviceQuoteId ?? null,
    // Ω4C PR-02 — proveniência de frota. sourceType é valor de NEGÓCIO; sourceId é o id da fonte no PRÓPRIO
    // tenant (mesma exposição que workOrderId — nunca vaza tenant/segredo). Sustenta o badge "lançado".
    sourceType: title.sourceType ?? null,
    sourceId: title.sourceId ?? null,
    // B-SAN3-02 — id do título ORIGINAL quando este é COMPLEMENTAR (null nos originais e no legado). Id do PRÓPRIO
    // tenant, mesma exposição de workOrderId.
    parentTitleId: title.parentTitleId ?? null,
    // B-LEG-M04-02b (§3.7) — aditivo: origem da conta, forma prevista e vínculo de parcela.
    originCategoryId: title.originCategoryId ?? null,
    documentTypeId: title.documentTypeId ?? null,
    installment: toInstallmentDto(title),
    overdue: isTitleOverdue(title.status, title.dueDate),
    active: title.deletedAt == null,
    createdBy: title.createdBy ?? null,
    updatedBy: title.updatedBy ?? null,
    createdAt: title.createdAt.toISOString(),
    updatedAt: title.updatedAt.toISOString(),
  };
}

/** A diferença do sistema antigo sai em campo próprio: quem soma abatimento não a conta como desconto dado. */
const reductionOf = ({ abatementAmount, legacyDifference }: FinancialTitle) =>
  legacyDifference ? { abatementAmount: 0, legacyDifferenceAmount: abatementAmount } : { abatementAmount };

const toCents = (value: number) => Math.round(value * 100);

/** Saldo em aberto da linha, em centavos, pela MESMA conta do `balanceCents` do recorte: valor − pago − abatimento. */
export function titleOpenBalanceCents(title: Pick<FinancialTitle, "amount" | "paidAmount" | "abatementAmount">): number {
  return toCents(title.amount) - toCents(title.paidAmount) - toCents(title.abatementAmount);
}

export function toFinancialTitleListDto(result: ListFinancialTitleResult, personal = false) {
  return {
    items: result.items.map((title) => ({
      id: title.id,
      direction: title.direction,
      partyType: title.partyType,
      partyName: partyNameOf(title, personal),
      document: title.document ?? null,
      category: title.category ?? null,
      costCenterId: title.costCenterId ?? null,
      financialCategoryId: title.financialCategoryId ?? null,
      amount: title.amount,
      currency: title.currency,
      dueDate: title.dueDate.toISOString(),
      paidAmount: title.paidAmount,
      ...reductionOf(title),
      openBalanceCents: titleOpenBalanceCents(title),
      status: title.status,
      competencia: title.competencia,
      accountId: title.accountId ?? null,
      yardId: title.yardId ?? null, // patio na lista
      // B-SAN3-12a (§4.7) — o nº da OS na linha da lista (a maquete marcava "falta"). Id do PRÓPRIO tenant.
      workOrderId: title.workOrderId ?? null,
      // B-LEG-M04-10 — a ORIGEM do título também na lista (a quitação do pátio grava `impound_process` + o id do ATO
      // de quitação). Mesma exposição do detalhe: valor de negócio e id do PRÓPRIO tenant; nenhum outro campo.
      sourceType: title.sourceType ?? null,
      sourceId: title.sourceId ?? null,
      parentTitleId: title.parentTitleId ?? null,
      // B-LEG-M04-02b (§3.7) — os mesmos campos novos do detalhe, também na lista.
      originCategoryId: title.originCategoryId ?? null,
      documentTypeId: title.documentTypeId ?? null,
      installment: toInstallmentDto(title),
      overdue: isTitleOverdue(title.status, title.dueDate),
      active: title.deletedAt == null,
      createdAt: title.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
    // B-LEG-M04-03a (§5.1, R8) — com `view`, o envelope ganha os totais do RECORTE INTEIRO em centavos
    // (R1); sem `view`, a resposta é exatamente a de hoje (o aggregate só existe pedido com vista).
    ...(result.aggregate !== undefined
      ? {
          aggregate: {
            count: result.aggregate.count,
            amountCents: result.aggregate.amountCents,
            paidCents: result.aggregate.paidCents,
            ...((result.aggregate.abatementCents ?? 0) !== 0 ? { abatementCents: result.aggregate.abatementCents } : {}),
            balanceCents: result.aggregate.balanceCents,
          },
        }
      : {}),
  };
}

// B-LEG-M04-02b (§3.7) — parcela do título: `null` quando o título não nasceu de um lançamento em
// parcelas (legado, faturamento de OS, origem de frota). O RÓTULO (NN/NN) é DERIVADO no backend — a
// tela não faz conta de dinheiro; o banco guarda só os inteiros. launchId é id do PRÓPRIO tenant.
export function toInstallmentDto(title: FinancialTitle) {
  const { launchId, installmentNumber, installmentTotal } = title;
  if (launchId === undefined || installmentNumber === undefined || installmentTotal === undefined) {
    return null;
  }
  return {
    launchId,
    number: installmentNumber,
    total: installmentTotal,
    label: installmentLabel(installmentNumber, installmentTotal),
  };
}

// B-LEG-M04-02b (§3.4) — o ato de lançar, como sai no corpo do endpoint de parcelas. `document` é o
// documento COMUM das parcelas (§3.4, 5d); `totalAmount` é o total lançado, não a soma exposta pela tela.
export function toFinancialTitleLaunchDto(launch: {
  readonly id: string;
  readonly direction: string;
  readonly totalAmount: number;
  readonly installmentsCount: number;
}, document: string | null) {
  return {
    id: launch.id,
    direction: launch.direction,
    totalAmount: launch.totalAmount,
    installmentsCount: launch.installmentsCount,
    document,
  };
}

// B-LEG-M04-02c (§3.8) — o histórico de negócio do título: uma linha por alteração, do mais novo para
// o mais antigo. `changes` é o mapa da lista fechada do contrato (nunca tenant_id, nunca texto livre:
// nome de pessoa e descrição entram, no máximo, como { changed: true }). `actor` traz o id e o nome de
// quem fez, resolvidos no cadastro de usuários da PRÓPRIA organização.
export function toFinancialTitleHistoryDto(result: { readonly items: readonly FinancialTitleHistoryItem[] }) {
  return {
    items: result.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      occurredAt: item.occurredAt.toISOString(),
      changes: item.changes,
      actor: { userId: item.actor.userId, name: item.actor.name },
    })),
  };
}
