import { FEDERAL_DEFAULTS } from "../jurisdiction/jurisdiction.defaults.js";
import type { ProcessNotification } from "../impound/impound.notifications.types.js";
import { auctionReferenceInstant, localWallClock } from "../../utils/local-calendar.js";

export { auctionReferenceInstant };

// Ω5P PR-12 — PREDICADOS PUROS do gate de elegibilidade ao leilão (I8/I6), formalização do ESTUDO §6 + §4.3. Zero
// I/O, testáveis por DI (espelha impound.notifications.ts / charge.accrual.ts). O auction.service os chama para
// computar as flags e as injeta em TransitionInputs; as guardas de impound.transitions são PURAS e só leem as flags.
//
// Tempo ABSOLUTO (enteredAt + prazo·24h em ms), DST-IMUNE por definição (24h são 24h), coerente com o rolling-24h
// federal do §5. SEM lib de data.

const MS_PER_DAY = 86_400_000;

// PISO LEGAL (CTB art. 328 / Lei 13.160/2015): a elegibilidade NUNCA pode ser encurtada abaixo do prazo federal
// (60d). Um perfil pode ALONGAR (auctionEligibleDay > 60) mas nunca reduzir — fecha o furo "admin zera
// auctionEligibleDay para leiloar antes de 60 dias". FEDERAL_DEFAULTS.auctionEligibleDay é a fonte única (=60).
export const AUCTION_MIN_ELIGIBLE_DAYS = FEDERAL_DEFAULTS.auctionEligibleDay;

// PISO 1 (prazo): a rodada de leilão só se abre em now >= enteredAt + max(auctionEligibleDay, 60)·24h. FAIL-CLOSED:
// enteredAt ausente (sem t0) OU prazo não-finito ⇒ NÃO elegível (jamais fabrica data). O max() deixa o perfil
// ALONGAR mas nunca encurtar abaixo do PISO federal.
export function isAuctionDeadlineReached(
  enteredAt: Date | undefined,
  auctionEligibleDay: number,
  now: Date,
): boolean {
  if (!enteredAt) return false; // fail-closed: sem t0, nunca elegível
  const deadlineMs = auctionDeadlineMs(enteredAt, auctionEligibleDay);
  return Number.isFinite(deadlineMs) && now.getTime() >= deadlineMs;
}

function auctionDeadlineMs(enteredAt: Date, auctionEligibleDay: number): number {
  const profileDays = Number.isFinite(auctionEligibleDay) ? auctionEligibleDay : 0;
  const eligibleDay = Math.max(profileDays, AUCTION_MIN_ELIGIBLE_DAYS);
  return enteredAt.getTime() + eligibleDay * MS_PER_DAY;
}

export type AuctionNoticeTermCandidate = {
  readonly enteredAt?: Date | null;
  readonly ownerArAt?: Date;
  readonly registeredNotice?: boolean;
  readonly auctionEligibleDay: number;
};

export function hasRegisteredOwnerNotice(notifications: readonly ProcessNotification[]): boolean {
  return notifications.some((notification) => {
    if (notification.kind !== "OWNER_INITIAL") return false;
    if (notification.status === "WAIVED") return Boolean(notification.reason?.trim());
    return notification.status === "ISSUED" &&
      (notification.channel === "EDICT" || notification.channel === "IN_PERSON");
  });
}

type AuctionNoticeTermReason = "owner_notice_missing" | "deadline_not_reached";

function auctionNoticeTermStart(
  candidate: AuctionNoticeTermCandidate,
  fromEntryEnabled: boolean,
): Date | AuctionNoticeTermReason {
  if (candidate.ownerArAt) return candidate.ownerArAt;
  if (!candidate.registeredNotice) return "owner_notice_missing";
  if (fromEntryEnabled && candidate.enteredAt) return candidate.enteredAt;
  return "deadline_not_reached";
}

export function auctionNoticeTermReason(
  candidate: AuctionNoticeTermCandidate,
  now: Date,
  fromEntryEnabled: boolean,
): AuctionNoticeTermReason | undefined {
  const start = auctionNoticeTermStart(candidate, fromEntryEnabled);
  if (typeof start === "string") return start;
  return isAuctionDeadlineReached(start, candidate.auctionEligibleDay, now) ? undefined : "deadline_not_reached";
}

// B-LEG-M06-02 — Helper puro: data do leilão na hora-de-parede atual do fuso, com a mesma construção do motor
// (data + hora/minuto/segundo locais de `now`). DST-safe via iteração do offset (replica zonedWallToUtc privado).
// B-LEG-M06-02 — Filial do evento: evento com branch_id só aceita processos da mesma filial.
// evento sem branch_id = toda a organização (cadastro legado sem empresa).
export function matchesEventBranch(eventBranchId: string | null | undefined, processBranchId: string | null | undefined): boolean {
  if (!eventBranchId) return true; // evento sem filial: toda a organização
  return eventBranchId === processBranchId; // processo deve ter a mesma filial
}

export const AUCTION_ELIGIBILITY_REASONS = {
  theft: "theft_restriction",
  alreadyLotted: "already_lotted",
  eventBranchMismatch: "event_branch_mismatch",
  noCurrentTariff: "no_current_tariff",
  debtsSettled: "debts_settled",
  eventDateInPast: "event_date_in_past",
} as const;

export function auctionDateIsPast(auctionOn: string, now: Date, timezone: string): boolean {
  const wall = localWallClock(now, timezone);
  const localDate = `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
  return auctionOn < localDate;
}

export function auctionRestrictionReasons(
  alerts: readonly { type: string }[],
): string[] {
  const reasons: string[] = [];
  for (const alert of alerts) {
    if (alert.type === "FINANCING" || alert.type === "RENAJUD") continue; // renajud apto com aviso
    if (alert.type === "THEFT") {
      reasons.push(AUCTION_ELIGIBILITY_REASONS.theft);
      continue;
    }
    reasons.push(`${alert.type.toLowerCase()}_restriction`);
  }
  return [...new Set(reasons)];
}

export const AUCTION_LISTABLE_STATUSES = ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP"] as const;

export type AuctionReadinessCandidate = AuctionNoticeTermCandidate & {
  readonly restrictionAlerts: readonly { type: string }[];
  readonly status?: string;
  readonly branchId?: string | null;
  readonly scopeNotPublic?: boolean;
  readonly notificationTrailComplete?: boolean;
  readonly ownerInitialSatisfied?: boolean;
  readonly chainOk?: boolean;
  readonly hasActiveRelease?: boolean;
  readonly custodyGap?: string;
  readonly debtsSettled?: boolean;
};

export type AuctionReadinessContext = {
  readonly now: Date;
  readonly fromEntryEnabled: boolean;
} & (
  | { readonly auctionOn?: undefined }
  | {
    readonly auctionOn: string;
    readonly timezone: string;
    readonly eventBranchId?: string | null;
    readonly lotReason?: string;
    readonly projectionReason?: string;
  }
);

function laterOf(a: Date | null | undefined, b: Date): Date | undefined {
  if (!a) return undefined;
  return new Date(Math.max(a.getTime(), b.getTime()));
}

export function auctionReadiness(
  candidate: AuctionReadinessCandidate,
  context: AuctionReadinessContext,
): { reasons: string[]; eligible_from: string | undefined } {
  const referenceInstant = context.auctionOn === undefined
    ? context.now
    : auctionReferenceInstant(context.auctionOn, context.now, context.timezone);
  const start = auctionNoticeTermStart(candidate, context.fromEntryEnabled);
  const reasons: string[] = [];
  if (context.auctionOn !== undefined) {
    if (auctionDateIsPast(context.auctionOn, context.now, context.timezone)) {
      reasons.push(AUCTION_ELIGIBILITY_REASONS.eventDateInPast);
    }
    if (!matchesEventBranch(context.eventBranchId, candidate.branchId)) {
      reasons.push(AUCTION_ELIGIBILITY_REASONS.eventBranchMismatch);
    }
  }
  if (context.auctionOn !== undefined && context.lotReason) {
    return { reasons: [context.lotReason], eligible_from: undefined };
  }
  if (candidate.status && !AUCTION_LISTABLE_STATUSES.some((status) => status === candidate.status)) {
    return { reasons: ["active_custody_required"], eligible_from: undefined };
  }
  if (candidate.scopeNotPublic) reasons.push("auction_scope_not_public");
  let eligibleFrom: string | undefined;

  if (typeof start === "string") {
    reasons.push(start);
  } else {
    // Um AR anterior à entrada não antecipa o início da contagem.
    const termStart = laterOf(candidate.enteredAt, start);
    const deadline = termStart
      ? new Date(Math.ceil(auctionDeadlineMs(termStart, candidate.auctionEligibleDay)))
      : undefined;
    if (deadline && Number.isFinite(deadline.getTime())) {
      eligibleFrom = deadline.toISOString();
    }
    if (!deadline || !(referenceInstant.getTime() >= deadline.getTime())) {
      reasons.push("deadline_not_reached");
    }
  }

  const restrictions = new Set(auctionRestrictionReasons(candidate.restrictionAlerts));
  for (const reason of ["theft_restriction", "block_restriction", "judicial_case_restriction"]) {
    if (restrictions.delete(reason)) reasons.push(reason);
  }
  reasons.push(...[...restrictions].sort());
  if (candidate.notificationTrailComplete === false) reasons.push("notification_incomplete");
  if (candidate.ownerInitialSatisfied === false) reasons.push("auction_owner_initial_missing");
  if (candidate.chainOk === false) reasons.push("chain_broken");
  if (candidate.hasActiveRelease) reasons.push("release_in_progress");
  if (candidate.custodyGap) reasons.push(candidate.custodyGap);
  if (candidate.debtsSettled) reasons.push(AUCTION_ELIGIBILITY_REASONS.debtsSettled);
  if (reasons.length === 0 && context.auctionOn !== undefined && context.projectionReason) {
    reasons.push(context.projectionReason);
  }
  return { reasons, eligible_from: eligibleFrom };
}

export function activeLotEligibilityReason(activeEventId: string | undefined, requestedEventId: string): string | undefined {
  return activeEventId && activeEventId !== requestedEventId ? AUCTION_ELIGIBILITY_REASONS.alreadyLotted : undefined;
}

// PISO 2 (OWNER_INITIAL): a trilha DEVE conter a notificação inicial ao proprietário EMITIDA (ISSUED) ou DISPENSADA
// com fundamento (WAIVED + reason), INDEPENDENTE do que requiredNotificationKinds(profile) diz. Fecha o furo "admin
// zera ownerNotifDays → OWNER_INITIAL sai de required → leilão sem notificar o dono" (ilegal/anulável). Este é o
// cross-check herdado do critico do PR-09.
export function isOwnerInitialSatisfied(notifications: readonly ProcessNotification[]): boolean {
  const owner = notifications.find((notification) => notification.kind === "OWNER_INITIAL");
  if (!owner) return false;
  if (owner.status === "ISSUED") return true;
  if (owner.status === "WAIVED") return typeof owner.reason === "string" && owner.reason.trim().length > 0;
  return false; // DUE / FAILED ⇒ não satisfeito
}
