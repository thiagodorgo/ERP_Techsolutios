import { parseCashReview } from "./yard-cash-review.validators.js";
import type {
  CashSessionTransaction,
  FinancialCashSessionUow,
} from "./financial-cash-session.repository.js";
import {
  FinancialCashSessionError,
  createDefaultFinancialCashSessionService,
  type FinancialCashSessionService,
} from "./financial-cash-session.service.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import type {
  CashInDisplay,
  CashOutReversalOf,
  CashSessionFlows,
  CounterBoardRow,
  FinancialCashSession,
  FinancialCashSessionActor,
  YardCashMovementRow,
} from "./financial-cash-session.types.js";
import {
  displayCashIn,
  mountHistory,
  mountMovements,
  openDrawerCents,
  reviewDto,
  parseHistoryQuery,
  parseMovementsQuery,
  displayCashOut,
  mountMyCashOuts,
  peopleOf,
  type YardCashHistoryResponse,
  type YardCashMovementsResponse,
} from "./yard-cash-movements.js";

/**
 * B-FECHA-BALCAO-CAIXA C1a — serviço do caixa do balcão.
 *
 * Quadro e detalhe são próprios deste serviço; abrir e fechar DELEGAM ao
 * serviço do B-J4 (#1081) — errata E4: fonte única da regra de diferença
 * (M-28) e do cadeado de sessão (409 cash_session_already_open).
 */

/** Rótulo exibido quando o usuário de um movimento não existe mais (M-27). */
export const REMOVED_USER_LABEL = "Usuário removido";

const OPEN_FIELDS = new Set(["yard_id", "opening_amount"]);
const CLOSE_FIELDS = new Set(["counted_amount", "difference_justification"]);

const DEFAULT_RECEIPT_LIMIT = 50;
const MAX_RECEIPT_LIMIT = 200;
const MAX_RECEIPT_OFFSET = 10_000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CounterReceiptDto = {
  readonly amount: string;
  readonly occurredAt: string;
  readonly receivedBy: string | null;
  readonly origin: string;
  readonly postClosure: boolean;
  readonly cashIn?: CashInDisplay;
  readonly cashOutRequestId?: string;
  readonly cashOutKind?: string;
  readonly destination?: string;
  readonly registeredBy?: string;
  readonly cashOutReceiptId?: string;
  readonly cashOutDescription?: string;
  readonly cashOutResponsible?: string;
  readonly cashOutApprovedBy?: string;
  readonly cashOutReversed?: boolean;
  readonly cashOutReversalOf?: CashOutReversalOf;
};

export type CounterDetailDto = {
  readonly opening: string;
  readonly expected: string;
  readonly counted: string | null;
  readonly difference: string | null;
  /** Motivo escrito no fechamento; null quando não houve diferença ou o caixa está aberto. */
  readonly differenceJustification: string | null;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly closedBy: string | null;
  readonly closedAt: string | null;
  /** Quitações recebidas em dinheiro, já descontados os estornos: abertura + received + outras entradas − outras saídas = esperado. */
  readonly received: string;
  readonly receipts: CounterReceiptDto[];
  /** Quantidade total de recebimentos do caixa; `receipts` vem paginado. */
  readonly receiptTotal: number;
  readonly otherInflow: string;
  readonly otherOutflow: string;
};

export type CounterBoardLineDto = {
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly problem: string | null;
  readonly current: {
    readonly id: string;
    readonly openedAt: string | null;
    readonly openedBy: string;
    readonly received: string;
    readonly expected: string;
  } | null;
  /** Fechamento anterior: contado, quando e por quem (para o "troco" da abertura). */
  readonly previous: { readonly counted: string; readonly closedAt: string; readonly closedBy: string } | null;
  /** Caixas ainda abertos em conta que não é a do pátio (trocada/paralela). */
  readonly others: readonly {
    readonly id: string;
    readonly openedAt: string;
    readonly openedBy: string;
    readonly accountName: string | null;
  }[];
};

export class YardCashSessionService {
  constructor(
    private readonly uow: FinancialCashSessionUow,
    private readonly inner: FinancialCashSessionService,
  ) {}

  async open(actor: FinancialCashSessionActor, raw: Record<string, unknown>): Promise<FinancialCashSession> {
    assertKnownFields(raw, OPEN_FIELDS);
    const yardId = uuid(String(raw.yard_id ?? ""), "yard_id");
    const accountId = await this.uow.run(actor.tenantId, async (ctx) => {
      const yard = await ctx.findYardForCounter(actor.tenantId, yardId);
      if (yard === undefined) throw counterCashNotFound();
      if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, yardId))) throw counterCashNotFound(); // YARD_SCOPE
      if (yard.financialAccountId === null) {
        throw counterError(422, "yard_account_missing", "O pátio não tem conta financeira vinculada.");
      }
      const account = await ctx.findAccountForCounter(actor.tenantId, yard.financialAccountId);
      if (account === undefined) {
        throw counterError(422, "yard_account_missing", "O pátio não tem conta financeira vinculada.");
      }
      if (!account.isActive) throw counterError(422, "account_inactive", "A conta financeira do pátio está inativa.");
      return yard.financialAccountId;
    });
    // E4 — a abertura delega ao serviço do B-J4 (#1081): fonte única da regra de diferença e do cadeado de sessão.
    return this.inner.open(actor, {
      yard_id: yardId,
      account_id: accountId,
      opening_amount: raw.opening_amount,
    }, true);
  }

  async close(
    actor: FinancialCashSessionActor,
    rawCashSessionId: string,
    raw: Record<string, unknown>,
  ): Promise<FinancialCashSession> {
    assertKnownFields(raw, CLOSE_FIELDS);
    const cashSessionId = uuid(rawCashSessionId, "cash_session_id");
    await this.uow.run(actor.tenantId, (ctx) => this.guardSession(ctx, actor, cashSessionId));
    // E4 — o fechamento delega ao serviço do B-J4 (#1081): expected/diferença e a justificativa (M-28) vivem lá.
    return this.inner.close(actor, cashSessionId, raw);
  }

  /** Anexos herdam a mesma posse por organização e alcance do detalhe do balcão. */
  async attachmentTarget(actor: FinancialCashSessionActor, rawCashSessionId: string, requireOpen: boolean): Promise<{ id: string }> {
    const cashSessionId = uuid(rawCashSessionId, "cash_session_id");
    return this.uow.run(actor.tenantId, async (ctx) => {
      const session = await this.guardSession(ctx, actor, cashSessionId);
      if (requireOpen && session.status !== "open") {
        throw counterError(409, "cash_session_closed", "O caixa está fechado.");
      }
      return { id: session.id };
    });
  }

  async detail(
    actor: FinancialCashSessionActor,
    rawCashSessionId: string,
    query: unknown,
  ): Promise<CounterDetailDto> {
    const cashSessionId = uuid(rawCashSessionId, "cash_session_id");
    const limit = boundedInt(readQueryValue(query, "limit"), DEFAULT_RECEIPT_LIMIT, 1, MAX_RECEIPT_LIMIT);
    const offset = boundedInt(readQueryValue(query, "offset"), 0, 0, MAX_RECEIPT_OFFSET);
    return this.uow.run(actor.tenantId, async (ctx) => {
      const session = await this.guardSession(ctx, actor, cashSessionId);
      const flows = (await ctx.sumSessionFlows(actor.tenantId, [cashSessionId])).get(cashSessionId) ?? NO_FLOWS;
      let expectedCents: bigint;
      let countedCents: bigint | null;
      let differenceCents: bigint | null;
      if (session.closedAt !== undefined) {
        // E3_FROZEN_TOTALS — caixa fechado congela os totais nas colunas de fechamento;
        // estorno posterior aparece na lista marcado postClosure, sem mudar expected/difference.
        expectedCents = session.expectedAmountCents ?? session.openingAmountCents;
        countedCents = session.countedAmountCents ?? null;
        differenceCents = session.differenceAmountCents ?? null;
      } else {
        expectedCents = session.openingAmountCents + flows.inflowCents - flows.outflowCents;
        countedCents = null;
        differenceCents = null;
      }
      const receipts = await ctx.findReceiptRows(actor.tenantId, cashSessionId, limit, offset);
      const names = await ctx.findUserNames(actor.tenantId, [
        session.openedBy,
        session.closedBy ?? "",
        ...receipts.flatMap(peopleOf),
      ]);
      return {
        opening: money(session.openingAmountCents),
        expected: money(expectedCents),
        counted: countedCents === null ? null : money(countedCents),
        difference: differenceCents === null ? null : money(differenceCents),
        differenceJustification: differenceCents ? (session.differenceJustification ?? null) : null, // WHY_DIFFERENT
        openedBy: names.get(session.openedBy) ?? REMOVED_USER_LABEL,
        openedAt: session.openedAt.toISOString(),
        closedBy: session.closedBy === undefined ? null : (names.get(session.closedBy) ?? REMOVED_USER_LABEL),
        closedAt: session.closedAt?.toISOString() ?? null,
        received: money(receivedCents(session.openingAmountCents, expectedCents, flows)),
        receiptTotal: flows.receiptTotal,
        receipts: receipts.map((movement) => ({
          amount: money(movement.amountCents),
          occurredAt: movement.occurredAt.toISOString(),
          receivedBy: movement.origin === "other_out" && movement.cashOutRequestId === undefined ? null : names.get(movement.createdBy) ?? REMOVED_USER_LABEL, // WHO_RECEIVED
          ...displayCashOut(movement, (id) => names.get(id) ?? REMOVED_USER_LABEL),
          ...(movement.cashIn === undefined ? {} : {
            cashIn: displayCashIn(movement.cashIn, actor, names.get(movement.createdBy) ?? REMOVED_USER_LABEL),
          }),
          origin: movement.origin,
          postClosure:
            session.closedAt !== undefined && movement.occurredAt.getTime() > session.closedAt.getTime(),
        })),
        otherInflow: money(flows.otherInflowCents),
        otherOutflow: money(flows.otherOutflowCents),
      };
    });
  }

  async board(actor: FinancialCashSessionActor): Promise<CounterBoardLineDto[]> {
    return this.uow.run(actor.tenantId, async (ctx) => {
      const scope = await ctx.resolveScopeYards(actor.tenantId, actor.userId);
      const rows: CounterBoardRow[] = await ctx.findBoardRows(
        actor.tenantId,
        scope.organizationWide ? null : scope.yardIds,
      );
      const names = await ctx.findUserNames(actor.tenantId, [
        ...rows.map((row) => row.openSessionOpenedBy ?? ""),
        ...rows.map((row) => row.previousClosedBy ?? ""),
        ...rows.flatMap((row) => row.otherOpenSessions.map((other) => other.openedBy ?? "")),
      ]);
      const flowsBySession = await ctx.sumSessionFlows(
        actor.tenantId,
        rows.flatMap((row) => (row.openSessionId === null ? [] : [row.openSessionId])),
      );
      return rows.map((row) => ({
        yardId: row.yardId,
        yardName: row.yardName,
        accountName: row.accountName,
        problem:
          row.yardActive === false
            ? "yard_disabled" // DISABLED_YARD_REAL_REASON
            : row.accountName === null
              ? "yard_account_missing"
              : row.accountIsActive === false
                ? "yard_account_inactive"
                : null,
        current:
          row.openSessionId === null
            ? null
            : {
                id: row.openSessionId,
                openedAt: row.openSessionOpenedAt?.toISOString() ?? null,
                openedBy:
                  (row.openSessionOpenedBy !== null ? names.get(row.openSessionOpenedBy) : undefined) ??
                  REMOVED_USER_LABEL,
                ...openTotals(row.openSessionOpeningCents ?? 0n, flowsBySession.get(row.openSessionId) ?? NO_FLOWS),
              },
        previous:
          row.previousCountedCents === null
            ? null
            : {
                counted: money(row.previousCountedCents),
                closedAt: row.previousClosedAt?.toISOString() ?? "",
                closedBy: (row.previousClosedBy !== null ? names.get(row.previousClosedBy) : undefined) ?? REMOVED_USER_LABEL,
              },
        others: row.otherOpenSessions.map((other) => ({
          id: other.id,
          openedAt: other.openedAt.toISOString(),
          openedBy: (other.openedBy !== null ? names.get(other.openedBy) : undefined) ?? REMOVED_USER_LABEL,
          accountName: other.accountName,
        })),
      }));
    });
  }

  /** B-PAGINA-DO-CAIXA F1 — movimento do dia do caixa nos pátios que o ator alcança. */
  async movements(actor: FinancialCashSessionActor, rawQuery: unknown): Promise<YardCashMovementsResponse> {
    const query = parseMovementsQuery(rawQuery);
    return this.uow.run(actor.tenantId, async (ctx) => {
      const scope = await ctx.resolveScopeYards(actor.tenantId, actor.userId);
      const day = await mountMovements(ctx, actor, scope, query);
      return { ...day, ...(await mountMyCashOuts(ctx, actor, scope, query)) };
    });
  }

  /** B-PAGINA-DO-CAIXA F1 — caixas fechados (histórico) nos pátios que o ator alcança. */
  async history(actor: FinancialCashSessionActor, rawQuery: unknown): Promise<YardCashHistoryResponse> {
    const query = parseHistoryQuery(rawQuery);
    return this.uow.run(actor.tenantId, async (ctx) => {
      await assertCashAccess(ctx, actor, false);
      const scope = await ctx.resolveScopeYards(actor.tenantId, actor.userId);
      return mountHistory(ctx, actor, scope, query);
    });
  }

  async review(actor: FinancialCashSessionActor, rawId: string, body: unknown) {
    const { note } = parseCashReview(body);
    const id = uuid(rawId, "cash_session_id");
    const { tenantId, userId } = actor;
    return this.uow.run(tenantId, async (ctx) => {
      const locked = await ctx.findForReview(tenantId, id);
      if (!locked) throw counterCashNotFound();
      const { session } = locked;
      if (!(await ctx.canAccessYard(tenantId, userId, session.yardId))) throw counterCashNotFound();
      await assertCashAccess(ctx, actor, true);
      if (session.status !== "closed") {
        throw counterError(409, "cash_session_open", "Feche o caixa antes de conferir a diferença.");
      }
      if (!session.differenceAmountCents) {
        throw counterError(409, "cash_session_without_difference", "Este caixa fechou sem diferença.");
      }
      if (locked.reviewedAt !== null) throw alreadyReviewedError();
      if (session.closedBy === actor.userId) throw reviewOwnCloseError(); // NOT_YOUR_OWN_CLOSE

      const at = await ctx.saveReview(tenantId, id, session.yardId, userId, note);
      if (!at) throw alreadyReviewedError();
      const names = await ctx.findUserNames(tenantId, [userId]);
      return reviewDto({ by: userId, at, note }, names);
    });
  }

  /** Guarda de escopo do detalhe/fechamento: sessão existe e o pátio é acessível. O recorte é o pátio, não a conta (CA-04). */
  private async guardSession(
    ctx: CashSessionTransaction,
    actor: FinancialCashSessionActor,
    cashSessionId: string,
  ): Promise<FinancialCashSession> {
    const found = await ctx.findSessionWithYard(actor.tenantId, cashSessionId);
    if (found === undefined) throw counterCashNotFound();
    const session = found.session;
    if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, session.yardId))) throw counterCashNotFound(); // YARD_SCOPE
    return session;
  }
}

/** DTO de sessão devolvido pelo abrir/fechar (mesma forma do B-J4, dinheiro em texto 2 casas). */
export function sessionDto(item: FinancialCashSession) {
  return {
    id: item.id,
    yardId: item.yardId,
    accountId: item.accountId,
    status: item.status,
    openingAmount: money(item.openingAmountCents),
    expectedAmount: item.expectedAmountCents === undefined ? null : money(item.expectedAmountCents),
    countedAmount: item.countedAmountCents === undefined ? null : money(item.countedAmountCents),
    differenceAmount: item.differenceAmountCents === undefined ? null : money(item.differenceAmountCents),
    differenceJustification: item.differenceJustification ?? null,
    openedAt: item.openedAt.toISOString(),
    closedAt: item.closedAt?.toISOString() ?? null,
  };
}

const NO_FLOWS: CashSessionFlows = {
  inflowCents: 0n,
  outflowCents: 0n,
  otherInflowCents: 0n,
  otherOutflowCents: 0n,
  receiptTotal: 0,
};

// Sai do esperado, e não de uma soma à parte: as parcelas da tela sempre fecham, também no caixa já congelado.
function receivedCents(openingCents: bigint, expectedCents: bigint, flows: CashSessionFlows): bigint {
  return expectedCents - openingCents - flows.otherInflowCents + flows.otherOutflowCents;
}

function openTotals(openingCents: bigint, flows: CashSessionFlows): { readonly received: string; readonly expected: string } {
  // B-PAGINA-DO-CAIXA f2 — fonte única da regra da gaveta: o cartão do quadro e o total consolidado
  // (`totals.drawer`) somam o MESMO `openDrawerCents` (yard-cash-movements.ts).
  const expectedCents = openDrawerCents(openingCents, flows);
  return { received: money(receivedCents(openingCents, expectedCents, flows)), expected: money(expectedCents) };
}

function money(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  return `${negative ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

function uuid(value: string, field: string): string {
  const candidate = value.trim().toLowerCase();
  if (!UUID_PATTERN.test(candidate)) throw counterError(400, `invalid_${field}`, `Campo inválido: ${field}.`);
  return candidate;
}

function counterError(statusCode: number, reason: string, message: string): FinancialCashSessionError {
  return new FinancialCashSessionError(statusCode, reason, message);
}

async function assertCashAccess(ctx: CashSessionTransaction, actor: FinancialCashSessionActor, reviewing: boolean) {
  const permissions = await ctx.resolveCashPermissions(actor.tenantId, actor.userId);
  if (!permissions.includes("charging:settle") || !permissions.includes("screen:impound_settlement")
      || !permissions.includes("screen:patios.cash") || (reviewing && !permissions.includes("charging:reverse_settlement"))) {
    throw counterError(403, "permission_required", "Acesso ao caixa negado.");
  }
}

function alreadyReviewedError() {
  return counterError(409, "cash_session_already_reviewed", "A diferença deste caixa já foi conferida.");
}

function reviewOwnCloseError() {
  return counterError(403, "cash_session_review_own_close", "Outra pessoa deve conferir este fechamento.");
}

function counterCashNotFound(): FinancialCashSessionError {
  return counterError(404, "cash_session_not_found", "Caixa não encontrado para este pátio.");
}

function assertKnownFields(raw: Record<string, unknown>, known: ReadonlySet<string>): void {
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw counterError(400, "invalid_body_field", `Campo não reconhecido no corpo: ${key}.`);
  }
}

function readQueryValue(query: unknown, key: string): string | undefined {
  if (typeof query !== "object" || query === null) return undefined;
  const value = (query as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw counterError(400, "invalid_pagination", "Paginação inválida: use inteiros não negativos.");
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw counterError(400, "invalid_pagination", "Paginação inválida: valor fora do intervalo permitido.");
  }
  return value;
}

let defaultYardCashSessionService: Promise<YardCashSessionService> | undefined;

/** Resolução padrão: UoW Prisma do B-J4 + serviço interno do B-J4 (delegação E4). */
export async function createDefaultYardCashSessionService(): Promise<YardCashSessionService> {
  defaultYardCashSessionService ??= (async () => {
    const { createPrismaFinancialCashSessionUow } = await import("./financial-cash-session-prisma.repository.js");
    return new YardCashSessionService(
      await createPrismaFinancialCashSessionUow(),
      await createDefaultFinancialCashSessionService(),
    );
  })();
  return defaultYardCashSessionService;
}
