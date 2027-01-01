import { randomUUID } from "node:crypto";
import { prepareAuctionPaymentCredits } from "./charge.payment-credit.js";
import { getMemoryAuctionAccountingStoreForTests } from "../auction/auction-accounting.memory.js";

import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import { ledgerMethod } from "../impound-payments/impound-payment.types.js";
import type { OnlinePaymentReceipt, OnlinePaymentTrail, OnlinePaymentUnitStore } from "../impound-payments/impound-payment.online-apply.js";
import type { InMemoryImpoundPaymentRepository } from "../impound-payments/impound-payment.repository.js";
import { InMemoryOnlineIngressStore } from "../impound-payments/impound-payment.online-money.js";
import { createDefaultFinancialUnitOfWork } from "../financial-uow/index.js";
import { entryCorrectedNotice } from "../impound/impound-billing-entry.js";
import type { CanonicalValue, CustodyEventType, ProcessRegime } from "../impound/impound.types.js";
import { assertEntryNotExempt, assertEntryStillInCustody, assertSameMissingRemoval, isMissingRemovalOnly } from "./charge.entry.js";
import type { ImpoundRepository, InMemoryImpoundRepository, MemoryImpoundAuctionDep } from "../impound/impound.repository.js";
import type { YardRepository } from "../yard/yard.repository.js";
import type { DailyCap, DailyModel, ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import {
  ChargeError,
  ManualSettlementDuplicateActionError,
  type AccrualContext,
  type AccrueDailyChargeInput,
  type AccrueDailyChargeResult,
  type ChargeActorReadUnitRunner,
  type CreateChargeWithItemInput,
  type CreateManualChargeInput,
  type CreateRemovalChargeInput,
  type DailyAccrualRun,
  type EntryCompositionReceipt,
  type InsertManualSettlementInput,
  type ListChargesInput,
  type ManualSettlementStore,
  type ReopenSettledChargesInput,
  type ResumeDailiesAfterReversalInput,
  type StopDailiesPaidInFullInput,
  type SettlementReversalStore,
  type StoredSettlementReversal,
  SettlementReversalDuplicateError,
  type ProcessCharge,
  type RegisterEntryCompositionInput,
  type RegisterEntryCompositionResult,
  type RemovalUnitContext,
  type RemovalUnitRunner,
  type ReverseDailyChargesInput,
  type ChargeLockedYardScope,
  type DailyPoster,
  type SettlementProcessRef,
  type SettlementReceiptListItem,
  type SettlementReceiptSources,
  type SettlementUnitContext,
  type SettlementUnitRunner,
  type SettleProcessInput,
  type SettleResult,
  type StoredManualCharge,
  type StoredManualSettlement,
} from "./charge.types.js";
import { assertSettlementBeforeAuctionList } from "./charge.settlement-cutoff.js";
import { buildAccrualParams, computeDuePeriods, effectiveAsOf, endOfLocalDay, localDateStr, summarizeAccrual, type DuePeriod } from "./charge.accrual.js";
import { applyItemTerms, capBaseFor } from "./charge.item-terms.js";
import { centsToMoney, moneyToCents, moneyToExactCents, toMoneyString } from "./charge.validators.js";
import { assertMemoryFiscalRito } from "../fiscal/fiscal-reversal.guard.js";
import { checkLegacyPaidOn, decideLegacyChargeBasis, type LegacyChargeBasis, type LegacyPaidStopCandidate } from "../release/release-legacy-billed-period.js";

// B-GRV-VARREDURA-DIARIA-500 — a volta de diárias de UMA organização. A reserva (`token`, `leaseMs`) diz quem está com
// a volta; quem a perdeu para de gravar.
export type ClaimRunInput = {
  readonly tenantId: string;
  readonly runDate: string; // "YYYY-MM-DD"
  readonly token: string;
  readonly leaseMs: number;
  // Volta completa há menos que isto não se repete (0 = sempre pode).
  readonly minIntervalMs: number;
};

export type ClaimedRun = {
  readonly kind: "claimed";
  readonly runId: string;
  readonly cursorProcessId?: string;
  readonly processedCount: number;
  readonly accruedCount: number;
  readonly errorCount: number;
};

export type ClaimRunResult = ClaimedRun | { readonly kind: "busy" } | { readonly kind: "not_due" };

export type CheckpointRunInput = {
  readonly tenantId: string;
  readonly runId: string;
  readonly token: string;
  // `running` renova a reserva; `partial` e `completed` a soltam.
  readonly status: "running" | "partial" | "completed";
  readonly leaseMs: number;
  readonly cursorProcessId?: string;
  readonly processedCount: number;
  readonly accruedCount: number;
  readonly errorCount: number;
  readonly remainingCount?: number;
};

export type ReconcileRemovalExitInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly occurredAt: Date;
  readonly actorId?: string;
  readonly readOnly?: boolean;
};

export type RemovalExitTarget = {
  readonly amount: string;
  readonly tariffId: string;
  readonly currency: string;
};

export type ReconcileRemovalExitResult = {
  readonly deltaCents: number;
  readonly charge?: ProcessCharge;
};

export type RemovalExitTargetResolver = (
  removal: ProcessCharge,
  context: AccrualContext,
) => Promise<RemovalExitTarget | undefined>;

export interface ChargeRepository {
  // B-LEG-M03-03r — unidade de leitura de dinheiro de um ator (Prisma: travas e recorte na transação). Ausente na
  // memória (single-thread, sem recorte de pátio): o serviço lê o próprio repositório.
  readonly actorReadUnit?: ChargeActorReadUnitRunner;
  listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]>;
  // Maior period_seq de DAILY já acumulado (0 se nenhum) — as diárias são contíguas 1..k (catch-up a partir de k+1).
  maxDailyPeriodSeq(tenantId: string, processId: string): Promise<number>;
  // Manual (charging:create): REMOVAL/ADDITIONAL/ADJUSTMENT sem item do catálogo (comportamento de hoje).
  createManualCharge(input: CreateManualChargeInput): Promise<ProcessCharge>;
  // B-GRV-COBRANCA-MANUAL-REENVIO: a cobrança que já ocupa a chave do lançamento à mão, na organização inteira.
  findManualChargeByAction(tenantId: string, manualActionId: string): Promise<StoredManualCharge | undefined>;
  findRemovalByClientAction(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined>;
  createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge>;
  reconcileRemovalExit(
    input: ReconcileRemovalExitInput,
    resolveTarget: RemovalExitTargetResolver,
  ): Promise<ReconcileRemovalExitResult>;
  // B-LEG-M03-03b: lançamento COM item do catálogo — sob a trava do processo, lê a base do teto e aplica R-1 a R-3
  // (applyItemTerms) na MESMA transação em que grava a linha e o CustodyEvent.
  createChargeWithItem(input: CreateChargeWithItemInput): Promise<ProcessCharge>;
  registerEntryComposition(input: RegisterEntryCompositionInput): Promise<RegisterEntryCompositionResult>;
  getEntryComposition(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined>;
  // Ω5P PR-10a (charging:settle) — QUITAÇÃO + reconciliação por ESTORNO numa ÚNICA operação (FOR UPDATE no repo):
  // estorna as DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only) + carimba settled_* nas exigíveis
  // (NUNCA amount) + emite 1 CustodyEvent SETTLEMENT. Idempotente (não estorna 2×; re-run sem exigível pendente
  // não emite evento). process_charges NÃO tem trigger append-only ⇒ UPDATE de settled_* é permitido.
  settleProcess(input: SettleProcessInput): Promise<SettleResult>;
  // B-LEG-M01-03 (conserto SEG-7-12-01) — estorno de DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only),
  // reusado pela reconciliação da correção da data de entrada. Idempotente por valor (dailyNetCents == 0 ⇒ skip).
  reverseDailyCharges(input: ReverseDailyChargesInput): Promise<number>;
  // Acumula UMA diária faltante (motor): idempotente pela COBERTURA do período devido sob lock do processo;
  // +CustodyEvent CHARGE_ACCRUAL.
  accrueDailyCharge(input: AccrueDailyChargeInput): Promise<AccrueDailyChargeResult>;
  // Contexto de acumulação (impound_processes + jurisdiction_profiles + yards.timezone). undefined = processo inexistente.
  loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined>;
  // Candidatos do SWEEP: processos com t0 (entered_at) e AINDA acumulando (frozen_at NULL). Prisma-only (o sweep
  // é gated por persistence=prisma); o InMemory devolve [] (os testes InMemory chamam accrueProcess direto).
  // Página por cursor: ordem por `id` (imutável) e só `id > afterId`.
  listAccrualCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]>;
  countAccrualCandidatesAfter(tenantId: string, afterId?: string): Promise<number>;
  // Toma a volta aberta (ou abre uma): uma por vez em cada organização.
  claimRun(input: ClaimRunInput): Promise<ClaimRunResult>;
  // Grava o ponto da volta. `false` = a reserva não é mais de quem chamou: nada foi gravado.
  checkpointRun(input: CheckpointRunInput): Promise<boolean>;
  // Último avanço registrado da organização (ordem de justiça da passada).
  lastAccrualProgressAt(tenantId: string): Promise<Date | undefined>;
  reset?(): void;
}

// Payload canônico do CustodyEvent do encargo (I2). Money = STRING (exigência do canonicalJson); period/null OK.
export function buildChargeEventPayload(charge: ProcessCharge): CanonicalValue {
  return {
    chargeId: charge.id,
    kind: charge.kind,
    periodSeq: charge.periodSeq ?? null,
    refDate: charge.refDate ?? null,
    quantity: charge.quantity,
    unitAmount: charge.unitAmount,
    totalAmount: charge.totalAmount,
    currency: charge.currency,
    adjustmentOf: charge.adjustmentOfChargeId ?? null,
  };
}

// ADJUSTMENT encadeia um evento ADJUSTMENT (correção retroativa I2); os demais encargos, CHARGE_ACCRUAL.
export function chargeEventType(kind: ProcessCharge["kind"]): CustodyEventType {
  return kind === "ADJUSTMENT" ? "ADJUSTMENT" : "CHARGE_ACCRUAL";
}

// Ω5P PR-10a — payload canônico do CustodyEvent SETTLEMENT (I2). §allowlist §2.8 ESTRITA: SÓ event/settledTotal
// (STRING, canonicalJson exige money como string) + chargeIds (referências) no balcão. O ato on-line inclui origin.
// BAIXO-1: `note` (texto livre) NÃO
// entra na cadeia append-only/não-retificável — vive só na coluna de domínio RLS'd settlement_note (mesma
// disciplina do payload RELEASE, que não carrega texto livre). Os chargeIds são ordenados p/ determinismo do hash.
export function buildSettlementEventPayload(
  settledTotal: string,
  chargeIds: readonly string[],
  origin?: SettleProcessInput["origin"],
  accountingReceiptId?: string,
): CanonicalValue {
  return {
    event: "SETTLEMENT",
    ...(origin ? { origin } : {}),
    ...(accountingReceiptId ? { accountingReceiptId } : {}),
    ...(origin === "auctioneer" ? {} : { settledTotal }),
    chargeIds: [...chargeIds].sort(),
  };
}

// B-LEG-M03-08a — payload canônico do SETTLEMENT_REVERSAL: só referências e contagem (sem nome, valor nem motivo).
export function buildSettlementReversalEventPayload(settlementId: string, chargeIds: readonly string[]): CanonicalValue {
  return {
    event: "SETTLEMENT_REVERSAL",
    settlementId,
    chargeIds: [...chargeIds].sort(),
    reopenedCount: chargeIds.length,
  };
}

export function assertTransportDiscountWithinNet(
  input: CreateManualChargeInput,
  lines: readonly Pick<ProcessCharge, "id" | "kind" | "totalAmount" | "currency" | "adjustmentOfChargeId">[],
): void {
  const transport = lines.find((line) => line.id === input.adjustmentOfChargeId && line.kind === "REMOVAL");
  if (!transport) return;
  if (transport.currency !== input.currency) {
    throw new ChargeError(422, "CHARGE_INVALID", "transport_discount_currency_mismatch",
      "O desconto precisa usar a mesma moeda da cobrança do transporte.");
  }
  const net = lines.reduce((cents, line) => (
    line.kind === "ADJUSTMENT" && line.adjustmentOfChargeId === transport.id && line.currency === transport.currency
      ? cents + moneyToExactCents(line.totalAmount)
      : cents
  ), moneyToExactCents(transport.totalAmount));
  if (net + moneyToExactCents(input.totalAmount) < 0n) {
    throw new ChargeError(422, "CHARGE_INVALID", "transport_discount_exceeds_net",
      "O desconto excede o valor líquido do transporte.");
  }
}

// M1 (invariante financeiro) — LÍQUIDO em centavos de UMA DAILY = total_da_DAILY + Σ(total dos ADJUSTMENTs que a
// apontam). A reconciliação é consistente ⟺ líquido == 0 (centavo EXATO) para toda DAILY sobre-acumulada; o estorno
// a postar é o RESÍDUO −líquido (o que falta p/ zerar), nunca "pula-se-existe-negativo". Fecha o furo do −0,01.
export function dailyNetCents(dailyChargeId: string, lines: readonly ProcessCharge[], currency?: string): number {
  let cents = 0;
  for (const line of lines) {
    if (currency !== undefined && line.currency !== currency) continue;
    if (line.id === dailyChargeId) cents += moneyToCents(line.totalAmount);
    else if (line.kind === "ADJUSTMENT" && line.clientActionId === undefined && line.adjustmentOfChargeId === dailyChargeId) cents += moneyToCents(line.totalAmount);
  }
  return cents;
}

// B-FECHA-BALCAO-QUITACAO-TELA (Emenda 2) — os textos que o PRÓPRIO SISTEMA grava ao estornar uma diária inteira. O texto é
// o único dado que separa "estornada pelo sistema" (o dia pode ser relançado) de "dispensada por pessoa" (o dia nunca volta
// a ser cobrado).
// ESTA LISTA SÓ CRESCE. Nunca edite nem retire um texto: as linhas já gravadas com o texto antigo passariam a contar como
// dispensa de pessoa e o dia deixaria de ser cobrado. Texto novo entra como item novo, e o antigo fica.
export const SETTLEMENT_DAILY_REVERSAL_TEXT = "Estorno de diária sobre-acumulada (reconciliação de liberação)";
export const ENTRY_CORRECTION_DAILY_REVERSAL_TEXT = "Estorno de diária sobre-acumulada (correção da data de entrada)";
export const AUCTION_DAILY_REVERSAL_TEXT = "Estorno de diária posterior ao dia do leilão";
export const SYSTEM_DAILY_REVERSAL_TEXTS: readonly string[] = [
  SETTLEMENT_DAILY_REVERSAL_TEXT,
  ENTRY_CORRECTION_DAILY_REVERSAL_TEXT,
  // Gravado pela conferência do sistema antigo (src/modules/release/legacy-billed-period-check-prisma.repository.ts).
  "Estorno: diária já cobrada pelo sistema antigo",
  AUCTION_DAILY_REVERSAL_TEXT,
];

export function isSystemDailyReversalText(text: string | null | undefined): boolean {
  return typeof text === "string" && SYSTEM_DAILY_REVERSAL_TEXTS.includes(text.trim());
}

// Estorno automático com texto fora da lista seria lido como dispensa de pessoa: quebra aqui, antes de gravar.
export function assertSystemDailyReversalText(text: string): void {
  if (!isSystemDailyReversalText(text)) {
    throw new Error("charging: automatic daily reversal text is not in SYSTEM_DAILY_REVERSAL_TEXTS");
  }
}

// B-LEG-M03-CONFERENCIA-PERIODO — diária desfeita por estorno: tem ajuste apontando para ela e líquido zero. Diária de
// valor zero SEM ajuste continua contando (é diária lançada, só que grátis).
export function isFullyReversedDaily(line: ProcessCharge, lines: readonly ProcessCharge[]): boolean {
  return line.kind === "DAILY"
    && lines.some((other) => other.kind === "ADJUSTMENT" && other.clientActionId === undefined && other.adjustmentOfChargeId === line.id)
    && dailyNetCents(line.id, lines) === 0;
}

// Diária dispensada INTEIRA por pessoa: zerada por ajuste, e nenhum dos ajustes é estorno do sistema.
export function isWaivedDaily(line: ProcessCharge, lines: readonly ProcessCharge[]): boolean {
  return isFullyReversedDaily(line, lines)
    && !lines.some((other) => other.kind === "ADJUSTMENT" && other.clientActionId === undefined && other.adjustmentOfChargeId === line.id
      && isSystemDailyReversalText(other.description));
}

// Quem ocupa vaga na fila das diárias devidas: a não zerada sempre; a estornada pelo sistema nunca (contada, empurraria uma
// diária boa para "a mais"); a dispensada por pessoa só quando o dia dela está entre os devidos (`dueDates`, as datas de
// computeDuePeriods no mesmo instante da conta).
export function isFreeDaily(line: ProcessCharge, book: readonly ProcessCharge[]): boolean {
  return line.kind === "DAILY" && moneyToCents(line.totalAmount) === 0
    && dailyNetCents(line.id, book) === 0 && !hasSystemDailyReversal(line, book);
}

function hasSystemDailyReversal(line: ProcessCharge, book: readonly ProcessCharge[]): boolean {
  return book.some((adjustment) => adjustment.kind === "ADJUSTMENT" && adjustment.clientActionId === undefined
    && adjustment.adjustmentOfChargeId === line.id && isSystemDailyReversalText(adjustment.description));
}

export function assertManualAdjustment(input: CreateManualChargeInput, book: readonly ProcessCharge[]): void {
  const target = book.find((line) => line.id === input.adjustmentOfChargeId);
  if (!target) return;
  const delta = moneyToCents(input.totalAmount);
  if (delta > 0 && target.kind === "DAILY" && hasSystemDailyReversal(target, book)) { // NO_INCREASE_ON_REVERSED_DAILY
    throw new ChargeError(409, "CHARGE_CONFLICT", "daily_system_reversed", "Esta diária foi estornada. Escolha uma diária que ainda esteja valendo.");
  }
  if (delta >= 0) return;
  if (target.currency !== input.currency) {
    throw new ChargeError(422, "CHARGE_INVALID", "charge_discount_currency_mismatch",
      "O desconto precisa usar a mesma moeda do encargo.");
  }
  const maximum = chargePayableCents(target, book);
  if (-delta > maximum) {
    throw discountLimitError(target.currency, maximum);
  }
  if (target.kind === "DAILY" && -delta === maximum && !input.description?.trim()) { // DAILY_WAIVER_REQUIRES_DESCRIPTION
    throw new ChargeError(422, "CHARGE_INVALID", "daily_waiver_description_required", "Informe a descrição da dispensa de diária.");
  }
}

export function countsInDailyQueue(line: ProcessCharge, lines: readonly ProcessCharge[], dueDates: ReadonlySet<string>): boolean {
  if (line.kind !== "DAILY") return false;
  if (!isFullyReversedDaily(line, lines)) return true;
  return isWaivedDaily(line, lines) && line.refDate !== undefined && dueDates.has(line.refDate); // WAIVED_ONLY_INSIDE_PERIOD
}

// B-GRV-DESCONTO-PARCIAL — desconto (negativo) e acréscimo (positivo) que uma PESSOA lançou na diária; o estorno do sistema
// não entra. Em centavos, com sinal.
export function personAdjustmentCents(line: ProcessCharge, lines: readonly ProcessCharge[]): number {
  let cents = 0;
  for (const other of lines) {
    if (other.kind === "ADJUSTMENT" && other.clientActionId === undefined && other.adjustmentOfChargeId === line.id
      && !isSystemDailyReversalText(other.description)) {
      cents += moneyToCents(other.totalAmount);
    }
  }
  return cents;
}

// B-GRV-DESCONTO-PARCIAL — o ajuste de pessoa segue o DIA: quando um dia estornado pelo sistema é relançado, este é o ajuste
// que a linha nova recebe. Só a ÚLTIMA linha do dia conta (o period_seq físico só cresce), senão o ajuste já mantido uma vez
// somaria de novo; e o dia nunca fica negativo. Dia dispensado por pessoa não é relançado.
export function carriedDayAdjustmentCents(lines: readonly ProcessCharge[], refDate: string, unitCents: number): number {
  const ofDay = lines
    .filter((line) => line.kind === "DAILY" && line.refDate === refDate)
    .sort((left, right) => (left.periodSeq ?? 0) - (right.periodSeq ?? 0));
  const source = ofDay[ofDay.length - 1]; // LAST_LINE_OF_DAY_ONLY
  if (source === undefined || !isFullyReversedDaily(source, lines) || isWaivedDaily(source, lines)) return 0;
  return Math.max(-unitCents, personAdjustmentCents(source, lines)); // NEVER_BELOW_ZERO
}

// O dia que volta com ajuste de pessoa: só a linha dele o cobre.
function isProtectedDay(refDate: string, lines: readonly ProcessCharge[]): boolean {
  return carriedDayAdjustmentCents(lines, refDate, Number.MAX_SAFE_INTEGER) !== 0;
}

// Este texto NUNCA entra em SYSTEM_DAILY_REVERSAL_TEXTS: o ajuste mantido vale como ajuste de pessoa e segue o dia outra vez.
export function carriedAdjustmentDescription(refDate: string): string {
  const [year, month, day] = refDate.slice(0, 10).split("-");
  return `Ajuste mantido do dia ${day}/${month}/${year}`;
}

// B-GRV-DESCONTO-PARCIAL — a fila das diárias pelo DIA; o que passa do devido é o fim dela. Primeiro, uma linha para cada dia
// devido; depois, o resto. No mesmo dia: já paga, a de menor líquido (a dispensada vence a relançada), a mais antiga. No
// resto: já paga, sem ajuste de pessoa, com ajuste, e por data. A idade é o period_seq físico: linhas lançadas na mesma
// transação têm o mesmo created_at.
export function dailyQueue(lines: readonly ProcessCharge[], dueDates: ReadonlySet<string>): readonly ProcessCharge[] {
  const paidFirst = (left: ProcessCharge, right: ProcessCharge): number =>
    Number(left.settledAt === undefined) - Number(right.settledAt === undefined);
  const oldestFirst = (left: ProcessCharge, right: ProcessCharge): number => (left.periodSeq ?? 0) - (right.periodSeq ?? 0);
  const byDay = (left: ProcessCharge, right: ProcessCharge): number => (left.refDate ?? "").localeCompare(right.refDate ?? "");
  const withinDay = (left: ProcessCharge, right: ProcessCharge): number => {
    const byNet = dailyNetCents(left.id, lines) - dailyNetCents(right.id, lines); // WAIVED_FIRST_IN_DAY
    return paidFirst(left, right) || byNet || oldestFirst(left, right);
  };
  const adjustedLast = (left: ProcessCharge, right: ProcessCharge): number =>
    Number(personAdjustmentCents(left, lines) !== 0) - Number(personAdjustmentCents(right, lines) !== 0);

  const head: ProcessCharge[] = [];
  const rest: ProcessCharge[] = [];
  const taken = new Set<string>();
  const counted = lines.filter((line) => countsInDailyQueue(line, lines, dueDates));
  for (const line of counted.sort((left, right) => byDay(left, right) || withinDay(left, right))) {
    const day = line.refDate;
    if (day !== undefined && dueDates.has(day) && !taken.has(day)) {
      taken.add(day);
      head.push(line);
    } else {
      rest.push(line);
    }
  }
  rest.sort((left, right) => paidFirst(left, right) || adjustedLast(left, right) || byDay(left, right) || oldestFirst(left, right));
  return [...head, ...rest];
}

// P-TETO-181 — o que SAI da fila quando ela tem mais diárias do que vagas: a decisão única do livro (correção da entrada e
// varredura) e da quitação. Sai o fim da fila, menos a diária já paga, que não se estorna. A paga que sobra cobre um dia
// (a mesma regra de dailyUncoveredPeriodSeqs: primeiro um dia sem ajuste de pessoa, senão o dia com desconto seria pago
// cheio), e quem sai no lugar dela é a última não paga com valor que ficou nas vagas: sem ajuste primeiro, com ajuste depois.
export function dailiesLeavingQueue(
  queue: readonly ProcessCharge[],
  vacancies: number,
  lines: readonly ProcessCharge[],
  isPaid: (line: ProcessCharge) => boolean = (line) => line.settledAt !== undefined || chargePaidCents(line, lines) !== 0,
): readonly ProcessCharge[] {
  const kept = queue.slice(0, Math.max(0, vacancies));
  const beyond = queue.slice(Math.max(0, vacancies));
  const leaving = beyond.filter((line) => !isPaid(line));
  const paidBeyond = beyond.length - leaving.length;
  if (paidBeyond === 0) return leaving;
  const replaceable = kept.filter((line) => !isPaid(line) && dailyNetCents(line.id, lines) > 0);
  const plain = replaceable.filter((line) => personAdjustmentCents(line, lines) === 0); // PAID_BEYOND_COVERS_PLAIN_DAY_FIRST
  const adjusted = replaceable.filter((line) => personAdjustmentCents(line, lines) !== 0);
  return [...[...adjusted, ...plain].slice(-paidBeyond), ...leaving]; // PAID_BEYOND_COVERS_A_DAY
}

// B-LEG-M03-CONFERENCIA-PERIODO — o veículo do sistema antigo está em conferência: a diária não nasce sob a trava.
export function legacyHoldUnderLockError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "legacy_billed_period_unconfirmed", "The legacy billed period must be confirmed before daily charges are posted.");
}

// Só cabe uma linha de reboque por processo, mesmo estornada. Estornada, ela não se relança nem se aponta: o caminho é
// lançar como adicional.
export function removalAlreadyChargedError(reversed: boolean): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", reversed
    ? "O reboque deste processo foi estornado. Lance de novo como adicional, com a descrição \"Reboque\"."
    : "A removal charge already exists for this process.");
}

// B-GRV-COBRANCA-MANUAL-REENVIO — a chave do envio já foi usada: por outro pedido, outra pessoa ou outro processo. Sem
// detalhes de propósito: a cobrança pode ser de um processo que a pessoa não vê.
export function clientActionConflictError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "client_action_conflict", "This client action was already used by another charge request.");
}

export function isRemovalExitAdjustment(line: ProcessCharge): boolean {
  return line.kind === "ADJUSTMENT" && line.clientActionId !== undefined;
}

function discountLimitError(currency: string, maximum: number, historical = false): ChargeError {
  const value = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(maximum / 100);
  const symbol = currency === "BRL" ? "R$" : currency;
  const limit = `O desconto máximo para este encargo é ${symbol} ${value}.`;
  return new ChargeError(422, "CHARGE_INVALID", "charge_discount_exceeds_net",
    historical ? `Há um desconto anterior acima do limite. ${limit}` : limit);
}

export function assertSettlementDiscounts(book: readonly ProcessCharge[]): void {
  for (const charge of book) {
    if (!isExigibleCharge(charge) || charge.settledAt) continue;
    if (dailyNetCents(charge.id, book, charge.currency) >= 0) continue;
    const withoutDiscounts = book.filter((line) => !(line.kind === "ADJUSTMENT" && line.clientActionId === undefined
      && line.adjustmentOfChargeId === charge.id && moneyToCents(line.totalAmount) < 0
      && !isSystemDailyReversalText(line.description)));
    if (withoutDiscounts.length === book.length) continue;
    throw discountLimitError(charge.currency, chargePayableCents(charge, withoutDiscounts), true);
  }
}

export function isExigibleCharge(line: ProcessCharge): boolean {
  return line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line);
}

/** Um ajuste antigo continua assinado no livro. O excedente não abate o saldo de outro encargo. */
export function chargePayableCents(line: ProcessCharge, book: readonly ProcessCharge[]): number {
  return Math.max(0, dailyNetCents(line.id, book, line.currency));
}

export function chargeUnpaidCents(line: ProcessCharge, book: readonly ProcessCharge[]): number {
  return line.settledAt ? 0 : Math.max(0, chargePayableCents(line, book) - moneyToCents(line.paidAmount ?? "0.00"));
}
export function chargePaidCents(line: ProcessCharge, book: readonly ProcessCharge[]): number {
  return chargePayableCents(line, book) - chargeUnpaidCents(line, book);
}

/** Total do livro no recibo da quitação: a soma das linhas, sem deixar o excedente de um desconto abater outro encargo. */
export function settledLedgerCents(book: readonly ProcessCharge[]): number {
  return book.reduce((sum, line) => {
    const excess = isExigibleCharge(line) ? chargePayableCents(line, book) - dailyNetCents(line.id, book, line.currency) : 0;
    return sum + moneyToCents(line.totalAmount) + excess;
  }, 0);
}

export function summarizeOpenCharges(book: readonly ProcessCharge[], excludedIds?: ReadonlySet<string>) {
  let exigibleCount = 0;
  const openCharges: { charge: ProcessCharge; amountCents: number }[] = [];
  let dueCents = 0;
  for (const line of book) {
    if (!isExigibleCharge(line)) continue;
    exigibleCount++;
    if (line.settledAt !== undefined || excludedIds?.has(line.id)) continue;
    const cents = chargeUnpaidCents(line, book);
    if (cents === 0) continue;
    openCharges.push({ charge: line, amountCents: cents });
    dueCents += cents;
  }
  return { exigibleCount, openCount: openCharges.length, dueCents, openCharges };
}

// B-PAGOU-PARA-DIARIA (F2) — o que o processo deve FORA as diárias, em centavos. Cada linha exigível é avaliada sozinha, com a
// própria quitação: o reajuste da remoção na saída nunca se soma ao reboque (P-03c). `checkedAt` é a hora da conferência
// (régua do `settledAt`): paga depois dela ainda estava em aberto. A data do pagamento é informada por quem quita: registrada
// depois da conferência (`updatedAt`, que nessas linhas só muda na quitação e no estorno), ela não volta no tempo para confirmar
// a parada. `recordedAt` é o `created_at` da conferência (régua do
// `createdAt` das linhas): o que nasceu depois não conta. Assim a resposta fica congelada no instante da conferência.
export function openNonDailyCents(lines: readonly ProcessCharge[], at: { readonly checkedAt: Date; readonly recordedAt?: Date }): number {
  const { recordedAt } = at;
  const known = recordedAt ? lines.filter((line) => line.createdAt.getTime() <= recordedAt.getTime()) : lines; // LEGACY_STOP_KNOWN_LINES
  let cents = 0;
  for (const line of known) {
    if (line.kind === "DAILY" || (line.kind === "ADJUSTMENT" && !isRemovalExitAdjustment(line))) continue;
    const paidByThen = line.settledAt !== undefined && line.settledAt.getTime() <= at.checkedAt.getTime() // LEGACY_STOP_PAID_BY_THEN
      && (recordedAt === undefined || line.updatedAt.getTime() <= recordedAt.getTime()); // LEGACY_STOP_PAYMENT_REGISTERED_BY_THEN
    if (!paidByThen) cents += Math.max(0, dailyNetCents(line.id, known));
  }
  return cents;
}

/** O livro confirma a parada de quem pagou tudo no antigo? Regra ÚNICA do motor, da revisão e do registro. */
export function confirmLegacyPaidStop(candidate: LegacyPaidStopCandidate, lines: readonly ProcessCharge[], timezone: string): string | null {
  // Compara com o dia da CONFERÊNCIA, nunca com hoje: uma data futura não passa a valer sozinha quando o dia chega.
  if (checkLegacyPaidOn(candidate.paidOn, localDateStr(candidate.checkedAt, timezone)).day === null) return null; // LEGACY_PAID_ON_NOT_FUTURE
  return openNonDailyCents(lines, candidate) === 0 ? candidate.day : null; // LEGACY_STOP_NO_ERP_DEBT
}

/** Os campos do antigo no contexto do motor. Com a parada confirmada, os dias até ela contam como cobrados no antigo. */
export function legacyAccrualFields(
  basis: LegacyChargeBasis | null,
  lines: readonly ProcessCharge[],
  timezone: string,
): Pick<AccrualContext, "legacyHold" | "legacyBilledThrough" | "legacyPaidStopAt"> {
  if (basis === null) return {};
  const stopDay = basis.paidStopCandidate && confirmLegacyPaidStop(basis.paidStopCandidate, lines, timezone);
  if (!stopDay) return { legacyHold: basis.hold, legacyBilledThrough: basis.through };
  return { legacyHold: basis.hold, legacyBilledThrough: stopDay, legacyPaidStopAt: endOfLocalDay(stopDay, timezone) };
}

// A-01 — Cobertura por refDate: a diária com líquido positivo ou dispensada por pessoa cobre o dia dela.
// O desconto manual acima da diária também cobre o dia e mantém o líquido assinado na conta da quitação.
// O estorno do sistema a zero reabre o período. Líquido negativo que não se explica pelo ajuste manual falha fechado.
// O period_seq histórico não entra nesta conta.
export function dailyCoverageByRefDate(lines: readonly ProcessCharge[]): Map<string, number> {
  const coverage = new Map<string, number>();
  for (const line of lines) {
    if (line.kind !== "DAILY" || line.refDate === undefined) continue;
    const netCents = dailyNetCents(line.id, lines);
    if (netCents < 0 && netCents !== moneyToCents(line.totalAmount) + personAdjustmentCents(line, lines)) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "daily_net_negative", "A daily charge has a negative net amount.");
    }
    if (netCents === 0 && hasSystemDailyReversal(line, lines)) continue; // FREE_AND_WAIVED_COVER_THE_DAY
    coverage.set(line.refDate, (coverage.get(line.refDate) ?? 0) + 1);
  }
  return coverage;
}

// R3 — resolve a cobertura do horizonte como E/U/O, sem confundir ordinal lógico com period_seq físico:
// E cobre as ocorrências exatas por refDate; U preserva a ordem das ocorrências ainda descobertas; O (DAILYs positivas fora
// do horizonte) cobre dias de U, na ordem. Só o restante de U pode gerar nova cobrança.
// B-GRV-DESCONTO-PARCIAL — quem de O cobre o quê:
//   · a já paga cobre qualquer dia, primeiro os sem ajuste de pessoa (senão o dia com desconto seria pago cheio);
//   · a não paga e sem ajuste cobre só dia sem ajuste;
//   · a não paga e com ajuste não cobre dia nenhum: o desconto é do dia dela.
export function dailyUncoveredPeriodSeqs(book: readonly ProcessCharge[], periods: readonly DuePeriod[], excludedDailyIds?: ReadonlySet<string>): ReadonlySet<number> {
  const lines = excludedDailyIds?.size ? book.filter((line) => !excludedDailyIds.has(line.id)) : book;
  const exactCoverage = dailyCoverageByRefDate(lines);
  const occurrences = new Map<string, number>();
  const remaining: DuePeriod[] = [];

  for (const period of periods) {
    const occurrence = (occurrences.get(period.refDate) ?? 0) + 1;
    occurrences.set(period.refDate, occurrence);
    if ((exactCoverage.get(period.refDate) ?? 0) < occurrence) remaining.push(period);
  }
  if (remaining.length === 0) return new Set();

  const horizonRefDates = new Set(periods.map((period) => period.refDate));
  const orphans = lines.filter(
    (line) => line.kind === "DAILY" && line.refDate !== undefined && !horizonRefDates.has(line.refDate) && dailyNetCents(line.id, lines) > 0,
  );
  const paidOrphans = orphans.filter((line) => line.settledAt !== undefined); // PAID_COVERS_ANY_DAY
  const unpaidOrphans = orphans.filter((line) => line.settledAt === undefined);
  const fillers = unpaidOrphans.filter((line) => personAdjustmentCents(line, lines) === 0); // ADJUSTED_DAY_COVERS_ONLY_ITSELF
  const free = remaining.filter((period) => !isProtectedDay(period.refDate, lines)); // DAY_WITH_ADJUSTMENT_IS_POSTED_AGAIN
  const protectedDays = remaining.filter((period) => !free.includes(period));
  const paidLeft = Math.max(0, paidOrphans.length - free.length); // PAID_COVERS_FREE_DAYS_FIRST
  const uncovered = [...free.slice(paidOrphans.length + fillers.length), ...protectedDays.slice(paidLeft)];
  return new Set(uncovered.map((period) => period.periodSeq));
}

type LegacyConferenceForTests = {
  readonly legacyMapped: boolean;
  readonly promotedFromArchive?: boolean;
  readonly latest: Parameters<typeof decideLegacyChargeBasis>[1];
  readonly paidOn?: string | null; // data de pagamento no antigo, como texto
};

type StoredProfile = {
  readonly scope: ProfileScope;
  readonly model: DailyModel;
  readonly cap: DailyCap;
  readonly dailyServiceCatalogId?: string;
  // B-LEG-M03-03a (R-6) — a memória imita o gatilho do banco: guarda aqui os termos que o retrato congela
  // (no Postgres, as regras vêm do perfil e F/C do serviço-catálogo apontado por daily_service_catalog_id).
  readonly dailyDateMidnightRule?: boolean;
  readonly dailyDateOvernightRule?: boolean;
  readonly dailyFreeAllowance?: number | null;
  readonly dailyItemCap?: number | null;
};

type MemoryAccrualRun = DailyAccrualRun & {
  readonly cursorProcessId?: string;
  readonly leaseToken?: string;
  readonly leaseUntil?: number;
  readonly lastProgressAt?: Date;
};

type MemoryPaidStop = { readonly stoppedAt: Date; readonly recordedAt: Date };

// InMemory (espelha a lógica do Prisma repo 1:1; a corrida/idempotência REAL roda no teste DB-gated). Compõe o
// impound repo de MEMÓRIA para (a) ler o processo (t0/frozen/yard/profile) e (b) ENCADEAR o CustodyEvent na cadeia
// existente (reusa impound.appendEvent — NÃO duplica a lógica probatória). Perfis/timezone são injetados por teste.
export class InMemoryChargeRepository implements ChargeRepository {
  async observeManualCutover(_tenantId: string): Promise<boolean> {
    return false; // Não há produtor de estado em memória.
  }
  private readonly charges: ProcessCharge[] = [];
  private readonly runs: MemoryAccrualRun[] = [];
  private readonly profiles = new Map<string, StoredProfile>();
  private readonly regimeByProcess = new Map<string, StoredProfile>();
  private readonly timezones = new Map<string, string>();
  private readonly entryReceipts = new Map<string, EntryCompositionReceipt>();
  // Chave do lançamento à mão → cobrança (o par das colunas manual_action_id/manual_request_hash).
  private readonly manualActions = new Map<string, { readonly chargeId: string; readonly manualRequestHash: string }>();
  private readonly legacyConference = new Map<string, LegacyConferenceForTests>();
  // B-PAGOU-PARA-DIARIA — o par das colunas daily_paid_stop_*, por `organização:processo`.
  private readonly paidStops = new Map<string, MemoryPaidStop>();

  constructor(
    private readonly impound: Pick<ImpoundRepository, "appendEvent" | "findProcessById"> & Pick<MemoryImpoundAuctionDep, "listDailySuspensions"> & Partial<Pick<InMemoryImpoundRepository, "findEntryYardFromHistory">>,
  ) {}

  readonly actorReadUnit: ChargeActorReadUnitRunner = {
    run: (actor, processId, notFound, work) => work({
      charges: this,
      assertActorInScope: async () => undefined,
      countStuckNfse: async (now) => {
        const process = await this.impound.findProcessById(actor.tenantId, processId);
        if (!process) throw notFound();
        if (!process.yardId) return 0;
        const { getMemoryFiscalDocumentRepositoryForTests } = await import("../fiscal/fiscal-document.service.js");
        return getMemoryFiscalDocumentRepositoryForTests().countStuckNfse(actor.tenantId, process.yardId, now);
      },
    }),
  };

  async listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]> {
    return this.charges
      .filter((charge) => charge.tenantId === input.tenantId && charge.processId === input.processId)
      .sort((left, right) => sortCharge(left, right));
  }

  async maxDailyPeriodSeq(tenantId: string, processId: string): Promise<number> {
    return this.charges
      .filter((c) => c.tenantId === tenantId && c.processId === processId && c.kind === "DAILY")
      .reduce((max, c) => Math.max(max, c.periodSeq ?? 0), 0);
  }

  async getEntryComposition(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined> {
    const scope = { where: { tenantId_processId: { tenantId, processId } }, // M03-03c receipt tenant filter
    };
    return this.entryReceipts.get(`${scope.where.tenantId_processId.tenantId}:${scope.where.tenantId_processId.processId}`);
  }

  async registerEntryComposition(input: RegisterEntryCompositionInput): Promise<RegisterEntryCompositionResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existing = [...this.entryReceipts.values()].find((receipt) =>
      receipt.tenantId === input.tenantId
      && receipt.actorUserId === input.actorUserId
      && receipt.clientActionId === input.clientActionId);
    if (existing) {
      if (existing.requestHash !== input.requestHash || existing.processId !== input.processId) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "idempotency_key_reused", "The idempotency key was already used with another request.");
      }
      return { receipt: existing, charges: this.charges.filter((charge) => existing.chargeIds.includes(charge.id)), idempotentReplay: true };
    }
    const registered = await this.getEntryComposition(input.tenantId, input.processId);
    if (registered) {
      if (!isMissingRemovalOnly(input)) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "entry_composition_already_registered", "Entry composition was already registered.");
      }
      const stored = await this.findManualChargeByAction(input.tenantId, input.clientActionId);
      if (stored) {
        assertSameMissingRemoval(stored, input);
        return { receipt: registered, charges: [stored.charge], idempotentReplay: true };
      }
      assertEntryStillInCustody(process.status);
      assertEntryNotExempt(registered);
      const removal = await this.createChargeWithItem({ ...input.charges[0]!, actorId: input.actorUserId, manualActionId: input.clientActionId, manualRequestHash: input.requestHash });
      return { receipt: registered, charges: [removal], idempotentReplay: false };
    }
    assertEntryStillInCustody(process.status);
    if (input.charges.filter((charge) => charge.kind === "REMOVAL").length > 1) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "Only one removal charge is allowed in an entry composition.");
    }
    const before = this.charges.length;
    try {
      const charges: ProcessCharge[] = [];
      for (const draft of input.charges) charges.push(await this.createChargeWithItem(draft));
      const receipt: EntryCompositionReceipt = {
        tenantId: input.tenantId, actorUserId: input.actorUserId, clientActionId: input.clientActionId,
        processId: input.processId, requestHash: input.requestHash, exempt: input.exemptionReason !== undefined,
        exemptionReason: input.exemptionReason, chargeIds: charges.map((charge) => charge.id), createdAt: new Date(),
      };
      this.entryReceipts.set(`${input.tenantId}:${input.processId}`, receipt);
      return { receipt, charges, idempotentReplay: false };
    } catch (error) {
      this.charges.splice(before);
      throw error;
    }
  }

  async createManualCharge(input: CreateManualChargeInput): Promise<ProcessCharge> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.kind === "ADJUSTMENT") {
      const amountCents = moneyToExactCents(input.totalAmount);
      if (amountCents !== 0n) {
        await assertMemoryFiscalRito(input.tenantId, input.processId); // D7_MEMORY_NEGATIVE_ADJUSTMENT
        // A leitura e o append compartilham a trava do processo.
        const lines = this.charges.filter((line) => line.tenantId === input.tenantId && line.processId === input.processId);
        if (amountCents < 0n) assertTransportDiscountWithinNet(input, lines);
        assertManualAdjustment(input, lines);
      }
    }
    const now = new Date();
    const charge: ProcessCharge = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: input.kind,
      refDate: input.refDate,
      description: input.description,
      quantity: input.quantity,
      unitAmount: input.unitAmount,
      totalAmount: input.totalAmount,
      currency: input.currency,
      adjustmentOfChargeId: input.adjustmentOfChargeId,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    // REMOVAL só 1 por processo (espelha o partial-unique process_charges_removal_once_key).
    if (charge.kind === "REMOVAL") {
      const lines = this.charges.filter((c) => c.tenantId === charge.tenantId && c.processId === charge.processId);
      const clash = lines.find((c) => c.kind === "REMOVAL");
      if (clash) {
        const originalCents = moneyToExactCents(clash.totalAmount);
        const netCents = lines.reduce((cents, line) => (
          line.kind === "ADJUSTMENT" && line.clientActionId === undefined && line.adjustmentOfChargeId === clash.id
            ? cents + moneyToExactCents(line.totalAmount)
            : cents
        ), originalCents);
        throw removalAlreadyChargedError(originalCents !== 0n && netCents === 0n);
      }
    }
    this.claimManualAction(input, charge.id);
    this.charges.push(charge);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: chargeEventType(charge.kind), payload: buildChargeEventPayload(charge), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return charge;
  }

  async findManualChargeByAction(tenantId: string, manualActionId: string): Promise<StoredManualCharge | undefined> {
    const claimed = this.manualActions.get(`${tenantId}:${manualActionId}`);
    const charge = claimed && this.charges.find((line) => line.tenantId === tenantId && line.id === claimed.chargeId);
    return claimed && charge
      ? { charge, createdBy: charge.createdBy, manualRequestHash: claimed.manualRequestHash }
      : undefined;
  }

  // Espelha o unique parcial (organização, chave): recusa ANTES da linha e do evento.
  private claimManualAction(input: Pick<CreateManualChargeInput, "tenantId" | "manualActionId" | "manualRequestHash">, chargeId: string): void {
    if (input.manualActionId === undefined || input.manualRequestHash === undefined) return;
    const claim = `${input.tenantId}:${input.manualActionId}`;
    if (this.manualActions.has(claim)) throw clientActionConflictError();
    this.manualActions.set(claim, { chargeId, manualRequestHash: input.manualRequestHash });
  }

  async findRemovalByClientAction(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined> {
    return this.charges.find(
      (charge) => charge.tenantId === tenantId && charge.kind === "REMOVAL" && charge.clientActionId === clientActionId,
    );
  }

  async createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge> {
    const existingAction = await this.findRemovalByClientAction(input.tenantId, input.clientActionId);
    if (existingAction) {
      if (existingAction.processId === input.processId) return existingAction;
      throw new ChargeError(409, "CHARGE_CONFLICT", "client_action_id_reused", "A chave de ação já foi usada em outro processo.");
    }
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (this.charges.some((charge) => charge.tenantId === input.tenantId && charge.processId === input.processId && charge.kind === "REMOVAL")) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A removal charge already exists for this process.");
    }
    assertEntryStillInCustody(process.status);
    assertEntryNotExempt(this.entryReceipts.get(`${input.tenantId}:${input.processId}`));
    const now = new Date();
    const charge: ProcessCharge = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: "REMOVAL",
      quantity: "1.00",
      unitAmount: input.unitAmount,
      totalAmount: input.unitAmount,
      currency: input.currency,
      tariffId: input.tariffId,
      serviceCatalogId: input.serviceCatalogId,
      clientActionId: input.clientActionId,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.charges.push(charge);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: chargeEventType(charge.kind),
        payload: buildChargeEventPayload(charge),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return charge;
  }

  async reconcileRemovalExit(
    input: ReconcileRemovalExitInput,
    resolveTarget: RemovalExitTargetResolver,
  ): Promise<ReconcileRemovalExitResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const removal = this.charges.find((line) => line.tenantId === input.tenantId && line.processId === input.processId && line.kind === "REMOVAL");
    if (!removal) return { deltaCents: 0 };
    const context = await this.loadAccrualContext(input.tenantId, input.processId);
    if (!context) return { deltaCents: 0 };
    const target = await resolveTarget(removal, context);
    if (!target) return { deltaCents: 0 };
    const currentCents = this.charges
      .filter((line) => line.tenantId === input.tenantId && line.processId === input.processId && (line.id === removal.id || (line.kind === "ADJUSTMENT" && line.adjustmentOfChargeId === removal.id && line.clientActionId != null)))
      .reduce((sum, line) => sum + moneyToCents(line.totalAmount), 0);
    const deltaCents = Math.max(0, moneyToCents(target.amount) - currentCents);
    if (deltaCents === 0 || input.readOnly) return { deltaCents };
    const now = new Date();
    const charge: ProcessCharge = {
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId, kind: "ADJUSTMENT",
      description: "Reajuste de remoção pela tarifa vigente na saída", quantity: "1.00",
      unitAmount: centsToMoney(deltaCents), totalAmount: centsToMoney(deltaCents), currency: target.currency,
      tariffId: target.tariffId, serviceCatalogId: removal.serviceCatalogId,
      clientActionId: input.releaseId, adjustmentOfChargeId: removal.id,
      createdBy: input.actorId, updatedBy: input.actorId, createdAt: now, updatedAt: now,
    };
    this.charges.push(charge);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "ADJUSTMENT", payload: buildChargeEventPayload(charge), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return { deltaCents, charge };
  }


  // B-LEG-M03-03b — createChargeWithItem (InMemory): espelha o Prisma — confere o processo, a remoção única, LÊ a
  // base do teto (R-2) e aplica R-1 a R-3 por applyItemTerms, tudo no mesmo passo síncrono (o laço de eventos não
  // intercala entre a leitura da base e o push, como a trava FOR UPDATE do Postgres).
  async createChargeWithItem(input: CreateChargeWithItemInput): Promise<ProcessCharge> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.checkLegacyRemoval && input.kind === "REMOVAL") {
      assertEntryStillInCustody(process.status);
      assertEntryNotExempt(this.entryReceipts.get(`${input.tenantId}:${input.processId}`));
    }
    const processLines = this.charges.filter((c) => c.tenantId === input.tenantId && c.processId === input.processId);
    if (input.kind === "REMOVAL" && processLines.some((c) => c.kind === "REMOVAL")) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A removal charge already exists for this process.");
    }
    const terms = applyItemTerms({
      billingMode: input.billingMode,
      informedQuantity: input.informedQuantity,
      franchise: input.franchise,
      itemCap: input.itemCap,
      unitAmount: input.unitAmount,
      capBase: capBaseFor(processLines, input.serviceCatalogId),
    });
    // M03-03c exact decimal total
    const now = new Date();
    const charge: ProcessCharge = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: input.kind,
      refDate: input.refDate,
      description: input.description,
      quantity: terms.chargedQuantity,
      unitAmount: input.unitAmount,
      totalAmount: terms.totalAmount,
      currency: input.currency,
      tariffId: input.tariffId,
      serviceCatalogId: input.serviceCatalogId,
      billingMode: input.billingMode,
      informedQuantity: input.informedQuantity,
      franchiseApplied: terms.franchiseApplied,
      capApplied: terms.capApplied,
      capBaseQuantity: terms.capBaseQuantity,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.claimManualAction(input, charge.id);
    this.charges.push(charge);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: chargeEventType(charge.kind), payload: buildChargeEventPayload(charge), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return { ...charge, capReached: terms.capReached };
  }

  async settleProcess(input: SettleProcessInput): Promise<SettleResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.origin !== "auctioneer") assertSettlementBeforeAuctionList(process.status);
    const creditBook = this.charges.filter((row) => row.tenantId === input.tenantId && row.processId === input.processId);
    const paymentUpdates = prepareAuctionPaymentCredits(input, creditBook, process.status, (row) => isExigibleCharge(row) ? chargePayableCents(row, creditBook) : 0);
    for (const update of paymentUpdates) {
      const index = this.charges.findIndex((row) => row.tenantId === input.tenantId && row.processId === input.processId && row.id === update.chargeId);
      this.charges[index] = { ...this.charges[index], paidAmount: update.after, updatedAt: new Date(), updatedBy: input.actorId };
    }
    // (1) RECONCILIAÇÃO POR VALOR (M1): p/ cada DAILY sobre-acumulada posta o RESÍDUO que zera o LÍQUIDO
    // (=−líquido, computado do ledger ATUAL). Idempotente POR VALOR: líquido já 0 ⇒ nada a postar (nunca estorna
    // 2×); um −0,01 pré-existente ⇒ posta só o que falta; nunca sobre/sub-estorna. Estorna só as sobre-acumuladas.
    let estornoCount = 0;
    for (const estorno of input.estornos) {
      const lines = this.charges.filter((c) => c.tenantId === input.tenantId && c.processId === input.processId);
      const residualCents = -dailyNetCents(estorno.dailyChargeId, lines);
      if (residualCents === 0) continue;
      assertSystemDailyReversalText(SETTLEMENT_DAILY_REVERSAL_TEXT);
      await this.createManualCharge({
        tenantId: input.tenantId,
        processId: input.processId,
        kind: "ADJUSTMENT",
        description: SETTLEMENT_DAILY_REVERSAL_TEXT,
        quantity: "1.00",
        unitAmount: centsToMoney(Math.abs(residualCents)), // magnitude (CHECK unit_amount >= 0)
        totalAmount: centsToMoney(residualCents), // delta ASSINADO (append-only, cai na cadeia)
        currency: estorno.currency,
        adjustmentOfChargeId: estorno.dailyChargeId,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      });
      estornoCount += 1;
    }
    // (2) QUITAÇÃO: carimba settled_* nas linhas EXIGÍVEIS (REMOVAL/DAILY/ADDITIONAL) não quitadas — NUNCA amount.
    const chargeIds: string[] = [];
    for (let index = 0; index < this.charges.length; index += 1) {
      const charge = this.charges[index];
      if (charge.tenantId !== input.tenantId || charge.processId !== input.processId) continue;
      if ((charge.kind === "ADJUSTMENT" && charge.clientActionId === undefined) || charge.settledAt !== undefined) continue;
      // B-LEG-M03-04a — alocação parcial EXPLÍCITA: fora da seleção, a linha NÃO é carimbada.
      if (input.onlyChargeIds !== undefined && !input.onlyChargeIds.includes(charge.id)) continue;
      this.charges[index] = {
        ...charge,
        settledAt: input.occurredAt,
        settlementNote: input.note,
        updatedBy: input.actorId,
        updatedAt: new Date(),
      };
      chargeIds.push(charge.id);
    }
    // (3) settledTotal = total do livro APÓS o estorno (SETTLED_TOTAL_NO_EXCESS).
    const settledTotal = centsToMoney(settledLedgerCents(
      this.charges.filter((c) => c.tenantId === input.tenantId && c.processId === input.processId),
    ));
    // (4) SETTLEMENT na cadeia hash — só se HOUVE ato (idempotência: re-run sem pendência não duplica evento).
    if (chargeIds.length > 0 || estornoCount > 0 || paymentUpdates.length > 0) {
      await this.impound.appendEvent({
        tenantId: input.tenantId,
        processId: input.processId,
        event: {
          type: "SETTLEMENT",
          payload: buildSettlementEventPayload(settledTotal, chargeIds, input.origin, input.accountingReceiptId),
          occurredAt: input.occurredAt,
          actorId: input.actorId,
        },
      });
    }
    return { settledTotal, settledCount: chargeIds.length, estornoCount, chargeIds };
  }

  // B-LEG-M03-08a — reabre as cobranças do ato estornado. Confere TODAS antes de mexer na primeira.
  async reopenSettledCharges(input: ReopenSettledChargesInput): Promise<number> {
    const indexes = this.charges.flatMap((charge, index) =>
      charge.tenantId === input.tenantId &&
      charge.processId === input.processId &&
      input.chargeIds.includes(charge.id) &&
      charge.settledAt?.getTime() === input.settledAt.getTime()
        ? [index]
        : [],
    );
    if (indexes.length !== input.chargeIds.length) throw settlementStateChangedError();
    for (const index of indexes) {
      this.charges[index] = {
        ...this.charges[index]!,
        settledAt: undefined,
        settlementNote: undefined,
        updatedBy: input.actorId,
        updatedAt: new Date(),
      };
    }
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "SETTLEMENT_REVERSAL",
        payload: buildSettlementReversalEventPayload(input.settlementId, input.chargeIds),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return indexes.length;
  }

  // B-PAGOU-PARA-DIARIA — a primeira parada vale, como no banco.
  async stopDailiesPaidInFull(input: StopDailiesPaidInFullInput): Promise<void> {
    const key = `${input.tenantId}:${input.processId}`;
    if (!this.paidStops.has(key)) this.paidStops.set(key, { stoppedAt: input.stoppedAt, recordedAt: input.recordedAt });
  }

  async resumeDailiesAfterReversal(input: ResumeDailiesAfterReversalInput): Promise<void> {
    const key = `${input.tenantId}:${input.processId}`;
    const stop = this.paidStops.get(key);
    if (stop && stop.recordedAt.getTime() >= input.reversedActRecordedAt.getTime()) this.paidStops.delete(key);
  }

  // A unidade de memória recusou: as paradas da organização voltam ao que eram (no banco, a transação desfaz).
  snapshotPaidStops(tenantId: string): () => void {
    const ofTenant = (key: string): boolean => key.startsWith(`${tenantId}:`);
    const before = [...this.paidStops].filter(([key]) => ofTenant(key));
    return () => {
      for (const key of [...this.paidStops.keys()]) if (ofTenant(key)) this.paidStops.delete(key);
      for (const [key, stop] of before) this.paidStops.set(key, stop);
    };
  }

  // B-LEG-M01-03 (conserto SEG-7-12-01) — estorno de DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only)
  // reusado pela reconciliação da correção da data de entrada. Idempotente por valor (dailyNetCents == 0 ⇒ skip).
  async reverseDailyCharges(input: ReverseDailyChargesInput): Promise<number> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    let reversed = 0;
    for (const estorno of input.estornos) {
      const lines = this.charges.filter((c) => c.tenantId === input.tenantId && c.processId === input.processId);
      const residualCents = -dailyNetCents(estorno.dailyChargeId, lines);
      if (residualCents === 0) continue;
      assertSystemDailyReversalText(input.description);
      await this.createManualCharge({
        tenantId: input.tenantId,
        processId: input.processId,
        kind: "ADJUSTMENT",
        description: input.description,
        quantity: "1.00",
        unitAmount: centsToMoney(Math.abs(residualCents)),
        totalAmount: centsToMoney(residualCents),
        currency: estorno.currency,
        adjustmentOfChargeId: estorno.dailyChargeId,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      });
      reversed += 1;
    }
    return reversed;
  }

  async accrueDailyCharge(input: AccrueDailyChargeInput): Promise<AccrueDailyChargeResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // B-GRV-ANULADO-GERA-DIARIA — anulado não recebe diária por porta nenhuma.
    if (process.status === "CANCELLED") return { created: false };
    const periodSeq =
      input.duePeriodSeq === undefined
        ? await this.legacyDailyPeriodSeq(input.tenantId, input.processId, input.periodSeq, input.occurredAt)
        : await this.dueDailyPeriodSeq(input.tenantId, input.processId, input.duePeriodSeq, input.refDate, input.refDateOccurrence, input.occurredAt, input.excludedDailyIds);
    if (periodSeq === undefined) return { created: false };
    // B-GRV-DESCONTO-PARCIAL — lido ANTES de gravar a linha nova: depois dela, a última linha do dia seria ela mesma.
    const lines = await this.listCharges({ tenantId: input.tenantId, processId: input.processId });
    const unitCents = moneyToCents(input.unitAmount);
    const carriedCents = carriedDayAdjustmentCents(lines, input.refDate, unitCents); // ADJUSTMENT_FOLLOWS_DAY
    const now = new Date();
    const charge: ProcessCharge = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: "DAILY",
      periodSeq,
      refDate: input.refDate,
      quantity: "1.00",
      unitAmount: input.unitAmount,
      totalAmount: input.unitAmount, // quantity=1 ⇒ total = unit
      currency: input.currency,
      tariffId: input.tariffId,
      // B-LEG-M03-03b (A-15): a diária nova grava o item do catálogo e a modalidade; a quantidade segue 1.
      serviceCatalogId: input.serviceCatalogId,
      billingMode: "DAILY",
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.charges.push(charge);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "CHARGE_ACCRUAL", payload: buildChargeEventPayload(charge), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    if (carriedCents !== 0) {
      await this.createManualCharge({
        tenantId: input.tenantId,
        processId: input.processId,
        kind: "ADJUSTMENT",
        description: carriedAdjustmentDescription(input.refDate),
        quantity: "1.00",
        unitAmount: centsToMoney(Math.abs(carriedCents)),
        totalAmount: centsToMoney(carriedCents),
        currency: input.currency,
        adjustmentOfChargeId: charge.id,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      });
    }
    return { created: true, charge };
  }

  // Via histórica (chamada direta ao repo): idempotência pelo period_seq, que espelha o partial-unique WHERE
  // kind='DAILY'. undefined ⇒ já acumulada (no-op).
  private async legacyDailyPeriodSeq(tenantId: string, processId: string, periodSeq: number, occurredAt: Date): Promise<number | undefined> {
    const exists = this.charges.some(
      (c) => c.tenantId === tenantId && c.processId === processId && c.kind === "DAILY" && c.periodSeq === periodSeq,
    );
    if (exists) return undefined;
    const memoryCtx = await this.loadAccrualContext(tenantId, processId);
    if (memoryCtx?.legacyHold) throw legacyHoldUnderLockError();
    if (memoryCtx?.enteredAt) {
      const memoryAsOf = effectiveAsOf(memoryCtx.frozenAt, occurredAt);
      const memoryDueCount = summarizeAccrual(buildAccrualParams(memoryCtx, memoryAsOf)).nAccrue;
      if (periodSeq > memoryDueCount) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "The daily charge is not due under the process lock (auction period open).");
      }
    }
    return periodSeq;
  }

  // A-01 — autoridade da idempotência: sob a trava do processo, reconfirma que o período é DEVIDO no horizonte
  // vigente e que a ocorrência ainda não tem cobertura líquida. Devolve o próximo period_seq FÍSICO (max+1) ou
  // undefined quando a ocorrência já está coberta.
  private async dueDailyPeriodSeq(
    tenantId: string,
    processId: string,
    duePeriodSeq: number,
    refDate: string,
    refDateOccurrence: number,
    occurredAt: Date,
    excludedDailyIds?: ReadonlySet<string>,
  ): Promise<number | undefined> {
    const memoryCtx = await this.loadAccrualContext(tenantId, processId);
    if (!memoryCtx?.enteredAt) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "The daily charge is not due under the process lock (auction period open).");
    }
    if (memoryCtx.legacyHold) throw legacyHoldUnderLockError();
    const memoryAsOf = effectiveAsOf(memoryCtx.frozenAt, occurredAt);
    const periods = computeDuePeriods(buildAccrualParams(memoryCtx, memoryAsOf));
    const due = periods[duePeriodSeq - 1];
    const occurrenceUnderLock = periods.slice(0, duePeriodSeq).filter((period) => period.refDate === refDate).length;
    if (!due || due.refDate !== refDate || occurrenceUnderLock !== refDateOccurrence) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "The daily charge is not due under the process lock (auction period open).");
    }
    const lines = await this.listCharges({ tenantId, processId });
    if (!dailyUncoveredPeriodSeqs(lines, periods, excludedDailyIds).has(duePeriodSeq)) return undefined;
    return (await this.maxDailyPeriodSeq(tenantId, processId)) + 1;
  }

  async loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const key = `${tenantId}:${processId}`;
    const regime = process.regime
      ? await this.readAccrualRegime(tenantId, process.profileId, process.regime)
      : this.regimeByProcess.get(key) ?? this.captureRegime(key, await this.readAccrualRegime(tenantId, process.profileId));
    const branchId = process.yardId
      ? await getMemoryBranchRepositoryForTests().findYardBranchId(tenantId, process.yardId)
      : undefined;
    const entryYardId = this.impound.findEntryYardFromHistory?.(tenantId, processId);
    const entryYard = entryYardId ?? process.yardId;
    const yardAtEntry = entryYard
      ? await (await import("../yard/yard.service.js")).getMemoryYardRepositoryForTests().findYardById(tenantId, entryYard)
      : undefined;
    const branchAtEntry = entryYardId ? await getMemoryBranchRepositoryForTests().findYardBranchId(tenantId, entryYardId) : branchId;
    const entryBranchId = yardAtEntry?.branchId || branchAtEntry || null;
    // Sem mapa do antigo semeado = processo comum (a MESMA regra do Prisma: decideLegacyChargeBasis).
    const conference = this.legacyConference.get(`${tenantId}:${processId}`);
    const legacyBasis = decideLegacyChargeBasis(conference?.legacyMapped || conference?.promotedFromArchive ? 1 : 0, conference?.latest ?? null, conference?.paidOn ?? null);
    const timezone = this.timezones.get(`${tenantId}:${processId}`) ?? (entryYardId ? yardAtEntry?.timezone : undefined) ?? "America/Sao_Paulo";
    return {
      tenantId,
      processId,
      ...legacyAccrualFields(legacyBasis, await this.listCharges({ tenantId, processId }), timezone),
      processStatus: process.status,
      enteredAt: process.billingEntryLockedAt ? process.billingEnteredAt : process.enteredAt,
      // B-GRV-ANULADO-GERA-DIARIA — anulado antigo, sem congelamento, conta como congelado na data da anulação.
      frozenAt: process.frozenAt ?? process.voidedAt,
      dailyPaidStopAt: this.paidStops.get(`${tenantId}:${processId}`)?.stoppedAt,
      timezone,
      scope: regime.scope,
      model: regime.model,
      cap: regime.cap,
      dailyServiceCatalogId: regime.dailyServiceCatalogId,
      dailyDateMidnightRule: regime.dailyDateMidnightRule ?? false,
      dailyDateOvernightRule: regime.dailyDateOvernightRule ?? false,
      dailyFreeAllowance: regime.dailyFreeAllowance ?? null,
      dailyItemCap: regime.dailyItemCap ?? null,
      branchId: branchId || undefined,
      entryBranchId,
      vehicleCategory: process.vehicleCategory,
      suspensions: await this.impound.listDailySuspensions(tenantId, processId),
    };
  }

  private async readAccrualRegime(tenantId: string, profileId: string, snapshot?: ProcessRegime): Promise<StoredProfile> {
    const fixture = this.profiles.get(`${tenantId}:${profileId}`);
    if (snapshot) {
      const dailyServiceCatalogId = snapshot.dailyServiceCatalogId
        ?? (fixture ? fixture.dailyServiceCatalogId : (await this.findLiveProfile(tenantId, profileId))?.dailyServiceCatalogId);
      return {
        scope: snapshot.scope,
        model: snapshot.dailyModel,
        cap: snapshot.dailyCap,
        dailyServiceCatalogId,
        dailyDateMidnightRule: snapshot.dailyDateMidnightRule,
        dailyDateOvernightRule: snapshot.dailyDateOvernightRule,
        dailyFreeAllowance: snapshot.dailyFreeAllowance === undefined ? null : Number(snapshot.dailyFreeAllowance),
        dailyItemCap: snapshot.dailyQuantityCap === undefined ? null : Number(snapshot.dailyQuantityCap),
      };
    }
    if (fixture) return fixture;
    const profile = await this.findLiveProfile(tenantId, profileId);
    if (!profile) return { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" };
    const { getMemoryServiceCatalogRepositoryForTests } = await import("../service-catalog/service-catalog.service.js");
    const service = profile.dailyServiceCatalogId
      ? await getMemoryServiceCatalogRepositoryForTests().findById(tenantId, profile.dailyServiceCatalogId)
      : undefined;
    return {
      scope: profile.scope,
      model: profile.dailyModel,
      cap: profile.dailyCap,
      dailyServiceCatalogId: profile.dailyServiceCatalogId,
      dailyDateMidnightRule: profile.dailyDateMidnightRule,
      dailyDateOvernightRule: profile.dailyDateOvernightRule,
      dailyFreeAllowance: service?.freeAllowance,
      dailyItemCap: service?.quantityCap,
    };
  }

  private async findLiveProfile(tenantId: string, profileId: string) {
    const { getMemoryJurisdictionRepositoryForTests } = await import("../jurisdiction/jurisdiction.service.js");
    return getMemoryJurisdictionRepositoryForTests().findProfileById(tenantId, profileId);
  }

  // B-O6R-12 — quando o processo em memória não traz retrato, congela na primeira leitura.
  private captureRegime(key: string, profile: StoredProfile): StoredProfile {
    const captured = this.regimeByProcess.get(key);
    if (captured) return captured;
    this.regimeByProcess.set(key, profile);
    return profile;
  }

  async listAccrualCandidates(): Promise<readonly string[]> {
    // O sweep é PRISMA-only (gated por persistence=prisma); os testes InMemory exercitam accrueProcess direto.
    return [];
  }

  async countAccrualCandidatesAfter(): Promise<number> {
    return 0;
  }

  async claimRun(input: ClaimRunInput): Promise<ClaimRunResult> {
    const now = new Date();
    const lease = { leaseToken: input.token, leaseUntil: now.getTime() + input.leaseMs, lastProgressAt: now };
    const index = this.runs.findIndex((run) => run.tenantId === input.tenantId && (run.status === "running" || run.status === "partial"));
    if (index >= 0) {
      const open = this.runs[index];
      if (open.leaseUntil !== undefined && open.leaseUntil > now.getTime()) return { kind: "busy" };
      this.runs[index] = { ...open, ...lease, status: "running", remainingCount: undefined, sliceCount: open.sliceCount + 1 };
      return {
        kind: "claimed",
        runId: open.id,
        cursorProcessId: open.cursorProcessId,
        processedCount: open.processedCount,
        accruedCount: open.accruedCount,
        errorCount: open.errorCount,
      };
    }
    const tooRecent = this.runs.some(
      (run) =>
        run.tenantId === input.tenantId &&
        run.status === "completed" &&
        run.finishedAt !== undefined &&
        run.finishedAt.getTime() > now.getTime() - input.minIntervalMs,
    );
    if (tooRecent) return { kind: "not_due" };
    const run: MemoryAccrualRun = {
      id: randomUUID(),
      tenantId: input.tenantId,
      runDate: input.runDate,
      status: "running",
      processedCount: 0,
      accruedCount: 0,
      errorCount: 0,
      sliceCount: 1,
      startedAt: now,
      createdAt: now,
      ...lease,
    };
    this.runs.push(run);
    return { kind: "claimed", runId: run.id, processedCount: 0, accruedCount: 0, errorCount: 0 };
  }

  async checkpointRun(input: CheckpointRunInput): Promise<boolean> {
    const index = this.runs.findIndex((run) => run.tenantId === input.tenantId && run.id === input.runId && run.leaseToken === input.token);
    if (index < 0) return false;
    const now = new Date();
    const open = input.status === "running";
    this.runs[index] = {
      ...this.runs[index],
      status: input.status,
      cursorProcessId: input.cursorProcessId,
      processedCount: input.processedCount,
      accruedCount: input.accruedCount,
      errorCount: input.errorCount,
      remainingCount: input.remainingCount,
      lastProgressAt: now,
      leaseToken: open ? input.token : undefined,
      leaseUntil: open ? now.getTime() + input.leaseMs : undefined,
      finishedAt: input.status === "completed" ? now : undefined,
    };
    return true;
  }

  async lastAccrualProgressAt(tenantId: string): Promise<Date | undefined> {
    const progress = this.runs.flatMap((run) => (run.tenantId === tenantId && run.lastProgressAt ? [run.lastProgressAt.getTime()] : []));
    return progress.length > 0 ? new Date(Math.max(...progress)) : undefined;
  }

  // ── setters de teste ──────────────────────────────────────────────────────────────────────────────────────
  setProfileForTests(tenantId: string, profileId: string, profile: StoredProfile): void {
    this.profiles.set(`${tenantId}:${profileId}`, profile);
  }

  setTimezoneForTests(tenantId: string, processId: string, timezone: string): void {
    this.timezones.set(`${tenantId}:${processId}`, timezone);
  }

  // Conferência do sistema antigo: legacyMapped=false cobre o processo comum e o SÓ promovido do arquivo.
  setLegacyConferenceForTests(tenantId: string, processId: string, conference: LegacyConferenceForTests): void {
    this.legacyConference.set(`${tenantId}:${processId}`, conference);
  }

  getRunsForTests(): readonly DailyAccrualRun[] {
    return [...this.runs];
  }

  // VOLTA conf-pr676-seg-7-559 (AT-01) — captura o ledger de UM processo para a unidade de trabalho da correção da
  // entrada (impound.repository.ts). A função devolvida repõe exatamente as linhas desse processo como estavam
  // (descarta as acrescentadas, devolve as alteradas), sem tocar linha de outro processo.
  captureProcessCharges(tenantId: string, processId: string): () => void {
    const belongs = (charge: ProcessCharge): boolean => charge.tenantId === tenantId && charge.processId === processId;
    const saved = this.charges.filter(belongs);
    return () => {
      const others = this.charges.filter((charge) => !belongs(charge));
      this.charges.length = 0;
      this.charges.push(...others, ...saved);
    };
  }

  // B-LEG-M03-08a — a unidade de memória recusou: tira as linhas que ela mesma lançou.
  discardUnitCharges(ids: ReadonlySet<string>): void {
    for (let index = this.charges.length - 1; index >= 0; index -= 1) if (ids.has(this.charges[index]!.id)) this.charges.splice(index, 1);
  }

  reset(): void {
    this.charges.length = 0;
    this.runs.length = 0;
    this.profiles.clear();
    this.regimeByProcess.clear();
    this.timezones.clear();
    this.entryReceipts.clear();
    this.legacyConference.clear();
    this.paidStops.clear();
  }
}

export class InMemoryRemovalUnitRunner implements RemovalUnitRunner {
  constructor(private readonly context: RemovalUnitContext) {}

  run<T>(_tenantId: string, work: (context: RemovalUnitContext) => Promise<T>): Promise<T> {
    // B-LEG-M03-03r — memória é single-thread e sem recorte de pátio (o impound de memória é organização inteira):
    // a trava/guarda do ato é nula aqui, salvo se o contexto injetado trouxer a sua.
    return work({ lockProcessAndAssertScope: async () => undefined, ...this.context });
  }

  peekRemoval(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined> {
    return this.context.charges.findRemovalByClientAction(tenantId, clientActionId);
  }
}

// Ordena o ledger: REMOVAL, DAILY (por period_seq), ADDITIONAL, ADJUSTMENT — depois por created_at.
const KIND_ORDER: Record<ProcessCharge["kind"], number> = { REMOVAL: 0, DAILY: 1, ADDITIONAL: 2, ADJUSTMENT: 3 };
function sortCharge(left: ProcessCharge, right: ProcessCharge): number {
  if (KIND_ORDER[left.kind] !== KIND_ORDER[right.kind]) return KIND_ORDER[left.kind] - KIND_ORDER[right.kind];
  if (left.kind === "DAILY" && right.kind === "DAILY") return (left.periodSeq ?? 0) - (right.periodSeq ?? 0);
  return left.createdAt.getTime() - right.createdAt.getTime();
}

// ── B-LEG-M03-04a — depósito e unidade do ATO de quitação manual, versão MEMÓRIA ────────────────────────────
// Dublê honesto (mesmo contrato do Prisma): a prova REAL de atomicidade/RLS é a suíte -db; aqui as três
// unicidades da migration são simuladas para o replay/409 do serviço ser exercitável em memória.

/** B-LEG-M03-08a — o ledger ou o título mudou entre a leitura e a gravação do estorno: nada é gravado. */
export function settlementStateChangedError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "settlement_state_changed",
    "The charges or the title of this settlement changed; nothing was reversed.",
  );
}

export function reversalReturnInProgressError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "reversal_return_in_progress", "There is a return in progress for this vehicle.");
}

export class InMemorySettlementReversalStore implements SettlementReversalStore {
  private readonly rows: StoredSettlementReversal[] = [];

  async insert(record: StoredSettlementReversal): Promise<StoredSettlementReversal> {
    if (await this.findBySettlement(record.tenantId, record.settlementId)) {
      throw new SettlementReversalDuplicateError("impound_settlement_reversals_settlement_key");
    }
    if (await this.findByAction(record.tenantId, record.actorUserId, record.clientActionId)) {
      throw new SettlementReversalDuplicateError("impound_settlement_reversals_actor_action_key");
    }
    this.rows.push(record);
    return record;
  }

  async findBySettlement(tenantId: string, settlementId: string): Promise<StoredSettlementReversal | undefined> {
    return this.rows.find((row) => row.tenantId === tenantId && row.settlementId === settlementId);
  }

  async findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementReversal | undefined> {
    return this.rows.find(
      (row) => row.tenantId === tenantId && row.actorUserId === actorUserId && row.clientActionId === clientActionId,
    );
  }

  reset(): void {
    this.rows.length = 0;
  }
}

export class InMemoryManualSettlementStore implements ManualSettlementStore {
  private readonly rows: StoredManualSettlement[] = [];

  // B-LEG-M03-08a — sem o depósito de estornos, todo ato conta como vigente (a unicidade continua a mais estrita).
  constructor(private readonly reversals?: Pick<SettlementReversalStore, "findBySettlement">) {}

  async insert(input: InsertManualSettlementInput): Promise<StoredManualSettlement> {
    if (
      this.rows.some(
        (row) => !!input.actorUserId && row.tenantId === input.tenantId && row.actorUserId === input.actorUserId && row.clientActionId === input.clientActionId,
      )
    ) {
      throw new ManualSettlementDuplicateActionError("impound_manual_settlements_actor_action_key");
    }
    if (input.origin === "online") {
      if (this.rows.some((row) => row.tenantId === input.tenantId && row.receiptId === input.receiptId && row.actNumber === input.actNumber)) {
        throw new ManualSettlementDuplicateActionError("impound_manual_settlements_online_act_key");
      }
    } else if (this.rows.some((row) => row.tenantId === input.tenantId && row.origin === "counter" && row.entryId === input.entryId)) {
      throw new ManualSettlementDuplicateActionError("impound_manual_settlements_entry_key");
    }
    // Um ato VIGENTE por cobrança (no banco, o gatilho impound_settlement_line_single_active): o estornado não conta.
    const settledLines = new Set<string>();
    for (const row of this.rows) {
      if (row.tenantId !== input.tenantId || row.onlineUnlinked || (await this.reversals?.findBySettlement(row.tenantId, row.id))) continue;
      for (const line of row.lines) settledLines.add(line.chargeId);
    }
    if (input.lines.some((line) => settledLines.has(line.chargeId))) {
      throw new ManualSettlementDuplicateActionError("impound_settlement_line_single_active");
    }
    const stored: StoredManualSettlement = {
      id: input.id,
      origin: input.origin ?? "counter",
      paymentIntentId: input.origin === "online" ? input.paymentIntentId : null,
      receiptId: input.origin === "online" ? input.receiptId : null,
      actNumber: input.origin === "online" ? input.actNumber : null,
      postingDate: input.origin === "online" ? input.postingDate : null,
      ...(input.origin === "online" && input.allocations ? { allocations: structuredClone(input.allocations) } : {}),
      ...(input.publicPrincipalId ? { publicPrincipalId: input.publicPrincipalId } : {}),
      tenantId: input.tenantId,
      processId: input.processId,
      actorUserId: input.actorUserId,
      clientActionId: input.clientActionId,
      requestFingerprint: input.requestFingerprint,
      titleId: input.titleId,
      entryId: input.entryId,
      accountId: input.accountId,
      paymentMethod: input.paymentMethod,
      amount: input.amount,
      paidAt: input.paidAt,
      receipt: input.receipt,
      lines: input.lines,
      createdAt: input.createdAt ?? new Date(),
    };
    this.rows.push(stored);
    return stored;
  }

  async findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredManualSettlement | undefined> {
    return this.rows.find(
      (row) => row.tenantId === tenantId && row.actorUserId === actorUserId && row.clientActionId === clientActionId,
    );
  }

  async findById(tenantId: string, settlementId: string): Promise<StoredManualSettlement | undefined> {
    return this.rows.find((row) => row.tenantId === tenantId && row.id === settlementId);
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly SettlementReceiptListItem[]> {
    const rows = this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId)
      .sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime() || (a.id < b.id ? 1 : -1));
    return Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        paidAt: row.paidAt,
        amount: row.amount,
        currency: row.receipt.currency,
        paymentMethod: row.paymentMethod,
        reversedAt: row.onlineUnlink?.occurredAt ?? (await this.reversals?.findBySettlement(tenantId, row.id))?.occurredAt ?? null,
      })),
    );
  }

  // B-GRV-ESTORNO-QUITACAO — o lançamento nasceu de uma quitação do pátio? (lido pelo Financeiro ao desfazer.)
  hasEntry(tenantId: string, entryId: string): boolean {
    return memoryOnlineIngressStore.hasEntry(tenantId, entryId) ||
      this.rows.some((row) => row.tenantId === tenantId && row.entryId === entryId);
  }

  appliedToOnlineEvent(tenantId: string, eventId: string): number {
    return this.rows.reduce((total, row) => {
      if (row.tenantId !== tenantId || row.origin !== "online" || row.onlineUnlinked) return total;
      return total + (row.allocations?.find((item) => item.moneyEventId === eventId)?.serviceCents ?? 0);
    }, 0);
  }

  async unlinkOnlineSettlement(unlink: import("./charge.types.js").OnlineSettlementUnlink): Promise<void> {
    const index = this.rows.findIndex(row => row.tenantId === unlink.tenantId && row.receiptId === unlink.receiptId &&
      row.id === unlink.settlementId && row.origin === "online" && !row.onlineUnlinked);
    const row = this.rows[index];
    if (!row) throw settlementStateChangedError();
    this.rows[index] = { ...row, onlineUnlinked: true, onlineUnlink: unlink };
  }

  captureOnlineActs(tenantId: string): () => void {
    const previous = new Set(this.rows.filter((row) => row.tenantId === tenantId && row.origin === "online"));
    return () => {
      for (let index = this.rows.length - 1; index >= 0; index -= 1) {
        const row = this.rows[index]!;
        if (row.tenantId === tenantId && row.origin === "online" && !previous.has(row)) this.rows.splice(index, 1);
      }
      for (const row of previous) {
        if (!this.rows.includes(row)) this.rows.push(row);
      }
    };
  }

  reset(): void {
    this.rows.length = 0;
    if (this === memoryManualSettlementStore) memoryOnlineIngressStore.reset();
  }
}

const memorySettlementReversalStore = new InMemorySettlementReversalStore();
const memoryManualSettlementStore = new InMemoryManualSettlementStore(memorySettlementReversalStore);

function createMemoryOnlineIngressStore(settlements: ManualSettlementStore): InMemoryOnlineIngressStore {
  return new InMemoryOnlineIngressStore(async (tenantId, accountId) => {
    const account = await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId);
    return account && { id: account.id, currency: account.currency, isActive: account.isActive, openingBalance: account.openingBalance };
  }, (tenantId, eventId) => {
    if (!(settlements instanceof InMemoryManualSettlementStore)) throw new Error("Online memory settlement requires the local act store.");
    return settlements.appliedToOnlineEvent(tenantId, eventId);
  });
}

const memoryOnlineIngressStore = createMemoryOnlineIngressStore(memoryManualSettlementStore);

export function getMemorySettlementReversalStoreForTests(): InMemorySettlementReversalStore {
  return memorySettlementReversalStore;
}

export function getMemoryManualSettlementStoreForTests(): InMemoryManualSettlementStore {
  return memoryManualSettlementStore;
}

// B-CORRECAO-DEPOIS-DA-SAIDA — quem monta o recibo é o serviço; a unidade do ato só acrescenta ao recibo GRAVADO o aviso de
// entrada corrigida depois da saída, lido na mesma fotografia. Sem correção, o recibo é gravado como veio.
export function withReceiptEntryNotice(
  settlements: ManualSettlementStore,
  load: SettlementUnitContext["loadReceiptSources"],
): Pick<SettlementUnitContext, "settlements" | "loadReceiptSources"> {
  let entryNotice: string | undefined;
  return {
    async loadReceiptSources(tenantId, processId, catalogIds) {
      const sources = await load(tenantId, processId, catalogIds);
      entryNotice = sources.process.entryNotice;
      return sources;
    },
    settlements: {
      insert: (input) => settlements.insert(
        entryNotice && input.receipt.version === 2 ? { ...input, receipt: { ...input.receipt, entryNotice } } : input),
      findByAction: (tenantId, actorUserId, clientActionId) => settlements.findByAction(tenantId, actorUserId, clientActionId),
      findById: (tenantId, settlementId) => settlements.findById(tenantId, settlementId),
      listByProcess: (tenantId, processId) => settlements.listByProcess(tenantId, processId),
    },
  };
}

// Unidade de memória: a unidade financeira é a MemoryFinancialUnitOfWork (mutex por tenant + undo-log), o
// ledger é o repositório singleton recebido. O estorno no pátio passa pela mesma fila da origem que a reentrada.
type MemoryPaymentReceipt = OnlinePaymentReceipt & { tenantId: string };
const memoryPaymentReceipts = new WeakMap<InMemoryOnlineIngressStore, Map<string, MemoryPaymentReceipt>>();
const memoryPaymentTrail = new WeakMap<InMemoryOnlineIngressStore, Map<string, OnlinePaymentTrail[]>>();

// O consumidor já detém o mutex da unidade financeira durante esta leitura.
export async function hasPendingOnlineReversalInMemory(tenantId: string, processId: string): Promise<boolean> {
  const receipts = memoryPaymentReceipts.get(memoryOnlineIngressStore);
  if (!receipts?.size) return false;
  const { getMemoryImpoundPaymentRepositoryForTests } = await import("../impound-payments/impound-payment.service.js");
  const intents = await getMemoryImpoundPaymentRepositoryForTests().listByProcess(tenantId, processId);
  const intentIds = new Set(intents.map(intent => intent.id));
  for (const receipt of receipts.values()) {
    if (receipt.tenantId === tenantId && intentIds.has(receipt.intentId)
      && (receipt.pendingCode !== null || (receipt.disputeId && !receipt.disputeResult))) return true;
  }
  return false;
}

export function createMemorySettlementUnitRunner(
  charges: InMemoryChargeRepository,
  impound: Pick<InMemoryImpoundRepository, "findProcessById" | "undoReleasedInYard" | "hasOpenReturn" | "withReentryOriginLock"> & Partial<Pick<InMemoryImpoundRepository, "captureOnlineSettlementState">>,
  // B-LEG-M03-08a — o motor de diárias do serviço que abriu a unidade.
  postDailies: DailyPoster,
  settlements: ManualSettlementStore = memoryManualSettlementStore,
  // B-GRV-PATIO-INTEGRACOES — dublê equivalente da leitura do pátio travado: a conta cadastrada do pátio do processo.
  yards?: Pick<YardRepository, "findYardById" | "findSpotById" | "findAreaById" | "allocate" | "snapshotSpots">,
  reversals: SettlementReversalStore = memorySettlementReversalStore,
  // B-LEI-RETIRADA-QUITADO — repositório de leilão de memória (opcional; sem ele, a porta devolve "nada a retirar").
  auction?: { captureSettlementLots?(tenantId: string, processId: string): () => void; withdrawAfterFullSettlementAtomic(input: { tenantId: string; processId: string; actorId?: string; occurredAt: Date }): Promise<{ withdrawn: boolean; lotIds: readonly string[] }> },
  paymentRepository?: InMemoryImpoundPaymentRepository,
): SettlementUnitRunner {
  const onlineMoney = settlements === memoryManualSettlementStore ? memoryOnlineIngressStore : createMemoryOnlineIngressStore(settlements);
  let receipts = memoryPaymentReceipts.get(onlineMoney);
  if (!receipts) memoryPaymentReceipts.set(onlineMoney, receipts = new Map());
  let trailByTenant = memoryPaymentTrail.get(onlineMoney);
  if (!trailByTenant) memoryPaymentTrail.set(onlineMoney, trailByTenant = new Map());
  const paymentReceipts = receipts;
  const paymentTrail = trailByTenant;
  return {
    async run(tenantId, work, reopenProcessId) {
      const uow = await createDefaultFinancialUnitOfWork();
      const run = () => uow.run(tenantId, async (fin) => {
        const posted = new Set<string>();
        const restorePaidStops = charges.snapshotPaidStops(tenantId);
        const restoreAuctionAccounting = getMemoryAuctionAccountingStoreForTests().snapshot(tenantId);
        let restoreReturn: (() => void) | undefined;
        const restoreOnline = onlineMoney.snapshot(tenantId);
        const restoreOnlineActs = settlements instanceof InMemoryManualSettlementStore ? settlements.captureOnlineActs(tenantId) : undefined;
        const onlineUndo: (() => void)[] = [];
        const onlineProcesses = new Set<string>();
        const paymentRepo = async () => paymentRepository ??
          (await import("../impound-payments/impound-payment.service.js")).getMemoryImpoundPaymentRepositoryForTests();
        const onlinePayments: OnlinePaymentUnitStore = {
          async isPeriodOpen(month) {
            const { getMemoryFinancialPeriodCloseRepositoryForTests } = await import("../financial-titles/financial-title.service.js");
            return !await getMemoryFinancialPeriodCloseRepositoryForTests().isPeriodClosed(tenantId, month);
          },
          async read(input) {
            const repo = await paymentRepo();
            const intent = await repo.findById(tenantId, input.intentId);
            if (!intent) return;
            const method = ledgerMethod(input.method, intent.methods);
            if (!method) return;
            const ref = repo.readOnlineReference(tenantId, input.intentId) ?? null;
            const receipts = [...paymentReceipts.values()]
              .filter(row => row.tenantId === tenantId && row.intentId === intent.id)
              .sort((left, right) => left.id.localeCompare(right.id));
            const receipt = receipts.find(row => row.provider === input.provider && ("receiptId" in input ? row.id === input.receiptId : row.chargeId === input.chargeId));
            const events = receipt ? onlineMoney.listReceiptEvents(tenantId, receipt.id) : [];
            return {
              intent, ref, receipts, events: [...events].sort((left, right) => left.id.localeCompare(right.id)),
              ledger: repo.readOnlineLedger(tenantId, intent.id, "charge:" + method, input.ledgerReference),
            };
          },
          async saveReceipt(receipt, isNew) {
            const before = paymentReceipts.get(receipt.id);
            if (isNew && [...paymentReceipts.values()].some(row => row.provider === receipt.provider && row.chargeId === receipt.chargeId)) {
              const { OnlineChargeBindingConflict } = await import("../impound-payments/impound-payment.online-apply.js");
              throw new OnlineChargeBindingConflict("The provider charge is already linked.");
            }
            if (!isNew && before?.tenantId !== tenantId) throw new Error("Online receipt is outside the unit.");
            onlineUndo.push(() => {
              if (before) paymentReceipts.set(receipt.id, before);
              else paymentReceipts.delete(receipt.id);
            });
            paymentReceipts.set(receipt.id, before ? {
              ...before, ...receipt, nextActNumber: before.nextActNumber,
              originAccountId: before.originAccountId ?? receipt.originAccountId,
            } : { ...receipt, tenantId });
          },
          async readActNumber(receiptId) {
            const receipt = paymentReceipts.get(receiptId);
            if (receipt?.tenantId !== tenantId) throw new Error("Online receipt is outside the unit.");
            return receipt.nextActNumber;
          },
          async incrementAct(receiptId, actNumber) {
            const receipt = paymentReceipts.get(receiptId);
            if (receipt?.tenantId !== tenantId || receipt.nextActNumber !== actNumber) {
              throw new Error("The online settlement reservation no longer matches the receipt.");
            }
            onlineUndo.push(() => paymentReceipts.set(receiptId, receipt));
            paymentReceipts.set(receiptId, { ...receipt, nextActNumber: receipt.nextActNumber + 1 });
          },
          async saveIntent(intent, providerId) {
            onlineUndo.push((await paymentRepo()).replaceOnlineIntent(intent, providerId));
          },
          async appendTrail(trail) {
            const before = paymentTrail.get(tenantId);
            onlineUndo.push(() => {
              if (before) paymentTrail.set(tenantId, before);
              else paymentTrail.delete(tenantId);
            });
            paymentTrail.set(tenantId, [...(before ?? []), trail]);
          },
        };
        async function lockProcessYard(process: SettlementProcessRef): Promise<ChargeLockedYardScope> {
          const yard = process.yardId && yards ? await yards.findYardById(tenantId, process.yardId) : undefined;
          return { yardFinancialAccountId: yard?.financialAccountId ?? null };
        }
        const execute = () => work({
          async assertAuctionAccountingScope(actor, process) {
            const [{ resolveActorAccessScope, canAccessRequiredYard }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
              import("../core-saas/access-scope/user-access-scope.js"), import("../core-saas/services/user-access-scope.service.js"),
            ]);
            const scope = await resolveActorAccessScope(getMemoryUserAccessScopeStoreForTests(), actor);
            if (!canAccessRequiredYard(scope, process.yardId)) throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Processo nao encontrado.");
            return lockProcessYard(process);
          },
          auctionAccounting: getMemoryAuctionAccountingStoreForTests(),
          observeManualCutover: () => charges.observeManualCutover(tenantId),
          fin,
          onlineMoney,
          onlinePayments,
          lockProcessYard,
          async unlinkOnlineSettlement(unlink) {
            if (!(settlements instanceof InMemoryManualSettlementStore) || unlink.tenantId !== tenantId) throw settlementStateChangedError();
            await settlements.unlinkOnlineSettlement(unlink);
          },
          async onlineSavepoint() {
            const restoreMoney = onlineMoney.snapshot(tenantId);
            const restoreActs = settlements instanceof InMemoryManualSettlementStore && settlements.captureOnlineActs(tenantId);
            const restoreStops = charges.snapshotPaidStops(tenantId);
            const checkpoint = onlineUndo.length;
            return async () => {
              for (const undo of onlineUndo.splice(checkpoint).reverse()) undo();
              if (restoreActs) restoreActs();
              restoreMoney();
              restoreStops();
              onlineProcesses.clear();
              fin.rollbackOnlineEffects?.();
            };
          },
          captureOnlineSettlement(tenant, processId) {
            if (tenant !== tenantId) throw new Error("Online settlement is outside the financial unit.");
            if (onlineProcesses.has(processId)) return;
            onlineProcesses.add(processId);
            const restoreImpound = impound.captureOnlineSettlementState?.(tenant, processId);
            const restoreLots = auction?.captureSettlementLots?.(tenant, processId);
            onlineUndo.push(charges.captureProcessCharges(tenant, processId), () => restoreImpound?.(), () => restoreLots?.());
          },
          charges,
          reversals,
          lockReturnSpot: async () => undefined,
          async undoReleasedInYard(input) {
            if (impound.hasOpenReturn(input.tenantId, input.processId)) throw reversalReturnInProgressError();
            const spot = await yards?.findSpotById(input.tenantId, input.spotId);
            const area = spot && await yards?.findAreaById(input.tenantId, spot.areaId);
            if (!spot || !area || area.yardId !== input.yardId || spot.status !== "FREE") throw new ChargeError(409, "CHARGE_CONFLICT", "spot_not_available", "The spot is not available in this yard.");
            const restoreSpot = yards?.snapshotSpots?.(input.tenantId, [input.spotId]);
            const restoreProcess = await impound.undoReleasedInYard(input);
            restoreReturn = () => { restoreSpot?.(); restoreProcess(); };
            await yards!.allocate({ tenantId: input.tenantId, spotId: input.spotId, processId: input.processId, actorId: input.actorId });
          },
          async postDueDailies(tenant, processId, now, actorId) {
            const before = new Set((await charges.listCharges({ tenantId: tenant, processId })).map((line) => line.id));
            const result = await postDailies(tenant, processId, now, actorId);
            for (const line of await charges.listCharges({ tenantId: tenant, processId })) if (!before.has(line.id)) posted.add(line.id);
            return result;
          },
          // B-LEG-M03-08a — em memória não faz nada: a liberação de memória não tem a linha do requisito nesta unidade.
          // A prova de que `DEBTS_SETTLED` volta a pendente é o T-02, no banco.
          resetDebtsSettledRequirement: async () => undefined,
          // B-LEI-RETIRADA-QUITADO — sem repositório de leilão ligado, a porta devolve "nada a retirar".
          withdrawFromAuctionAfterFullSettlement: async (input) =>
            auction ? auction.withdrawAfterFullSettlementAtomic(input) : { withdrawn: false, lotIds: [] },
          // B-FECHA-BALCAO-QUITACAO-TELA (C1c) — o caixa só existe no banco; em memória a resposta é "não se sabe".
          hasOpenCashSession: async () => null,
          async findProcessForUpdate(tenant, processId): Promise<SettlementProcessRef | undefined> {
            const process = await impound.findProcessById(tenant, processId);
            if (!process) return undefined;
            return {
              status: process.status,
              ownerName: process.ownerName,
              driverName: process.driverName,
              vehiclePlate: process.vehiclePlate,
              yardId: process.yardId ?? null,
              profileId: process.profileId,
            };
          },
          // B-LEG-M03-03r — memória: sem recorte de pátio (o impound de memória é organização inteira).
          // B-GRV-PATIO-INTEGRACOES — devolve a conta cadastrada do pátio do processo (null sem pátio ou sem conta).
          assertActorScopeAfterProcessLock: (_actor, process) => lockProcessYard(process),
          async countStuckNfse(tenant, yardId, now) {
            const { getMemoryFiscalDocumentRepositoryForTests } = await import("../fiscal/fiscal-document.service.js");
            return getMemoryFiscalDocumentRepositoryForTests().countStuckNfse(tenant, yardId, now);
          },
          assertFiscalRitoBeforeReversal: (tenant, process) => assertMemoryFiscalRito(tenant, process),
          ...withReceiptEntryNotice(settlements, (tenant, processId) => loadMemoryReceiptSources(impound, tenant, processId)),
          // F2b — memória: a marca de retenção vai ao repositório de anexos de memória (merge de metadata).
          async retainReceiptLogo(tenant, attachmentId): Promise<boolean> {
            const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
            const attachments = getMemoryAttachmentRepositoryForTests();
            if (onlineProcesses.size > 0) onlineUndo.push(attachments.captureReceiptLogo(tenant, attachmentId));
            return attachments.markRetainedForManualSettlementReceipt(tenant, attachmentId);
          },
        });
        try {
          return await execute();
        } catch (error) {
          // Restore the online effects before the financial unit gives up the tenant mutex.
          for (const undo of onlineUndo.reverse()) undo();
          restoreAuctionAccounting();
          restoreOnlineActs?.();
          restoreOnline();
          charges.discardUnitCharges(posted);
          restorePaidStops();
          restoreReturn?.();
          throw error;
        }
      });
      return reopenProcessId === undefined ? run() : impound.withReentryOriginLock(tenantId, reopenProcessId, run);
    },
    async peekSettlement(tenantId, actorUserId, clientActionId) {
      const stored = await settlements.findByAction(tenantId, actorUserId, clientActionId);
      return stored && { ...stored, reversed: !!stored.onlineUnlinked || Boolean(await reversals.findBySettlement(tenantId, stored.id)) };
    },
    findSettlementById: (tenantId, settlementId) => settlements.findById(tenantId, settlementId),
    peekReversal: (tenantId, actorUserId, clientActionId) => reversals.findByAction(tenantId, actorUserId, clientActionId),
    findReversalBySettlement: (tenantId, settlementId) => reversals.findBySettlement(tenantId, settlementId),
    listSettlementsByProcess: (tenantId, processId) => settlements.listByProcess(tenantId, processId),
  };
}

// F2b — fotografia do recibo em memória: processo do impound de memória, filial pelo pátio registrado no
// repositório de filiais de memória e pagador pelo repositório de papéis de memória (PAYER → OWNER).
async function loadMemoryReceiptSources(
  impound: Pick<ImpoundRepository, "findProcessById">,
  tenantId: string,
  processId: string,
): Promise<SettlementReceiptSources> {
  const process = await impound.findProcessById(tenantId, processId);
  if (!process) {
    throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
  }
  const branches = getMemoryBranchRepositoryForTests();
  const branchId = process.yardId ? await branches.findYardBranchId(tenantId, process.yardId) : undefined;
  const branch = branchId ? await branches.findById(tenantId, branchId) : undefined;
  const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../parties/process-party.service.js");
  const roles = getMemoryProcessPartyRoleRepositoryForTests();
  const payerRole = (await roles.findActiveByRole(tenantId, processId, "PAYER"))[0];
  const ownerRole = (await roles.findActiveByRole(tenantId, processId, "OWNER"))[0];
  const chosen = payerRole ?? ownerRole;
  return {
    process: {
      enteredAt: process.enteredAt ?? null,
      entryNotice: entryCorrectedNotice(process),
      originAuthority: process.originAuthority,
      removalDocumentNumber: process.removalDocumentNumber ?? null,
      vehicleTypeName: null,
      vehicleCategory: process.vehicleCategory ?? null,
      vehiclePlate: process.vehiclePlate ?? null,
      vehicleBrand: process.vehicleBrand ?? null,
      vehicleModel: process.vehicleModel ?? null,
      vehicleColor: process.vehicleColor ?? null,
      vehicleChassis: process.vehicleChassis ?? null,
      vehicleRenavam: process.vehicleRenavam ?? null,
    },
    yardTimezone: null,
    branch: branch
      ? {
          branchId: branch.id,
          logoAttachmentId: branch.logoAttachmentId,
          legalName: branch.name,
          street: branch.street,
          number: branch.number,
          district: branch.district,
          city: branch.city,
          state: branch.state,
          phone: branch.phone,
          email: branch.companyEmail,
          cnpj: branch.cnpj,
        }
      : null,
    ...(ownerRole ? { ownerName: ownerRole.snapshot.displayName } : {}),
    payer: chosen ? { role: chosen.role === "PAYER" ? "PAYER" : "OWNER", snapshot: chosen.snapshot } : null,
    catalogQuantityCaps: {},
  };
}
