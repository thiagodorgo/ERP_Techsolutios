import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { overpaymentError, titleAlreadyPaidError, titleCancelledError, titleNotFoundError } from "../financial-titles/financial-title.repository.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { CreateFinancialAbatementInput } from "./financial-abatement.types.js";
import { periodClosedError, type FinancialAccountRef } from "./financial-entry.repository.js";
import { FinancialEntryError, type FinancialEntry, type LedgerReservation } from "./financial-entry.types.js";
import { roundMoney } from "./financial-entry.validators.js";

export function titleHasPendingChequeError(cheques: readonly { readonly id: string; readonly amount: number }[]): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "title_has_pending_cheque",
    "The financial title has a linked cheque awaiting clearance; unlink the cheque to settle it by another payment method.",
    {
      chequeIds: cheques.map((cheque) => cheque.id),
      pendingAmount: roundMoney(cheques.reduce((total, cheque) => total + cheque.amount, 0)),
      nextStep: "unlink_cheque",
      requiredPermission: "cheques:unlink_title",
    },
  );
}

export async function assertTitlePaymentPeriodInUnit(ctx: FinancialUowContext, competencia: string): Promise<void> {
  // Ordem global de locks: advisory de período ANTES de qualquer row lock (regra do lar único).
  await ctx.assertPeriodOpenShared(competencia, periodClosedError);
}

export type TitlePaymentInUnitInput = {
  readonly tenantId: string;
  /** Ausente só na carga do sistema antigo, quando a baixa não tem autor registrado. */
  readonly userId?: string;
  readonly title: FinancialTitle;
  readonly account: Pick<FinancialAccountRef, "id" | "currency">;
  readonly yardId?: string;
  readonly settlementBatchId?: string;
  // B-J4 — presente só no lote, que já travou o título, conferiu a situação dele e reservou caixa e conta.
  readonly reserved?: LedgerReservation;
  readonly amount: number;
  readonly abatementAmount?: number;
  readonly abatementReason?: string;
  /** Só a carga do sistema antigo informa: a diferença da conta que lá foi quitada por valor menor. */
  readonly abatementOrigin?: "legacy";
  readonly direction: string; // in|out (derivado da direção do título pelo chamador)
  readonly paymentMethod: string;
  readonly occurredAt: Date;
  readonly competencia: string;
  readonly description?: string;
  readonly clientActionId?: string;
  readonly financialCategoryId?: string;
};

/**
 * Sequência in-tx da liquidação (exatamente a do payTitle antes da extração): trava a linha do título,
 * re-checa cheque pendente SOB o lock, lança PRIMEIRO (replay do client_action_id estoura P2002 → 409
 * com o título intocado) e decide no CAS do título; 0 linhas → classificação estável (FOR UPDATE) +
// retry determinístico, fail-closed em overpayment. O chamador garante que
 * assertTitlePaymentPeriodInUnit já rodou na mesma transação.
 */
export async function applyTitlePaymentInUnit(ctx: FinancialUowContext, input: TitlePaymentInUnitInput): Promise<FinancialEntry> {
  // B-SAN3-12a (§4.2, R2-02) — trava a linha do TÍTULO antes de reler o conjunto pendente: o vínculo de cheque
  // (create/update com title_id) trava a MESMA linha. Vínculo que commitou depois do fast-fail e antes deste lock
  // é visto aqui → 422; vínculo que chega depois espera este lock e relê o título pago → title_already_paid.
  if (input.reserved === undefined) {
    await ctx.titles.findByIdForUpdate(input.tenantId, input.title.id);
    const pendingCheques = await ctx.cheques.findPendingByTitle(input.tenantId, input.title.id);
    if (pendingCheques.length > 0) {
      throw titleHasPendingChequeError(pendingCheques);
    }
  }

  // Lançamento PRIMEIRO: o replay do client_action_id estoura P2002 → 409 AQUI, com o título
  // ainda intocado (e a transação inteira desfeita).
  const entry = await ctx.entries.create({
    tenantId: input.tenantId,
    accountId: input.account.id,
    titleId: input.title.id,
    yardId: input.yardId,
    settlementBatchId: input.settlementBatchId,
    reserved: input.reserved,
    direction: input.direction,
    amount: input.amount,
    currency: input.account.currency,
    paymentMethod: input.paymentMethod,
    occurredAt: input.occurredAt,
    competencia: input.competencia,
    description: input.description,
    clientActionId: input.clientActionId,
    financialCategoryId: input.financialCategoryId,
    createdBy: input.userId,
    updatedBy: input.userId,
    reserveAccount: input.reserved === undefined, // o lote já reservou todas as contas dele
  });

  // O CAS que decide a corrida. 0 linhas → classifica com leitura ESTÁVEL (FOR UPDATE) e aborta —
  // o lançamento acima morre no rollback (zero órfão, saldo da conta íntegro).
  const paid = await ctx.titles.applyPaymentGuarded({
    tenantId: input.tenantId,
    financialTitleId: input.title.id,
    amount: input.amount,
    abatementAmount: input.abatementAmount,
    abatementOrigin: input.abatementOrigin,
    updatedBy: input.userId,
  });
  if (paid) {
    if ((input.abatementAmount ?? 0) > 0) {
      await createAbatementInUnit(ctx, {
        tenantId: input.tenantId,
        titleId: input.title.id,
        settlementEntryId: entry.id,
        amount: input.abatementAmount ?? 0,
        reason: input.abatementReason ?? "",
        createdBy: abatementAuthor(input),
        origin: input.abatementOrigin,
      });
    }
    return entry;
  }

  const locked = await ctx.titles.findByIdForUpdate(input.tenantId, input.title.id);
  if (!locked || locked.deletedAt != null) {
    throw titleNotFoundError();
  }
  if (locked.status === "cancelled") {
    throw titleCancelledError();
  }
  if (locked.status === "paid") {
    throw titleAlreadyPaidError();
  }
  if (roundMoney(locked.paidAmount + locked.abatementAmount + input.amount + (input.abatementAmount ?? 0)) > locked.amount) {
    throw overpaymentError();
  }
  // Janela raríssima: entre o CAS 0-linhas e o FOR UPDATE alguém abriu espaço (ex.: estorno
  // reabriu o título). Com o row lock seguro, o retry é determinístico — e se ainda assim falhar,
  // fail-closed em overpayment (nunca commita lançamento sem o título mutado junto).
  const retried = await ctx.titles.applyPaymentGuarded({
    tenantId: input.tenantId,
    financialTitleId: input.title.id,
    amount: input.amount,
    abatementAmount: input.abatementAmount,
    abatementOrigin: input.abatementOrigin,
    updatedBy: input.userId,
  });
  if (!retried) {
    throw overpaymentError();
  }
  if ((input.abatementAmount ?? 0) > 0) {
    await createAbatementInUnit(ctx, {
      tenantId: input.tenantId,
      titleId: input.title.id,
      settlementEntryId: entry.id,
      amount: input.abatementAmount ?? 0,
      reason: input.abatementReason ?? "",
      createdBy: abatementAuthor(input),
      origin: input.abatementOrigin,
    });
  }
  return entry;
}

/** Abatimento é decisão de alguém: só a diferença trazida do sistema antigo pode ficar sem autor. */
function abatementAuthor({ userId, abatementOrigin }: TitlePaymentInUnitInput): string | undefined {
  if (!userId && abatementOrigin !== "legacy") throw new Error("financial_abatement_author_required");
  return userId;
}

export async function createAbatementInUnit(ctx: FinancialUowContext, input: CreateFinancialAbatementInput): Promise<void> {
  await ctx.abatements.create(input);
}
