import type {
  CashSessionFlows,
  CashHistoryPerson,
  CashToReviewTotals,
  ClosedCashSessionPage,
  CounterBoardRow,
  CounterReceiptRow,
  FinancialCashSession,
  FinancialCashSessionActor,
  OwnCashOutRequest,
  YardCashMovementPage,
} from "./financial-cash-session.types.js";

export interface CashSessionTransaction {
  resolveCashPermissions(tenantId: string, userId: string): Promise<FinancialCashSessionActor["permissions"]>;
  findForReview(tenantId: string, cashSessionId: string): Promise<{
    readonly session: Pick<FinancialCashSession, "yardId" | "status" | "differenceAmountCents" | "closedBy">;
    readonly reviewedAt: Date | null;
  } | undefined>;
  saveReview(tenantId: string, cashSessionId: string, yardId: string, userId: string, note: string): Promise<Date | undefined>;
  canAccessYard(tenantId: string, userId: string, yardId: string): Promise<boolean>;
  /** A conta, se ela serve a este pátio; undefined = não vinculada ou inexistente. */
  findLinkedAccount(tenantId: string, accountId: string, yardId: string): Promise<{ readonly isActive: boolean } | undefined>;
  findCurrent(tenantId: string, yardId: string, accountId: string): Promise<FinancialCashSession | undefined>;
  findOpenForUpdate(tenantId: string, cashSessionId: string): Promise<FinancialCashSession | undefined>;
  /** undefined = já existe um aberto neste pátio e conta, inclusive aberto na corrida. */
  create(input: {
    readonly tenantId: string;
    readonly yardId: string;
    readonly accountId: string;
    readonly openingAmountCents: bigint;
    readonly openedBy: string;
  }): Promise<FinancialCashSession | undefined>;
  sumCashMovements(tenantId: string, cashSessionId: string): Promise<{ readonly inflowCents: bigint; readonly outflowCents: bigint }>;
  close(
    tenantId: string,
    input: {
      readonly cashSessionId: string;
      readonly expectedAmountCents: bigint;
      readonly countedAmountCents: bigint;
      readonly differenceAmountCents: bigint;
      readonly differenceJustification?: string;
      readonly closedBy: string;
      readonly closedAt: Date;
    },
  ): Promise<FinancialCashSession>;
  /** B-FECHA-BALCAO-CAIXA C1a — escopo de acesso do ator (pátios liberados + se vale para a organização toda). */
  resolveScopeYards(tenantId: string, userId: string): Promise<{ readonly organizationWide: boolean; readonly yardIds: readonly string[] }>;
  /** Balcão: o pátio e a conta vinculada a ele; undefined = pátio inexistente nesta organização ou desativado. */
  findYardForCounter(tenantId: string, yardId: string): Promise<{ readonly name: string; readonly financialAccountId: string | null } | undefined>;
  /** Balcão: a conta financeira pelo id; undefined = inexistente nesta organização. */
  findAccountForCounter(tenantId: string, accountId: string): Promise<{ readonly name: string; readonly isActive: boolean } | undefined>;
  /** Balcão: o caixa com o financial_account_id ATUAL do pátio dele; undefined = caixa inexistente nesta organização. */
  findSessionWithYard(tenantId: string, cashSessionId: string): Promise<{ readonly session: FinancialCashSession; readonly yardFinancialAccountId: string | null } | undefined>;
  /** Balcão: nomes de usuários pelos ids (nomes apenas — sem código, e-mail ou documento). */
  findUserNames(tenantId: string, userIds: readonly string[]): Promise<Map<string, string>>;
  /** Balcão: uma linha por pátio; yardFilter null = todos os pátios da organização (escopo organization-wide). */
  findBoardRows(tenantId: string, yardFilter: readonly string[] | null): Promise<CounterBoardRow[]>;
  /** Balcão: recibos do caixa (entradas + estornos), paginados; somas do detalhe cobrem o conjunto inteiro. */
  findReceiptRows(tenantId: string, cashSessionId: string, limit: number, offset: number): Promise<CounterReceiptRow[]>;
  /** Balcão: as somas de cada caixa, numa leitura só. Caixa sem movimento não volta no mapa. */
  sumSessionFlows(tenantId: string, cashSessionIds: readonly string[]): Promise<ReadonlyMap<string, CashSessionFlows>>;
  /** B-PAGINA-DO-CAIXA F1 — quitação de balcão menos estorno, por forma de pagamento, do dia inteiro dos pátios vistos. */
  sumDayByMethod(
    tenantId: string,
    yardIds: readonly string[] | null,
    start: Date,
    end: Date,
  ): Promise<ReadonlyMap<string, bigint>>;
  /** Quitações menos estornos do dia, por pessoa e forma, sem paginação; mesmo recorte do movimento. */
  sumDayByPerson(
    tenantId: string,
    yardIds: readonly string[] | null,
    start: Date,
    end: Date,
  ): Promise<readonly { readonly userId: string; readonly method: string; readonly receivedCents: bigint }[]>;
  /** B-PAGINA-DO-CAIXA F1 — as linhas do movimento do dia, paginadas; `total` conta o filtro. `yardIds: null` = organização inteira. */
  findDayRows(
    tenantId: string,
    yardIds: readonly string[] | null,
    start: Date,
    end: Date,
    filter: { readonly method?: string; readonly search?: string },
    limit: number,
    offset: number,
  ): Promise<YardCashMovementPage>;
  /** Pedidos de saída de quem lê: os que esperam o gestor e os recusados no período. Fora das linhas e das somas do dia. */
  findOwnCashOutRequests(
    tenantId: string,
    requestedBy: string,
    yardIds: readonly string[] | null,
    start: Date,
    end: Date,
  ): Promise<readonly OwnCashOutRequest[]>;
  /** B-PAGINA-DO-CAIXA F1 — caixas fechados do pátio (histórico), paginados. `yardIds: null` = organização inteira. */
  findClosedSessions(
    tenantId: string,
    yardIds: readonly string[] | null,
    filter: { readonly from?: Date; readonly to?: Date; readonly yardId?: string; readonly personId?: string; readonly onlyToReview?: boolean },
    limit: number,
    offset: number,
  ): Promise<ClosedCashSessionPage>;
  /** B-PAGINA-DO-CAIXA F1 — nomes de quem abriu ou fechou no período dos pátios vistos. `yardIds: null` = organização inteira. */
  findHistoryPeople(
    tenantId: string,
    yardIds: readonly string[] | null,
    from: Date,
    to: Date,
  ): Promise<readonly CashHistoryPerson[]>;
  /** B-PAGINA-DO-CAIXA F1 — diferenças a conferir dos últimos 30 dias (contagem, faltou, sobrou). `yardIds: null` = organização inteira. */
  sumToReview(tenantId: string, yardIds: readonly string[] | null, since: Date): Promise<CashToReviewTotals>;
}

export interface FinancialCashSessionUow {
  run<T>(tenantId: string, work: (ctx: CashSessionTransaction) => Promise<T>): Promise<T>;
}

