import { createLogger } from "../../infra/logging/logger.js";
import type { SettlementUnitRunner } from "../charging/charge.types.js";
import { BillingHttpError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PatioEventTarget, PatioPaymentObservation, PaymentProviderPort } from "../subscription-billing/providers/payment/payment-provider.port.js";
import { createPatioRecoveryIngress } from "../subscription-billing/webhooks/patio-recovery-ingress.js";
import { reconcileWebhookEvent, type ReconcileDeps } from "../subscription-billing/webhooks/reconcile.service.js";
import { sameAccount, type OnlinePaymentReading } from "./impound-payment.online-apply.js";
import { RECOVERY_WINDOW_MS } from "./impound-payment.recovery.js";
import { ImpoundPaymentError, type ImpoundPaymentIntent, type ImpoundSettlementPort } from "./impound-payment.types.js";
import { PATIO_CHARGE_PROVIDER as stripe } from "./patio-charge.dispatch.js";

type Runner = Pick<SettlementUnitRunner, "run">;
type RequeryResult = Readonly<{ status: "confirmed" | "pending_reconciliation" }>;
type AssertYard = (yardId?: string | null) => void;

export type ImpoundPaymentRequery = (
  intent: ImpoundPaymentIntent,
  revalidateScope: () => Promise<AssertYard>,
) => Promise<RequeryResult>;

type RequeryDeps = Pick<ReconcileDeps, "events" | "refs" | "settlement"> & {
  readonly runner: Runner;
  readonly resolvePort: () => Promise<Pick<PaymentProviderPort, "listPatioEvents" | "observePatioPayment"> | undefined>;
  readonly resolveReference: NonNullable<ReconcileDeps["resolveImpoundPaymentReference"]>;
  readonly composeSettlement: (runner: Runner, onApplied: () => void) => ImpoundSettlementPort;
  readonly now?: () => Date;
};

const NO_RECEIPT = "00000000-0000-0000-0000-000000000000";
const RESOURCE_ID = /^(?:cs|pi)_[A-Za-z0-9_-]+$/;
const CAPTURE_TYPES = new Set(["payment_intent.succeeded", "charge.succeeded", "charge.captured", "charge.updated"]);
const MAX_CAPTURE_CANDIDATES = 5;
const pending = { status: "pending_reconciliation" } as const;
const confirmed = { status: "confirmed" } as const;
const logger = createLogger();

export function requeryUnavailable() {
  return new ImpoundPaymentError(503, "ONLINE_PAYMENT_UNAVAILABLE", "requery_unavailable", "Payment requery is unavailable.");
}

function belongsTo(read: OnlinePaymentReading | undefined, intent: ImpoundPaymentIntent): read is OnlinePaymentReading {
  return !!read && read.intent.tenantId === intent.tenantId && read.intent.id === intent.id &&
    read.intent.processId === intent.processId && read.intent.provider === stripe && read.ref?.provider === stripe &&
    sameAccount(intent.account, read.intent.account) && sameAccount(intent.account, read.ref.account);
}

function resourceId(read: OnlinePaymentReading) {
  return read.intent.externalChargeId || read.ledger?.providerChargeId || read.ref?.externalChargeId;
}

function scopedRunner(runner: Runner, intent: ImpoundPaymentIntent, target: PatioEventTarget, assertYard: AssertYard): Runner {
  return {
    run: (tenantId, work) => runner.run(tenantId, unit => work({
      ...unit,
      async findProcessForUpdate(tenant, processId) {
        if (tenant !== intent.tenantId || processId !== intent.processId) return undefined;
        const process = await unit.findProcessForUpdate(tenant, processId);
        if (process) assertYard(process.yardId);
        return process;
      },
      onlinePayments: {
        ...unit.onlinePayments,
        // Prisma store methods live on its prototype. Override only read and keep the original receiver.
        read: async (lookup, lock) => {
          const read = await unit.onlinePayments.read(lookup, lock);
          return belongsTo(read, intent) && resourceId(read) === target.resourceId ? read : undefined;
        },
        isPeriodOpen: unit.onlinePayments.isPeriodOpen.bind(unit.onlinePayments),
        saveReceipt: unit.onlinePayments.saveReceipt.bind(unit.onlinePayments),
        readActNumber: unit.onlinePayments.readActNumber.bind(unit.onlinePayments),
        incrementAct: unit.onlinePayments.incrementAct.bind(unit.onlinePayments),
        saveIntent: unit.onlinePayments.saveIntent.bind(unit.onlinePayments),
        appendTrail: unit.onlinePayments.appendTrail.bind(unit.onlinePayments),
        ...(unit.onlinePayments.lockPayoutObligation
          ? { lockPayoutObligation: unit.onlinePayments.lockPayoutObligation.bind(unit.onlinePayments) }
          : {}),
        ...(unit.onlinePayments.projectStripeFee
          ? { projectStripeFee: unit.onlinePayments.projectStripeFee.bind(unit.onlinePayments) }
          : {}),
      },
    })),
  };
}

export function createImpoundPaymentRequery(deps: RequeryDeps): ImpoundPaymentRequery {
  return async (intent, revalidateScope) => {
    const provider = intent.provider === stripe ? await deps.resolvePort() : undefined;
    if (!provider?.listPatioEvents || !provider.observePatioPayment) throw requeryUnavailable();

    const externalReference = "patio:" + intent.id;
    const resolveReference: RequeryDeps["resolveReference"] = async ref => {
      if (ref !== externalReference) return null;
      const resolved = await deps.resolveReference(ref);
      return resolved?.tenantId === intent.tenantId && resolved.intentId === intent.id ? resolved : null;
    };
    if (!await resolveReference(externalReference)) return pending;
    const readBindings = () => deps.runner.run(intent.tenantId, async unit => {
      const reads: OnlinePaymentReading[] = [];
      for (const method of intent.methods) {
        const read = await unit.onlinePayments.read({ intentId: intent.id, receiptId: NO_RECEIPT, provider: stripe, method }, false);
        if (belongsTo(read, intent)) reads.push(read);
      }
      return reads;
    });
    const bindings = await readBindings();
    const resources = new Set(bindings.map(resourceId).filter((id): id is string => !!id));
    const id = resources.size === 1 ? [...resources][0] : undefined;
    if (!id || !RESOURCE_ID.test(id)) return pending;

    const target = { externalReference, resourceId: id };
    const through = deps.now?.() ?? new Date();
    const from = new Date(Math.max(+intent.createdAt, +through - RECOVERY_WINDOW_MS));
    if (from > through) return pending;
    let observation: Extract<PatioPaymentObservation, { status: "confirmed" }> | undefined;
    try {
      // One bounded page in the request. Subsequent pages belong to the recovery agenda.
      const page = await provider.listPatioEvents({ ...target, from, through });
      const candidates = page.events.filter(event => CAPTURE_TYPES.has(event.kind))
        .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
      for (const candidate of candidates.slice(0, MAX_CAPTURE_CANDIDATES)) {
        const observed = await provider.observePatioPayment(target, candidate.eventId);
        if (observed.status === "confirmed" && observed.event.eventId === candidate.eventId) {
          observation = observed;
          break;
        }
      }
    } catch (error) {
      if (error instanceof BillingHttpError && error.code === "provider_validation") return pending;
      if (error instanceof BillingHttpError && error.statusCode === 503) throw requeryUnavailable();
      throw error;
    }
    if (!observation) return pending;

    const assertYard = await revalidateScope();
    const { event, charge } = observation;
    // Use the authenticated observation to feed the existing ingress, which rechecks the persisted
    // binding and deduplicates on the original evt_ before the worker's reconciler applies it.
    const ingress = createPatioRecoveryIngress({
      events: deps.events, now: deps.now, resolveReference,
      readBinding: async () => (await readBindings()).find(binding => resourceId(binding) === id) ?? null,
      port: { readPatioEvent: async (requested, eventId) =>
        requested.resourceId === id && requested.externalReference === externalReference && eventId === event.eventId ? event : null },
    });
    const received = await ingress({ externalReference, externalEventId: event.eventId });
    if (received.kind !== "created" && received.kind !== "replay") return pending;

    const receipt = await deps.events.find(stripe, event.eventId);
    if (!receipt) return pending;
    const resourceIdOnReceipt = receipt.externalResourceId;
    // A webhook can precede recovery and identify the same Checkout capture by PaymentIntent.
    if (resourceIdOnReceipt !== id && !(id.startsWith("cs_") && charge.raw.id === id &&
      charge.raw.providerSessionId === id && resourceIdOnReceipt === event.providerIntentId &&
      charge.raw.providerIntentId === resourceIdOnReceipt && resourceIdOnReceipt?.startsWith("pi_") &&
      receipt.externalReference === externalReference &&
      (!receipt.resolvedTenantId || receipt.resolvedTenantId === intent.tenantId))) return pending;
    let applied = receipt.status === "processed" && receipt.resolvedTenantId === intent.tenantId;
    const impoundPayments = deps.composeSettlement(scopedRunner(deps.runner, intent, target, assertYard), () => { applied = true; });
    let reconciled = false;
    try {
      reconciled = (await reconcileWebhookEvent({
        events: deps.events, refs: deps.refs, settlement: deps.settlement, ports: {},
        patioPorts: { [stripe]: {
          ...provider,
          async getCharge(resource, context) {
            if (resource !== resourceIdOnReceipt || context?.externalReference !== externalReference || context.externalEventId !== event.eventId) {
              throw new Error("Requery received an unrelated reconciliation request.");
            }
            return resource === id ? charge : { ...charge, raw: { ...charge.raw, id: resource } };
          },
        } },
        resolveImpoundPaymentReference: resolveReference,
        impoundPayments,
      }, { provider: stripe, externalEventId: event.eventId })) === "settled"; // M-07: shared worker reconciliation
    } catch (error) {
      if (!applied) throw error;
      // The global event can be replayed by the worker if projection or status recording failed.
      logger.warn("Patio payment applied with webhook reconciliation still pending.");
    }

    if (!reconciled && !applied) return pending;
    if (!intent.publicPrincipalId) return confirmed;

    // A processed capture can still be held without settling the underlying debt.
    try {
      const bindings = await readBindings();
      const settled = bindings.some(({ intent: current }) =>
        current.publicPrincipalId === intent.publicPrincipalId && current.status === "settled" && current.appliedCents > 0);
      return settled ? confirmed : pending;
    } catch {
      logger.warn("Public patio payment status could not be read after reconciliation.");
      return pending;
    }
  };
}
