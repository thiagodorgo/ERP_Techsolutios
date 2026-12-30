import { createHash } from "node:crypto";

import {
  bindingMatches, sameAccount, type OnlinePaymentReading,
} from "../../impound-payments/impound-payment.online-apply.js";
import type { ResolvedImpoundPayment } from "../../impound-payments/impound-payment.types.js";
import type { PaymentProviderPort } from "../providers/payment/payment-provider.port.js";
import type { WebhookEventRepository } from "./webhook-events.repository.js";
import { stripeRecoveryReplayMatches } from "./webhook-events.types.js";

type PersistedBinding = Readonly<{
  intent: Pick<OnlinePaymentReading["intent"], "id" | "tenantId" | "provider" | "account" | "externalChargeId">;
  ref: OnlinePaymentReading["ref"];
  ledger: Pick<NonNullable<OnlinePaymentReading["ledger"]>, "providerChargeId"> | null;
  receipts: OnlinePaymentReading["receipts"];
}>;

type RecoveryIngressDeps = Readonly<{
  events: Pick<WebhookEventRepository, "insertIfAbsent">;
  resolveReference(ref: string): Promise<ResolvedImpoundPayment | null>;
  readBinding(resolved: ResolvedImpoundPayment): Promise<PersistedBinding | null>;
  // Porta Stripe autenticada do pátio. readPatioEvent confere conta e modo com a configuração em uso.
  port: Pick<PaymentProviderPort, "readPatioEvent">;
  now?: () => Date;
}>;

type RecoveryIngressResult =
  | { kind: "unproven" | "unbound" | "conflict" }
  | { kind: "created" | "replay"; externalEventId: string };

const resourceIdPattern = /^(?:cs|pi)_[A-Za-z0-9_-]+$/;

function matchesReference(binding: PersistedBinding, resolved: ResolvedImpoundPayment, reference: string): boolean {
  const { intent, ref } = binding;
  return intent.tenantId === resolved.tenantId && intent.id === resolved.intentId &&
    reference === `patio:${intent.id}` && intent.provider === "stripe" && ref?.provider === "stripe" &&
    sameAccount(intent.account, ref.account);
}

function persistedResource(binding: PersistedBinding): string | null | undefined {
  return binding.intent.externalChargeId || binding.ledger?.providerChargeId || binding.ref?.externalChargeId;
}

/** Persiste o fato que o próprio ingresso releu. O próximo passo reconcilia pelo evt_ retornado. */
export function createPatioRecoveryIngress(deps: RecoveryIngressDeps) {
  return async (input: {
    externalReference: string;
    externalEventId: string;
  }): Promise<RecoveryIngressResult> => {
    const { externalReference, externalEventId } = input;
    const readEvent = deps.port.readPatioEvent?.bind(deps.port);
    if (!readEvent || !/^evt_[A-Za-z0-9_-]+$/.test(externalEventId)) return { kind: "unproven" };
    if (!/^patio:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(externalReference)) {
      return { kind: "unbound" };
    }
    const resolved = await deps.resolveReference(externalReference);
    if (!resolved) return { kind: "unbound" };
    const binding = await deps.readBinding(resolved);
    if (!binding || !matchesReference(binding, resolved, externalReference)) return { kind: "unbound" };
    const resourceId = persistedResource(binding);
    if (!resourceId || !resourceIdPattern.test(resourceId)) return { kind: "unbound" };

    const fact = await readEvent({ externalReference, resourceId }, externalEventId);
    if (!fact || fact.eventId !== externalEventId || !fact.kind || !fact.occurredAt ||
        !/^pi_[A-Za-z0-9_-]+$/.test(fact.providerIntentId) || !/^ch_[A-Za-z0-9_-]+$/.test(fact.providerChargeId)) {
      return { kind: "unproven" };
    }
    const occurredAt = new Date(fact.occurredAt);
    if (!Number.isFinite(occurredAt.getTime()) || +occurredAt <= 0) return { kind: "unproven" };

    const latest = await deps.readBinding(resolved);
    if (!latest || !matchesReference(latest, resolved, externalReference) ||
        !sameAccount(binding.intent.account, latest.intent.account) || persistedResource(latest) !== resourceId ||
        fact.externalReference !== externalReference || fact.chargeId !== resourceId ||
        (resourceId.startsWith("pi_") && resourceId !== fact.providerIntentId) ||
        !bindingMatches(latest, {
          intentId: resolved.intentId,
          account: binding.intent.account,
          provider: "stripe",
          reference: externalReference,
          chargeId: fact.providerChargeId,
          providerIntentId: fact.providerIntentId,
          ...(resourceId.startsWith("cs_") ? { providerSessionId: resourceId } : {}),
        })) {
      return { kind: "unbound" };
    }

    const evidence = [fact.eventId, fact.kind, occurredAt.toISOString(), fact.providerIntentId, fact.providerChargeId, externalReference];
    const { event, created } = await deps.events.insertIfAbsent({
      provider: "stripe",
      externalEventId: fact.eventId,
      externalReference,
      externalResourceId: fact.chargeId,
      bodyDigest: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
      provenance: "stripe_api",
      signatureOk: false,
    }, deps.now?.() ?? new Date());

    // O aviso assinado pode ter chegado antes, ainda sem vínculo: o mesmo evt_ sobre a mesma cobrança não é conflito.
    if (event.externalReference === null && event.provenance === "webhook" &&
        (event.externalResourceId === fact.providerIntentId || event.externalResourceId === fact.providerChargeId)) {
      return { kind: "replay", externalEventId: event.externalEventId };
    }
    if (!stripeRecoveryReplayMatches(event, externalReference, fact.chargeId) ||
        (event.externalResourceId?.startsWith("pi_") && event.externalResourceId !== fact.providerIntentId)) {
      return { kind: "conflict" };
    }
    return { kind: created ? "created" : "replay", externalEventId: event.externalEventId };
  };
}
