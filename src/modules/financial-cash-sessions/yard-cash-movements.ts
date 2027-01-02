import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { canReadCashDrawer } from "../core-saas/permissions/money-visibility.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import type { CashSessionTransaction } from "./financial-cash-session.repository.js";
import { mayReverseCashIn } from "./cash-in.service.js";
import type { CashDifferenceReview, CashInDisplay, CashInMovement, CashOutDisplay, CashOutReversalOf, CashSessionFlows, FinancialCashSessionActor, YardCashMovementKind } from "./financial-cash-session.types.js";

/**
 * B-PAGINA-DO-CAIXA F1 — leitura do pedido e montagem da resposta das duas rotas do dia (movimento e histórico).
 * Só regras puras de parse/alcance e a montagem das respostas (as âncoras de mutação M-02..M-05 vivem aqui);
 * o SQL fica no repositório Prisma e a orquestração de escopo no serviço do balcão.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Mantém a forma antiga sem reclassificar recebimentos anteriores como Pix ou cartão. */
export const MOVEMENT_METHODS = ["cash", "pix", "card", "transfer", "boleto", "counter_received"] as const;

const REMOVED_USER_LABEL = "Usuário removido";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;

const DAY_MS = 86_400_000;

export type YardScope = { readonly organizationWide: boolean; readonly yardIds: readonly string[] };

/** O pátio está no alcance do ator? (organização inteira conta para todo pátio). null/undefined = sem pátio. */
export function reaches(scope: YardScope, yardId: string | null | undefined): boolean {
  return scope.organizationWide || (yardId !== null && yardId !== undefined && scope.yardIds.includes(yardId));
}

export type MovementsQuery = {
  readonly day: string;
  readonly start: Date;
  readonly end: Date;
  readonly yardId?: string;
  readonly method?: string;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type HistoryQuery = {
  readonly from: Date;
  readonly to: Date;
  readonly yardId?: string;
  readonly personId?: string;
  readonly onlyToReview: boolean;
  readonly limit: number;
  readonly offset: number;
};

export function parseMovementsQuery(query: unknown): MovementsQuery {
  const raw = asRecord(query);
  const { day, start, end } = resolveBusinessDay(readValue(raw, "day"), true);
  const method = readValue(raw, "method");
  if (method !== undefined && !(MOVEMENT_METHODS as readonly string[]).includes(method)) {
    throw counterError(400, "invalid_method", "Forma de pagamento inválida.");
  }
  const search = readValue(raw, "search")?.trim();
  return {
    day,
    start,
    end,
    yardId: optionalUuid(readValue(raw, "yard_id"), "yard_id"),
    method,
    search: search !== undefined && search !== "" ? search.slice(0, 20) : undefined,
    limit: boundedInt(readValue(raw, "limit"), DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: boundedInt(readValue(raw, "offset"), 0, 0, MAX_OFFSET),
  };
}

export function parseHistoryQuery(query: unknown): HistoryQuery {
  const raw = asRecord(query);
  const today = deriveBusinessDate(new Date());
  const defaultFromDay = deriveBusinessDate(new Date(Date.now() - 29 * DAY_MS)); // 30 dias de início
  const fromDay = readValue(raw, "from") ?? defaultFromDay;
  const toDay = readValue(raw, "to") ?? today;
  const range = historyRange(fromDay, toDay);
  const only = readValue(raw, "only");
  if (only !== undefined && only !== "to_review") throw counterError(400, "invalid_only", "Filtro 'only' inválido.");
  return {
    from: range.from,
    to: range.to,
    yardId: optionalUuid(readValue(raw, "yard_id"), "yard_id"),
    personId: optionalUuid(readValue(raw, "person_id"), "person_id"),
    onlyToReview: only === "to_review",
    limit: boundedInt(readValue(raw, "limit"), DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: boundedInt(readValue(raw, "offset"), 0, 0, MAX_OFFSET),
  };
}

/** Dia do caixa em America/Sao_Paulo: a faixa [start, end) do dia civil de registro. Nega "hoje" quando o cliente omite. */
export function resolveBusinessDay(rawDay: string | undefined, _clockNow: boolean): { readonly day: string; readonly start: Date; readonly end: Date } {
  const day = rawDay === undefined || rawDay === "" ? deriveBusinessDate(new Date()) : rawDay;
  if (!DATE_ONLY_PATTERN.test(day)) throw counterError(400, "invalid_day", "Dia inválido: use AAAA-MM-DD.");
  const start = parseBusinessDate(day);
  if (Number.isNaN(start.getTime())) throw counterError(400, "invalid_day", "Dia inválido: use AAAA-MM-DD.");
  const end = new Date(start.getTime() + DAY_MS);
  return { day, start, end };
}

export type YardCashMovementsResponse = {
  readonly day: string;
  readonly totals: {
    readonly received: string;
    readonly byMethod: Record<string, string>;
    readonly byPerson: readonly {
      readonly userId: string;
      readonly name: string;
      readonly received: string;
      readonly byMethod: Record<string, string>;
    }[];
    /**
     * B-PAGINA-DO-CAIXA f2 (P-CAIXA-GAVETAS-TOTAL) — o total que DEVE HAVER nas gavetas do recorte do
     * ator, somado no servidor em decimal: Σ do esperado dos caixas ABERTOS (mesma regra da leitura de
     * um pátio, `openDrawerCents`). `null` = o perfil não pode ver valores (`canReadCashDrawer`, o
     * predicado único do servidor); a tela não soma dinheiro.
     */
    readonly drawer: string | null;
  };
  readonly total: number;
  readonly items: readonly YardCashMovementItem[];
  /** Pedidos de saída de quem lê que não viraram lançamento. Fora de `items`, `total` e `totals`. */
  readonly myCashOuts?: readonly MyCashOutItem[];
};

export type MyCashOutItem = {
  readonly id: string;
  readonly yardId: string;
  readonly kind: string;
  readonly amount: string;
  readonly destination: string;
  readonly description: string | null;
  readonly status: "pending" | "rejected";
  readonly requestedAt: string;
  readonly rejectReason: string | null;
};

export type YardCashMovementItem = {
  readonly id: string;
  readonly kind: YardCashMovementKind;
  readonly at: string;
  readonly yardId: string;
  readonly method: string;
  readonly amount: string;
  readonly receivedBy: string | null;
  readonly inDrawer: boolean;
  readonly paidOn: string | null;
  readonly processId: string | null;
  readonly receiptId: string | null;
  readonly vehicle: { readonly plate: string; readonly model: string | null } | null;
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

export type YardCashHistoryResponse = {
  readonly total: number;
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly toReview: { readonly count: number; readonly short: string; readonly over: string };
  readonly items: readonly YardCashHistoryItem[];
};

export function reviewDto(review: CashDifferenceReview, names: ReadonlyMap<string, string>) {
  return {
    label: "Conferida",
    by: names.get(review.by) ?? REMOVED_USER_LABEL,
    at: review.at.toISOString(),
    note: review.note,
  };
}

export type YardCashHistoryItem = {
  readonly review: ReturnType<typeof reviewDto> | null;
  readonly id: string;
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly opening: string;
  readonly expected: string | null;
  readonly counted: string | null;
  readonly difference: string | null;
  readonly differenceJustification: string | null;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly closedBy: string | null;
  readonly closedAt: string | null;
  readonly received: string;
  readonly otherInflow: string;
  readonly otherOutflow: string;
  readonly previousCounted: string | null;
};

export function displayCashIn(supply: CashInMovement, actor: FinancialCashSessionActor, registeredBy: string): CashInDisplay {
  const { id, reason, broughtBy, reversal, reversed, reconciled } = supply;
  return {
    id, reason, broughtBy, registeredBy, reversed, reversal,
    canReverse: !reversal && !reversed && supply.open && !reconciled
      && actor.permissions.includes("charging:cash_out") && !actor.deniedPermissions?.includes("charging:cash_out")
      && mayReverseCashIn(actor, supply.requestedBy),
    ...(!reversal && reconciled ? {
      reverseUnavailableReason: "Este lançamento já foi conferido com o banco. Desfaça a conciliação antes de estornar.",
    } : {}),
  };
}

/** O que a despesa ou a retirada mostra na linha e no detalhe; o estorno dela diz de qual saída é. */
export function displayCashOut(row: CashOutDisplay & { readonly createdBy: string }, nameOf: (id: string) => string) {
  if (row.cashOutRequestId === undefined) return row.cashOutReversalOf === undefined ? {} : { cashOutReversalOf: row.cashOutReversalOf };
  return {
    cashOutRequestId: row.cashOutRequestId, cashOutKind: row.cashOutKind, destination: row.destination,
    registeredBy: nameOf(row.requestedBy ?? row.createdBy),
    cashOutReceiptId: row.cashOutReceiptId, cashOutDescription: row.cashOutDescription, cashOutResponsible: row.cashOutResponsible,
    cashOutApprovedBy: row.cashOutApprovedBy === undefined ? undefined : nameOf(row.cashOutApprovedBy),
    cashOutReversed: row.cashOutReversed === true,
  };
}

/** Pessoas citadas numa linha da gaveta: quem lançou, quem pediu e quem autorizou. */
export function peopleOf(row: CashOutDisplay & { readonly createdBy: string }): string[] {
  return [row.createdBy, row.requestedBy, row.cashOutApprovedBy].filter((id): id is string => Boolean(id));
}

/** Só os pedidos da própria pessoa, nos pátios que ela alcança. Quem não movimenta saídas não tem pedidos a acompanhar. */
export async function mountMyCashOuts(
  ctx: CashSessionTransaction,
  actor: FinancialCashSessionActor,
  scope: YardScope,
  query: MovementsQuery,
): Promise<{ readonly myCashOuts?: readonly MyCashOutItem[] }> {
  if (!actor.permissions.includes("charging:cash_out") || actor.deniedPermissions?.includes("charging:cash_out")) return {};
  const yardIds = query.yardId !== undefined ? [query.yardId] : scope.organizationWide ? null : [...scope.yardIds];
  const rows = await ctx.findOwnCashOutRequests(actor.tenantId, actor.userId, yardIds, query.start, query.end);
  return {
    myCashOuts: rows.map(({ amountCents, requestedAt, ...row }) => ({ ...row, amount: money(amountCents), requestedAt: requestedAt.toISOString() })),
  };
}

export async function mountMovements(
  ctx: CashSessionTransaction,
  actor: FinancialCashSessionActor,
  scope: YardScope,
  query: MovementsQuery,
): Promise<YardCashMovementsResponse> {
  const { day, start, end, yardId, method, search, limit, offset } = query;
  if (yardId !== undefined && !reaches(scope, yardId)) throw counterCashNotFound(); // MOVEMENTS_YARD_SCOPE
  const yardIds = yardId !== undefined ? [yardId] : scope.organizationWide ? null : [...scope.yardIds];
  // Uma agregação fornece as três visões do mesmo conjunto: total, forma e pessoa.
  // Assim, um recebimento entre leituras não faz os subtotais contradizerem o total.
  const groups = await ctx.sumDayByPerson(actor.tenantId, yardIds, start, end); // WHOLE_DAY_TOTALS
  const page = await ctx.findDayRows(actor.tenantId, yardIds, start, end, { method, search }, limit, offset);
  const names = await ctx.findUserNames(actor.tenantId, [...groups.map((row) => row.userId), ...page.rows.flatMap(peopleOf)]);
  const nameOf = (id: string): string => names.get(id) ?? REMOVED_USER_LABEL;
  const totals = new Map<string, bigint>();
  const people = new Map<string, { userId: string; receivedCents: bigint; byMethod: Map<string, bigint> }>();
  for (const row of groups) {
    if (!(MOVEMENT_METHODS as readonly string[]).includes(row.method)) {
      throw counterError(500, "unknown_cash_payment_method", "Não foi possível classificar a forma de pagamento.");
    }
    const person = people.get(row.userId) ?? { userId: row.userId, receivedCents: 0n, byMethod: new Map<string, bigint>() };
    person.receivedCents += row.receivedCents;
    person.byMethod.set(row.method, (person.byMethod.get(row.method) ?? 0n) + row.receivedCents);
    people.set(row.userId, person);
    totals.set(row.method, (totals.get(row.method) ?? 0n) + row.receivedCents);
  }
  const byMethod: Record<string, string> = {};
  let receivedCents = 0n;
  for (const key of MOVEMENT_METHODS) {
    const cents = totals.get(key) ?? 0n;
    byMethod[key] = money(cents);
    receivedCents += cents;
  }
  const drawer = await mountDrawerTotal(ctx, actor, yardIds);
  return {
    day,
    totals: {
      received: money(receivedCents), byMethod, drawer,
      byPerson: [...people.values()].map((person) => ({
        userId: person.userId, name: nameOf(person.userId), received: money(person.receivedCents),
        byMethod: Object.fromEntries(MOVEMENT_METHODS.map((key) => [key, money(person.byMethod.get(key) ?? 0n)])),
      })),
    },
    total: page.total,
    items: page.rows.map((row) => {
      const showVehicle = reaches(scope, row.processYardId); // VEHICLE_ONLY_IF_REACHED
      return {
        id: row.id,
        kind: row.kind,
        at: row.at.toISOString(),
        yardId: row.yardId,
        method: row.method,
        amount: money(row.amountCents),
        receivedBy: row.kind === "other_out" && row.cashOutRequestId === undefined ? null : nameOf(row.createdBy), // OUTFLOW_ANONYMOUS_UNLESS_COUNTER
        ...displayCashOut(row, nameOf),
        ...(row.cashIn === undefined ? {} : { cashIn: displayCashIn(row.cashIn, actor, nameOf(row.createdBy)) }),
        inDrawer: row.inDrawer,
        paidOn: row.paidOn?.toISOString() ?? null,
        processId: row.kind === "settlement" && showVehicle ? row.processId : null,
        receiptId: row.kind === "settlement" && showVehicle ? row.receiptId : null,
        vehicle:
          row.kind === "settlement" && showVehicle && row.plate !== null
            ? { plate: row.plate, model: row.model }
            : null,
      };
    }),
  };
}

export async function mountHistory(
  ctx: CashSessionTransaction,
  actor: FinancialCashSessionActor,
  scope: YardScope,
  query: HistoryQuery,
): Promise<YardCashHistoryResponse> {
  const { from, to, yardId, personId, onlyToReview, limit, offset } = query;
  if (yardId !== undefined && !reaches(scope, yardId)) throw counterCashNotFound(); // HISTORY_YARD_SCOPE
  const yardIds = yardId !== undefined ? [yardId] : scope.organizationWide ? null : [...scope.yardIds]; // HISTORY_YARD_TOTALS
  const page = await ctx.findClosedSessions(
    actor.tenantId,
    yardIds,
    { from, to, yardId, personId, onlyToReview },
    limit,
    offset,
  );
  const [flowsBySession, people, toReview] = await Promise.all([
    ctx.sumSessionFlows(actor.tenantId, page.rows.map((row) => row.id)),
    ctx.findHistoryPeople(actor.tenantId, yardIds, from, to),
    ctx.sumToReview(actor.tenantId, yardIds, startOfDayDaysAgo(29)),
  ]);
  const names = await ctx.findUserNames(
    actor.tenantId,
    page.rows.flatMap((row) => [row.openedBy, row.closedBy ?? "", row.review?.by ?? ""]),
  );
  return {
    total: page.total,
    people,
    toReview: { count: toReview.count, short: money(toReview.shortCents), over: money(toReview.overCents) },
    items: page.rows.map((row) => {
      const flows = flowsBySession.get(row.id);
      const otherInflow = flows?.otherInflowCents ?? 0n;
      const otherOutflow = flows?.otherOutflowCents ?? 0n;
      const expectedCents = row.expectedCents ?? row.openingCents;
      return {
        id: row.id,
        yardId: row.yardId,
        yardName: row.yardName,
        accountName: row.accountName,
        opening: money(row.openingCents),
        expected: row.expectedCents === null ? null : money(row.expectedCents),
        counted: row.countedCents === null ? null : money(row.countedCents),
        difference: row.differenceCents === null ? null : money(row.differenceCents),
        differenceJustification: row.differenceJustification,
        review: row.review ? reviewDto(row.review, names) : null,
        openedBy: names.get(row.openedBy) ?? REMOVED_USER_LABEL,
        openedAt: row.openedAt.toISOString(),
        closedBy: row.closedBy === null ? null : (names.get(row.closedBy) ?? REMOVED_USER_LABEL),
        closedAt: row.closedAt?.toISOString() ?? null,
        received: money(expectedCents - row.openingCents - otherInflow + otherOutflow),
        otherInflow: money(otherInflow),
        otherOutflow: money(otherOutflow),
        previousCounted: row.previousCountedCents === null ? null : money(row.previousCountedCents),
      };
    }),
  };
}

/** Período do histórico: `to` é inclusivo e vira o início do dia seguinte; teto de 366 dias. */
function historyRange(fromDay: string, toDay: string): { readonly from: Date; readonly to: Date } {
  const from = parseBusinessDate(fromDay);
  const toStart = parseBusinessDate(toDay);
  if (Number.isNaN(from.getTime()) || Number.isNaN(toStart.getTime())) {
    throw counterError(400, "invalid_period", "Período inválido: use AAAA-MM-DD.");
  }
  const to = new Date(toStart.getTime() + DAY_MS);
  if (to.getTime() - from.getTime() > 366 * DAY_MS) throw counterError(400, "invalid_period", "Período maior que 366 dias.");
  if (to.getTime() <= from.getTime()) throw counterError(400, "invalid_period", "Período vazio.");
  return { from, to };
}

/** Início do dia civil de negócio `days` dias atrás (30 dias = 29 de volta até hoje). */
function startOfDayDaysAgo(days: number): Date {
  return parseBusinessDate(deriveBusinessDate(new Date(Date.now() - days * DAY_MS)));
}

/**
 * O que DEVE HAVER na gaveta de um caixa aberto: troco inicial + entradas − saídas em dinheiro. É a
 * MESMA regra da leitura de um pátio (o `expected` do detalhe e do cartão do quadro) — fonte única da
 * fórmula, usada também pelo `openTotals` do board (yard-cash-session.service.ts).
 */
export function openDrawerCents(openingCents: bigint, flows: CashSessionFlows): bigint {
  // DRAWER_RULE
  return openingCents + flows.inflowCents - flows.outflowCents;
}

const DRAWER_NO_FLOWS: CashSessionFlows = {
  inflowCents: 0n,
  outflowCents: 0n,
  otherInflowCents: 0n,
  otherOutflowCents: 0n,
  receiptTotal: 0,
};

/**
 * B-PAGINA-DO-CAIXA f2 — `totals.drawer` da leitura consolidada: a soma no servidor (centavos bigint →
 * decimal em texto) do esperado dos caixas ABERTOS no recorte (`yardIds` = o mesmo filtro do movimento;
 * `null` = organização inteira). Reaproveita o quadro do balcão (`findBoardRows` + `sumSessionFlows`):
 * nenhum acesso novo ao banco, e o valor bate ao centavo com o cartão "Na gaveta" de cada pátio —
 * caixas abertos em conta que não é a do pátio (`otherOpenSessions`) ficam FORA, como no cartão.
 * Quem não pode ver valores (`canReadCashDrawer`) recebe `null` e a consulta nem roda.
 */
async function mountDrawerTotal(
  ctx: CashSessionTransaction,
  actor: FinancialCashSessionActor,
  yardIds: readonly string[] | null,
): Promise<string | null> {
  if (!canReadCashDrawer(actor.permissions)) return null; // DRAWER_MONEY_VISIBILITY
  const rows = await ctx.findBoardRows(actor.tenantId, yardIds);
  const openSessionIds = rows.flatMap((row) => (row.openSessionId === null ? [] : [row.openSessionId]));
  if (openSessionIds.length === 0) return money(0n);
  const flowsBySession = await ctx.sumSessionFlows(actor.tenantId, openSessionIds);
  let drawerCents = 0n;
  for (const row of rows) {
    if (row.openSessionId === null) continue; // DRAWER_ONLY_OPEN
    drawerCents += openDrawerCents(
      row.openSessionOpeningCents ?? 0n,
      flowsBySession.get(row.openSessionId) ?? DRAWER_NO_FLOWS,
    );
  }
  return money(drawerCents);
}

function money(cents: bigint): string {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  return `${negative ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readValue(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optionalUuid(raw: string | undefined, field: string): string | undefined {
  if (raw === undefined) return undefined;
  const candidate = raw.trim().toLowerCase();
  if (!UUID_PATTERN.test(candidate)) throw counterError(400, `invalid_${field}`, `Campo inválido: ${field}.`);
  return candidate;
}

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw counterError(400, "invalid_pagination", "Paginação inválida: use inteiros não negativos.");
  const value = Number(raw);
  if (value < min || value > max) throw counterError(400, "invalid_pagination", "Paginação inválida: valor fora do intervalo permitido.");
  return value;
}

function counterError(statusCode: number, reason: string, message: string): FinancialCashSessionError {
  return new FinancialCashSessionError(statusCode, reason, message);
}

function counterCashNotFound(): FinancialCashSessionError {
  return counterError(404, "cash_session_not_found", "Caixa não encontrado para este pátio.");
}