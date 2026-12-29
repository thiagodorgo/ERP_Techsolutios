import { assertRowsBelongToTenant } from "../../database/rls.js";
import type { ChargeLookup, PaymentProviderPort } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { ImpoundExpiryRepository, ImpoundExpiryWriteScope } from "./impound-payment.repository.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";

const BATCH_SIZE = 50;
// O carimbo updatedAt tem dupla função: adia a próxima tentativa e identifica a dona da confirmação.
const RETRY_MS = 5 * 60_000;

export type ImpoundExpiryPort = Pick<PaymentProviderPort, "getCharge" | "cancelCharge">
  & Partial<Pick<PaymentProviderPort, "listChargesByExternalReference">>;

type ExpiryDeps = {
  readonly repo: ImpoundExpiryRepository;
  readonly resolvePort: (intent: ImpoundPaymentIntent) => Promise<ImpoundExpiryPort | undefined>;
};

export function isExpiryDue(intent: ImpoundPaymentIntent, now: Date, retryBefore: Date): boolean {
  if (intent.status === "pending") return intent.expiresAt <= now;
  return intent.status === "cancel_requested" && intent.updatedAt <= retryBefore;
}

export function hasChargePaymentActivity(charge: ChargeLookup): boolean {
  return Boolean(charge.paidAt || (charge.paidCents !== undefined && charge.paidCents !== 0) ||
    charge.refundedCents || charge.refunds?.length || charge.disputed || charge.disputeWonPending ||
    charge.disputeId || charge.disputedCents || charge.disputeMovements?.length);
}

/** E2/M12/M13. Uma rodada lê só a organização recebida e libera a transação antes de chamar o provedor. */
export async function runImpoundPaymentExpiry(deps: ExpiryDeps, tenantId: string, now: Date): Promise<void> {
  const retryBefore = new Date(now.getTime() - RETRY_MS);
  const candidates = await deps.repo.listExpiryCandidates(tenantId, now, retryBefore, BATCH_SIZE);
  assertRowsBelongToTenant(candidates, tenantId, "impound_payment_intents");

  for (const candidate of candidates) {
    const underLock = <T>(work: (scope: ImpoundExpiryWriteScope) => Promise<T>) =>
      deps.repo.withProcessLock(tenantId, candidate.processId, (scope) => {
        if (!scope.expiry) throw new Error("Impound expiry persistence unavailable.");
        return work(scope.expiry);
      });

    const claimed = await underLock(async (scope) => {
      const current = await scope.findIntent(candidate.id);
      if (!current || !isExpiryDue(current, now, retryBefore)) return undefined;

      // A fila é travada antes de gravar a intenção, na mesma ordem do despacho.
      const queue = await scope.closeUnsentCharges(current.id, now);
      const intent = await scope.findIntent(current.id);
      if (!intent || !isExpiryDue(intent, now, retryBefore) || intent.paidCents !== 0) return undefined;

      const attempt = await scope.requestCancellation(intent, now);
      if (queue === "leased") return undefined;
      if (!attempt.externalChargeId && queue === "clear") {
        await scope.confirmCancellation(attempt, now);
        return undefined;
      }
      return attempt;
    });
    if (!claimed) continue;

    const result = await inspectProvider(deps, claimed);
    if (result === "cancelled") {
      await deps.repo.withProcessLock(tenantId, candidate.processId, async scope => {
        const expiry = scope.expiry;
        if (!expiry) throw new Error("Impound expiry persistence unavailable.");
        if (!await expiry.confirmCancellation(claimed, now)) return;
        // Uma reemissão interrompida pode deixar a baixa para a varredura. SENT
        // exige cancelar intenção e reserva na mesma transação. O POST com a
        // chave original ainda pode criar a substituta depois dessa baixa.
        if (claimed.cancelReason === "cancel" && claimed.provider === "stripe" &&
            claimed.externalChargeId?.startsWith("cs_") && claimed.updatedBy) {
          if (!scope.releasePayoutReservation) throw new Error("Reissue reservation persistence unavailable.");
          await scope.releasePayoutReservation(claimed.id, claimed.updatedBy, now);
          await scope.checkReissueConstraints?.();
        }
      });
    }
    if (typeof result === "object") await underLock((scope) => scope.recordRecoveredCharge(claimed, result.chargeId));
  }
}

async function inspectProvider(
  deps: ExpiryDeps,
  intent: ImpoundPaymentIntent,
): Promise<"cancelled" | "uncertain" | { chargeId: string }> {
  try {
    const port = await deps.resolvePort(intent);
    if (!port) return "uncertain";
    if (intent.externalChargeId) {
      return await confirmWithProvider(port, intent.externalChargeId) ? "cancelled" : "uncertain";
    }

    // Um despacho anterior pode ter criado a cobrança antes de gravar o ID.
    const charges = await port.listChargesByExternalReference?.(`patio:${intent.id}`);
    if (!charges || charges.length > 1) return "uncertain";
    const recovered = charges[0];
    return recovered ? { chargeId: recovered.chargeId } : "cancelled";
  } catch {
    // Dados incertos ou indisponibilidade: o pedido continua aberto para a próxima rodada e para M1.
    return "uncertain";
  }
}

async function confirmWithProvider(port: ImpoundExpiryPort, chargeId: string): Promise<boolean> {
  let charge = await port.getCharge(chargeId);
  if (hasChargePaymentActivity(charge)) return false;
  if (charge.status === "pending" || charge.status === "overdue") {
    await port.cancelCharge(chargeId);
    charge = await port.getCharge(chargeId);
  }
  return charge.status === "cancelled" && !hasChargePaymentActivity(charge);
}
