import { buildAccrualParams, computeDuePeriods } from "../charging/charge.accrual.js";
import type { AccrualContext, ProcessCharge } from "../charging/charge.types.js";
import { dailyNetCents } from "../charging/charge.repository.js";
import { centsToMoney, moneyToCents, toMoneyString } from "../charging/charge.validators.js";
import type { LegacyBilledPeriodStatus } from "./release-legacy-billed-period.js";
import { legacyHorizon, type LegacyCheckDays } from "./legacy-billed-period-check.validators.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F2) — o que as rotas da conferência devolvem. Lista fechada (§2.8): nunca a
// organização, a chave de origem do antigo, CPF, telefone ou caminho. O valor que o antigo guarda em "ve_valor_pago" é o
// recebido no LEILÃO, não o da quitação: não é lido aqui em nenhuma forma.

export type LegacyCheckRecord = {
  readonly id: string;
  readonly status: string;
  readonly legacyBilledThrough: string | null;
  readonly otherCharges: string | null;
  readonly note: string | null;
  readonly checkedAt: Date;
  readonly checkedByName: string | null;
};

export type LegacyCheckRegistered = {
  readonly id: string;
  readonly status: "confirmed" | "divergent";
  readonly legacyBilledThrough: string | null;
  readonly checkedAt: Date;
  readonly reversedDailies: number;
};

/** Por que a conferência não pode ser registrada agora; nulo quando pode. */
export type LegacyCheckBlock =
  | "legacy_billed_period_not_applicable"
  | "legacy_billed_period_promoted_undecided"
  | "legacy_billed_period_release_active"
  | "legacy_billed_period_entry_missing";

export type LegacyCheckReviewSource = {
  readonly status: LegacyBilledPeriodStatus;
  readonly block: LegacyCheckBlock | null;
  readonly history: readonly LegacyCheckRecord[]; // do mais novo para o mais antigo
  readonly legacy: { readonly paidOn: string | null };
  readonly lines: readonly ProcessCharge[];
  readonly context: AccrualContext | undefined;
};

export type LegacyCheckEffect = {
  readonly legacyBilledThrough: string | null;
  readonly requiresPrepaid: boolean;
  readonly firstErpDay: string | null; // nulo: o teto já acabou com os dias do antigo
  readonly dailyCount: number;
  readonly unitAmount: string | null;
  readonly total: string | null;
  readonly remainingCapDays: number;
  readonly reversedDailies: number; // diárias do ERP que este registro estornaria
  readonly settledDays: readonly string[]; // já pagas no ERP: enquanto houver, o registro é recusado
  readonly blocked: "no_current_tariff" | null;
};

/** Descrição do estorno automático da correção. É CONTRATO: a quitação distingue por este texto o estorno automático da
 * dispensa manual. Não mude uma letra. */
export const LEGACY_COVERED_DAILY_REVERSAL_DESCRIPTION = "Estorno: diária já cobrada pelo sistema antigo";

const LIVE_OTHER_KINDS: Readonly<Record<string, string>> = { REMOVAL: "Reboque", ADDITIONAL: "Adicional" };

/** Diárias do ERP que passam a ser dias do antigo: com valor em pé e data até o último dia informado. */
export function dailiesCoveredByLegacy(lines: readonly ProcessCharge[], through: string | null): readonly ProcessCharge[] {
  if (through === null) return [];
  return lines.filter((line) => line.kind === "DAILY" && line.refDate !== undefined && line.refDate <= through && dailyNetCents(line.id, lines) > 0);
}

/** Reboque e adicionais do processo com valor em pé (o que a pessoa pode apontar como "já lançada"). */
export function standingOtherCharges(lines: readonly ProcessCharge[]): readonly ProcessCharge[] {
  return lines.filter((line) => line.kind in LIVE_OTHER_KINDS && dailyNetCents(line.id, lines) > 0);
}

/** O efeito sai do MOTOR, com a resposta informada no lugar da gravada; nunca de conta própria. */
export function buildLegacyCheckEffect(input: {
  readonly context: AccrualContext & { readonly enteredAt: Date };
  readonly lines: readonly ProcessCharge[];
  readonly through: string | null;
  readonly days: LegacyCheckDays;
  readonly unitPrice: number | undefined;
  readonly now: Date;
}): LegacyCheckEffect {
  const { context, lines, through, now } = input;
  const asOf = context.frozenAt ? new Date(Math.min(now.getTime(), context.frozenAt.getTime())) : now;
  const due = computeDuePeriods(buildAccrualParams({ ...context, legacyBilledThrough: through }, asOf));
  const horizon = legacyHorizon(context, through, now);
  const covered = dailiesCoveredByLegacy(lines, through);
  const unitAmount = input.unitPrice === undefined ? null : toMoneyString(input.unitPrice);
  return {
    legacyBilledThrough: through,
    requiresPrepaid: through !== null && through > input.days.today,
    firstErpDay: due[0]?.refDate ?? horizon[0] ?? null,
    dailyCount: due.length,
    unitAmount,
    total: unitAmount === null ? null : centsToMoney(moneyToCents(unitAmount) * due.length),
    remainingCapDays: Math.max(0, horizon.length - due.length),
    reversedDailies: covered.filter((line) => line.settledAt === undefined).length,
    settledDays: settledDays(covered),
    blocked: unitAmount === null ? "no_current_tariff" : null,
  };
}

export function settledDays(dailies: readonly ProcessCharge[]): readonly string[] {
  return [...new Set(dailies.filter((line) => line.settledAt !== undefined).map((line) => line.refDate!))].sort();
}

export function toLegacyCheckReviewDto(source: LegacyCheckReviewSource, days: LegacyCheckDays | null, effect: LegacyCheckEffect | null, canPostNewItems: boolean) {
  const { legacy, lines } = source;
  return {
    status: source.status,
    blockedReason: source.block,
    current: source.history[0] ? toHistoryDto(source.history[0]) : null,
    history: source.history.map(toHistoryDto),
    entryDay: days?.entryDay ?? null,
    today: days?.today ?? null,
    lastCapDay: days?.lastCapDay ?? null,
    legacy: {
      paidOn: legacy.paidOn, // LEGACY_REVIEW_PAID
      items: null, // os itens do sistema antigo ainda não são carregados
    },
    otherCharges: standingOtherCharges(lines).map((line) => ({
      id: line.id,
      kind: line.kind,
      kindLabel: LIVE_OTHER_KINDS[line.kind],
      description: line.description ?? null,
      amount: centsToMoney(dailyNetCents(line.id, lines)),
      settled: line.settledAt !== undefined,
    })),
    canPostNewItems, // LEGACY_CHECK_CAN_POST
    effect,
  };
}

function toHistoryDto(check: LegacyCheckRecord) {
  return {
    id: check.id,
    status: check.status,
    legacyBilledThrough: check.legacyBilledThrough,
    otherCharges: check.otherCharges,
    note: check.note,
    checkedAt: check.checkedAt.toISOString(),
    checkedBy: check.checkedByName,
  };
}

export type LegacyCheckQueueStatus = "pending" | "divergent" | "confirmed" | "promoted";

export type LegacyCheckQueueRow = {
  readonly processId: string;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly enteredAt: Date | null;
  readonly status: LegacyCheckQueueStatus;
  readonly legacyBilledThrough: string | null;
  readonly checkedAt: Date | null;
  readonly legacyPaidOn: string | null;
};

export type LegacyCheckQueue = {
  readonly rows: readonly LegacyCheckQueueRow[];
  readonly total: number;
  readonly counts: Readonly<Record<LegacyCheckQueueStatus, number>>;
  readonly pendingByYard: readonly { readonly yardId: string | null; readonly yardName: string | null; readonly count: number }[];
};

export function toLegacyCheckQueueDto(queue: LegacyCheckQueue, page: { readonly limit: number; readonly offset: number }) {
  return {
    data: queue.rows.map((row) => ({
      processId: row.processId,
      plate: row.plate,
      vehicle: row.vehicle,
      yardId: row.yardId,
      yardName: row.yardName,
      enteredAt: row.enteredAt?.toISOString() ?? null,
      status: row.status,
      legacyBilledThrough: row.legacyBilledThrough,
      checkedAt: row.checkedAt?.toISOString() ?? null,
      legacyPaidOn: row.legacyPaidOn,
    })),
    meta: { total: queue.total, limit: page.limit, offset: page.offset, counts: queue.counts, pendingByYard: queue.pendingByYard },
  };
}

/** Data de pagamento do veículo no antigo. "0000-00-00" é o vazio do banco de origem. */
export function parseLegacyPaidOn(value: unknown): string | null {
  const day = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2})/.exec(value.trim())?.[1] : undefined;
  return day && !Number.isNaN(Date.parse(`${day}T00:00:00.000Z`)) ? day : null;
}
