import { BillingHttpError, ProviderRateLimitedError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PatioEventPage, PatioEventSearch } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { createPatioRecoveryIngress } from "../subscription-billing/webhooks/patio-recovery-ingress.js";
import type { reconcileWebhookEvent } from "../subscription-billing/webhooks/reconcile.service.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";
import {
  RECOVERY_FINAL_RETRIES, RECOVERY_SCAN_START, RECOVERY_PAGES_PER_CLAIM, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS,
  type RecoveryClaim, type RecoveryRepository, type RecoveryReviewReason,
} from "./impound-payment.recovery.js";

export type PatioRecoveryTickDeps = Readonly<{
  repo: RecoveryRepository;
  now: () => Date;
  listEvents(input: PatioEventSearch): Promise<PatioEventPage>;
  ingest: ReturnType<typeof createPatioRecoveryIngress>;
  reconcile: (input: Parameters<typeof reconcileWebhookEvent>[1]) => ReturnType<typeof reconcileWebhookEvent>;
  readIntent(claim: RecoveryClaim): Promise<{ status: ImpoundPaymentIntent["status"]; feeConfirmed: boolean } | null>;
}>;

async function recoverClaim(deps: PatioRecoveryTickDeps, claim: RecoveryClaim, deadline: number) {
  // A próxima fatia atende B. Devolvê-la com o mesmo prazo bloquearia A atrás dela.
  if (claim.kind === "B") return deps.repo.finish(claim, { kind: "retry" });

  const outOfTime = () => +deps.now() >= Math.min(deadline, +claim.leaseUntil);
  const release = () => deps.repo.finish(claim, { kind: "release" });
  const through = claim.scan?.through ?? deps.now();
  const from = claim.scan?.from ?? new Date(Math.max(+claim.createdAt, +through - RECOVERY_WINDOW_MS));
  let after = claim.scan?.cursor ?? null;
  let checkpoint = claim.scan ?? undefined;
  const finalRead = through >= claim.watchUntil;
  const delay = (retryAfterMs?: number) => retryAfterMs === undefined ? {} : { retryAfterMs };
  const rescan = (retryAfterMs?: number) => deps.repo.finish(claim, { kind: "rescan", ...delay(retryAfterMs) });
  const retry = (reason: RecoveryReviewReason = "event_unproven", retryAfterMs?: number) => {
    if (finalRead && claim.attempts >= RECOVERY_FINAL_RETRIES) {
      return deps.repo.finish(claim, { kind: "review", reason });
    }
    if (!finalRead && deps.now() >= claim.watchUntil) return rescan(retryAfterMs);
    return deps.repo.finish(claim, {
      kind: "retry",
      ...delay(retryAfterMs),
      scanPhase: finalRead ? "final" : "watch",
      ...(checkpoint ? { scan: checkpoint } : {}),
    });
  };
  let readingProvider = false;

  if (outOfTime()) return release();
  if (finalRead && !checkpoint) {
    // Fixa a janela final e inicia um orçamento de retentativas próprio,
    // inclusive se o provedor falhar antes de devolver a primeira página.
    const start = { cursor: RECOVERY_SCAN_START, from, through };
    if (!await deps.repo.checkpointPage(claim, start, null)) return false;
    checkpoint = start;
    after = start.cursor;
    claim = { ...claim, attempts: 0 };
  }

  try {
    // LER. Só o prefixo vazio pode ser descartado. O restante precisa ser
    // relido em caso de queda, pois o checkpoint não armazena os eventos.
    const events: PatioEventPage["events"][number][] = [];
    for (let pageNumber = 1; ; pageNumber++) {
      if (outOfTime()) return release();
      readingProvider = true;
      const page = await deps.listEvents({
        externalReference: claim.externalReference,
        resourceId: claim.resourceId,
        from,
        through,
        ...(after && after !== RECOVERY_SCAN_START ? { cursor: after } : {}),
      });
      readingProvider = false;
      events.push(...page.events);
      if (!page.nextCursor) break;
      if (page.nextCursor === after) return retry("provider_unavailable");
      if (!events.length) {
        const scan = { cursor: page.nextCursor, from, through };
        if (!await deps.repo.checkpointPage(claim, scan, after)) return false;
        checkpoint = scan;
        if (pageNumber >= RECOVERY_PAGES_PER_CLAIM) return deps.repo.finish(claim, { kind: "page", scan });
      }
      after = page.nextCursor;
    }

    // DECIDIR. A ordem do provedor pode trazer a captura antes do incremento.
    if (outOfTime()) return release();
    if (events.length && !checkpoint) {
      const start = { cursor: RECOVERY_SCAN_START, from, through };
      if (!await deps.repo.checkpointPage(claim, start, null)) return false;
      checkpoint = start;
    }
    events.sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
    const ingested: string[] = [];
    for (const event of events) {
      if (outOfTime()) return release();
      const result = await deps.ingest({ externalReference: claim.externalReference, externalEventId: event.eventId });
      if ("externalEventId" in result) ingested.push(result.externalEventId);
    }
    if (ingested.length !== events.length) return retry();
    let pending = false;
    for (const externalEventId of ingested) {
      if (outOfTime()) return release();
      const result = await deps.reconcile({ provider: "stripe", externalEventId });
      pending ||= result !== "settled" && result !== "no_op";
    }
    if (outOfTime()) return release();
    const intent = await deps.readIntent(claim);
    if (outOfTime()) return release();
    if (!intent || pending) return retry();
    const resumed = claim.scan && claim.scan.cursor !== RECOVERY_SCAN_START;
    if ((events.length || resumed) && intent.status === "settled") {
      if (intent.feeConfirmed) return deps.repo.finish(claim, { kind: "close" });
      return deps.repo.finish(claim, { kind: "handoff", completed: { from, through } });
    }
    if (!finalRead) {
      if (deps.now() >= claim.watchUntil) return rescan();
      return deps.repo.finish(claim, { kind: "retry", scanPhase: "watch" });
    }
    if (events.length) return retry();
    const outsideRetention = Math.max(+from, +deps.now() - RECOVERY_WINDOW_MS) > +claim.createdAt;
    return deps.repo.finish(claim, {
      kind: "review", reason: outsideRetention ? "event_outside_retention" : "event_unproven",
    });
  } catch (error) {
    if (error instanceof ProviderRateLimitedError) return retry("provider_unavailable", error.retryAfterMs);
    await retry(readingProvider || error instanceof BillingHttpError ? "provider_unavailable" : "event_unproven");
    throw error;
  }
}

export async function runPatioRecoveryTick(deps: PatioRecoveryTickDeps, tenantIds: readonly string[], tenantCursor?: string) {
  const deadline = +deps.now() + RECOVERY_TICK_BUDGET_MS;
  const ordered = [...new Set(tenantIds)].sort();
  const failures: Array<{ tenantId: string; error: unknown }> = [];
  let first = tenantCursor === undefined ? 0 : Math.max(0, ordered.findIndex(tenantId => tenantId > tenantCursor));
  if (tenantCursor === undefined && deps.repo.oldestDue) {
    let oldest = Infinity;
    // Reserve a maior parte da primeira rodada para consumir as próprias referências.
    const discoveryDeadline = deadline - RECOVERY_TICK_BUDGET_MS * 0.9;
    for (const [index, tenantId] of ordered.entries()) {
      if (+deps.now() >= discoveryDeadline) break;
      try {
        const dueAt = await deps.repo.oldestDue(tenantId);
        if (dueAt && +dueAt < oldest) {
          oldest = +dueAt;
          first = index;
        }
      } catch (error) {
        failures.push({ tenantId, error });
      }
    }
  }
  const tenants = [...ordered.slice(first), ...ordered.slice(0, first)];
  let lastVisited = tenantCursor;
  let claims = 0;
  for (const tenantId of tenants) {
    if (claims >= RECOVERY_PER_TICK || +deps.now() >= deadline) break;
    lastVisited = tenantId;
    try {
      await deps.repo.rearm(tenantId);
      for (let i = 0; i < RECOVERY_PER_TENANT && claims < RECOVERY_PER_TICK && +deps.now() < deadline; i++) {
        const claim = await deps.repo.claimNext(tenantId);
        if (!claim) break;
        claims++;
        await recoverClaim(deps, claim, deadline);
      }
    } catch (error) {
      failures.push({ tenantId, error });
    }
  }
  return { claims, tenantCursor: lastVisited, failures };
}
