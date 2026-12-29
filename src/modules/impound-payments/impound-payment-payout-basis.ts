import type { SettlementUnitContext } from "../charging/charge.types.js";
import { moneyToCents } from "../charging/charge.validators.js";
import type { LedgerPart } from "./impound-payment-ledger.service.js";
import { sameAccount, type OnlinePaymentReading } from "./impound-payment.online-apply.js";

export type Stripe05bScope = {
  tenantId: string;
  unit: SettlementUnitContext;
  yardIds?: readonly string[];
};

export type Stripe05bObligation = Readonly<{
  tenantId: string;
  yardId: string;
  intentId: string;
  ledgerId: string;
  settlementId: string;
  providerIntentId: string;
  providerChargeId: string;
  obligationKey: string;
  currency: string;
  parts: readonly LedgerPart[];
  allocatedFactKeys: readonly string[];
}>;

type Ledger = NonNullable<OnlinePaymentReading["ledger"]>;

export function frozenParts(ledger: Ledger): readonly LedgerPart[] | undefined {
  const { parts, providerFeeCents, platformMarginCents, serviceDueCents, amountCents } = ledger;
  if (!parts || providerFeeCents === undefined || platformMarginCents === undefined ||
      ![providerFeeCents, platformMarginCents, serviceDueCents, amountCents].every(n => Number.isSafeInteger(n) && n >= 0) ||
      serviceDueCents <= 0 || amountCents !== serviceDueCents + platformMarginCents + providerFeeCents) return;
  const byKind = new Map(parts.map(part => [part.kind, part.amountCents]));
  if (byKind.size !== parts.length || parts.some(part => part.kind !== "YARD" && part.kind !== "MANAGER" && part.kind !== "PLATFORM_MARGIN") ||
      parts.some(part => typeof part.recipientRef !== "string" || !part.recipientRef.trim() || !Number.isSafeInteger(part.amountCents) || part.amountCents <= 0) ||
      (byKind.get("YARD") ?? 0) + (byKind.get("MANAGER") ?? 0) !== serviceDueCents ||
      (byKind.get("PLATFORM_MARGIN") ?? 0) !== platformMarginCents) return;
  return parts.map(part => ({ ...part }));
}

/** O consumidor mantém a unidade aberta até decidir sobre a chave, inclusive a anterior do mesmo livro. */
export async function readStripe05bObligation(scope: Stripe05bScope, settlementId: string): Promise<Stripe05bObligation | undefined> {
  const basis = await readStripe05bBasis(scope, settlementId);
  if (!basis) return;
  const { tenantId, yardId, intentId, ledger, facts, providerIntentId, providerChargeId } = basis;
  const parts = frozenParts(ledger);
  if (!parts) return;
  return {
    tenantId, yardId, intentId, ledgerId: ledger.id, settlementId, providerIntentId, providerChargeId,
    obligationKey: `stripe05b:v1:${tenantId}:${ledger.id}:${settlementId}`,
    currency: ledger.currency, parts,
    allocatedFactKeys: facts.filter(fact => fact.allocatedCents > 0).map(fact => fact.factKey),
  };
}

/** A leitura histórica serve exclusivamente ao relatório. O ato é relido depois de travar processo, pátio e recibo. */
export async function readStripe05bBasis(
  { tenantId, unit, yardIds }: Stripe05bScope, settlementId: string, history = false,
) {
  const candidate = await unit.settlements.findById(tenantId, settlementId);
  if (!candidate || candidate.origin !== "online" || !candidate.paymentIntentId || !candidate.receiptId) return;
  const process = await unit.findProcessForUpdate(tenantId, candidate.processId);
  if (!process?.yardId || (yardIds && !yardIds.includes(process.yardId))) return;
  await unit.lockProcessYard(process);
  const read = await unit.onlinePayments.read({
    intentId: candidate.paymentIntentId, receiptId: candidate.receiptId, provider: "stripe", method: candidate.paymentMethod,
  }, true);
  const act = await unit.settlements.findById(tenantId, settlementId);
  if (!act || act.origin !== "online" || act.tenantId !== tenantId || act.processId !== candidate.processId ||
      act.paymentIntentId !== candidate.paymentIntentId || act.receiptId !== candidate.receiptId ||
      !act.actNumber || !act.allocations?.length || !read?.ledger) return;
  const { intent, ledger, ref } = read;
  const receipt = read.receipts.find(row => row.id === act.receiptId);
  if (!receipt || receipt.isDuplicate || receipt.provider !== "stripe" || receipt.intentId !== intent.id ||
      !receipt.chargeId.startsWith("ch_") || !receipt.providerIntentId.startsWith("pi_") ||
      receipt.originAccountId !== act.accountId || intent.tenantId !== tenantId || intent.id !== act.paymentIntentId ||
      intent.processId !== act.processId || intent.provider !== "stripe" || ref?.provider !== "stripe" ||
      !sameAccount(intent.account, ref.account) || (ledger.providerChargeId && ledger.providerChargeId !== intent.externalChargeId) ||
      intent.externalChargeId !== ref.externalChargeId ||
      !(intent.externalChargeId === receipt.providerIntentId || intent.externalChargeId?.startsWith("cs_")) ||
      ledger.yardId !== process.yardId || ledger.currency !== "BRL" || ledger.currency !== intent.currency ||
      ledger.serviceDueCents <= 0 || ledger.amountCents < ledger.serviceDueCents ||
      !Number.isSafeInteger(receipt.grossCents) || !Number.isSafeInteger(ledger.amountCents) ||
      !Number.isSafeInteger(ledger.serviceDueCents) ||
      moneyToCents(act.amount) !== ledger.serviceDueCents || receipt.grossCents < ledger.amountCents) return;
  const inactive = act.onlineUnlinked || !!await unit.reversals.findBySettlement(tenantId, act.id);
  if (inactive && !history) return;
  if (!inactive && (receipt.nextActNumber !== act.actNumber + 1 || receipt.appliedCents !== ledger.serviceDueCents ||
      intent.appliedCents !== ledger.serviceDueCents || intent.status !== "settled")) return;

  const allocations = new Map(act.allocations.map(row => [row.moneyEventId, row]));
  if (allocations.size !== act.allocations.length) return;
  const captures = read.events.filter(event => event.kind === "capture" && event.state !== "observed")
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.providerFactKey.localeCompare(b.providerFactKey));
  const facts = [];
  let gross = 0;
  let allocated = 0;
  for (const event of captures) {
    if (gross >= ledger.amountCents) break;
    if (event.state === "observed" || event.tenantId !== tenantId || event.receiptId !== receipt.id ||
        event.accountId !== act.accountId || !Number.isSafeInteger(event.grossCents) || event.grossCents <= 0) return;
    const start = gross;
    gross += event.grossCents;
    const principal = Math.min(gross, ledger.serviceDueCents) - Math.min(start, ledger.serviceDueCents);
    const allocation = allocations.get(event.id);
    if ((allocation?.serviceCents ?? 0) !== principal) return;
    if (event.state === "posted") {
      if (event.serviceCents !== principal + Math.max(0, gross - ledger.amountCents) ||
          (allocation && (allocation.entryId !== event.entryId || allocation.postingDate !== event.postingDate ||
            allocation.occurredAt !== event.occurredAt.toISOString()))) return;
      const entry = await unit.fin.entries.findById(tenantId, event.entryId);
      if (!entry || entry.deletedAt || entry.yardId !== ledger.yardId || entry.accountId !== act.accountId ||
          entry.currency !== ledger.currency || entry.direction !== "in" ||
          Math.round(entry.amount * 100) !== event.serviceCents) return;
    } else if (principal !== 0) return;
    allocations.delete(event.id);
    allocated += principal;
    facts.push({
      moneyEventId: event.id, factKey: event.providerFactKey, grossCents: event.grossCents,
      occurredAt: event.occurredAt, allocatedCents: principal,
    });
  }
  if (gross < ledger.amountCents || gross > receipt.grossCents || allocations.size || allocated !== ledger.serviceDueCents) return;
  return {
    tenantId, yardId: ledger.yardId, intentId: intent.id, ledger, settlementId: act.id,
    ...(intent.publicPrincipalId ? { publicPrincipalId: intent.publicPrincipalId } : {}),
    providerIntentId: receipt.providerIntentId, providerChargeId: receipt.chargeId, facts,
  };
}
