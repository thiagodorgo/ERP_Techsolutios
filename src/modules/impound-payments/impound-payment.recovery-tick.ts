import { BillingHttpError, ProviderRateLimitedError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PatioEventPage, PatioEventSearch } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { createPatioRecoveryIngress } from "../subscription-billing/webhooks/patio-recovery-ingress.js";
import type { reconcileWebhookEvent } from "../subscription-billing/webhooks/reconcile.service.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";
import {
  RECOVERY_FINAL_RETRIES, RECOVERY_SCAN_READ, RECOVERY_SCAN_START, RECOVERY_PAGES_PER_CLAIM, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS,
  type RecoveryClaim, type RecoveryRepository, type RecoveryReviewReason, type RecoveryScan, type RecoveryScanEvent,
} from "./impound-payment.recovery.js";

export type PatioRecoveryTickDeps = Readonly<{
  repo: RecoveryRepository;
  now: () => Date;
  listEvents(input: PatioEventSearch): Promise<PatioEventPage>;
  ingest: ReturnType<typeof createPatioRecoveryIngress>;
  reconcile: (input: Parameters<typeof reconcileWebhookEvent>[1]) => ReturnType<typeof reconcileWebhookEvent>;
  readIntent(claim: RecoveryClaim): Promise<{ status: ImpoundPaymentIntent["status"]; feeConfirmed: boolean } | null>;
}>;

/**
 * Posição de aplicação. Um evento que não avançou só volta à fila depois que outro foi aplicado,
 * pois é isso que pode ter mudado o resultado dele. Sem próximo, a aplicação está completa.
 */
function nextEvent(events: readonly RecoveryScanEvent[]): RecoveryScanEvent | undefined {
  const applied = events.filter(event => event.applied).length;
  const order = (left: RecoveryScanEvent, right: RecoveryScanEvent) =>
    (left.tried ?? -1) - (right.tried ?? -1) || Number(!!left.received) - Number(!!right.received) ||
    Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
  return events.filter(event => !event.applied && (event.tried ?? -1) < applied)
    .reduce<RecoveryScanEvent | undefined>((best, event) => best && order(best, event) <= 0 ? best : event, undefined);
}

/**
 * LER todas as páginas, APLICAR evento a evento e só então DECIDIR.
 * Cada passo grava a própria posição, e toda posse dá ao menos um passo antes de olhar o relógio.
 */
async function recoverClaim(deps: PatioRecoveryTickDeps, claim: RecoveryClaim, deadline: number) {
  // A próxima fatia atende B. Devolvê-la com o mesmo prazo bloquearia A atrás dela.
  if (claim.kind === "B") return deps.repo.finish(claim, { kind: "retry" });

  const outOfTime = () => +deps.now() >= Math.min(deadline, +claim.leaseUntil);
  const through = claim.scan?.through ?? deps.now();
  const from = claim.scan?.from ?? new Date(Math.max(+claim.createdAt, +through - RECOVERY_WINDOW_MS));
  const finalRead = through >= claim.watchUntil;
  let scan = claim.scan;
  let working: RecoveryScanEvent | undefined;

  // Só avanço real renova as tentativas da leitura final. Fora dela, a espera continua crescendo.
  const advanced = () => { if (finalRead) claim = { ...claim, attempts: 0 }; };
  const save = async (next: RecoveryScan) => {
    if (!await deps.repo.checkpointPage(claim, next, scan?.cursor ?? null)) return false;
    scan = next;
    return true;
  };
  const place = (event: RecoveryScanEvent, step: Omit<RecoveryScanEvent, "eventId" | "occurredAt">): RecoveryScan => ({
    ...scan!, events: scan!.events!.map(item => item.eventId === event.eventId
      ? { eventId: item.eventId, occurredAt: item.occurredAt, ...(item.received ? { received: true } : {}), ...step }
      : item),
  });
  const setAside = (event: RecoveryScanEvent) =>
    place(event, { tried: scan!.events!.filter(item => item.applied).length });
  const later = (retryAfterMs?: number) => retryAfterMs === undefined ? {} : { retryAfterMs };
  const retry = (reason: RecoveryReviewReason = "event_unproven", retryAfterMs?: number) => {
    const events = scan?.events;
    const applicable = scan?.cursor === RECOVERY_SCAN_READ && !!events && !!nextEvent(events);
    if (finalRead && !applicable && claim.attempts >= RECOVERY_FINAL_RETRIES) {
      return deps.repo.finish(claim, { kind: "review", reason });
    }
    if (!finalRead && deps.now() >= claim.watchUntil) return deps.repo.finish(claim, { kind: "rescan", ...later(retryAfterMs) });
    // Todos já tiveram a vez: a próxima tentativa recomeça pelos que faltam, nunca pelos aplicados.
    const resumed = scan && events && !applicable
      ? { ...scan, events: events.map(({ tried: _tried, ...event }) => event) } : scan;
    return deps.repo.finish(claim, {
      kind: "retry", ...later(retryAfterMs), scanPhase: finalRead ? "final" : "watch", ...(resumed ? { scan: resumed } : {}),
    });
  };
  let readingProvider = false;

  try {
    if (finalRead && !scan) {
      // Fixa a janela final e o orçamento de tentativas próprio, inclusive se o provedor falhar na primeira página.
      advanced();
      if (!await save({ cursor: RECOVERY_SCAN_START, from, through })) return false;
    }

    // LER. Cada página grava o cursor seguinte e os eventos achados, na mesma janela.
    for (let pages = 1; scan?.cursor !== RECOVERY_SCAN_READ; pages++) {
      const after: string | null = scan?.cursor ?? null;
      readingProvider = true;
      const page = await deps.listEvents({
        externalReference: claim.externalReference,
        resourceId: claim.resourceId,
        from,
        through,
        ...(after && after !== RECOVERY_SCAN_START ? { cursor: after } : {}),
      });
      readingProvider = false;
      if (page.nextCursor && page.nextCursor === after) return await retry("provider_unavailable");
      const found = new Map<string, RecoveryScanEvent>(scan?.events?.map(event => [event.eventId, event]));
      for (const { eventId, occurredAt } of page.events) found.set(eventId, { eventId, occurredAt });
      const next: RecoveryScan = {
        cursor: page.nextCursor ?? RECOVERY_SCAN_READ, from, through, ...(found.size ? { events: [...found.values()] } : {}),
      };
      advanced();
      if (outOfTime() || (page.nextCursor && pages >= RECOVERY_PAGES_PER_CLAIM)) {
        return await deps.repo.finish(claim, { kind: "page", scan: next, after });
      }
      if (!await save(next)) return false;
    }

    // APLICAR. O recibo da ingestão impede repetir o efeito se a posse cair antes de gravar a posição.
    for (let event = nextEvent(scan.events ?? []); event; event = nextEvent(scan.events ?? [])) {
      working = event;
      let next: RecoveryScan;
      if (event.received) {
        const result = await deps.reconcile({ provider: "stripe", externalEventId: event.eventId });
        next = result === "pending_reconciliation" ? setAside(event) : place(event, { applied: true });
      } else {
        const result = await deps.ingest({ externalReference: claim.externalReference, externalEventId: event.eventId });
        next = "externalEventId" in result ? place(event, { received: true }) : setAside(event);
      }
      working = undefined;
      if (next.events!.some(item => item.eventId === event!.eventId && item.tried === undefined)) advanced();
      if (!await save(next)) return false;
      if (outOfTime()) return await deps.repo.finish(claim, { kind: "release" });
    }

    // DECIDIR. Leitura e aplicação completas; pendência restante nunca vira confirmação.
    const events = scan.events ?? [];
    const intent = await deps.readIntent(claim);
    if (!intent) return await retry();
    if (events.length && events.every(event => event.applied) && intent.status === "settled") {
      return await deps.repo.finish(claim, intent.feeConfirmed ? { kind: "close" } : { kind: "handoff", completed: { from, through } });
    }
    if (!finalRead) {
      return await deps.repo.finish(claim, deps.now() >= claim.watchUntil ? { kind: "rescan" } : { kind: "retry", scanPhase: "watch" });
    }
    if (events.length) return await retry();
    const outsideRetention = Math.max(+from, +deps.now() - RECOVERY_WINDOW_MS) > +claim.createdAt;
    return await deps.repo.finish(claim, {
      kind: "review", reason: outsideRetention ? "event_outside_retention" : "event_unproven",
    });
  } catch (error) {
    // Uma queda isolada mantém a ordem cronológica. Se repetir, o evento cede a vez para não segurar os seguintes.
    if (working && claim.attempts > 0) scan = setAside(working);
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
