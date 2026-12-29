import { BillingHttpError, ProviderRateLimitedError } from "../subscription-billing/providers/http/billing-errors.js";
import type { PatioEventPage, PatioEventSearch } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { createPatioRecoveryIngress } from "../subscription-billing/webhooks/patio-recovery-ingress.js";
import type { reconcileWebhookEvent } from "../subscription-billing/webhooks/reconcile.service.js";
import type { ImpoundPaymentIntent } from "./impound-payment.types.js";
import type { createPatioFeeRecovery } from "./impound-payment.recovery-fee.js";
import {
  RECOVERY_FINAL_RETRIES, RECOVERY_OVERDUE_GRACE_MS, RECOVERY_SCAN_READ, RECOVERY_SCAN_START, RECOVERY_PAGES_PER_CLAIM, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS,
  recoverySchedule, type RecoveryClaim, type RecoveryRepository, type RecoveryReviewReason, type RecoveryScan, type RecoveryScanEvent,
} from "./impound-payment.recovery.js";

export type PatioRecoveryTickDeps = Readonly<{
  repo: RecoveryRepository;
  now: () => Date;
  listEvents(input: PatioEventSearch): Promise<PatioEventPage>;
  ingest: ReturnType<typeof createPatioRecoveryIngress>;
  reconcile: (input: Parameters<typeof reconcileWebhookEvent>[1]) => ReturnType<typeof reconcileWebhookEvent>;
  readIntent(claim: RecoveryClaim): Promise<{ status: ImpoundPaymentIntent["status"]; feeConfirmed: boolean } | null>;
  repairFee?: ReturnType<typeof createPatioFeeRecovery>;
}>;

/**
 * Posição de aplicação. Um evento que não avançou só volta à fila depois que outro foi aplicado,
 * pois é isso que pode ter mudado o resultado dele. Sem próximo, a aplicação está completa.
 */
function nextEvent(
  events: readonly RecoveryScanEvent[],
  eligible: (event: RecoveryScanEvent) => boolean = () => true,
): RecoveryScanEvent | undefined {
  const applied = events.filter(event => event.applied).length;
  const order = (left: RecoveryScanEvent, right: RecoveryScanEvent) =>
    (left.tried ?? -1) - (right.tried ?? -1) || Number(!!left.received) - Number(!!right.received) ||
    Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
  return events.filter(event => !event.applied && (event.tried ?? -1) < applied && eligible(event))
    .reduce<RecoveryScanEvent | undefined>((best, event) => best && order(best, event) <= 0 ? best : event, undefined);
}

/**
 * LER todas as páginas, APLICAR evento a evento e só então DECIDIR.
 * Cada passo grava a própria posição, e toda posse dá ao menos um passo antes de olhar o relógio.
 * Um evento listado só é esquecido depois de aplicado: pausar, retomar ou abrir outra leitura o leva junto.
 */
async function recoverClaim(deps: PatioRecoveryTickDeps, claim: RecoveryClaim, deadline: number) {
  if (claim.kind === "B") {
    return deps.repairFee ? deps.repairFee(claim, deadline) : deps.repo.finish(claim, { kind: "retry" });
  }

  const outOfTime = () => +deps.now() >= Math.min(deadline, +claim.leaseUntil);
  // Uma leitura aberta antes do prazo, ainda sem página, só carrega eventos: a janela é a de agora.
  const opening = !claim.scan || (claim.scan.cursor === RECOVERY_SCAN_START && claim.scan.through < claim.watchUntil);
  const through = opening ? deps.now() : claim.scan!.through;
  const from = opening ? new Date(Math.max(+claim.createdAt, +through - RECOVERY_WINDOW_MS)) : claim.scan!.from;
  const finalRead = through >= claim.watchUntil;
  let scan: RecoveryScan | null = claim.scan && { ...claim.scan, from, through };
  let working: RecoveryScanEvent | undefined;
  let moved = false;
  let replaced = false;

  const exhausted = () => claim.attempts >= RECOVERY_FINAL_RETRIES;
  // Só avanço real renova as tentativas da leitura final. Fora dela, a espera continua crescendo.
  const advanced = () => {
    moved = true;
    if (finalRead) claim = { ...claim, attempts: 0 };
  };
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
  const untried = ({ tried: _tried, ...event }: RecoveryScanEvent): RecoveryScanEvent => event;
  const later = (retryAfterMs?: number) => retryAfterMs === undefined ? {} : { retryAfterMs };
  // Abrir outra leitura descarta a janela, nunca um evento que ainda não foi aplicado.
  const reread = (kind: "rescan" | "retry", retryAfterMs?: number) => {
    const events = scan?.events?.filter(event => !event.applied).map(untried);
    return deps.repo.finish(claim, {
      kind, ...later(retryAfterMs), ...(kind === "retry" ? { scanPhase: "watch" as const } : {}),
      ...(events?.length ? { scan: { ...scan!, cursor: RECOVERY_SCAN_START, events }, after: scan!.cursor } : {}),
    });
  };
  const retryTiming = () => {
    const overdue = !finalRead && deps.now() >= claim.watchUntil;
    // Depois do prazo, a espera longa da vigilância poderia deixar o evento sair da retenção.
    const holder = overdue ? { ...claim, attempts: Math.min(claim.attempts, RECOVERY_FINAL_RETRIES) } : claim;
    const scanPhase = finalRead || overdue ? "final" as const : "watch" as const;
    return { overdue, holder, scanPhase };
  };
  const retry = (reason: RecoveryReviewReason = "event_unproven", retryAfterMs?: number, mayGiveUp = true) => {
    const events = scan?.events;
    const read = scan?.cursor === RECOVERY_SCAN_READ;
    const applicable = !!nextEvent(events ?? []);
    const { overdue, holder, scanPhase } = retryTiming();
    if (mayGiveUp && !applicable) {
      if (finalRead && exhausted()) return deps.repo.finish(claim, { kind: "review", reason });
      // A leitura antiga tem uma nova chance depois do prazo. Parada de novo, dá lugar à final.
      if (overdue && !moved && +deps.now() >= +claim.watchUntil + RECOVERY_OVERDUE_GRACE_MS) {
        replaced = true;
        return reread("rescan", retryAfterMs);
      }
    }
    // Todos já tiveram a vez: a próxima tentativa recomeça pelos que faltam, nunca pelos aplicados.
    const resumed = scan && events && read && !applicable ? { ...scan, events: events.map(untried) } : scan;
    return deps.repo.finish(holder, {
      kind: "retry", ...later(retryAfterMs), scanPhase, ...(resumed ? { scan: resumed } : {}),
    });
  };
  // Aplica todos os que têm vez. O recibo da ingestão impede repetir o efeito se a posse cair antes de gravar a posição.
  const applyListed = async (beforeNextPage = false, retryAt?: Date): Promise<"done" | boolean> => {
    const eligible = (event: RecoveryScanEvent) => {
      if (retryAt) return Date.parse(event.occurredAt) + RECOVERY_WINDOW_MS <= +retryAt;
      if (!beforeNextPage || !event.received) return true;
      const nextCheckAt = recoverySchedule({ kind: "page", scan: scan! }, claim.attempts, deps.now(), claim.watchUntil).nextCheckAt!;
      // A conciliação também reconsulta o evt_ na Stripe. Antecipe-a se a prova expira antes da próxima página.
      return Date.parse(event.occurredAt) + RECOVERY_WINDOW_MS <= +nextCheckAt;
    };
    const nextCandidate = () => nextEvent(scan?.events ?? [], eligible);
    for (let event = nextCandidate(); event; event = nextCandidate()) {
      // No 429, a prova urgente já listada pode vencer durante a espera. A posse ainda limita o resgate.
      if (+deps.now() >= +claim.leaseUntil) return false;
      working = event;
      let next: RecoveryScan;
      let progressed: boolean;
      if (event.received) {
        progressed = await deps.reconcile({ provider: "stripe", externalEventId: event.eventId }) !== "pending_reconciliation";
        next = progressed ? place(event, { applied: true }) : setAside(event);
      } else {
        progressed = "externalEventId" in
          await deps.ingest({ externalReference: claim.externalReference, externalEventId: event.eventId });
        next = progressed ? place(event, { received: true }) : setAside(event);
      }
      working = undefined;
      if (progressed) advanced();
      if (!await save(next)) return false;
      if (!beforeNextPage && outOfTime()) return deps.repo.finish(claim, { kind: "release" });
    }
    return "done";
  };
  let readingProvider = false;
  let salvaging = false;

  try {
    if (finalRead && opening) {
      // Fixa a janela final e o orçamento de tentativas próprio, inclusive se o provedor falhar na primeira página.
      advanced();
      const carried = scan?.events;
      if (!await save({ cursor: RECOVERY_SCAN_START, from, through, ...(carried ? { events: carried } : {}) })) return false;
    }

    // Leitura que insiste em falhar não segura o que já foi listado: aplique isso antes de ler de novo.
    if (exhausted() && scan && scan.cursor !== RECOVERY_SCAN_READ) {
      salvaging = true;
      const applied = await applyListed();
      if (applied !== "done") return applied;
      salvaging = false;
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
      for (const { eventId, occurredAt } of page.events) {
        if (!found.has(eventId)) found.set(eventId, { eventId, occurredAt });
      }
      const next: RecoveryScan = {
        cursor: page.nextCursor ?? RECOVERY_SCAN_READ, from, through, ...(found.size ? { events: [...found.values()] } : {}),
      };
      advanced();
      if (!await save(next)) return false;
      if (outOfTime() || (page.nextCursor && pages >= RECOVERY_PAGES_PER_CLAIM)) {
        // A pausa adia as próximas páginas. Os candidatos já lidos passam pelo ingresso nesta posse.
        const authenticated = await applyListed(true);
        if (authenticated !== "done") return authenticated;
        return await deps.repo.finish(claim, { kind: "page", scan: scan! });
      }
    }

    // APLICAR.
    const applied = await applyListed();
    if (applied !== "done") return applied;

    // DECIDIR. Leitura e aplicação completas; pendência restante nunca vira confirmação.
    const events: readonly RecoveryScanEvent[] = scan?.events ?? [];
    const intent = await deps.readIntent(claim);
    if (!intent) return await retry();
    // A leitura final pode já não listar o que uma leitura anterior aplicou.
    if ((events.length || finalRead) && events.every(event => event.applied) && intent.status === "settled") {
      return await deps.repo.finish(claim, intent.feeConfirmed ? { kind: "close" } : { kind: "handoff", completed: { from, through } });
    }
    // Tudo entrou e o pagamento foi devolvido por inteiro: não há recebimento a confirmar nem o que conferir.
    if (events.length && events.every(event => event.applied) && intent.status === "reversed") {
      return await deps.repo.finish(claim, { kind: "close" });
    }
    if (!finalRead) return await reread(deps.now() >= claim.watchUntil ? "rescan" : "retry");
    if (events.length) return await retry();
    const outsideRetention = Math.max(+from, +deps.now() - RECOVERY_WINDOW_MS) > +claim.createdAt;
    return await deps.repo.finish(claim, {
      kind: "review", reason: outsideRetention ? "event_outside_retention" : "event_unproven",
    });
  } catch (error) {
    if (error instanceof ProviderRateLimitedError && readingProvider && scan?.events?.length) {
      const { holder, scanPhase } = retryTiming();
      const { retryAfterMs } = error;
      const { nextCheckAt } = recoverySchedule(
        { kind: "retry", scanPhase, retryAfterMs }, holder.attempts, deps.now(), claim.watchUntil,
      );
      // A próxima página respeita Retry-After. Uma prova já listada pode vencer antes dela.
      try {
        const applied = await applyListed(true, nextCheckAt!);
        if (applied !== "done") return applied;
      } catch (applyError) {
        if (working && claim.attempts > 0) scan = setAside(working);
        const retryAfter = applyError instanceof ProviderRateLimitedError
          ? Math.max(retryAfterMs, applyError.retryAfterMs)
          : retryAfterMs;
        await retry("provider_unavailable", retryAfter, false);
        if (applyError instanceof ProviderRateLimitedError) return false;
        throw applyError;
      }
    }
    // Uma queda isolada mantém a ordem cronológica. Se repetir, o evento cede a vez para não segurar os seguintes.
    if (working && claim.attempts > 0) scan = setAside(working);
    // Falha ao aplicar o que já foi lido não encerra a leitura, que ainda nem foi tentada nesta batida.
    if (error instanceof ProviderRateLimitedError) return retry("provider_unavailable", error.retryAfterMs, !salvaging);
    await retry(readingProvider || error instanceof BillingHttpError ? "provider_unavailable" : "event_unproven", undefined, !salvaging);
    // A leitura final já está vencida e começa nesta mesma batida. Se o provedor seguir fora, é ela que acusa.
    if (!replaced) throw error;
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
      await deps.repo.notifyReviews?.(tenantId);
    } catch (error) {
      failures.push({ tenantId, error });
    }
  }
  return { claims, tenantCursor: lastVisited, failures };
}
