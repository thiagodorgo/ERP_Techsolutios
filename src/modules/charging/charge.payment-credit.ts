import { ChargeError, type ProcessCharge, type SettleProcessInput } from "./charge.types.js";
import { centsToMoney, moneyToCents } from "./charge.validators.js";

export function prepareAuctionPaymentCredits(input: SettleProcessInput, book: readonly ProcessCharge[], status: string, gross: (charge: ProcessCharge) => number) {
  if (input.origin !== "auctioneer") {
    if (input.paymentCredits?.length) throw new ChargeError(409, "CHARGE_CONFLICT", "accounting_credit_invalid", "O crédito exige uma prestação de contas de leilão.");
    return [];
  }
  const invalid = () => new ChargeError(409, "CHARGE_CONFLICT", "accounting_credit_invalid", "A alocação do repasse não corresponde às cobranças pendentes.");
  if (!["AUCTION_CLOSED", "TRANSFERRED_OUT"].includes(status) || !input.accountingReceiptId || !input.paymentCredits?.length || input.estornos.length) throw invalid();
  const ids = new Set<string>(), completed = new Set<string>();
  const result = input.paymentCredits.map((credit) => {
    const charge = book.find((row) => row.id === credit.chargeId);
    if (!charge || ids.has(charge.id) || charge.settledAt || !Number.isSafeInteger(credit.amountCents) || credit.amountCents <= 0) throw invalid();
    ids.add(charge.id);
    const beforeCents = moneyToCents(charge.paidAmount ?? "0.00"), netCents = gross(charge);
    if (credit.amountCents > netCents - beforeCents) throw invalid();
    if (beforeCents + credit.amountCents === netCents) completed.add(charge.id);
    return { chargeId: charge.id, before: centsToMoney(beforeCents), after: centsToMoney(beforeCents + credit.amountCents) };
  });
  if (!input.onlyChargeIds || input.onlyChargeIds.length !== completed.size || input.onlyChargeIds.some((id) => !completed.has(id))) throw invalid();
  return result;
}
