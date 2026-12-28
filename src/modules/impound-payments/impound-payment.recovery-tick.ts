import { ProviderRateLimitedError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PatioEventPage, PatioEventSearch } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { createPatioRecoveryIngress } from "../subscription-billing/webhooks/patio-recovery-ingress.js";
import type { reconcileWebhookEvent } from "../subscription-billing/webhooks/reconcile.service.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";
import {
  RECOVERY_SCAN_START, RECOVERY_PAGES_PER_CLAIM, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS,
  type RecoveryClaim, type RecoveryOutcome, type RecoveryRepository,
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
  const retry = (retryAfterMs?: number) => deps.repo.finish(claim, {
    kind: "retry",
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(checkpoint ? { scan: checkpoint } : {}),
  });
  let pending = false;
  let confirmed = false;

  try {
    for (let pageNumber = 1; pageNumber <= RECOVERY_PAGES_PER_CLAIM; pageNumber++) {
      if (outOfTime()) return release();
      if (deps.now() >= claim.watchUntil) break;
      const page = await deps.listEvents({
        externalReference: claim.externalReference,
        resourceId: claim.resourceId,
        from,
        through,
        ...(after && after !== RECOVERY_SCAN_START ? { cursor: after } : {}),
      });
      const ingested: string[] = [];
      const ordered = [...page.events].sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
      for (const event of ordered) {
        if (outOfTime()) return release();
        const result = await deps.ingest({ externalReference: claim.externalReference, externalEventId: event.eventId });
        if ("externalEventId" in result) ingested.push(result.externalEventId);
      }
      if (ingested.length !== ordered.length) return retry();
      if (ingested.length && !checkpoint) {
        // Grava de onde reler antes de aplicar o primeiro efeito. O cursor que
        // avança para outra página só é gravado após a reconciliação.
        const start = { cursor: RECOVERY_SCAN_START, from, through };
        if (!await deps.repo.checkpointPage(claim, start, null)) return false;
        checkpoint = start;
        after = start.cursor;
      }
      for (const externalEventId of ingested) {
        if (outOfTime()) return release();
        const result = await deps.reconcile({ provider: "stripe", externalEventId });
        confirmed ||= result === "settled" || result === "no_op";
        pending ||= result !== "settled" && result !== "no_op";
      }
      if (outOfTime()) return release();
      const intent = await deps.readIntent(claim);
      if (outOfTime()) return release();
      // A página com evento não comprovado deve poder ser relida integralmente.
      if (!intent) return retry();

      if (!page.nextCursor) {
        const resumed = claim.scan && claim.scan.cursor !== RECOVERY_SCAN_START;
        if ((confirmed || resumed) && !pending && intent.status === "settled") {
          if (intent.feeConfirmed) return deps.repo.finish(claim, { kind: "close" });
          // O próprio F1a volta a selecionar pela prova do ato se faltar a tarifa.
          return deps.repo.finish(claim, { kind: "handoff", completed: { from, through } });
        }
        break;
      }

      const scan = { cursor: page.nextCursor, from, through };
      if (!await deps.repo.checkpointPage(claim, scan, after)) return false;
      checkpoint = scan;
      after = scan.cursor;
      if (pageNumber === RECOVERY_PAGES_PER_CLAIM) return deps.repo.finish(claim, { kind: "page", scan });
    }
  } catch (error) {
    if (error instanceof ProviderRateLimitedError) {
      return retry(error.retryAfterMs);
    }
    await retry();
    throw error;
  }

  const outcome: RecoveryOutcome = deps.now() >= claim.watchUntil
    ? { kind: "review", reason: from > claim.createdAt && !confirmed ? "event_outside_retention" : "event_unproven" }
    : { kind: "retry" };
  return deps.repo.finish(claim, outcome);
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
