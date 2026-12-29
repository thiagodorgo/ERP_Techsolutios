import { env } from "../../config/env.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { assertMoneyYardAfterLock, canReachAccount, canSeeFinancialRow, financialYardSlice, resolveMoneyYard } from "./financial-yard-scope.js";
import { createLogger } from "../../infra/logging/logger.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import {
  createMemoryFinancialTitleService,
  deriveCompetencia,
  getMemoryFinancialPeriodCloseRepositoryForTests,
  overpaymentError,
  titleAlreadyPaidError,
  titleCancelledError,
  titleNotFoundError,
  type FinancialPeriodCloseRepository,
  type FinancialTitle,
  type FinancialTitleService,
} from "../financial-titles/index.js";
import {
  createDefaultFinancialUnitOfWork,
  type FinancialUowContext,
  type FinancialUowResolver,
} from "../financial-uow/index.js";
import {
  createDefaultChequeLinkReader,
  type ChequeLinkReaderResolver,
} from "../cheques/cheque-link-reader.js";
import {
  createDefaultChequePendingReader,
  type ChequePendingReaderResolver,
} from "../financial-titles/cheque-pending-reader.js";
import { BUSINESS_TIMEZONE, deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { getMemoryFinancialCategoryRepositoryForTests } from "../registry/financial-classifications/financial-classifications.service.js";
import type { FinancialCategory } from "../registry/financial-classifications/financial-classifications.types.js";
import {
  assertUndoOrdersCoverEveryRefusal,
  buildUndoOwnerPolicies,
  DELETE_UNDO_ORDER,
  entryHasOwnerField,
  REVERSE_UNDO_ORDER,
  type UndoOwnerId,
  type UndoOwnerPolicyTable,
  type UndoRoute,
} from "./financial-entry-undo-owners.js";
import {
  InMemoryFinancialEntryRepository,
  accountInactiveError,
  undoReasonRequiredError,
  accountNotFoundError,
  alreadyReversedError,
  cashSessionClosedError,
  cashOutEntryImmutableError,
  cashOutReverseBlockedError,
  chequeEntryImmutableError,
  clientActionConflictError,
  reversalPairImmutableError,
  currencyMismatchError,
  duplicatePaymentError,
  entryNotFoundError,
  invalidAccountReferenceError,
  invalidFinancialCategoryReferenceError,
  ledgerConflictError,
  ledgerWriteFailureError,
  periodClosedError,
  reconciliationStaleError,
  settlementEntryImmutableError,
  titleRestoreConflictError,
  yardSettlementEntryImmutableError,
  type AccountReader,
  type FinancialAccountRef,
  type FinancialEntryAggregateReader,
  type FinancialEntryReplayReader,
  type FinancialEntryRepository,
  type FinancialStatementReader,
  type FinancialYardAccess,
} from "./financial-entry.repository.js";
import { runLedgerWrite } from "./ledger-conflict-retry.js";
import { registerMemoryFinancialAccountEntryReader } from "../financial-accounts/financial-account.repository.js";
import { isSameActorSameAction, isSameLooseEntry, type LooseEntryAttempt, type LooseEntryFacts, type ReplayAttempt, type ReplayStored } from "./financial-entry-replay.js";
import {
  InMemoryFinancialAbatementRepository,
  type FinancialAbatementReplayReader,
  type FinancialAbatementRepository,
} from "./financial-abatement.repository.js";
import type { CreateFinancialAbatementInput } from "./financial-abatement.types.js";
import { toFinancialEntryDto } from "./financial-entry.dto.js";
import type {
  AggregateFinancialEntryInput,
  CreateFinancialEntryInput,
  FinancialAccountBalance,
  FinancialEntry,
  FinancialEntryActorContext,
  FinancialEntryAggregate,
  FinancialEntryAggregateGroup,
  FinancialEntryReplayDetails,
  FinancialStatementInput,
  FinancialStatementResult,
  LedgerReservation,
  ListFinancialEntryInput,
  ListFinancialEntryResult,
  ReconciliationPolicy,
} from "./financial-entry.types.js";
import { FINANCIAL_ENTRY_AGGREGATE_GROUPS, FinancialEntryError } from "./financial-entry.types.js";
import {
  assertAbatedPaymentAmountPrecision,
  parseAmount,
  parseAbatementReason,
  parseOptionalAbatementAmount,
  parseDirection,
  parseFilterToken,
  parseLimit,
  parseOccurredAt,
  parseOffset,
  parseOptionalCategory,
  parseOptionalClientActionId,
  parseOptionalDescription,
  parseOptionalUndoReason,
  parseOptionalDivergenceType,
  parseOptionalFilterBoolean,
  parseOptionalFilterDate,
  parseOptionalFilterUuid,
  parseOptionalReconciliationRef,
  parseOptionalUuid,
  parsePaymentMethod,
  parseReconciledFlag,
  parseRequiredUuid,
  parseStatementLimit,
  parseStatementOrdering,
  readOptionalBoolean,
  resolveCurrency,
  roundMoney,
} from "./financial-entry.validators.js";

const STATEMENT_PRINT_MAX_ROWS = 2_000;

function chequeRequiredError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "cheque_required",
    "Register the cheque linked to the financial title and clear it through the cheque flow.",
  );
}

type RawRecord = Record<string, unknown>;

export type FinancialTitleServiceResolver = () => Promise<FinancialTitleService>;

// -----------------------------------------------------------------------------------------------
// B-SAN3-12a — regras do servidor do web financeiro (plano v3 §4.2–4.6).
// -----------------------------------------------------------------------------------------------

/** §4.4 — a permissão que DESFAZ conciliação (Administrador da organização; super/platform por herança). */
export const UNRECONCILE_PERMISSION = "financial_entries:unreconcile" as const;

/**
 * §4.4 — a política da organização que DELEGA o desfazer ao Financeiro (decisão do dono 24/10: "admin, mas deve existir
 * a opcao do financeiro receber esse privilegio"). Chave de `tenant-settings`; só `tenant_settings:update` (Administrador)
 * a liga; ausente = `false` (fail-closed). O validador da chave vive em `tenant-setting.validators.ts`.
 */
export const UNRECONCILE_DELEGATION_SETTING_KEY = "finance.unreconcile_delegated_to_finance" as const;

/** Lê a política de delegação do tenant: `true` só com o valor literal "true"; ausente/outro = `false`. */
export type ReconciliationDelegationReader = (actor: FinancialEntryActorContext) => Promise<boolean>;

export async function readUnreconcileDelegationFromSettings(actor: FinancialEntryActorContext): Promise<boolean> {
  const { createDefaultTenantSettingService } = await import("../tenant-settings/tenant-setting.service.js");
  const { TenantSettingError } = await import("../tenant-settings/tenant-setting.types.js");
  try {
    const setting = await (await createDefaultTenantSettingService()).get(actor, UNRECONCILE_DELEGATION_SETTING_KEY);
    return setting.value === "true";
  } catch (error) {
    if (error instanceof TenantSettingError && error.statusCode === 404) return false;
    throw error;
  }
}

// §4.5 — tetos do agregado: day ≤ 92 dias civis, month ≤ 24 competências.
const AGGREGATE_MAX_DAYS = 92;
const AGGREGATE_MAX_MONTHS = 24;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export type FinancialEntryClassificationResolver = {
  /** B-LEG-M12-08H — devolve a categoria visível (global ou do tenant). O PREDICADO de tipo/atividade vive em `resolveActiveHistoryCategory`, num lugar só. */
  financialCategory: (tenantId: string, financialCategoryId: string) => Promise<FinancialCategory | undefined>;
};

/** As portas novas do B-SAN3-12a, num objeto (o 7º parâmetro), para não reordenar os seis de antes. */
export type FinancialEntryServiceExtras = {
  /** §4.2 — conjunto "cheque pendente do título" pelo POOL (fast-fail). Default: a porta estreita do título. */
  readonly resolveChequePendingReader?: ChequePendingReaderResolver;
  /** §4.4 — política de delegação do desfazer. Default: `tenant-settings`. */
  readonly readUnreconcileDelegation?: ReconciliationDelegationReader;
  /** §4.5 — fonte do agregado. Default: o próprio repositório, quando ele o implementa. */
  readonly aggregateReader?: FinancialEntryAggregateReader;
  /**
   * B-LEG-M04-03c (R6.2) — leitor do detentor ATIVO da chave de idempotência da baixa, lido DEPOIS do
   * rollback da unidade, pelo repositório BASE (estado commitado), nunca por ctx.entries journalado.
   * Default: o próprio repositório, quando ele o implementa.
   */
  readonly replayReader?: FinancialEntryReplayReader;
  readonly abatementReader?: FinancialAbatementRepository & FinancialAbatementReplayReader;
  /** B-LEG-M12-08H — portal da lista fechada do histórico. Default: as fábricas de memória/Prisma injetam. */
  readonly financialCategoryResolver?: FinancialEntryClassificationResolver;
  /** B-LEG-M04-04 F1 — fonte do extrato com saldo corrente. Default: o próprio repositório, quando ele o implementa. */
  readonly statementReader?: FinancialStatementReader;
  /** B-J4 (F1) — recorte de pátio. Ausente só nas fábricas de memória; a de produção sempre injeta. */
  readonly yardAccess?: FinancialYardAccess;
};

function abatementMustSettleError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "abatement_must_settle", "An abatement must settle the title balance exactly.");
}

function abatementClientActionRequiredError(): FinancialEntryError {
  return new FinancialEntryError(400, "FINANCIAL_ENTRY_INVALID", "client_action_id_required", "clientActionId is required with an abatement.");
}

function titleHasActiveAbatementError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "title_has_active_abatement", "Reverse the settlement that owns the active abatement first.");
}

function titleHasPendingChequeError(cheques: readonly { readonly id: string; readonly amount: number }[]): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "title_has_pending_cheque",
    "The financial title has a linked cheque awaiting clearance; unlink the cheque to settle it by another payment method.",
    {
      chequeIds: cheques.map((cheque) => cheque.id),
      pendingAmount: roundMoney(cheques.reduce((total, cheque) => total + cheque.amount, 0)),
      nextStep: "unlink_cheque",
      requiredPermission: "cheques:unlink_title",
    },
  );
}

function expectedStateRequiredError(): FinancialEntryError {
  return new FinancialEntryError(
    400,
    "FINANCIAL_ENTRY_INVALID",
    "expected_state_required",
    "expected_reconciled (boolean) and expected_reconciled_at (ISO timestamp or null) are required.",
  );
}

function unreconcileForbiddenError(): FinancialEntryError {
  return new FinancialEntryError(
    403,
    "FINANCIAL_ENTRY_FORBIDDEN",
    "unreconcile_forbidden",
    "Undoing a reconciliation requires the unreconcile permission or the organization delegation to finance.",
  );
}

function aggregateRangeTooWideError(): FinancialEntryError {
  return new FinancialEntryError(
    400,
    "FINANCIAL_ENTRY_INVALID",
    "aggregate_range_too_wide",
    `The aggregate range is too wide (day: up to ${AGGREGATE_MAX_DAYS} days; month: up to ${AGGREGATE_MAX_MONTHS} months).`,
  );
}

function invalidGroupByError(): FinancialEntryError {
  return new FinancialEntryError(400, "FINANCIAL_ENTRY_INVALID", "invalid_group_by", "group_by must be one of none, month, day.");
}

function invalidAggregateDateError(field: string): FinancialEntryError {
  return new FinancialEntryError(400, "FINANCIAL_ENTRY_INVALID", `invalid_${field}`, `${field} must be a business date (YYYY-MM-DD).`);
}

/** §4.6 — o estado de conciliação que o cliente LEU. Ausente/inválido → 400 expected_state_required. */
function parseExpectedReconciliationState(body: RawRecord): { readonly reconciled: boolean; readonly reconciledAt: Date | null } {
  const rawFlag = body.expected_reconciled ?? body.expectedReconciled;
  const atKey = "expected_reconciled_at" in body ? "expected_reconciled_at" : "expectedReconciledAt" in body ? "expectedReconciledAt" : undefined;
  if (typeof rawFlag !== "boolean" || atKey === undefined) throw expectedStateRequiredError();
  const rawAt = body[atKey];
  if (rawAt === null) return { reconciled: rawFlag, reconciledAt: null };
  if (typeof rawAt !== "string") throw expectedStateRequiredError();
  const at = new Date(rawAt);
  if (Number.isNaN(at.getTime())) throw expectedStateRequiredError();
  return { reconciled: rawFlag, reconciledAt: at };
}

function parseAggregateDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = String(value).trim();
  if (!DATE_ONLY.test(raw) || Number.isNaN(parseBusinessDate(raw).getTime())) throw invalidAggregateDateError(field);
  return raw;
}

function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

function daysBetween(from: string, to: string): number {
  return Math.round((parseBusinessDate(to).getTime() - parseBusinessDate(from).getTime()) / 86_400_000) + 1;
}

function shiftBusinessDays(date: string, days: number): string {
  return deriveBusinessDate(new Date(parseBusinessDate(date).getTime() + days * 86_400_000));
}

function firstDayMonthsBack(date: string, months: number): string {
  const [year, month] = date.split("-").map(Number);
  const index = year * 12 + (month - 1) - months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

/**
 * B-O6R-02 ciclo 4 · C1 (P9) — a fonte de leitura dos vínculos de agregado que os detectores de
 * desfazimento consultam. Duas instâncias por serviço: `poolUndoReaders()` (fora da unidade, fast-fail
 * de precedência pública) e `unitUndoReaders(ctx)` (dentro da unidade, re-check sob o FOR UPDATE). A
 * separação existe porque o re-check da corrida delete×reverse TEM de ler da própria transação.
 */
interface UndoLinkReaders {
  /** Existe contrapartida de estorno ATIVA apontando este lançamento? */
  hasActiveReversal(tenantId: string, entryId: string): Promise<boolean>;
  /** Existe cheque ATIVO vinculado a este lançamento (por cleared_entry_id/bounce_entry_id)? */
  hasActiveChequeLink(tenantId: string, entryId: string): Promise<boolean>;
  /** O lançamento nasceu da quitação de um veículo no pátio (`impound_manual_settlements.entry_id`)? */
  hasYardSettlement(tenantId: string, entryId: string): Promise<boolean>;
}

/**
 * B-O6R-02 ciclo 4 · C2 (P5-v2) — a metade "extra" do detector: o que NÃO é campo do lançamento.
 * Devolve `true` se um dono reclama o lançamento por uma LEITURA (não por um campo derivado de
 * `UNDO_OWNER_FIELDS`). É comportamento vigente, não acidente: o `delete` recusa o original já
 * estornado (o IRMÃO — contrapartida ativa), e o `cheque_link` vive nas pontas do cheque (nenhum
 * campo no lançamento). Os leitores entram por parâmetro (pool no fast-fail; ctx.* sob o lock — C1).
 */
type UndoExtraDetector = (readers: UndoLinkReaders, tenantId: string, entryId: string) => Promise<boolean>;

const noUndoExtra: UndoExtraDetector = async () => false;

/**
 * Tabela TOTAL célula a célula dos extras — `satisfies Record<UndoOwnerId, Record<UndoRoute, ...>>`:
 * dono novo sem as duas células não compila. Os detectores por ROTA continuam DIFERENTES (não se
 * unifica — §10): o `delete` do `reversal_pair` soma o irmão; o `reverse` NÃO (estornar o original já
 * estornado é `already_reversed`, mais abaixo no serviço). O `cheque_link` usa as pontas nas duas rotas.
 */
const UNDO_EXTRA_DETECTORS = {
  reversal_pair: {
    delete: (readers, tenantId, entryId) => readers.hasActiveReversal(tenantId, entryId),
    reverse: noUndoExtra,
  },
  title_settlement: {
    delete: noUndoExtra,
    reverse: noUndoExtra,
  },
  cheque_link: {
    delete: (readers, tenantId, entryId) => readers.hasActiveChequeLink(tenantId, entryId),
    reverse: (readers, tenantId, entryId) => readers.hasActiveChequeLink(tenantId, entryId),
  },
  cash_out: { delete: noUndoExtra, reverse: noUndoExtra },
  yard_settlement: {
    delete: (readers, tenantId, entryId) => readers.hasYardSettlement(tenantId, entryId),
    reverse: (readers, tenantId, entryId) => readers.hasYardSettlement(tenantId, entryId),
  },
} as const satisfies Record<UndoOwnerId, Record<UndoRoute, UndoExtraDetector>>;

const logger = createLogger();

export class FinancialEntryService {
  constructor(
    private readonly repository: FinancialEntryRepository,
    private readonly periodCloseRepository: FinancialPeriodCloseRepository,
    private readonly accountReader: AccountReader,
    private readonly resolveTitleService: FinancialTitleServiceResolver,
    // B-O6R-02 F3/F4 — porta de Unit of Work dos fluxos multi-write (payTitle/reverse). Default = o
    // resolver por env (memória fora de produção; Prisma = transação real com trava de período).
    private readonly resolveUow: FinancialUowResolver = createDefaultFinancialUnitOfWork,
    // B-O6R-02 ciclo 2 · C2 (Ω6R-DIN-011) — leitura do vínculo cheque → lançamento, usada pelos
    // guards de `delete`/`reverse`. É o SEXTO parâmetro de propósito: a ordem dos cinco acima não
    // muda (a fixture do ciclo 1 posiciona o resolver da UoW na 5ª posição).
    private readonly resolveChequeLinkReader: ChequeLinkReaderResolver = createDefaultChequeLinkReader,
    // B-SAN3-12a — o SÉTIMO parâmetro é um objeto (os seis de antes não mudam de posição).
    private readonly extras: FinancialEntryServiceExtras = {},
  ) {
    // P5 — a ordem de precedência não pode encolher em silêncio: dono que RECUSA numa rota e está
    // fora da ordem dela é uma recusa que ninguém percorre. O compilador cobre a ordem do `delete`
    // (igualdade de união); esta chamada cobre o `reverse`, cuja ordem é subconjunto de propósito.
    assertUndoOrdersCoverEveryRefusal(this.undoPolicies);
  }

  // A TABELA DE POLÍTICAS (C2/P5). As fábricas de erro entram aqui porque elas vivem no repositório;
  // o módulo de donos fica sem ciclo e sem conhecer a camada de erro.
  private readonly undoPolicies: UndoOwnerPolicyTable = buildUndoOwnerPolicies({
    reversalPairImmutable: reversalPairImmutableError,
    settlementEntryImmutable: settlementEntryImmutableError,
    chequeEntryImmutable: chequeEntryImmutableError,
    yardSettlementEntryImmutable: yardSettlementEntryImmutableError,
    cashOutEntryImmutable: cashOutEntryImmutableError,
    cashOutReverseBlocked: cashOutReverseBlockedError,
  });

  async list(actor: FinancialEntryActorContext, query: RawRecord): Promise<ListFinancialEntryResult> {
    const input: ListFinancialEntryInput = {
      tenantId: actor.tenantId,
      ...(await this.yardSlice(actor)),
      includeDeleted: readOptionalBoolean(query.include_deleted ?? query.includeDeleted, "includeDeleted") ?? false,
      accountId: parseOptionalFilterUuid(query.account_id ?? query.accountId),
      direction: parseFilterToken(query.direction),
      category: parseFilterToken(query.category),
      // B-LEG-M13-08 (08a, R-1850.1) — mesmo parseFilterToken de direction/category; o clique do bloco de meio vem como `payment_method`.
      paymentMethod: parseFilterToken(query.payment_method ?? query.paymentMethod),
      reconciled: parseOptionalFilterBoolean(query.reconciled),
      divergenceType: parseFilterToken(query.divergence_type ?? query.divergenceType),
      occurredFrom: parseOptionalFilterDate(query.from ?? query.occurredFrom),
      occurredTo: parseOptionalFilterDate(query.to ?? query.occurredTo),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  // Lançamento AVULSO. Tenant vem SEMPRE do ator; title_id/reversal_of/reconciled do corpo são IGNORADOS
  // (title_id só é setado pela liquidação; reversal_of pelo estorno; reconciled é Ω4-5).
  async create(actor: FinancialEntryActorContext, body: RawRecord): Promise<FinancialEntry> {
    const account = await this.resolveActiveAccount(actor.tenantId, parseRequiredUuid(body.account_id ?? body.accountId, "accountId"));
    const currency = resolveCurrency(body.currency, account.currency);
    const occurredAt = parseOccurredAt(body.occurred_at ?? body.occurredAt);
    const competencia = deriveCompetencia(occurredAt);
    const direction = parseDirection(body.direction);
    const amount = parseAmount(body.amount);
    const paymentMethod = parsePaymentMethod(body.payment_method ?? body.paymentMethod);
    const category = parseOptionalCategory(body.category);
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    const description = parseOptionalDescription(body.description);
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    // B-SAN3-20 (D4, decisão do dono = A) — dinheiro de cheque só entra pela compensação do cheque registrado.
    // Precedência pública: 400 de corpo → 400/422 de conta → 422 cheque_required → 422 period_closed.
    if (paymentMethod === "check") throw chequeRequiredError();

    if (financialCategoryId !== undefined) {
      await this.resolveActiveHistoryCategory(actor.tenantId, financialCategoryId);
    }
    const yardId = await this.resolveEntryYard(actor, account.id, parseOptionalUuid(body.yard_id ?? body.yardId, "yardId"));

    // CHOKEPOINT (D-Ω4-A3) — toda escrita de lançamento atravessa ANTES de gravar (competência fechada
    // → 422 period_closed). Mesma tabela financial_period_closes do título (chokepoint reusado).
    await this.assertPeriodOpen(actor.tenantId, competencia);

    return runLedgerWrite(() => this.repository.create({
      tenantId: actor.tenantId,
      accountId: account.id,
      yardId,
      direction,
      amount,
      currency,
      paymentMethod,
      category,
      financialCategoryId,
      occurredAt,
      competencia,
      description,
      clientActionId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      reserveAccount: true,
    }));
  }

  // B-GRV-AVULSO-REENVIO — reenvio do AVULSO com a mesma `client_action_id`: devolve o lançamento já gravado
  // (`replayed: true` → HTTP 200) ou recusa com 409 `client_action_conflict` sem detalhes. Sem chave, nada muda.
  // Com chave, falha SEM resposta de negócio (driver, prazo da transação) pode ter gravado ou não: sai como 500, que a tela
  // lê como "não deu para confirmar", nunca como o 400 que manda recomeçar com outra chave. O erro original vai para o log.
  async createOrReplay(
    actor: FinancialEntryActorContext,
    body: RawRecord,
  ): Promise<{ readonly entry: FinancialEntry; readonly replayed: boolean }> {
    try {
      return await this.createOrReplayLoose(actor, body);
    } catch (error) {
      const answered = typeof (error as { readonly statusCode?: unknown } | null)?.statusCode === "number";
      if (answered || parseOptionalClientActionId(body.client_action_id ?? body.clientActionId) === undefined) throw error;
      logger.error({ err: error, tenantId: actor.tenantId }, "financial-entries.create: falha sem resposta de negócio num avulso com chave");
      throw ledgerWriteFailureError();
    }
  }

  // As validações de hoje rodam dentro da tentativa (via create): depois de QUALQUER recusa do domínio (conta, mês, colisão)
  // a chave é relida, porque o outro envio pode ter confirmado no meio (E-02).
  private async createOrReplayLoose(
    actor: FinancialEntryActorContext,
    body: RawRecord,
  ): Promise<{ readonly entry: FinancialEntry; readonly replayed: boolean }> {
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    const known = clientActionId === undefined ? undefined : await this.findLooseHolder(actor.tenantId, clientActionId);
    if (known !== undefined) return this.replayLooseEntry(actor, known, body);
    try {
      return { entry: await this.create(actor, body), replayed: false };
    } catch (error) {
      if (clientActionId === undefined || !(error instanceof FinancialEntryError)) throw error;
      const winner = await this.findLooseHolder(actor.tenantId, clientActionId);
      if (winner === undefined) throw error.reason === "duplicate_payment" ? ledgerConflictError() : error;
      return this.replayLooseEntry(actor, winner, body);
    }
  }

  // O replay do avulso usa SÓ parsers puros (nunca resolveActiveAccount/assertPeriodOpen): conta
  // inativa ou competência fechada NÃO impedem devolver o detentor já gravado (T-02/T-13A/B).
  // "Mesmos dados" = ator, conta, pátio (só quando presente na tentativa), direção, valor, meio, categoria, categoria financeira, descrição e
  // data de ocorrência (só quando presente na tentativa; ausente → não comparada). Moeda informada tem de ser a do
  // lançamento gravado, como na criação (422 currency_mismatch). UUIDs em
  // minúsculas dos dois lados (os parsers não normalizam caixa). Sem ator no detentor (legado) →
  // nunca é replay: 409 (fail-closed).
  private async replayLooseEntry(
    actor: FinancialEntryActorContext,
    stored: FinancialEntry,
    body: RawRecord,
  ): Promise<{ readonly entry: FinancialEntry; readonly replayed: true }> {
    const rawOccurredAt = body.occurred_at ?? body.occurredAt;
    resolveCurrency(body.currency, stored.currency);
    const attempt: LooseEntryAttempt = {
      actorUserId: actor.userId.toLowerCase(),
      accountId: parseRequiredUuid(body.account_id ?? body.accountId, "accountId").toLowerCase(),
      yardId: parseOptionalUuid(body.yard_id ?? body.yardId, "yardId")?.toLowerCase(),
      direction: parseDirection(body.direction),
      looseAmountCents: Math.round(parseAmount(body.amount) * 100),
      paymentMethod: parsePaymentMethod(body.payment_method ?? body.paymentMethod),
      category: parseOptionalCategory(body.category),
      financialCategoryId: parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId")?.toLowerCase(),
      description: parseOptionalDescription(body.description),
      occurredAtMs:
        rawOccurredAt === undefined || rawOccurredAt === null || rawOccurredAt === ""
          ? undefined
          : parseOccurredAt(rawOccurredAt).getTime(),
    };
    const facts: LooseEntryFacts = {
      createdBy: stored.createdBy?.toLowerCase(),
      accountId: stored.accountId.toLowerCase(),
      yardId: stored.yardId?.toLowerCase(),
      direction: stored.direction,
      looseAmountCents: Math.round(stored.amount * 100),
      paymentMethod: stored.paymentMethod,
      category: stored.category ?? undefined,
      financialCategoryId: stored.financialCategoryId?.toLowerCase(),
      description: stored.description ?? undefined,
      occurredAtMs: stored.occurredAt.getTime(),
    };
    // C-06 — o pátio entra na comparação quando vem no pedido (sem ele, quem carimbou foi o servidor), e quem não alcança o
    // pátio do lançamento gravado não o recebe de volta: a MESMA recusa opaca, que não diz se a chave existe.
    if (!isSameLooseEntry(facts, attempt) || !(await this.canSeeEntry(actor, stored))) throw clientActionConflictError();
    return { entry: stored, replayed: true };
  }

  // Detentor do avulso pela chave. SEM catch (diferente do readReplayHolderFailClosed do título):
  // falha de leitura → 5xx pelo handler global, NUNCA 409 (o plano proíbe converter leitura em conflito).
  private async findLooseHolder(tenantId: string, clientActionId: string): Promise<FinancialEntry | undefined> {
    const reader = this.extras.replayReader ?? (this.repository as unknown as FinancialEntryReplayReader);
    return reader.findActiveLooseEntryByClientActionId(tenantId, clientActionId);
  }

  async get(actor: FinancialEntryActorContext, financialEntryId: string): Promise<FinancialEntry> {
    const entry = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialEntryId, "financialEntryId"));
    if (!entry || !(await this.canSeeEntry(actor, entry))) {
      throw entryNotFoundError();
    }
    return entry;
  }

  // PATCH — só category/description. Lançamento reconciliado (Ω4-5) ou de competência fechada é IMUTÁVEL.
  async update(actor: FinancialEntryActorContext, financialEntryId: string, body: RawRecord): Promise<FinancialEntry> {
    const current = await this.getWritable(actor, financialEntryId);
    this.assertMutable(current);
    await this.assertPeriodOpen(actor.tenantId, current.competencia);

    const updated = await this.repository.update({
      tenantId: actor.tenantId,
      financialEntryId: current.id,
      category: parseOptionalCategory(body.category),
      description: parseOptionalDescription(body.description),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw entryNotFoundError();
    }
    return updated;
  }

  async delete(actor: FinancialEntryActorContext, financialEntryId: string, body: RawRecord = {}): Promise<FinancialEntry> {
    const current = await this.getWritable(actor, financialEntryId);
    if (entryHasOwnerField("cash_out", current)) throw cashOutEntryImmutableError();
    const undoReason = parseOptionalUndoReason(body.reason);
    this.assertMutable(current);
    // B-O6R-02 ciclo 3 · C2 (P5) — os guards de VÍNCULO DE AGREGADO deixaram de ser uma sequência de
    // ifs escrita à mão e passaram a ser a ORDEM `DELETE_UNDO_ORDER` percorrida contra a tabela de
    // políticas. Mesmas razões, mesma precedência, mesmos códigos — o que muda é que dono novo sem
    // política declarada não COMPILA, em vez de nascer permitido no silêncio entre dois ifs.
    // Precedência integral desta rota:
    // 404 → cash_out → entry_reconciled → reversal_pair_immutable → cheque_entry_immutable → yard_settlement_entry_immutable →
    // settlement_entry_immutable → period_closed (a identidade do lançamento decide antes da história).
    //
    // B-O6R-02 ciclo 4 · C1 (P9, Ω6R-DIN-002) — FAST-FAIL fora da unidade: estes pré-checks produzem a
    // precedência PÚBLICA de erros e leem do POOL. Nada aqui muda o contrato. A defesa que DECIDE contra
    // a corrida delete×reverse é o re-check DENTRO da unidade, sob o FOR UPDATE (o `delete` passou a
    // habitar o MESMO lar que o `reverse`: até o ciclo 3 ele fazia softDelete solto, sem lock nem
    // re-check, e a corrida fabricava saldo — medido 19/20 em memória, §0.1 do plano).
    await this.assertUndoAllowed("delete", DELETE_UNDO_ORDER, actor, current, this.poolUndoReaders());
    await this.assertPeriodOpen(actor.tenantId, current.competencia);
    await this.assertUndoableAccount(actor.tenantId, current.accountId, undoReason);

    const uow = await this.resolveUow();
    return runLedgerWrite(() => uow.run(actor.tenantId, async (ctx) => {
      // B-SEG-FINANCEIRO-PATIO (§4.1, §4.5-4) — a primeira trava é a da pessoa: concessão retirada antes é vista aqui
      // (404, como o lançamento inexistente); retirada depois espera esta escrita.
      const scope = await ctx.lockActorYardScope(actor.userId); // patio na exclusao
      // Ordem global de locks: usuário → advisory de período ANTES de qualquer outro row lock (regra do lar único, a
      // MESMA do `reverse`) — sem isso o delete×reverse cruzaria a ordem de aquisição e poderia travar.
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);

      // FOR UPDATE do próprio lançamento: o PERDEDOR da corrida acorda AQUI, no row lock. Sumiu/deletado
      // por quem chegou antes → 404 (mesmo erro do controle sequencial), nunca um softDelete cego.
      const locked = await ctx.entries.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null || !canSeeFinancialRow(scope, locked.yardId)) {
        throw entryNotFoundError();
      }
      this.assertMutable(locked);
      // Re-check dos vínculos SOB o lock, com os leitores da UNIDADE (nunca o pool: dentro da tx a
      // leitura tem de ser da tx). Quem perdeu a corrida vê a contrapartida/estado commitado do
      // vencedor e recebe os MESMOS erros do controle sequencial (422 reversal_pair_immutable / 404).
      await this.assertUndoAllowed("delete", DELETE_UNDO_ORDER, actor, locked, this.unitUndoReaders(ctx));
      // B-J4 (EC-4) — dinheiro já contado num caixa fechado não se exclui: corrige-se com estorno. A trava é a mesma do
      // fechamento, então ou a exclusão entra antes e o fechamento não a soma, ou ela espera e é recusada.
      if (locked.cashSessionId !== undefined && !(await ctx.lockCashSessionIfOpen(locked.cashSessionId))) throw cashSessionClosedError(); // exclusao no caixa

      if (locked.cashSessionId !== undefined && locked.direction === "in" && locked.paymentMethod === "cash") {
        await ctx.assertCashDrawerBalance(locked.cashSessionId, locked.amount);
      }

      // F2 — o motivo fica na própria linha excluída, na mesma transação (a auditoria grava depois, fora dela).
      if (undoReason !== undefined) {
        await ctx.entries.update({
          tenantId: actor.tenantId,
          financialEntryId: locked.id,
          description: [locked.description, `Excluído. Motivo: ${undoReason}`].filter(Boolean).join(" | "),
          updatedBy: actor.userId,
        });
      }
      const removed = await ctx.entries.softDelete(actor.tenantId, locked.id, actor.userId);
      if (!removed) {
        throw entryNotFoundError();
      }
      return removed;
    }));
  }

  // ESTORNO (P-Ω4-ESTORNO + B-O6R-02 F4, Ω6R-DIN-002) — cria um CONTRA-lançamento (direção invertida,
  // mesmo amount, reversal_of = original) na MESMA conta, e, se o original for uma LIQUIDAÇÃO
  // (title_id setado), DEVOLVE o pagamento ao título NA MESMA transação (restorePaymentGuarded:
  // paid_amount decrementa e o status recalcula — `= 0 → open`, parcial → partially_paid). NÃO faz
  // UPDATE destrutivo do original. competencia = corrente (server now) → chokepoint + trava SHARED
  // in-tx. Estornar o mesmo 2× → 409 already_reversed, INCLUSIVE concorrente: dentro da unidade o
  // original é lido com FOR UPDATE — o 2º estorno bloqueia nesse row lock e o re-check de reversão
  // ativa (na mesma tx) o mata; o índice parcial financial_entries_reversal_of_active_key é backstop.
  // O contra-lançamento nasce SEM title_id (não duplica contagem da liquidação).
  async reverse(actor: FinancialEntryActorContext, financialEntryId: string, body: RawRecord = {}): Promise<FinancialEntry> {
    const original = await this.getWritable(actor, financialEntryId);
    if (entryHasOwnerField("cash_out", original)) throw cashOutReverseBlockedError();
    const undoReason = parseOptionalUndoReason(body.reason);
    if (original.titleId != null) {
      const titleService = await this.resolveTitleService();
      await titleService.get(this.toTitleActor(actor), original.titleId);
    }
    // Ω4-5 (fecha P-Ω4-4-REVERSE-MUTABLE): estornar um lançamento CONCILIADO exige desconciliar antes → 422
    // entry_reconciled. Espelha a ordem de delete() (assertMutable ANTES do guard de par de estorno) → um
    // contra-lançamento conciliado dispara entry_reconciled com precedência sobre reversal_pair_immutable.
    this.assertMutable(original);
    // B-O6R-02 ciclo 3 · C2 (P5) — mesma tabela de políticas, ORDEM da rota `reverse`. Os detectores
    // de `reversal_pair` são DIFERENTES por rota e continuam diferentes: o `delete` recusa o
    // original JÁ ESTORNADO e a contrapartida; o `reverse` recusa só a contrapartida (estornar o
    // original já estornado é `already_reversed`, 409, mais abaixo). A tabela preserva a diferença,
    // não a unifica. E `title_settlement` é `allow` aqui — `reverse` É o fluxo do agregado título —,
    // o que antes era a AUSÊNCIA de um if e agora é uma linha assinada.
    // Precedência integral desta rota:
    // 404 → cash_out → entry_reconciled → reversal_pair_immutable → cheque_entry_immutable → yard_settlement_entry_immutable
    // → already_reversed → period_closed (a IDENTIDADE do lançamento decide antes da HISTÓRIA dele).
    await this.assertUndoAllowed("reverse", REVERSE_UNDO_ORDER, actor, original, this.poolUndoReaders());
    // FAST-FAIL (precedência de erros preservada); a defesa que decide é o re-check DENTRO da unidade.
    if (await this.repository.findActiveReversalOf(actor.tenantId, original.id)) {
      throw alreadyReversedError();
    }

    const occurredAt = new Date();
    const competencia = deriveCompetencia(occurredAt);
    await this.assertPeriodOpen(actor.tenantId, competencia);
    await this.assertUndoableAccount(actor.tenantId, original.accountId, undoReason);

    const uow = await this.resolveUow();
    return runLedgerWrite(() => uow.run(actor.tenantId, async (ctx) => {
      // B-SEG-FINANCEIRO-PATIO (§4.1, §4.5-4) — a primeira trava é a da pessoa; o pátio do original é re-conferido
      // com a releitura presa (concessão retirada antes → 404; retirada depois → espera esta escrita).
      const scope = await ctx.lockActorYardScope(actor.userId); // patio no estorno
      if (!canSeeFinancialRow(scope, original.yardId)) throw entryNotFoundError();
      // Ordem global de locks: usuário → advisory de período ANTES de qualquer outro row lock (regra do lar único).
      await ctx.assertPeriodOpenShared(competencia, periodClosedError);
      // B-GRV-FIN-DEADLOCK — o TÍTULO antes do lançamento e do INSERT: o INSERT prende a conta pela chave estrangeira, e a
      // baixa pede título → conta. Na ordem inversa as duas se travavam (40P01). O título do lançamento nunca muda depois
      // de criado, então o da leitura vale.
      if (original.titleId != null) await ctx.titles.findByIdForUpdate(actor.tenantId, original.titleId);

      // O miolo (trava do original, contrapartida, devolução ao título) é compartilhado com o estorno da quitação
      // do pátio (B-LEG-M03-08a): uma só sequência de dinheiro, extraída, nunca copiada.
      const { counter } = await reverseEntryInUnit(ctx, {
        tenantId: actor.tenantId,
        userId: actor.userId,
        entryId: original.id,
        occurredAt,
        competencia,
        description: undoReason === undefined ? undefined : `Estorno de ${original.id}. Motivo: ${undoReason}`,
        undo: { reason: undoReason },
      });
      return counter;
    }));
  }

  // RECONCILE (Ω4-5, fecha P-Ω4-5-DIVERGENCE) — write-path da conciliação bancária. reconciled=true carimba
  // reconciled_at/by server-side; divergence_type ∈ {value,date} OU ausente (conciliação LIMPA, sem ressalva).
  // reconciled=false DESCONCILIA (limpa divergence_type/ref/at/by). NÃO chama assertMutable (é quem muda o
  // estado de conciliação) e NÃO checa reversal-pair: conciliar é sobre o EXTRATO, um lançamento de par de
  // estorno também consta lá (original e contra-lançamento podem casar no extrato).
  // NÃO atravessa o chokepoint de período (D-Ω4-5-RECONCILE-META, coerente com D-Ω4-POS-FECHAMENTO):
  // conciliação é META-DADO — não altera amount/direction/deleted, logo não mexe na soma da competência que o
  // fechamento protege. O extrato bancário chega DEPOIS do fechamento do mês → gate-ar por período fechado
  // travaria o caso de uso nº1 e congelaria o estado de conciliação para sempre. Passa independente do período.
  async reconcile(actor: FinancialEntryActorContext, financialEntryId: string, body: RawRecord): Promise<FinancialEntry> {
    return (await this.reconcileWithOutcome(actor, financialEntryId, body)).entry;
  }

  // B-SAN3-12a (§4.4 + §4.6) — o mesmo write-path, devolvendo também SE o desfazer passou pela delegação ao Financeiro
  // (a auditoria registra `delegated: true`). Precedência: 404 → 400 invalid_reconciled → 400 expected_state_required
  // → 403 unreconcile_forbidden (só no desfazer) → 400 invalid_divergence_type → (unidade) 409 reconciliation_stale.
  async reconcileWithOutcome(
    actor: FinancialEntryActorContext,
    financialEntryId: string,
    body: RawRecord,
  ): Promise<{ readonly entry: FinancialEntry; readonly delegated: boolean }> {
    const current = await this.getWritable(actor, financialEntryId); // 404 inexistente/deletado/cross-tenant
    const reconciled = parseReconciledFlag(body.reconciled);         // 400 invalid_reconciled
    const expected = parseExpectedReconciliationState(body);        // 400 expected_state_required (§4.6, obrigatório)

    // §4.4 — DESFAZER (reconciled=false) exige `financial_entries:unreconcile` OU (papel finance E a política da
    // organização ligada). Conciliar (true) não muda. A rota continua gated por `financial_entries:update`.
    let delegated = false;
    if (!reconciled) {
      const decision = await this.unreconcileDecision(actor);
      if (!decision.canUnreconcile) throw unreconcileForbiddenError();
      delegated = decision.viaDelegation;
    }

    const divergenceType = reconciled
      ? (parseOptionalDivergenceType(body.divergence_type ?? body.divergenceType) ?? null) // 400 invalid_divergence_type
      : null;
    const reconciliationRef = reconciled
      ? (parseOptionalReconciliationRef(body.reconciliation_ref ?? body.reconciliationRef) ?? null)
      : null;

    // §4.6 — dentro da UNIDADE (mutex do tenant na memória; transação com RLS no Postgres): o CAS por estado lógico
    // decide; 0 linhas → relê na mesma unidade: sumiu → 404, mudou → 409 reconciliation_stale.
    const uow = await this.resolveUow();
    const entry = await uow.run(actor.tenantId, async (ctx) => {
      const updated = await ctx.entries.reconcile({
        tenantId: actor.tenantId,
        financialEntryId: current.id,
        expectedReconciled: expected.reconciled,
        expectedReconciledAt: expected.reconciledAt,
        reconciled,
        divergenceType,
        reconciliationRef,
        reconciledAt: reconciled ? new Date() : null, // carimbo server-side
        reconciledBy: reconciled ? actor.userId : null,
        updatedBy: actor.userId,
      });
      if (updated) return updated;
      const fresh = await ctx.entries.findById(actor.tenantId, current.id);
      if (!fresh || fresh.deletedAt != null) throw entryNotFoundError();
      throw reconciliationStaleError();
    });
    return { entry, delegated };
  }

  // B-SAN3-12a (§4.4) — `GET /financial-entries/reconciliation-policy`: a política calculada PARA O ATOR.
  async reconciliationPolicy(actor: FinancialEntryActorContext): Promise<ReconciliationPolicy> {
    const delegatedToFinance = await this.readDelegation(actor);
    return {
      canUnreconcile: actor.permissions.includes(UNRECONCILE_PERMISSION) || (actor.roles.includes("finance") && delegatedToFinance),
      delegatedToFinance,
    };
  }

  private async unreconcileDecision(actor: FinancialEntryActorContext): Promise<{ readonly canUnreconcile: boolean; readonly viaDelegation: boolean }> {
    if (actor.permissions.includes(UNRECONCILE_PERMISSION)) return { canUnreconcile: true, viaDelegation: false };
    if (!actor.roles.includes("finance")) return { canUnreconcile: false, viaDelegation: false };
    const delegated = await this.readDelegation(actor);
    return { canUnreconcile: delegated, viaDelegation: delegated };
  }

  private readDelegation(actor: FinancialEntryActorContext): Promise<boolean> {
    return (this.extras.readUnreconcileDelegation ?? readUnreconcileDelegationFromSettings)(actor);
  }

  // B-SAN3-12a (§4.5, R2-06) — `GET /financial-entries/aggregate`: contagem e somas no SERVIDOR, buckets no fuso do
  // negócio (mês = competência, dia = data civil em BUSINESS_TIMEZONE). Tetos: day ≤ 92 dias, month ≤ 24 meses.
  async aggregate(actor: FinancialEntryActorContext, query: RawRecord): Promise<FinancialEntryAggregate> {
    const rawGroup = typeof query.group_by === "string" ? query.group_by : query.groupBy === undefined ? "none" : query.groupBy;
    const groupBy = (rawGroup === undefined || rawGroup === "" ? "none" : rawGroup) as FinancialEntryAggregateGroup;
    if (!(FINANCIAL_ENTRY_AGGREGATE_GROUPS as readonly unknown[]).includes(groupBy)) throw invalidGroupByError();
    const fromDate = parseAggregateDate(query.from, "from");
    const toDate = parseAggregateDate(query.to, "to");
    let windowFrom = fromDate;
    let windowTo = toDate;
    if (groupBy !== "none") {
      // O teto vale para o intervalo PEDIDO. Sem `from`, a janela é a do teto terminando em `to` (ou hoje, no fuso do
      // negócio) — declarado em API_CONTRACTS.md; nunca um agrupamento sem limite.
      windowTo = toDate ?? deriveBusinessDate(new Date());
      windowFrom = fromDate ?? (groupBy === "day" ? shiftBusinessDays(windowTo, -(AGGREGATE_MAX_DAYS - 1)) : firstDayMonthsBack(windowTo, AGGREGATE_MAX_MONTHS - 1));
      if (groupBy === "day" && daysBetween(windowFrom, windowTo) > AGGREGATE_MAX_DAYS) throw aggregateRangeTooWideError();
      if (groupBy === "month" && monthsBetween(windowFrom, windowTo) > AGGREGATE_MAX_MONTHS) throw aggregateRangeTooWideError();
    }
    const input: AggregateFinancialEntryInput = {
      tenantId: actor.tenantId,
      groupBy,
      ...(await this.yardSlice(actor)),
      accountId: parseOptionalFilterUuid(query.account_id ?? query.accountId),
      direction: parseFilterToken(query.direction),
      reconciled: parseOptionalFilterBoolean(query.reconciled),
      divergenceType: parseFilterToken(query.divergence_type ?? query.divergenceType),
      fromDate: windowFrom,
      toDate: windowTo,
    };
    const reader = this.extras.aggregateReader ?? (this.repository as unknown as FinancialEntryAggregateReader);
    return { groupBy, currency: "BRL", timezone: BUSINESS_TIMEZONE, items: await reader.aggregate(input) };
  }

  // LIQUIDAÇÃO (Ω4-4 → Título; B-O6R-02 F3, Ω6R-DIN-001 — fecha P-Ω4-4-LIQUID-ATOMIC) — TUDO-OU-NADA:
  // trava SHARED do período + re-check + lançamento + CAS do título numa ÚNICA unidade (porta UoW).
  // O que fecha a corrida sem client_action_id é o PAR: (a) o UPDATE do título é CONDICIONAL
  // (`paid_amount + X <= amount AND status NOT IN ('paid','cancelled')`) — a 2ª transação bloqueia no
  // row lock da vencedora e re-avalia o predicado contra a tupla NOVA → 0 linhas; (b) o lançamento do
  // perdedor vive NA MESMA transação → o 422 aborta e ele morre junto. Não existe estado intermediário
  // commitável. A idempotência permanece: P2002 do client_action_id DENTRO da transação → aborta →
  // 409 duplicate_payment ANTES de qualquer mutação do título. Pré-checks fora da tx são FAST-FAIL
  // (precedência de erros preservada); o FOR UPDATE entra SÓ na classificação do CAS que casou 0 linhas.
  async payTitle(actor: FinancialEntryActorContext, financialTitleId: string, body: RawRecord): Promise<FinancialEntry> {
    const rawAbatementAmount = body.abatement_amount ?? body.abatementAmount;
    if (rawAbatementAmount !== undefined && rawAbatementAmount !== null && rawAbatementAmount !== "") {
      assertAbatedPaymentAmountPrecision(body.amount);
    }
    const amount = parseAmount(body.amount);
    const abatementAmount = parseOptionalAbatementAmount(rawAbatementAmount);
    const abatementReason = parseAbatementReason(body.abatement_reason ?? body.abatementReason, abatementAmount > 0);
    const paymentMethod = parsePaymentMethod(body.payment_method ?? body.paymentMethod);
    const occurredAt = parseOccurredAt(body.occurred_at ?? body.occurredAt);
    const competencia = deriveCompetencia(occurredAt);
    const description = parseOptionalDescription(body.description);
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    if (abatementAmount > 0 && clientActionId === undefined) throw abatementClientActionRequiredError();
    // B-LEG-M04-03c (R6.2) — a data da TENTATIVA só entra na comparação do replay quando o corpo a
    // informou (occurredAtMs === undefined pula essa comparação). O lançamento usa occurredAt (default =
    // agora) como sempre; esta flag serve SÓ à classificação pós-rollback.
    const rawOccurredAt = body.occurred_at ?? body.occurredAt;
    const occurredAtProvided = rawOccurredAt !== undefined && rawOccurredAt !== null;
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    const accountId = parseRequiredUuid(body.account_id ?? body.accountId, "accountId");
    const titleId = parseRequiredUuid(financialTitleId, "financialTitleId");
    const attempt: ReplayAttempt | undefined =
      clientActionId === undefined
        ? undefined
        : {
            actorUserId: actor.userId,
            titleId,
            clientActionId,
            amountCents: amount,
            abatementCents: abatementAmount,
            accountId,
            paymentMethod,
            occurredAtMs: occurredAtProvided ? occurredAt.getTime() : undefined,
          };
    // B-J4 (F1) — o acesso ao pátio decide ANTES de repetição, saldo e situação: título de pátio alheio responde igual
    // ao inexistente, e nada sobre ele aparece numa recusa posterior.
    const requestedYardId = parseOptionalUuid(body.yard_id ?? body.yardId, "yardId")?.toLowerCase(); // maiúsculas = mesmo pátio
    const titleYardId = await this.assertTitleYardVisible(actor, titleId, requestedYardId);
    if (attempt !== undefined) {
      await this.classifyPaymentReplayBeforePayability(actor, attempt);
    }

    await this.assertAccountReachable(actor, accountId); // antes de dizer situação ou moeda da conta
    const account = await this.resolveActiveAccount(actor.tenantId, accountId);

    const titleService = await this.resolveTitleService();
    const titleActor = this.toTitleActor(actor);
    // FAST-FAIL: 404 (inexistente/deletado/cross-tenant); cancelado → 422; já pago → 422; overpayment → 422.
    const title = await titleService.assertPayable(titleActor, titleId, amount);
    if (abatementAmount > 0 && roundMoney(title.paidAmount + title.abatementAmount + amount + abatementAmount) !== title.amount) {
      throw abatementMustSettleError();
    }

    // moeda do lançamento = moeda da conta = moeda do título (single-currency por conta/título no v1).
    if (account.currency !== title.currency) {
      throw currencyMismatchError();
    }
    // B-SAN3-20 (D4, decisão do dono = A): depois da identidade/moeda do título, antes do período.
    if (paymentMethod === "check") throw chequeRequiredError();
    // B-SAN3-12a (§4.2; dono 24/10: "server recusa, mas ja direciona para trocar a vinculacao do cheque por outro meio
    // de pagamento") — FAST-FAIL pelo pool: título com cheque vinculado PENDENTE (registered|deposited) não baixa por
    // outro meio. Serve à precedência pública (vence period_closed, perde para cheque_required) e garante que
    // NENHUMA transação abre. A corrida `pay × vincular` é fechada pelo re-check SOB o lock, abaixo.
    await this.assertNoPendingCheque(
      await (await (this.extras.resolveChequePendingReader ?? createDefaultChequePendingReader)()).findPendingByTitle(actor.tenantId, title.id),
    );
    // receivable → dinheiro ENTRA (in); payable → dinheiro SAI (out).
    const direction = title.direction === "receivable" ? "in" : "out";

    if (financialCategoryId !== undefined) {
      await this.resolveActiveHistoryCategory(actor.tenantId, financialCategoryId);
    }
    const yardId = await this.resolveEntryYard(actor, account.id, requestedYardId ?? titleYardId);

    await this.assertPeriodOpen(actor.tenantId, competencia);

    const uow = await this.resolveUow();
    try {
      return await runLedgerWrite(() => uow.run(actor.tenantId, async (ctx) => {
        // B-LEG-M03-04a — a sequência in-tx foi EXTRAÍDA sem mudança de comportamento para
        // assertTitlePaymentPeriodInUnit + applyTitlePaymentInUnit (reuso pela quitação manual do
        // charging, que roda na MESMA transação RLS do ato). Ordem preservada: período → título →
        // lançamento → CAS (+ classificação/retry).
        // B-SEG-FINANCEIRO-PATIO (§4.2-2) — a primeira trava é a da pessoa: concessão retirada antes é vista aqui (404, como o
        // título inexistente); retirada depois espera esta escrita.
        const scope = await ctx.lockActorYardScope(actor.userId); // patio na baixa
        await assertTitlePaymentPeriodInUnit(ctx, competencia);
        // Título, pátio do dinheiro e conta (que serve ao pátio) reconferidos pelo alcance relido, sob a trava do título.
        const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, title.id);
        if (!locked || !canSeeFinancialRow(scope, locked.yardId) || !canSeeFinancialRow(scope, yardId)) {
          throw titleNotFoundError();
        }
        if (this.extras.yardAccess !== undefined) {
          assertMoneyYardAfterLock({ readTitleYardId: titleYardId, lockedTitleYardId: locked.yardId, requestedYardId, moneyYardId: yardId, mismatchError: titleNotFoundError });
        }
        return applyTitlePaymentInUnit(ctx, {
          tenantId: actor.tenantId,
          userId: actor.userId,
          title,
          account,
          yardId,
          amount,
          abatementAmount,
          abatementReason,
          direction,
          paymentMethod,
          occurredAt,
          competencia,
          description,
          clientActionId,
          financialCategoryId,
        });
      }));
    } catch (error) {
      // B-LEG-M04-03c (R6.2) — SÓ a colisão da chave de idempotência da baixa vira classificação, e
      // SÓ depois que a unidade já desfez (o detentor vencedor está commitado). Qualquer outro erro
      // sobe intacto. Sem chave não há colisão de chave: nada a reclassificar.
      if (attempt !== undefined && error instanceof FinancialEntryError && error.reason === "duplicate_payment") {
        return await this.classifyPaymentReplay(actor, attempt);
      }
      throw error;
    }
  }

  private async classifyPaymentReplayBeforePayability(actor: FinancialEntryActorContext, attempt: ReplayAttempt): Promise<void> {
    const holder = await this.readReplayHolderFailClosed(actor, attempt);
    if (holder !== undefined) {
      await this.classifyPaymentReplay(actor, attempt);
    }
  }

  // B-LEG-M04-03c (R6.2–R6.5) — classificação da repetição DEPOIS do rollback da unidade. Lê o
  // detentor ATIVO da chave pelo repositório BASE (replayReader, estado commitado — nunca ctx.entries
  // journalado) e aplica a função pura. Mesmo ator/mesma ação → R6.3 (o MESMO 409 duplicate_payment de
  // R6.9, agora com o `details` allowlistado). Qualquer outra colisão, não achado ou falha de leitura →
  // R6.4/R6.5 (409 client_action_conflict, OPACO). NUNCA grava e NUNCA repete o create sem a chave.
  private async classifyPaymentReplay(actor: FinancialEntryActorContext, attempt: ReplayAttempt): Promise<never> {
    const holder = await this.readReplayHolderFailClosed(actor, attempt);
    const stored: ReplayStored | undefined =
      holder === undefined
        ? undefined
        : {
            createdBy: holder.createdBy ?? null,
            titleId: holder.titleId ?? "",
            clientActionId: holder.clientActionId ?? "",
            amountCents: holder.amount,
            abatementCents: await this.readReplayAbatementFailClosed(actor.tenantId, holder.id),
            accountId: holder.accountId,
            paymentMethod: holder.paymentMethod,
            occurredAtMs: holder.occurredAt.getTime(),
          };
    if (holder === undefined || !isSameActorSameAction(stored, attempt)) {
      // R6.4/R6.5 — outra colisão (outro ator/valor/conta/meio/data, legado sem created_by, não achado).
      throw clientActionConflictError();
    }
    // R6.3/R6.7 — mesmo ator, mesma ação: MESMO resultado do 201, com `details` allowlistado. reversed =
    // existe estorno ATIVO desse lançamento (o original segue ativo e dono da chave depois do estorno).
    const reversal = await this.readReplayReversalFailClosed(actor.tenantId, holder.id);
    const replay: { details: FinancialEntryReplayDetails } = {
      details: { replayed: true, reversed: reversal !== undefined, entry: toFinancialEntryDto(holder) },
    };
    const conflict = duplicatePaymentError();
    throw new FinancialEntryError(conflict.statusCode, conflict.code, conflict.reason, conflict.message, replay.details);
  }

  private async readReplayHolderFailClosed(
    actor: FinancialEntryActorContext,
    attempt: ReplayAttempt,
  ): Promise<FinancialEntry | undefined> {
    const reader = this.extras.replayReader ?? (this.repository as unknown as FinancialEntryReplayReader);
    let holder: FinancialEntry | undefined;
    try {
      holder = await reader.findActiveEntryByTitleAndClientActionId(actor.tenantId, attempt.titleId, attempt.clientActionId);
    } catch {
      // R6.5 — a leitura da classificação falhou → conflito OPACO (fail-closed).
      throw clientActionConflictError();
    }
    return holder;
  }

  private async readReplayAbatementFailClosed(tenantId: string, settlementEntryId: string): Promise<number> {
    try {
      const actor = { tenantId };
      const holder = { id: settlementEntryId };
      return (await (this.extras.abatementReader ?? memoryAbatementRepository).findBySettlementEntry(actor.tenantId, holder.id))?.amount ?? 0;
    } catch {
      throw clientActionConflictError();
    }
  }

  private async readReplayReversalFailClosed(tenantId: string, settlementEntryId: string): Promise<FinancialEntry | undefined> {
    try {
      const reversal = await this.repository.findActiveReversalOf(tenantId, settlementEntryId);
      return reversal;
    } catch {
      throw clientActionConflictError();
    }
  }

  // Saldo/Extrato: opening_balance + Σ(in ativos) − Σ(out ativos), SOMADO no backend (front nunca soma).
  async balance(actor: FinancialEntryActorContext, financialAccountId: string): Promise<FinancialAccountBalance> {
    const account = await this.accountReader.findAccount(actor.tenantId, parseRequiredUuid(financialAccountId, "financialAccountId"));
    if (!account) {
      throw accountNotFoundError();
    }
    if (!(await this.accountView(actor, account.id)).consolidated) {
      return { accountId: account.id, currency: account.currency, openingBalance: null, in: null, out: null, balance: null, consolidated: false };
    }
    const { inflow, outflow } = await this.repository.sumByAccount(actor.tenantId, account.id);
    return {
      accountId: account.id,
      currency: account.currency,
      openingBalance: account.openingBalance,
      // B3 (pós-análise): arredonda os componentes ANTES e deriva o saldo deles → in/out/balance sempre
      // reconciliam (opening + in − out == balance), sem drift de 1 centavo em casos float-adversariais.
      in: roundMoney(inflow),
      out: roundMoney(outflow),
      balance: roundMoney(roundMoney(account.openingBalance) + roundMoney(inflow) - roundMoney(outflow)),
      consolidated: true,
    };
  }

  // B-LEG-M04-04 F1 (A2) — extrato com saldo corrente por linha + totais do recorte. NÃO usa
  // `resolveActiveAccount` de propósito: conta INATIVA continua legível aqui (E-atividade — é o extrato,
  // não uma mutação). Conta inexistente/cross-tenant → 404 account_not_found. O saldo de abertura vira
  // centavos com a MESMA máquina de `balance()` (roundMoney ANTES de ×100); `closing` é derivado da ÚLTIMA
  // linha EXIBIDA (asc ou desc) e cai no saldo de fronteira quando a página vem vazia (E-3). `accountBalance`
  // é o saldo COMPLETO da conta (campo separado, E-4).
  async statement(actor: FinancialEntryActorContext, financialAccountId: string, query: RawRecord): Promise<FinancialStatementResult> {
    let account = await this.accountReader.findAccount(actor.tenantId, parseRequiredUuid(financialAccountId, "financialAccountId"));
    if (!account) {
      throw accountNotFoundError();
    }
    const view = await this.accountView(actor, account.id);
    const print = query.print === "true";

    const input: FinancialStatementInput = {
      print,
      tenantId: actor.tenantId,
      ...(view.consolidated ? {} : { yardIds: view.visibleYardIds }),
      accountId: account.id,
      // Datas CIVIS do negócio (YYYY-MM-DD), inclusivas; inválida → 400 invalid_from/invalid_to (mesmo
      // parser ESTRITO do agregado — não o leniente do filtro de listagem).
      from: parseAggregateDate(query.from, "from"),
      to: parseAggregateDate(query.to, "to"),
      direction: parseFilterToken(query.direction),
      reconciled: parseOptionalFilterBoolean(query.reconciled),
      divergenceType: parseFilterToken(query.divergence_type ?? query.divergenceType),
      paymentMethod: parseFilterToken(query.payment_method ?? query.paymentMethod),
      category: parseFilterToken(query.category),
      limit: print ? STATEMENT_PRINT_MAX_ROWS : parseStatementLimit(query.limit),
      offset: print ? 0 : parseOffset(query.offset),
      ordering: parseStatementOrdering(query.ordering),
    };

    const reader = this.extras.statementReader ?? (this.repository as unknown as FinancialStatementReader);
    const page = await reader.listStatement(input, Math.round(roundMoney(account.openingBalance) * 100));
    if (print && page.total > STATEMENT_PRINT_MAX_ROWS) {
      throw new FinancialEntryError(
        422, "FINANCIAL_ENTRY_UNPROCESSABLE", "statement_print_limit",
        "Mais de 2.000 lançamentos: refine os filtros para imprimir o extrato.",
      );
    }
    account = page.snapshotAccount ?? account;
    const openingBalanceCents = Math.round(roundMoney(account.openingBalance) * 100);
    const limit = print ? page.total : input.limit;

    if (!view.consolidated) {
      return {
        consolidated: false,
        account: { id: account.id, name: account.name, currency: account.currency, isActive: account.isActive, openingBalance: null },
        openingBalanceCents: null,
        items: page.items.map((item) => ({ entry: item.entry, saldoCorrenteCents: null })),
        totals: null,
        closingBalanceCents: null,
        accountBalanceCents: null,
        limit,
        offset: input.offset,
        total: page.total,
      };
    }

    const closingBalanceCents =
      page.items.length > 0 ? page.items[page.items.length - 1]!.saldoCorrenteCents : page.boundaryBalanceCents;

    return {
      consolidated: true,
      account: {
        id: account.id,
        name: account.name,
        currency: account.currency,
        isActive: account.isActive,
        openingBalance: account.openingBalance,
      },
      openingBalanceCents,
      items: page.items,
      totals: page.totals,
      closingBalanceCents,
      accountBalanceCents: page.accountBalanceCents,
      limit,
      offset: input.offset,
      total: page.total,
    };
  }

  // Conta OBRIGATÓRIA e ATIVA (P-Ω4-ACCOUNT-ACTIVE): inexistente → 400 invalid_account_reference;
  // existente mas inativa → 422 account_inactive. Retorna a conta (moeda usada na resolução da moeda).
  private async resolveActiveAccount(tenantId: string, accountId: string): Promise<FinancialAccountRef> {
    const account = await this.accountReader.findAccount(tenantId, accountId);
    if (!account) {
      throw invalidAccountReferenceError();
    }
    if (!account.isActive) {
      throw accountInactiveError();
    }
    return account;
  }

  // F2 (decisão do dono, 22/12) — DESFAZER em conta desativada: só com o motivo escrito. Checagem antecipada; no estorno a
  // conta é relida sob trava no INSERT. Dinheiro novo segue em `resolveActiveAccount`.
  private async assertUndoableAccount(tenantId: string, accountId: string, reason: string | undefined): Promise<void> {
    if (reason !== undefined) return;
    const account = await this.accountReader.findAccount(tenantId, accountId);
    if (account && !account.isActive) throw undoReasonRequiredError();
  }

  // Localiza um lançamento ESCREVÍVEL (existe, do tenant, não deletado). Fonte do 404 e da competência
  // que o chokepoint consulta antes de qualquer mutação (update/delete/reverse).
  private async getWritable(actor: FinancialEntryActorContext, financialEntryId: string): Promise<FinancialEntry> {
    const current = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialEntryId, "financialEntryId"));
    if (!current || current.deletedAt != null || !(await this.canSeeEntry(actor, current))) {
      throw entryNotFoundError();
    }
    return current;
  }

  // -----------------------------------------------------------------------------------------------
  // B-J4 (F1, EJ-1) — PÁTIO. A concessão vem do banco a cada chamada; sem concessão nenhuma o ator não vê nada.
  // Lançamento antigo sem pátio só aparece a quem vê a organização inteira (decisão do dono, 21/12).
  // -----------------------------------------------------------------------------------------------
  private async yardSlice(actor: FinancialEntryActorContext): Promise<{ readonly yardIds?: readonly string[] }> {
    return financialYardSlice(await this.extras.yardAccess?.resolveScope(actor));
  }

  private async canSeeEntry(actor: FinancialEntryActorContext, entry: FinancialEntry): Promise<boolean> {
    return canSeeFinancialRow(await this.extras.yardAccess?.resolveScope(actor), entry.yardId);
  }

  private async accountView(
    actor: FinancialEntryActorContext,
    accountId: string,
  ): Promise<{ readonly consolidated: boolean; readonly visibleYardIds: readonly string[] }> {
    const access = this.extras.yardAccess;
    if (access === undefined) return { consolidated: true, visibleYardIds: [] };
    const reach = await access.accountReach(actor);
    if (!reach.organizationWide && !reach.reachable.has(accountId)) throw accountNotFoundError();
    const scope = await access.resolveScope(actor);
    return { consolidated: reach.organizationWide || reach.consolidated.has(accountId), visibleYardIds: [...scope.yardIds] };
  }

  private async assertTitleYardVisible(
    actor: FinancialEntryActorContext,
    titleId: string,
    requestedYardId: string | undefined,
  ): Promise<string | undefined> {
    if (this.extras.yardAccess === undefined && actor.screenedDirections === undefined) return undefined;
    // B-SEG-FINANCEIRO-PATIO (F2) — o alcance é do próprio título: `get` responde 404 fora dele, e título sem pátio só é de
    // quem vê a organização inteira. Aqui sobra comparar com o pátio pedido.
    const title = await (await this.resolveTitleService()).get(this.toTitleActor(actor), titleId);
    if (requestedYardId !== undefined && title.yardId !== undefined && requestedYardId !== title.yardId) throw titleNotFoundError();
    return title.yardId;
  }

  // B-SEG-FINANCEIRO-PATIO (§4.2-5) — conta fora do alcance responde como a inexistente, antes de dizer moeda ou situação.
  private async assertAccountReachable(actor: FinancialEntryActorContext, accountId: string): Promise<void> {
    const access = this.extras.yardAccess;
    if (access === undefined) return;
    const scope = await access.resolveScope(actor);
    if (scope.organizationWide) return;
    if (!canReachAccount(scope, await access.linkedYardIds(actor.tenantId, accountId))) throw invalidAccountReferenceError(); // conta alheia na baixa
  }

  private async resolveEntryYard(
    actor: FinancialEntryActorContext,
    accountId: string,
    requestedYardId: string | undefined,
  ): Promise<string | undefined> {
    const access = this.extras.yardAccess;
    return access === undefined ? requestedYardId : resolveMoneyYard(access, actor, accountId, requestedYardId);
  }

  private async assertNoPendingCheque(pending: readonly { readonly id: string; readonly amount: number }[]): Promise<void> {
    if (pending.length > 0) throw titleHasPendingChequeError(pending);
  }

  // B-LEG-M12-08H — a lista fechada do histórico: categoria visível (global ou do tenant), ativa e kind=HISTORICO.
  private async resolveActiveHistoryCategory(tenantId: string, financialCategoryId: string): Promise<void> {
    await assertActiveHistoryCategory(this.extras.financialCategoryResolver, tenantId, financialCategoryId);
  }

  private assertMutable(entry: FinancialEntry): void {
    assertEntryMutable(entry);
  }

  // ---------------------------------------------------------------------------------------------
  // B-O6R-02 ciclo 3 · C2 (P5) — O PERCURSO DAS POLÍTICAS.
  //
  // Para cada dono NA ORDEM da rota: se o lançamento pertence a ele (detector), aplica a política
  // daquela CÉLULA — `refuse` lança o erro nomeado, `allow` segue adiante. Um dono novo só chega
  // aqui depois de ter as duas células escritas (compilador) e de estar na ordem (compilador, para
  // `delete`; `assertUndoOrdersCoverEveryRefusal` em runtime, para o `reverse`).
  // ---------------------------------------------------------------------------------------------
  private async assertUndoAllowed(
    route: UndoRoute,
    order: readonly UndoOwnerId[],
    actor: FinancialEntryActorContext,
    entry: FinancialEntry,
    readers: UndoLinkReaders,
  ): Promise<void> {
    for (const owner of order) {
      if (!(await this.ownsEntry(owner, route, actor.tenantId, entry, readers))) continue;
      const policy = this.undoPolicies[owner][route];
      if (policy.kind === "refuse") throw policy.error();
    }
  }

  // ---------------------------------------------------------------------------------------------
  // B-O6R-02 ciclo 4 · C1 (P9) — DE ONDE o detector LÊ o vínculo é injetado.
  //
  // O detector de `reversal_pair`/`cheque_link` pergunta ao banco "existe contrapartida/vínculo
  // ATIVO?". A resposta muda conforme se lê o POOL (fora da unidade, para o fast-fail de precedência
  // pública) ou a PRÓPRIA transação (dentro da unidade, para o re-check sob o FOR UPDATE). Um re-check
  // que lesse do pool reabriria a corrida que o lock existe para fechar — é exatamente o buraco do B-1.
  // Por isso os leitores entram por parâmetro, e o `delete`/`reverse` escolhem a fonte certa em cada
  // ponto (pool no fast-fail, `ctx.*` sob o lock).
  // ---------------------------------------------------------------------------------------------
  private poolUndoReaders(): UndoLinkReaders {
    return {
      hasActiveReversal: async (tenantId, entryId) =>
        (await this.repository.findActiveReversalOf(tenantId, entryId)) != null,
      hasActiveChequeLink: async (tenantId, entryId) => {
        // Fonte única do vínculo cheque → lançamento (as duas pontas cleared/bounce). Fora da unidade
        // é o reader de pool env-switched; nenhuma API move o vínculo depois do nascimento.
        const chequeLinks = await this.resolveChequeLinkReader();
        return (await chequeLinks.findActiveByLinkedEntry(tenantId, entryId)) != null;
      },
      hasYardSettlement: (tenantId, entryId) => this.repository.hasYardSettlement(tenantId, entryId),
    };
  }

  private unitUndoReaders(ctx: FinancialUowContext): UndoLinkReaders {
    return {
      // DENTRO da tx: a leitura tem de ser da tx (estado commitado do vencedor da corrida visível sob o lock).
      hasActiveReversal: async (tenantId, entryId) =>
        (await ctx.entries.findActiveReversalOf(tenantId, entryId)) != null,
      hasActiveChequeLink: async (tenantId, entryId) =>
        (await ctx.cheques.findActiveByLinkedEntry(tenantId, entryId)) != null,
      hasYardSettlement: (tenantId, entryId) => ctx.entries.hasYardSettlement(tenantId, entryId),
    };
  }

  /**
   * DETECTOR por dono, C2/P5-v2 — DUAS metades: a de CAMPO deriva de `UNDO_OWNER_FIELDS` (que por sua
   * vez deriva de `FINANCIAL_ENTRY_FIELD_CLASS` — o valor do mapa passou a ter efeito); a EXTRA vem da
   * tabela `UNDO_EXTRA_DETECTORS`, por rota, para o que não é campo do lançamento (o irmão do estorno,
   * as pontas do cheque). O `entry.titleId != null` / `entry.reversalOf != null` escritos à mão MORRERAM
   * do caminho de guarda — quem decide é o mapa. DE ONDE se lê o extra vem pelo bundle `readers`
   * (§C1: pool no fast-fail; `ctx.*` sob o lock). Os detectores por rota continuam DIFERENTES (§10, não
   * se unifica): a diferença mora na tabela de extras, não em `if`s à mão.
   *
   * Livre de corrida POR CONSTRUÇÃO no `cheque_link`: os vínculos nascem com o lançamento (clear/bounce
   * criam e vinculam na mesma unidade) e nenhuma API os move depois — ver `CHEQUE_LINK_LIVES_ON_THE_CHEQUE_SIDE`.
   */
  private async ownsEntry(
    owner: UndoOwnerId,
    route: UndoRoute,
    tenantId: string,
    entry: FinancialEntry,
    readers: UndoLinkReaders,
  ): Promise<boolean> {
    if (entryHasOwnerField(owner, entry)) return true;
    return UNDO_EXTRA_DETECTORS[owner][route](readers, tenantId, entry.id);
  }

  private async assertPeriodOpen(tenantId: string, competencia: string): Promise<void> {
    if (await this.periodCloseRepository.isPeriodClosed(tenantId, competencia)) {
      throw periodClosedError(competencia);
    }
  }

  private toTitleActor(actor: FinancialEntryActorContext) {
    return {
      tenantId: actor.tenantId,
      userId: actor.userId,
      roles: actor.roles,
      permissions: actor.permissions,
      deniedPermissions: actor.deniedPermissions,
      screenedDirections: actor.screenedDirections,
    };
  }
}

// -------------------------------------------------------------------------------------------------
// B-LEG-M03-04a — MIOLO da liquidação de título DENTRO da unidade (extração do payTitle, sem mudança
// de comportamento). Exportado para o ato de quitação manual do charging reutilizar as MESMAS peças
// na SUA transação RLS (plano B-LEG-M03-04 §3: "adaptar a unidade existente ao mesmo tx e RLS";
// nunca abrir transação própria no meio de outra).
// -------------------------------------------------------------------------------------------------

/**
 * ÚNICA tomada de período do caminho de pagamento de título (payTitle e quitação manual do charging).
 * O advisory SHARED é reentrante na mesma transação; fora dela, cada ato chama UMA vez, ANTES de
 * qualquer row lock (ordem global de locks — "regra do lar único", DIN-008).
 */
export async function assertTitlePaymentPeriodInUnit(ctx: FinancialUowContext, competencia: string): Promise<void> {
  // Ordem global de locks: advisory de período ANTES de qualquer row lock (regra do lar único).
  await ctx.assertPeriodOpenShared(competencia, periodClosedError);
}

/** B-J4 (EC-2) — a regra única da categoria do histórico, para a baixa, o avulso e o lote. Sem resolvedor, recusa. */
export async function assertActiveHistoryCategory(
  resolver: FinancialEntryClassificationResolver | undefined,
  tenantId: string,
  financialCategoryId: string,
): Promise<void> {
  const item = await resolver?.financialCategory(tenantId, financialCategoryId);
  if (!(item !== undefined && item.isActive && item.kind === "HISTORICO")) {
    throw invalidFinancialCategoryReferenceError();
  }
}

/** B-J4 (ET-3 c) — título já travado pela unidade: cancelado, pago ou com cheque pendente não entra no lote. */
export async function assertTitleSettleableInUnit(ctx: FinancialUowContext, tenantId: string, title: FinancialTitle): Promise<void> {
  if (title.status === "cancelled") throw titleCancelledError();
  if (title.status === "paid") throw titleAlreadyPaidError();
  const pendingCheques = await ctx.cheques.findPendingByTitle(tenantId, title.id);
  if (pendingCheques.length > 0) throw titleHasPendingChequeError(pendingCheques);
}

export type TitlePaymentInUnitInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly title: FinancialTitle;
  readonly account: Pick<FinancialAccountRef, "id" | "currency">;
  readonly yardId?: string;
  readonly settlementBatchId?: string;
  // B-J4 — presente só no lote, que já travou o título, conferiu a situação dele e reservou caixa e conta.
  readonly reserved?: LedgerReservation;
  readonly amount: number;
  readonly abatementAmount?: number;
  readonly abatementReason?: string;
  readonly direction: string; // in|out (derivado da direção do título pelo chamador)
  readonly paymentMethod: string;
  readonly occurredAt: Date;
  readonly competencia: string;
  readonly description?: string;
  readonly clientActionId?: string;
  readonly financialCategoryId?: string;
};

/**
 * Sequência in-tx da liquidação (exatamente a do payTitle antes da extração): trava a linha do título,
 * re-checa cheque pendente SOB o lock, lança PRIMEIRO (replay do client_action_id estoura P2002 → 409
 * com o título intocado) e decide no CAS do título; 0 linhas → classificação estável (FOR UPDATE) +
// retry determinístico, fail-closed em overpayment. O chamador garante que
 * assertTitlePaymentPeriodInUnit já rodou na mesma transação.
 */
export async function applyTitlePaymentInUnit(ctx: FinancialUowContext, input: TitlePaymentInUnitInput): Promise<FinancialEntry> {
  // B-SAN3-12a (§4.2, R2-02) — trava a linha do TÍTULO antes de reler o conjunto pendente: o vínculo de cheque
  // (create/update com title_id) trava a MESMA linha. Vínculo que commitou depois do fast-fail e antes deste lock
  // é visto aqui → 422; vínculo que chega depois espera este lock e relê o título pago → title_already_paid.
  if (input.reserved === undefined) {
    await ctx.titles.findByIdForUpdate(input.tenantId, input.title.id);
    const pendingCheques = await ctx.cheques.findPendingByTitle(input.tenantId, input.title.id);
    if (pendingCheques.length > 0) {
      throw titleHasPendingChequeError(pendingCheques);
    }
  }

  // Lançamento PRIMEIRO: o replay do client_action_id estoura P2002 → 409 AQUI, com o título
  // ainda intocado (e a transação inteira desfeita).
  const entry = await ctx.entries.create({
    tenantId: input.tenantId,
    accountId: input.account.id,
    titleId: input.title.id,
    yardId: input.yardId,
    settlementBatchId: input.settlementBatchId,
    reserved: input.reserved,
    direction: input.direction,
    amount: input.amount,
    currency: input.account.currency,
    paymentMethod: input.paymentMethod,
    occurredAt: input.occurredAt,
    competencia: input.competencia,
    description: input.description,
    clientActionId: input.clientActionId,
    financialCategoryId: input.financialCategoryId,
    createdBy: input.userId,
    updatedBy: input.userId,
    reserveAccount: input.reserved === undefined, // o lote já reservou todas as contas dele
  });

  // O CAS que decide a corrida. 0 linhas → classifica com leitura ESTÁVEL (FOR UPDATE) e aborta —
  // o lançamento acima morre no rollback (zero órfão, saldo da conta íntegro).
  const paid = await ctx.titles.applyPaymentGuarded({
    tenantId: input.tenantId,
    financialTitleId: input.title.id,
    amount: input.amount,
    abatementAmount: input.abatementAmount,
    updatedBy: input.userId,
  });
  if (paid) {
    if ((input.abatementAmount ?? 0) > 0) {
      await createAbatementInUnit(ctx, {
        tenantId: input.tenantId,
        titleId: input.title.id,
        settlementEntryId: entry.id,
        amount: input.abatementAmount ?? 0,
        reason: input.abatementReason ?? "",
        createdBy: input.userId,
      });
    }
    return entry;
  }

  const locked = await ctx.titles.findByIdForUpdate(input.tenantId, input.title.id);
  if (!locked || locked.deletedAt != null) {
    throw titleNotFoundError();
  }
  if (locked.status === "cancelled") {
    throw titleCancelledError();
  }
  if (locked.status === "paid") {
    throw titleAlreadyPaidError();
  }
  if (roundMoney(locked.paidAmount + locked.abatementAmount + input.amount + (input.abatementAmount ?? 0)) > locked.amount) {
    throw overpaymentError();
  }
  // Janela raríssima: entre o CAS 0-linhas e o FOR UPDATE alguém abriu espaço (ex.: estorno
  // reabriu o título). Com o row lock seguro, o retry é determinístico — e se ainda assim falhar,
  // fail-closed em overpayment (nunca commita lançamento sem o título mutado junto).
  const retried = await ctx.titles.applyPaymentGuarded({
    tenantId: input.tenantId,
    financialTitleId: input.title.id,
    amount: input.amount,
    abatementAmount: input.abatementAmount,
    updatedBy: input.userId,
  });
  if (!retried) {
    throw overpaymentError();
  }
  if ((input.abatementAmount ?? 0) > 0) {
    await createAbatementInUnit(ctx, {
      tenantId: input.tenantId,
      titleId: input.title.id,
      settlementEntryId: entry.id,
      amount: input.abatementAmount ?? 0,
      reason: input.abatementReason ?? "",
      createdBy: input.userId,
    });
  }
  return entry;
}

export type ReverseEntryInUnitInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly entryId: string;
  readonly occurredAt: Date;
  readonly competencia: string;
  readonly description?: string;
  readonly undo?: { readonly reason: string | undefined };
  readonly reserved?: { readonly cashSessionId?: string; readonly accountsReserved: true };
  readonly withoutCashSession?: boolean;
};

/**
 * Sequência in-tx do ESTORNO (exatamente a do `reverse` antes da extração, B-LEG-M03-08a). O chamador garante que a
 * trava SHARED do período de `competencia` já foi tomada na MESMA transação, antes de qualquer row lock, e que a
 * política de desfazimento da sua porta foi aplicada — esta função não decide quem pode desfazer o quê.
 */
export async function reverseEntryInUnit(
  ctx: FinancialUowContext,
  input: ReverseEntryInUnitInput,
): Promise<{ readonly counter: FinancialEntry; readonly restoredTitle?: FinancialTitle }> {
  // FOR UPDATE do ORIGINAL: serializa estornos concorrentes do mesmo lançamento. A tupla travada
  // é a fonte estável dos re-checks e dos valores copiados para a contrapartida.
  const locked = await ctx.entries.findByIdForUpdate(input.tenantId, input.entryId);
  if (!locked || locked.deletedAt != null) {
    throw entryNotFoundError();
  }
  assertEntryMutable(locked);
  // Re-check DENTRO da tx: quem perdeu a corrida acorda aqui vendo a contrapartida commitada → 409.
  if (await ctx.entries.findActiveReversalOf(input.tenantId, locked.id)) {
    throw alreadyReversedError();
  }

  // Saída estornada depois do fechamento não pertence a um novo caixa da mesma conta.
  if (input.withoutCashSession) await ctx.reserveLedgerAccounts([locked.accountId]);
  const counter = await ctx.entries.create({
    tenantId: input.tenantId,
    accountId: locked.accountId,
    reserved: input.withoutCashSession ? { accountsReserved: true } : input.reserved,
    // B-J4 (ET-3 d) — o pátio é o do original e o caixa é o aberto AGORA (o do original pode já ter fechado).
    // Lançamento antigo sem pátio estorna sem caixa: o dinheiro dele nunca passou por caixa nenhum.
    yardId: locked.yardId,
    direction: locked.direction === "in" ? "out" : "in",
    amount: locked.amount,
    currency: locked.currency,
    paymentMethod: locked.paymentMethod,
    category: locked.category,
    financialCategoryId: locked.financialCategoryId,
    occurredAt: input.occurredAt,
    competencia: input.competencia,
    description: input.description ?? `Estorno de ${locked.id}`,
    reversalOf: locked.id,
    createdBy: input.userId,
    updatedBy: input.userId,
    undo: input.undo,
  });

  // DIN-002 — a devolução do pagamento vive NA MESMA unidade da contrapartida: ou commitam juntas
  // ou morrem juntas. Restore falhou (título deletado/estado legado) → fail-closed: aborta tudo.
  let restoredTitle: FinancialTitle | undefined;
  if (locked.titleId != null) {
    const lockedTitle = await ctx.titles.findByIdForUpdate(input.tenantId, locked.titleId);
    const settlementAbatement = lockedTitle?.abatementAmount
      ? await ctx.abatements.findActiveBySettlementEntry(input.tenantId, locked.id)
      : undefined;
    const titleAbatement = lockedTitle?.abatementAmount
      ? await ctx.abatements.findActiveByTitle(input.tenantId, locked.titleId)
      : undefined;
    if (titleAbatement !== undefined && settlementAbatement === undefined) {
      throw titleHasActiveAbatementError();
    }
    restoredTitle = await ctx.titles.restorePaymentGuarded({
      tenantId: input.tenantId,
      financialTitleId: locked.titleId,
      amount: locked.amount,
      abatementAmount: settlementAbatement?.amount,
      updatedBy: input.userId,
    });
    if (!restoredTitle) {
      throw titleRestoreConflictError();
    }
    if (settlementAbatement !== undefined) {
      await createAbatementInUnit(ctx, {
        tenantId: input.tenantId,
        titleId: locked.titleId,
        settlementEntryId: counter.id,
        amount: settlementAbatement.amount,
        reason: "Estorno do abatimento",
        reversesAbatementId: settlementAbatement.id,
        createdBy: input.userId,
      });
    }
  }
  return { counter, restoredTitle };
}

function assertEntryMutable(entry: FinancialEntry): void {
  if (entry.reconciled) {
    throw new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "entry_reconciled", "A reconciled financial entry is immutable.");
  }
}

async function createAbatementInUnit(ctx: FinancialUowContext, input: CreateFinancialAbatementInput): Promise<void> {
  await ctx.abatements.create(input);
}

const memoryEntryRepository = new InMemoryFinancialEntryRepository();
registerMemoryFinancialAccountEntryReader((tenantId, accountId) => memoryEntryRepository.hasAnyEntries(tenantId, accountId));
const memoryAbatementRepository = new InMemoryFinancialAbatementRepository();
let defaultServicePromise: Promise<FinancialEntryService> | undefined;

const memoryClassificationResolver: FinancialEntryClassificationResolver = {
  financialCategory: (tenantId, financialCategoryId) =>
    getMemoryFinancialCategoryRepositoryForTests().findVisibleById(tenantId, financialCategoryId),
};

// AccountReader InMemory: lê o repositório InMemory de Contas (mesmo singleton do Ω4-1) para moeda/
// atividade/saldo de abertura.
const memoryAccountReader: AccountReader = {
  async findAccount(tenantId, accountId): Promise<FinancialAccountRef | undefined> {
    const account = await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId);
    if (!account) return undefined;
    return { id: account.id, name: account.name, currency: account.currency, isActive: account.isActive, openingBalance: account.openingBalance };
  },
};

export function createMemoryFinancialEntryService(): FinancialEntryService {
  // Chokepoint REUSADO: mesmo repositório InMemory de fechamento de período do título (um período fechado
  // bloqueia título E lançamento). Título via createMemoryFinancialTitleService (mesmo singleton de títulos).
  return new FinancialEntryService(
    memoryEntryRepository,
    getMemoryFinancialPeriodCloseRepositoryForTests(),
    memoryAccountReader,
    () => Promise.resolve(createMemoryFinancialTitleService()),
    undefined,
    undefined,
    {
      aggregateReader: memoryEntryRepository,
      replayReader: memoryEntryRepository,
      abatementReader: memoryAbatementRepository,
      financialCategoryResolver: memoryClassificationResolver,
      statementReader: memoryEntryRepository,
    },
  );
}

export function getMemoryFinancialEntryRepositoryForTests(): InMemoryFinancialEntryRepository {
  return memoryEntryRepository;
}

export function getMemoryFinancialAbatementRepositoryForTests(): InMemoryFinancialAbatementRepository {
  return memoryAbatementRepository;
}

export async function createDefaultFinancialEntryService(): Promise<FinancialEntryService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialEntryService();
  }
  defaultServicePromise ??= createPrismaFinancialEntryService();
  return defaultServicePromise;
}

export function resetFinancialEntryRuntimeForTests(): void {
  memoryEntryRepository.reset();
  memoryAbatementRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialEntryService(): Promise<FinancialEntryService> {
  const [
  { createPrismaFinancialEntryRepository, createPrismaAccountReader, createPrismaFinancialStatementReader, RlsPrismaFinancialYardAccess },
  { createPrismaFinancialPeriodCloseRepository },
  { createDefaultFinancialTitleService },
  { createPrismaFinancialCategoryRepository },
  { RlsPrismaFinancialAbatementRepository },
] = await Promise.all([
  import("./financial-entry-prisma.repository.js"),
  import("../financial-titles/financial-title-prisma.repository.js"),
  import("../financial-titles/financial-title.service.js"),
  import("../registry/financial-classifications/financial-classifications-prisma.repository.js"),
  import("./financial-abatement-prisma.repository.js"),
]);
  const [repository, accountReader, periodCloseRepository, categories, statementReader] = await Promise.all([
    createPrismaFinancialEntryRepository(),
    createPrismaAccountReader(),
    createPrismaFinancialPeriodCloseRepository(),
    createPrismaFinancialCategoryRepository(),
    createPrismaFinancialStatementReader(),
  ]);
  const financialCategoryResolver: FinancialEntryClassificationResolver = {
    financialCategory: (tenantId, financialCategoryId) => categories.findVisibleById(tenantId, financialCategoryId),
  };
  const { prisma } = await import("../../database/prisma.js");
  const abatementReader = new RlsPrismaFinancialAbatementRepository(prisma);
  // Chokepoint REUSADO: mesma tabela financial_period_closes (repo de fechamento do título).
  return new FinancialEntryService(repository, periodCloseRepository, accountReader, createDefaultFinancialTitleService, undefined, undefined, {
    aggregateReader: repository,
    replayReader: repository,
    abatementReader,
    financialCategoryResolver,
    statementReader,
    yardAccess: new RlsPrismaFinancialYardAccess(prisma),
  });
}
