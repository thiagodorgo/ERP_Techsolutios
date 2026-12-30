import { suggestConference, type ReviewEvidence } from "./legacy-billed-period-evidence.js";
import { buildAccrualParams, computeDuePeriods, effectiveAsOf, localDateStr } from "../charging/charge.accrual.js";
import type { AccrualContext, ProcessCharge } from "../charging/charge.types.js";
import { confirmLegacyPaidStop, dailyNetCents, openNonDailyCents } from "../charging/charge.repository.js";
import { centsToMoney, moneyToCents, toMoneyString } from "../charging/charge.validators.js";
import { checkLegacyPaidOn, legacyPaidStopCandidate, type LegacyBilledPeriodStatus } from "./release-legacy-billed-period.js";
import { legacyHorizon, type LegacyCheckDays } from "./legacy-billed-period-check.validators.js";
import type { LegacyReceipt } from "./legacy-receipt-proof.js";
import { ReleaseError } from "./release.types.js";

export { parseLegacyPaidOn } from "./release-legacy-billed-period.js";

export class LegacyMixedChargeNeedsConfirmationError extends ReleaseError {
  constructor(readonly description: string, readonly catalogServices: readonly { id: string; name: string }[], readonly typedItems: readonly { description: string; kind: string; amount: string }[]) {
    super(422, "RELEASE_LEGACY_CHECK_INVALID", "legacy_mixed_charge_needs_confirmation",
      "Confirme se a cobrança digitada é de outro serviço.");
  }

  toDto() {
    const { code, reason, message, description, catalogServices, typedItems } = this;
    return { code, reason, message, description, catalog_names: catalogServices.map((service) => service.name), catalog_services: catalogServices, typed_items: typedItems };
  }
}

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
  readonly evidence?: ReviewEvidence | null;
  readonly previousEvidenceSettledAmount?: string;
  readonly largerProof?: LegacyReceipt | null;
  readonly status: LegacyBilledPeriodStatus;
  readonly block: LegacyCheckBlock | null;
  readonly history: readonly LegacyCheckRecord[]; // do mais novo para o mais antigo
  readonly legacy: { readonly paidOn: string | null }; // o texto como está no antigo; quem mostra confere a data
  readonly lines: readonly ProcessCharge[];
  readonly context: AccrualContext | undefined;
};

// B-PAGOU-PARA-DIARIA (F2) — pagou tudo no antigo: a diária parou em `paidStopDay` e não há diária a cobrar.
export type LegacyPaidStopView = {
  readonly paidStopDay: string | null;
  readonly paidStopBlockedBy: "erp_charges_open" | null; // pararia, mas o ERP ainda tem cobrança em aberto
  readonly openAmount: string; // o que está em aberto no ERP fora as diárias
};

export type LegacyCheckEffect = LegacyPaidStopView & {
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
  return standingDailies(lines).filter((line) => line.refDate! <= through);
}

/** Todas as diárias do ERP com valor em pé. */
export function standingDailies(lines: readonly ProcessCharge[]): readonly ProcessCharge[] {
  return lines.filter((line) => line.kind === "DAILY" && line.refDate !== undefined && dailyNetCents(line.id, lines) > 0);
}

/** Reboque e adicionais do processo com valor em pé (o que a pessoa pode apontar como "já lançada"). */
export function standingOtherCharges(lines: readonly ProcessCharge[]): readonly ProcessCharge[] {
  return lines.filter((line) => line.kind in LIVE_OTHER_KINDS && dailyNetCents(line.id, lines) > 0);
}

/** A parada que a resposta em edição daria se fosse registrada agora: a MESMA conta do registro e do motor. */
export function previewPaidStop(input: {
  readonly paidOnText: string | null;
  readonly through: string | null;
  readonly otherCharges: string | null;
  readonly lines: readonly ProcessCharge[];
  readonly timezone: string;
  readonly now: Date;
}): LegacyPaidStopView {
  const { lines, through, otherCharges, now } = input;
  const openCents = openNonDailyCents(lines, { checkedAt: now });
  const candidate = legacyPaidStopCandidate({ through, otherCharges, checkedAt: now }, input.paidOnText);
  const paidStopDay = candidate && confirmLegacyPaidStop(candidate, lines, input.timezone);
  // Pararia se o livro estivesse zerado: o que segura é a cobrança em aberto, não a data.
  const onlyDebtHolds = candidate !== null && paidStopDay === null && confirmLegacyPaidStop(candidate, [], input.timezone) !== null;
  return { paidStopDay, paidStopBlockedBy: onlyDebtHolds ? "erp_charges_open" : null, openAmount: centsToMoney(openCents) };
}

/** A parada que vale HOJE, do motor. A diária que voltou a correr por dívida aberta na conferência não vira "quitado". */
export function currentPaidStop(source: LegacyCheckReviewSource, now: Date): LegacyPaidStopView | null {
  const [check] = source.history;
  const { context, lines } = source;
  if (!check || check.status !== "confirmed" || !context) return null;
  const preview = previewPaidStop({
    paidOnText: source.legacy.paidOn, through: check.legacyBilledThrough, otherCharges: check.otherCharges, lines, timezone: context.timezone, now,
  });
  const paidStopDay = context.legacyPaidStopAt ? context.legacyBilledThrough ?? null : null; // LEGACY_CURRENT_STOP_FROM_ENGINE
  if (paidStopDay === null) return { ...preview, paidStopDay };
  // Diária lançada antes de a parada valer continua devida até a correção da conferência: entra no que está em aberto.
  const unpaidDailies = standingDailies(lines).filter((line) => line.settledAt === undefined);
  const owedCents = unpaidDailies.reduce((sum, line) => sum + dailyNetCents(line.id, lines), openNonDailyCents(lines, { checkedAt: now }));
  return { paidStopDay, paidStopBlockedBy: null, openAmount: centsToMoney(owedCents) };
}

/** O efeito sai do MOTOR, com a resposta informada no lugar da gravada; nunca de conta própria. */
export function buildLegacyCheckEffect(input: {
  readonly context: AccrualContext & { readonly enteredAt: Date };
  readonly lines: readonly ProcessCharge[];
  readonly through: string | null;
  readonly otherCharges: string | null; // resposta em edição; nula = ainda não respondeu
  readonly paidOnText: string | null;
  readonly days: LegacyCheckDays;
  readonly unitPrice: number | undefined;
  readonly now: Date;
}): LegacyCheckEffect {
  const { context, lines, through, now } = input;
  const paidStop = previewPaidStop({ paidOnText: input.paidOnText, through, otherCharges: input.otherCharges, lines, timezone: context.timezone, now });
  const stopped = paidStop.paidStopDay !== null;
  const asOf = effectiveAsOf(context.frozenAt, now);
  // A parada GRAVADA sai da conta: aqui vale a resposta que a pessoa está editando.
  const due = stopped ? [] : computeDuePeriods(buildAccrualParams({ ...context, legacyBilledThrough: through, legacyPaidStopAt: undefined }, asOf));
  const horizon = stopped ? [] : legacyHorizon(context, through, now);
  const covered = stopped ? standingDailies(lines) : dailiesCoveredByLegacy(lines, through);
  const unitAmount = input.unitPrice === undefined ? null : toMoneyString(input.unitPrice);
  return {
    ...paidStop,
    legacyBilledThrough: through,
    requiresPrepaid: through !== null && through > input.days.today,
    firstErpDay: due[0]?.refDate ?? horizon[0] ?? null,
    dailyCount: due.length,
    unitAmount,
    total: stopped ? "0.00" : unitAmount === null ? null : centsToMoney(moneyToCents(unitAmount) * due.length),
    remainingCapDays: Math.max(0, horizon.length - due.length),
    reversedDailies: covered.filter((line) => line.settledAt === undefined).length,
    settledDays: settledDays(covered),
    blocked: unitAmount === null && !stopped ? "no_current_tariff" : null,
  };
}

export function settledDays(dailies: readonly ProcessCharge[]): readonly string[] {
  return [...new Set(dailies.filter((line) => line.settledAt !== undefined).map((line) => line.refDate!))].sort();
}

export function toLegacyCheckReviewDto(
  source: LegacyCheckReviewSource,
  days: LegacyCheckDays | null,
  effect: LegacyCheckEffect | null,
  canPostNewItems: boolean,
  now: Date,
) {
  const { lines } = source;
  const today = localDateStr(now, source.context?.timezone ?? "America/Sao_Paulo");
  const paidOn = checkLegacyPaidOn(source.legacy.paidOn, today);
  return {
    evidence: source.evidence ?? null,
    ...(source.previousEvidenceSettledAmount === undefined && !source.largerProof ? {} : {
      evidenceReview: {
        ...(source.previousEvidenceSettledAmount === undefined ? {} : { previousSettledAmount: source.previousEvidenceSettledAmount }),
        ...(source.largerProof ? { largerProof: source.largerProof } : {}),
      },
    }),
    suggestion: source.largerProof ? "person" : suggestConference(source.evidence ?? null, source.context?.enteredAt != null),
    status: source.status,
    blockedReason: source.block,
    current: source.history[0] ? toHistoryDto(source.history[0]) : null,
    history: source.history.map(toHistoryDto),
    entryDay: days?.entryDay ?? null,
    today: days?.today ?? null,
    lastCapDay: days?.lastCapDay ?? null,
    legacy: {
      paidOn: paidOn.day, // LEGACY_REVIEW_PAID
      paidOnIssue: paidOn.issue,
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
    currentPaidStop: currentPaidStop(source, now),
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
  readonly needsEvidenceReview?: boolean;
};

export type LegacyBatchCandidate = {
  readonly processId: string;
  readonly evidenceHash: string;
  readonly verdict: "nothing_billed" | "billed_and_received";
  readonly paidThrough: string | null;
  readonly settledAmount: string;
};

export type LegacyCheckQueue = {
  readonly canReviewBatch?: boolean;
  readonly batchCandidates?: readonly LegacyBatchCandidate[];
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
      ...(row.needsEvidenceReview ? { needsEvidenceReview: true } : {}),
    })),
    meta: {
      total: queue.total, limit: page.limit, offset: page.offset, counts: queue.counts, pendingByYard: queue.pendingByYard,
      ...(queue.canReviewBatch === undefined ? {} : { canReviewBatch: queue.canReviewBatch }),
      ...(queue.batchCandidates === undefined ? {} : { batchCandidates: queue.batchCandidates }),
    },
  };
}
