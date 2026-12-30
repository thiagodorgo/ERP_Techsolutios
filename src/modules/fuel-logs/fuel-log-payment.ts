import { deriveCompetencia } from "../../config/business-time.js";
import { applyTitlePaymentInUnit } from "../financial-entries/title-settlement-in-unit.js";
import { FinancialEntryError } from "../financial-entries/financial-entry.types.js";
import { parsePaymentMethod } from "../financial-entries/financial-entry.validators.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { FuelLogError, type FuelLogActorContext } from "./fuel-log.types.js";
import { parseRequiredUuid } from "./fuel-log.validators.js";

export function readFuelPayment(body: Record<string, unknown>) {
  const account = body.financial_account_id ?? body.financialAccountId;
  const method = body.payment_method ?? body.paymentMethod;
  if (account === undefined && method === undefined) return undefined;
  const accountId = parseRequiredUuid(account, "financialAccountId").toLowerCase();
  const paymentMethod = parsePaymentMethod(method);
  if (paymentMethod === "check") {
    throw new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "cheque_required", "Use o fluxo de cheque para dar a baixa.");
  }
  return { accountId, paymentMethod };
}

export function fuelPaymentRequired() {
  return new FuelLogError(400, "FUEL_LOG_INVALID", "fuel_payment_required", "Escolha a conta financeira e o meio do pagamento à vista.");
}

export async function settleFuelPayment(
  finance: FinancialUowContext,
  actor: FuelLogActorContext,
  title: FinancialTitle,
  payment: NonNullable<ReturnType<typeof readFuelPayment>>,
  occurredAt: Date,
  requireOpenDrawer?: (yardId: string, accountId: string) => Promise<void>,
) {
  if (payment.paymentMethod === "cash") {
    if (!title.yardId) throw new FuelLogError(422, "FUEL_LOG_INVALID", "fuel_cash_yard_required", "A baixa em dinheiro exige o pátio do abastecimento.");
    if (!requireOpenDrawer) throw new FuelLogError(422, "FUEL_LOG_INVALID", "fuel_drawer_unavailable", "A baixa em dinheiro exige uma gaveta aberta.");
    await requireOpenDrawer(title.yardId, payment.accountId);
  }
  // O repositório de lançamentos reserva a conta e confere organização, moeda,
  // situação e vínculo com o pátio antes de inserir.
  await applyTitlePaymentInUnit(finance, {
    tenantId: actor.tenantId, userId: actor.userId, title, account: { id: payment.accountId, currency: title.currency },
    yardId: title.yardId, direction: "out", amount: title.amount, paymentMethod: payment.paymentMethod,
    occurredAt, competencia: deriveCompetencia(occurredAt), description: title.description,
  });
}

export async function assertFuelPaymentReach(
  finance: FinancialUowContext,
  actor: FuelLogActorContext,
  yardId: string | undefined,
) {
  if (!canSeeFinancialRow(await finance.lockActorYardScope(actor.userId), yardId)) {
    throw new FuelLogError(404, "FUEL_LOG_NOT_FOUND", "not_found", "Abastecimento não encontrado.");
  }
}
