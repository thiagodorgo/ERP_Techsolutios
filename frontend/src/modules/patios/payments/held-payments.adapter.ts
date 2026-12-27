import {
  HELD_MOVEMENT_KINDS,
  type AppliedHeld,
  type HeldMovement,
  type HeldMovementKind,
  type HeldPayment,
  type HeldPaymentGroup,
  type HeldPaymentPage,
} from "./held-payments.types";

// B-LEG-M03-06b (tela) — leitura dos pagamentos retidos. Dinheiro com forma inesperada não vira zero: a leitura falha.

export class HeldPaymentContractError extends Error {
  constructor() {
    super("Resposta dos pagamentos retidos fora do contrato");
    this.name = "HeldPaymentContractError";
  }
}

const MONEY = /^\d+\.\d{2}$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HeldPaymentContractError();
  return value as Record<string, unknown>;
}
function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new HeldPaymentContractError();
  return value;
}
function filled(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new HeldPaymentContractError();
  return value;
}
const optional = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
export function strictCents(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new HeldPaymentContractError();
  return value;
}

function adaptMovement(raw: unknown): HeldMovement {
  const row = record(raw);
  return {
    id: filled(row.id),
    kind: (HELD_MOVEMENT_KINDS as readonly unknown[]).includes(row.kind) ? (row.kind as HeldMovementKind) : null,
    occurredAt: filled(row.occurred_at),
    postingDate: optional(row.posting_date),
    serviceCents: row.serviceCents === null ? null : strictCents(row.serviceCents),
  };
}

function adaptHeldPayment(raw: unknown): HeldPayment {
  const row = record(raw);
  const facts = list(row.facts).map(record);
  return {
    id: filled(row.id),
    processId: filled(row.processId),
    plate: optional(row.plate),
    heldCents: strictCents(row.heldCents),
    reason: optional(row.reason),
    paidAt: optional(row.paidAt),
    movements: facts.flatMap((fact) => list(fact.movements).map(adaptMovement)),
    pending: facts.some((fact) => optional(fact.pendingCode) !== null),
  };
}

export function adaptHeldPaymentPage(response: unknown): HeldPaymentPage {
  const body = record(response);
  return { items: list(body.data).map(adaptHeldPayment), total: strictCents(record(body.pagination).total) };
}

/** Só vale como confirmação o recibo do processo pedido, com o valor do ato. */
export function adaptAppliedHeld(response: unknown, processId: string): AppliedHeld {
  const receipt = record(record(record(response).data).receipt);
  const amount = filled(receipt.amount);
  if (receipt.processId !== processId || !MONEY.test(amount)) throw new HeldPaymentContractError();
  return { settlementId: filled(receipt.settlementId), amount, currency: filled(receipt.currency), postingDate: optional(receipt.postingDate) };
}

// Os motivos que o servidor aceita aplicar ao processo (E8). Lista do que pode: motivo novo nasce sem botão.
const GROUP_BY_REASON: Readonly<Record<string, HeldPaymentGroup>> = {
  paid_after_cancel: "applicable",
  paid_after_expire: "applicable",
  paid_after_manual_settlement: "applicable",
  paid_after_reversal: "applicable",
  reversal_remainder: "applicable",
  yard_account_unavailable: "applicable",
  period_closed: "applicable",
  settlement_blocked: "applicable",
  amount_short: "short",
  overpayment: "return",
  duplicate_payment: "return",
  refund_requested: "return",
  refund_unclassified: "return",
  chargeback_disputed: "return",
};

export function heldPaymentGroup(reason: string | null): HeldPaymentGroup {
  return reason !== null && Object.hasOwn(GROUP_BY_REASON, reason) ? GROUP_BY_REASON[reason]! : "unknown"; // HELD_ALLOWLIST
}

export function heldPaymentGuidance(reason: string | null): string {
  switch (heldPaymentGroup(reason)) {
    case "applicable":
      return "Se o veículo ainda tem débito em aberto e o valor retido cobre tudo, ele pode ser aplicado no processo.";
    case "short":
      return "O pagamento foi menor que o débito. Completar a diferença ainda não é feito por esta tela.";
    case "return":
      if (reason === "chargeback_disputed") return "O pagador contestou este pagamento. É preciso esperar a decisão da contestação.";
      if (reason === "overpayment") return "O débito já foi quitado, e este valor sobrou. Ele não quita outra cobrança; a devolução ainda não é feita por esta tela.";
      return "Este valor é para devolver a quem pagou, e não quita o processo. A devolução ainda não é feita por esta tela.";
    default:
      return "O motivo não foi reconhecido por esta tela. Fale com o administrador antes de usar este valor.";
  }
}

const MOVEMENT_LABELS: Readonly<Record<HeldMovementKind, string>> = {
  capture: "Recebido",
  refund: "Devolvido a quem pagou",
  dispute_debit: "Retirado por contestação",
  dispute_credit: "Voltou depois da contestação",
};
export const heldMovementLabel = (kind: HeldMovementKind | null): string => (kind ? MOVEMENT_LABELS[kind] : "Outro movimento");

/** Centavos de um valor do servidor ("0.00"), lidos por dígito. Serve só para comparar, nunca para mostrar uma conta. */
export function centsOf(amount: string): number | null {
  if (!MONEY.test(amount)) return null;
  const cents = Number(amount.replace(".", ""));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Recusa em frase de negócio. O servidor recusa antes de gravar: em toda recusa, nada mudou. */
export function applyHeldRefusalMessage(reason: string | null | undefined, status?: number): string {
  switch (reason) {
    case "nothing_due":
    case "no_pending_charges":
      return "Este veículo não tem mais débito em aberto. O valor continua retido.";
    case "held_amount_short":
      return "O valor retido que pode ser usado não cobre o débito de hoje. Nada foi aplicado.";
    case "online_ingress_pending":
      return "O recebimento deste pagamento ainda não terminou de ser lançado no Financeiro. Nada foi aplicado. Espere alguns minutos e tente de novo.";
    case "amount_mismatch":
      return "O débito de hoje é diferente do débito do dia em que o pagamento foi feito, por exemplo porque entraram novas diárias. Nada foi aplicado. Confira a guia de débitos no dossiê e fale com o Financeiro.";
    case "invalid_settlement_selection":
      return "O valor retido não consegue quitar todas as cobranças em aberto deste veículo. Nada foi aplicado. Confira a guia de débitos no dossiê.";
    case "period_closed":
      return "Não há mês aberto no Financeiro para lançar esta quitação. Peça ao Financeiro para abrir o mês e tente de novo.";
    case "client_action_id_reused":
      return "Este envio já foi usado com outros dados. Feche a janela, confira a lista e comece de novo.";
    case "settle_after_auction_list":
      return "Este veículo já entrou em um lote de leilão. A quitação não é mais feita por aqui.";
    case "legacy_billed_period_unconfirmed":
      return "Este veículo veio do sistema antigo e ainda está em conferência. Conclua a conferência antes de aplicar o valor.";
    case "settlement_date_before_freeze":
      return "O pagamento foi feito antes do dia em que a liberação foi iniciada, e não pode quitar este débito. Nada foi aplicado. Fale com o Financeiro.";
    case "fiscal_rito_required":
      return "Há nota fiscal ativa neste processo, e a quitação mudaria diárias já faturadas. Resolva a nota antes de aplicar o valor.";
    case "ledger_conflict_retry":
      return "Outra pessoa alterou os débitos deste veículo ao mesmo tempo. Nada foi aplicado. Envie de novo.";
    case "invalid_note":
      return "A observação não foi aceita. Use até 1.000 letras.";
    case "process_not_found":
      return "Este processo não está disponível para você. Ele pode estar em um pátio fora do seu acesso.";
    case "module_not_enabled":
      return "O módulo Pátios está desligado nesta organização. Fale com o administrador.";
    default:
      if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
      if (status === 403) return "Seu perfil não aplica valores retidos. Peça ao administrador da organização para conferir o acesso.";
      if (status === 404) return "Este processo não está disponível para você. Ele pode estar em um pátio fora do seu acesso.";
      return "O servidor não aceitou o pedido, e nada foi aplicado. Confira o processo no dossiê e tente de novo.";
  }
}
