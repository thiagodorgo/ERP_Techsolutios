import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { assertPeriodOpenSharedInTx } from "../financial-titles/financial-title-prisma.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { accountReachFromYards, NO_FINANCIAL_REACH, UUID_RE } from "./financial-yard-scope.js";
import { FINANCIAL_ENTRY_PAYMENT_METHODS } from "./financial-entry.types.js";
import type {
  AggregateFinancialEntryInput,
  CreateFinancialEntryInput,
  FinancialEntry,
  FinancialStatementInput,
  FinancialStatementPage,
  ListFinancialEntryInput,
  ListFinancialEntryResult,
  ReconcileFinancialEntryInput,
  UpdateFinancialEntryInput,
} from "./financial-entry.types.js";
import {
  LEGACY_WITHOUT_YARD,
  cashSessionRequiredError,
  duplicatePaymentError,
  requiresOpenCashSession,
  accountInactiveError,
  assertEntryYardLinked,
  cashDrawerInsufficientError,
  currencyMismatchError,
  invalidAccountReferenceError,
  periodClosedError,
  toAggregateItem,
  undoReasonRequiredError,
  accountNotFoundError,
  type AccountReader,
  type FinancialAccountReadSnapshot,
  type FinancialPostingYard,
  type FinancialAccountRef,
  type FinancialEntryAggregateReader,
  type FinancialEntryReplayReader,
  type FinancialEntryRepository,
  type FinancialStatementReader,
  yardNotFoundError,
  type FinancialYardAccess,
  type AccountReach,
} from "./financial-entry.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

/**
 * B-J4 (ET-3 a) — trava, por id, os caixas abertos do pátio para estas contas. Ordem global: depois de títulos,
 * cheque e lançamento, antes da conta. Caixa que fechou durante a espera não volta na lista, e a escrita é recusada
 * quando o caixa é obrigatório (`required`); quando não é, a conta sem caixa aberto só fica fora do mapa.
 */
export async function lockOpenCashSessionsTx(
  client: PrismaExecutor,
  tenantId: string,
  yardId: string,
  accountIds: readonly string[],
  required: boolean,
): Promise<ReadonlyMap<string, string>> {
  if (accountIds.length === 0) return new Map();
  const rows = await client.$queryRaw<Array<{ id: string; account_id: string }>>(Prisma.sql`
    SELECT id, account_id FROM financial_cash_sessions
     WHERE tenant_id = ${tenantId}::uuid AND yard_id = ${yardId}::uuid AND status = 'open'
       AND account_id IN (${Prisma.join([...new Set(accountIds)].map((id) => Prisma.sql`${id}::uuid`))})
     ORDER BY id FOR UPDATE
  `);
  const byAccount = new Map(rows.map((row) => [row.account_id, row.id]));
  if (required && accountIds.some((accountId) => !byAccount.has(accountId))) throw cashSessionRequiredError();
  return byAccount;
}

/** A sessão deve estar travada pela transação antes desta leitura. */
export async function assertCashDrawerBalanceTx(client: PrismaExecutor, tenantId: string, sessionId: string, amount: number): Promise<void> {
  const rows = await client.$queryRaw<Array<{ insufficient: boolean }>>`
    SELECT s.opening_amount + COALESCE(SUM(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END), 0) < ${amount}::numeric AS insufficient
      FROM financial_cash_sessions s
      LEFT JOIN financial_entries e ON e.tenant_id = s.tenant_id AND e.cash_session_id = s.id
        AND e.payment_method = 'cash' AND e.deleted_at IS NULL
     WHERE s.tenant_id = ${tenantId}::uuid AND s.id = ${sessionId}::uuid
     GROUP BY s.id, s.opening_amount
  `;
  if (rows.length !== 1 || rows[0]!.insufficient) throw cashDrawerInsufficientError();
}

/** A conta como a reserva a leu, já travada. */
export type LedgerAccountRow = { readonly id: string; readonly is_active: boolean; readonly currency: string };

/** B-J4 (EC-4) — trava o caixa do lançamento; false = já fechado. O fechamento trava a mesma linha antes de somar. */
export async function lockCashSessionIfOpenTx(client: PrismaExecutor, tenantId: string, cashSessionId: string): Promise<boolean> {
  const rows = await client.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM financial_cash_sessions
     WHERE tenant_id = ${tenantId}::uuid AND id = ${cashSessionId}::uuid AND status = 'open'
     FOR UPDATE
  `;
  return rows.length === 1;
}

/**
 * B-J4 (EJ-1) — os pátios de uma conta: o vínculo N:N ou a conta de recebimento cadastrada no pátio (que pode ter sido
 * trocada depois da carga da migração e já é a conta que a quitação do balcão usa).
 */
export async function linkedYardIdsTx(client: PrismaExecutor, tenantId: string, accountId: string): Promise<readonly string[]> {
  const rows = await client.$queryRaw<Array<{ yard_id: string }>>`
    SELECT yard_id FROM financial_account_yards WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid
    UNION
    SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND financial_account_id = ${accountId}::uuid
    ORDER BY 1
  `;
  return rows.map((row) => row.yard_id);
}

export class PrismaFinancialEntryRepository implements FinancialEntryRepository, FinancialEntryAggregateReader, FinancialEntryReplayReader {
  constructor(private readonly client: PrismaExecutor) {}

  /**
   * A reserva da conta, escrita uma vez só (B-J4, ET-3 b): o lançamento reserva a dele, o lote reserva todas de uma vez.
   * FOR SHARE: quem lança só precisa que a conta NÃO MUDE até o commit, e dois lançamentos não esperam um pelo outro.
   * Quem edita ou inativa a conta segue com FOR UPDATE e espera todos. É a última trava antes do INSERT. Mora no
   * repositório, e não numa função solta, porque ele só nasce ligado à transação que já fixou a organização.
   */
  async reserveLedgerAccounts(tenantId: string, accountIds: readonly string[]): Promise<readonly [LedgerAccountRow, ...LedgerAccountRow[]]> {
    const ids = [...new Set(accountIds.map((id) => id.toLowerCase()))];
    const [first, ...others] = await this.client.$queryRaw<LedgerAccountRow[]>(Prisma.sql`
      SELECT id, is_active, currency FROM financial_accounts
      WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY id
      FOR SHARE
    `);
    if (first === undefined || others.length + 1 !== ids.length) throw invalidAccountReferenceError();
    return [first, ...others];
  }

  /**
   * B-SEG-FINANCEIRO-PATIO (§4.1) — prende a linha da pessoa até o fim da transação. Quem troca concessão trava a mesma
   * linha: ou já confirmou, e a releitura do alcance a vê, ou espera esta escrita. É sempre a PRIMEIRA trava da fila
   * (usuário → período → título → cheque → conta → lançamento) e mora aqui pelo mesmo motivo da reserva de contas.
   */
  async lockActorForScope(tenantId: string, userId: string): Promise<void> {
    await this.client.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR SHARE /* fin-patio scope-lock */`;
  }

  async create(input: CreateFinancialEntryInput): Promise<FinancialEntry> {
    // B-J4 (ET-3 a) — o único INSERT de lançamento: dinheiro físico com pátio entra no caixa aberto, e receber o exige.
    // Quem já reservou (o lote) não trava de novo aqui, nem sem caixa: seria depois da conta, fora da ordem de travas.
    const required = requiresOpenCashSession(input.direction, input.reversalOf);
    const cashSessionId =
      input.reserved !== undefined
        ? input.reserved.cashSessionId
        : input.paymentMethod === "cash" && input.yardId !== undefined
          ? (await lockOpenCashSessionsTx(this.client, input.tenantId, input.yardId, [input.accountId], required)).get(input.accountId)
          : undefined;
    if (cashSessionId !== undefined && input.direction === "out" && input.paymentMethod === "cash") {
      await assertCashDrawerBalanceTx(this.client, input.tenantId, cashSessionId, input.amount);
    }
    try {
      if (input.reserveAccount || input.undo) {
        const [account] = await this.reserveLedgerAccounts(input.tenantId, [input.accountId]);
        // F2 — a conta desativada só aceita DESFAZER, e com o motivo escrito; dinheiro novo segue recusado.
        if (!account.is_active && !input.undo) throw accountInactiveError();
        if (!account.is_active && !input.undo?.reason) throw undoReasonRequiredError();
        if (input.reserveAccount && account.currency !== input.currency) throw currencyMismatchError();
      }
      // O PUT pode ter confirmado a retirada enquanto a reserva esperava. Releia na mesma transação,
      // inclusive para as portas que já reservaram a conta antes de chamar create.
      // G-03 (D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA): a CORREÇÃO de lançamento existente (undo —
      // contrapartida de estorno, devolução de cheque e correção de gaveta fechada) usa a conta e o
      // pátio do ORIGINAL e não exige vínculo atual; sem isso, conta desvinculada depois do
      // fechamento deixaria o Financeiro sem correção. Dinheiro novo (sem undo) segue exigindo.
      if (input.yardId !== undefined && !input.undo) {
        const linked = await linkedYardIdsTx(this.client, input.tenantId, input.accountId);
        assertEntryYardLinked(linked.includes(input.yardId.toLowerCase()));
      }
      const record = await this.client.financialEntry.create({
        data: {
          tenant_id: input.tenantId,
          account_id: input.accountId,
          title_id: input.titleId ?? null,
          yard_id: input.yardId ?? null,
          settlement_batch_id: input.settlementBatchId ?? null,
          cash_session_id: cashSessionId ?? null,
          cash_out_request_id: input.cashOutRequestId ?? null,
          direction: input.direction,
          amount: input.amount,
          currency: input.currency,
          payment_method: input.paymentMethod,
          category: input.category ?? null,
          financial_category_id: input.financialCategoryId ?? null,
          occurred_at: input.occurredAt,
          competencia: input.competencia,
          description: input.description ?? null,
          reversal_of: input.reversalOf ?? null,
          // reconciled nasce false (conciliação é Ω4-5).
          reconciled: false,
          client_action_id: input.clientActionId ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapRecord(record);
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async list(input: ListFinancialEntryInput): Promise<ListFinancialEntryResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialEntry.findMany({ where, orderBy: [{ occurred_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.financialEntry.count({ where }),
    ]);
    const reversals = items.length === 0 ? [] : await this.client.financialEntry.findMany({
      where: { tenant_id: input.tenantId, reversal_of: { in: items.map((item) => item.id) }, deleted_at: null },
      select: { reversal_of: true },
    });
    const reversed = new Set(reversals.map((row) => row.reversal_of));
    return {
      items: items.map((item) => ({ ...mapRecord(item), reversed: reversed.has(item.id) })),
      total, limit: input.limit, offset: input.offset,
    };
  }

  async findById(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    // Retorna mesmo deletado (GET e o pré-check das mutações decidem 404 no serviço).
    const record = await this.client.financialEntry.findFirst({ where: { tenant_id: tenantId, id: financialEntryId } });
    return record ? mapRecord(record) : undefined;
  }

  // B-LEG-M04-03c (R6.2) — detentor ATIVO da chave de idempotência, por organização + título + chave.
  // `deleted_at IS NULL` espelha o predicado do índice parcial; nunca atravessa organização.
  async findActiveEntryByTitleAndClientActionId(
    tenantId: string,
    titleId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    const record = await this.client.financialEntry.findFirst({
      where: { tenant_id: tenantId, title_id: titleId, client_action_id: clientActionId, deleted_at: null },
    });
    return record ? mapRecord(record) : undefined;
  }

  // B-GRV-AVULSO-REENVIO — detentor ATIVO do avulso (title_id NULL) pela chave, por organização.
  // Espelha o índice parcial unique (tenant_id, client_action_id) WHERE title_id IS NULL AND
  // client_action_id IS NOT NULL AND deleted_at IS NULL; nunca atravessa organização.
  async findActiveLooseEntryByClientActionId(
    tenantId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    const record = await this.client.financialEntry.findFirst({
      where: { tenant_id: tenantId, title_id: null, client_action_id: clientActionId, deleted_at: null },
    });
    return record ? mapRecord(record) : undefined;
  }

  async update(input: UpdateFinancialEntryInput): Promise<FinancialEntry | undefined> {
    const updated = await this.client.financialEntry.updateManyAndReturn({
      // deleted_at:null → PATCH em lançamento deletado casa 0 linhas → 404 (simétrico ao softDelete).
      where: { tenant_id: input.tenantId, id: input.financialEntryId, deleted_at: null },
      data: compactRecord({ category: nullable(input.category), description: nullable(input.description), updated_by: nullable(input.updatedBy) }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  async softDelete(tenantId: string, financialEntryId: string, deletedBy?: string): Promise<FinancialEntry | undefined> {
    const updated = await this.client.financialEntry.updateManyAndReturn({
      where: { tenant_id: tenantId, id: financialEntryId, deleted_at: null },
      data: compactRecord({ deleted_at: new Date(), updated_by: deletedBy }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  async reconcile(input: ReconcileFinancialEntryInput): Promise<FinancialEntry | undefined> {
    // Objeto DIRETO (não compactRecord) para os nulos irem AO BANCO (desconciliar limpa divergence/ref/at/by).
    // B-SAN3-12a (§4.6, R2-05) — CAS por ESTADO LÓGICO no banco: o par (reconciled, reconciled_at) tem de ser o que o
    // cliente leu (`reconciled_at: null` vira `IS NULL`; um instante vira igualdade exata). 0 linhas → undefined.
    const updated = await this.client.financialEntry.updateManyAndReturn({
      where: {
        tenant_id: input.tenantId,
        id: input.financialEntryId,
        deleted_at: null,
        reconciled: input.expectedReconciled,
        reconciled_at: input.expectedReconciledAt,
      },
      data: {
        reconciled: input.reconciled,
        divergence_type: input.divergenceType,
        reconciliation_ref: input.reconciliationRef,
        reconciled_at: input.reconciledAt,
        reconciled_by: input.reconciledBy,
        ...(input.updatedBy !== undefined ? { updated_by: input.updatedBy } : {}),
      },
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }

  async findActiveReversalOf(tenantId: string, originalEntryId: string): Promise<FinancialEntry | undefined> {
    const record = await this.client.financialEntry.findFirst({
      where: { tenant_id: tenantId, reversal_of: originalEntryId, deleted_at: null },
    });
    return record ? mapRecord(record) : undefined;
  }

  // B-GRV-ESTORNO-QUITACAO — o vínculo mora no recibo da quitação do pátio, único por lançamento.
  async hasYardSettlement(tenantId: string, entryId: string): Promise<boolean> {
    const settlement = await this.client.impoundManualSettlement.findFirst({
      where: { tenant_id: tenantId, entry_id: entryId },
      select: { id: true },
    });
    if (settlement !== null) return true;
    const onlineEvent = await this.client.impoundPaymentMoneyEvent.findFirst({
      where: { tenant_id: tenantId, entry_id: entryId },
      select: { id: true },
    });
    if (onlineEvent !== null) return true;
    const accounting = await this.client.$queryRaw<Array<{ id: string }>>`SELECT id FROM auction_accounting_receipts WHERE tenant_id=${tenantId}::uuid AND entry_id=${entryId}::uuid LIMIT 1`;
    return accounting.length > 0;
  }

  // B-O6R-02 F4 — SELECT ... FOR UPDATE do lançamento (na transação corrente): o 2º estorno do mesmo
  // original bloqueia AQUI, e o re-check de reversão ativa dentro da tx decide 409 sobre estado
  // commitado estável. Retorna mesmo deletado (o chamador decide 404), simétrico ao findById.
  async findByIdForUpdate(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM financial_entries
      WHERE tenant_id = ${tenantId}::uuid AND id = ${financialEntryId}::uuid
      FOR UPDATE
    `;
    if (rows.length === 0) return undefined;
    return this.findById(tenantId, financialEntryId);
  }

  // B-SAN3-12a (§4.5, R2-06) — agregado do extrato somado em SQL sobre Decimal(12,2). Buckets no FUSO DO NEGÓCIO:
  // mês = a coluna `competencia` (derivada no fuso ao gravar — idêntica ao `cashFlow` do resumo por construção); dia =
  // `(occurred_at AT TIME ZONE BUSINESS_TIMEZONE)::date`. O nome do fuso vem de BUSINESS_TIMEZONE (nunca literal).
  // Roda na transação recebida (o Rls abaixo abre `withTenantRls`): fora dela a RLS não filtraria (R-res-5).
  async aggregate(input: AggregateFinancialEntryInput) {
    const businessDay = Prisma.sql`((occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date)`;
    const bucket =
      input.groupBy === "none"
        ? Prisma.sql`NULL::text`
        : input.groupBy === "month"
          ? Prisma.sql`competencia`
          : Prisma.sql`to_char(${businessDay}, 'YYYY-MM-DD')`;
    const filters: Prisma.Sql[] = [Prisma.sql`tenant_id = ${input.tenantId}::uuid`, Prisma.sql`deleted_at IS NULL`];
    if (input.accountId !== undefined) filters.push(Prisma.sql`account_id = ${input.accountId}::uuid`);
    if (input.direction !== undefined) filters.push(Prisma.sql`direction = ${input.direction}`);
    if (input.reconciled !== undefined) filters.push(Prisma.sql`reconciled = ${input.reconciled}`);
    if (input.divergenceType !== undefined) filters.push(Prisma.sql`divergence_type = ${input.divergenceType}`);
    if (input.yardIds !== undefined) filters.push(yardFilter(input.yardIds));
    if (input.fromDate !== undefined) filters.push(Prisma.sql`${businessDay} >= ${input.fromDate}::date`);
    if (input.toDate !== undefined) filters.push(Prisma.sql`${businessDay} <= ${input.toDate}::date`);
    const rows = await this.client.$queryRaw<Array<{ bucket: string | null; currency: string; count: number; inflow: string; outflow: string }>>`
      SELECT ${bucket} AS bucket,
             currency,
             COUNT(*)::int AS count,
             COALESCE(SUM(amount) FILTER (WHERE direction = 'in'), 0)::text AS inflow,
             COALESCE(SUM(amount) FILTER (WHERE direction = 'out'), 0)::text AS outflow
        FROM financial_entries
       WHERE ${Prisma.join(filters, " AND ")}
       GROUP BY 1, 2
       ORDER BY 1, 2
    `;
    return rows.map((row) => ({
      ...toAggregateItem(row.bucket, row.count, Number(row.inflow), Number(row.outflow)),
      currency: row.currency,
    }));
  }

  async sumByAccount(tenantId: string, accountId: string): Promise<{ readonly inflow: number; readonly outflow: number }> {
    const grouped = await this.client.financialEntry.groupBy({
      by: ["direction"],
      where: { tenant_id: tenantId, account_id: accountId, deleted_at: null },
      _sum: { amount: true },
    });
    const sumOf = (direction: string): number => {
      const bucket = grouped.find((row) => row.direction === direction);
      return bucket?._sum.amount ? Number(bucket._sum.amount) : 0;
    };
    return { inflow: sumOf("in"), outflow: sumOf("out") };
  }
}

// AccountReader Prisma — resolve a conta (moeda/atividade/saldo de abertura) dentro da RLS.
export class PrismaAccountReader implements AccountReader {
  constructor(private readonly client: PrismaExecutor) {}

  async findAccount(tenantId: string, accountId: string): Promise<FinancialAccountRef | undefined> {
    const record = await this.client.financialAccount.findFirst({
      where: { tenant_id: tenantId, id: accountId },
      select: { id: true, name: true, currency: true, is_active: true, opening_balance: true },
    });
    if (!record) return undefined;
    return {
      id: record.id,
      name: record.name,
      currency: record.currency,
      isActive: record.is_active,
      openingBalance: Number(record.opening_balance),
    };
  }
}

// B-LEG-M04-04 F1 (A2) — extrato com saldo corrente por linha em SQL de janela sobre bigint. A janela
// acumula sobre TODOS os ativos em ordem cronológica (occurred_at ASC, id ASC) ANTES de qualquer recorte;
// os filtros decidem SÓ quais linhas voltam e os totais (precedidos de `TRUE AND …`, E-1 — recorte vazio
// continua SQL válido); limit/offset são aplicados no fim. Centavos no banco: (amount*100)::bigint — nunca
// float (R1/R2). `Number` só na borda, de string (cast ::text), sempre inteiro. Roda na transação recebida
// (o Rls abaixo abre RepeatableRead — snapshot único p/ itens+totais+saldo completo e boundary, E-4).
export class PrismaFinancialStatementReader implements FinancialStatementReader {
  constructor(private readonly client: PrismaExecutor) {}

  async listStatement(input: FinancialStatementInput, openingBalanceCents: number): Promise<FinancialStatementPage> {
    const businessDay = Prisma.sql`(occurred_at AT TIME ZONE ${BUSINESS_TIMEZONE})::date`;
    const signedCents = Prisma.sql`((amount * 100)::bigint * CASE WHEN direction = 'in' THEN 1 ELSE -1 END)`;
    // Totais por direção usam a MAGNITUDE (sempre >= 0), como o repositório em memória; o sinal fica só no saldo.
    const magnitudeCents = Prisma.sql`(amount * 100)::bigint`;

    const baseWhere = Prisma.join(
      [
        Prisma.sql`tenant_id = ${input.tenantId}::uuid`,
        Prisma.sql`account_id = ${input.accountId}::uuid`,
        Prisma.sql`deleted_at IS NULL`,
      ],
      " AND ",
    );

    // E-1 — recorte sempre-verdadeiro preserva a cláusula vazia; cada filtro é uma parcela AND opcional.
    const recorte: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (input.direction !== undefined) recorte.push(Prisma.sql`direction = ${input.direction}`);
    if (input.reconciled !== undefined) recorte.push(Prisma.sql`reconciled = ${input.reconciled}`);
    if (input.divergenceType !== undefined) recorte.push(Prisma.sql`divergence_type = ${input.divergenceType}`);
    if (input.paymentMethod !== undefined) recorte.push(Prisma.sql`payment_method = ${input.paymentMethod}`);
    if (input.category !== undefined) recorte.push(Prisma.sql`category = ${input.category}`);
    if (input.yardIds !== undefined) recorte.push(yardFilter(input.yardIds));
    if (input.from !== undefined) recorte.push(Prisma.sql`${businessDay} >= ${input.from}::date`);
    if (input.to !== undefined) recorte.push(Prisma.sql`${businessDay} <= ${input.to}::date`);
    const whereRecorte = Prisma.join(recorte, " AND ");

    const orderBy =
      input.ordering === "desc"
        ? Prisma.sql`w.occurred_at DESC, w.id DESC`
        : Prisma.sql`w.occurred_at ASC, w.id ASC`;

    type StatementRow = {
      readonly id: string;
      readonly tenant_id: string;
      readonly account_id: string;
      readonly title_id: string | null;
      readonly yard_id: string | null;
      readonly settlement_batch_id: string | null;
      readonly cash_session_id: string | null;
      readonly cash_out_request_id: string | null;
      readonly direction: string;
      readonly amount: string;
      readonly currency: string;
      readonly payment_method: string;
      readonly category: string | null;
      readonly financial_category_id: string | null;
      readonly occurred_at: Date;
      readonly competencia: string;
      readonly description: string | null;
      readonly reversal_of: string | null;
      readonly reconciled: boolean;
      readonly divergence_type: string | null;
      readonly reconciliation_ref: string | null;
      readonly reconciled_at: Date | null;
      readonly reconciled_by: string | null;
      readonly client_action_id: string | null;
      readonly created_by: string | null;
      readonly updated_by: string | null;
      readonly created_at: Date;
      readonly updated_at: Date;
      readonly deleted_at: Date | null;
      readonly saldo_corrente_cents: string;
    };

    type TotalsRow = { readonly count: number; readonly inflow: string; readonly outflow: string };
    type CentsRow = { readonly saldo_cents: string };

    const visible = input.yardIds === undefined ? Prisma.sql`TRUE` : yardFilter(input.yardIds);
    const revision = input.print ? Prisma.sql`NULL::text` : Prisma.sql`
      encode(sha256(convert_to(COALESCE(
        string_agg(f.id::text || ':' || f.xmin::text, ',' ORDER BY f.id)
          FILTER (WHERE ${visible}), ''
      ), 'UTF8')), 'hex')
    `;

    const [rows, totalsRows, accountRows] = await Promise.all([
      this.client.$queryRaw<StatementRow[]>`
        SELECT w.id, w.tenant_id, w.account_id, w.title_id, w.yard_id, w.settlement_batch_id,
               w.cash_session_id, w.cash_out_request_id, w.direction, w.amount::text AS amount,
               w.currency, w.payment_method, w.category, w.financial_category_id, w.occurred_at,
               w.competencia, w.description, w.reversal_of, w.reconciled, w.divergence_type,
               w.reconciliation_ref, w.reconciled_at, w.reconciled_by, w.client_action_id, w.created_by,
               w.updated_by, w.created_at, w.updated_at, w.deleted_at,
               w.saldo_corrente_cents::text AS saldo_corrente_cents
          FROM (
            SELECT f.*,
                   SUM(${signedCents}) OVER (
                     ORDER BY f.occurred_at ASC, f.id ASC
                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                   ) AS saldo_corrente_cents
              FROM financial_entries f
             WHERE ${baseWhere}
          ) w
         WHERE ${whereRecorte}
         ORDER BY ${orderBy}
         OFFSET ${input.offset} LIMIT ${input.limit}
      `,
      // E-1 — COUNT agregado SEM GROUP BY devolve UMA linha mesmo com recorte/página vazios.
      this.client.$queryRaw<TotalsRow[]>`
        SELECT COUNT(*)::int AS count,
               COALESCE(SUM(${magnitudeCents}) FILTER (WHERE direction = 'in'), 0)::text AS inflow,
               COALESCE(SUM(${magnitudeCents}) FILTER (WHERE direction = 'out'), 0)::text AS outflow
          FROM financial_entries
         WHERE ${baseWhere} AND ${whereRecorte}
      `,
      // E-4 — saldo COMPLETO da conta sobre TODOS os ativos (sem recorte), mesmo snapshot da transação.
      this.client.$queryRaw<(CentsRow & { readonly revision: string | null })[]>`
        SELECT COALESCE(SUM(${signedCents}), 0)::text AS saldo_cents, ${revision} AS revision
          FROM financial_entries f
         WHERE ${baseWhere}
      `,
    ]);

    const inflowCents = Number(totalsRows[0]!.inflow);
    const outflowCents = Number(totalsRows[0]!.outflow);
    const total = Number(totalsRows[0]!.count);
    const accountBalanceCents = openingBalanceCents + Number(accountRows[0]!.saldo_cents);

    // Saldo imediatamente antes do limite inferior da janela (opening + Σ com data civil < from); sem `from`
    // o serviço usa o próprio opening. Mesmo snapshot (tx correntes de RepeatableRead).
    let boundaryBalanceCents = openingBalanceCents;
    if (input.from !== undefined) {
      const [boundaryRow] = await this.client.$queryRaw<CentsRow[]>`
        SELECT COALESCE(SUM(${signedCents}), 0)::text AS saldo_cents
          FROM financial_entries
         WHERE ${baseWhere} AND ${businessDay} < ${input.from}::date
      `;
      boundaryBalanceCents = openingBalanceCents + Number(boundaryRow!.saldo_cents);
    }

    return {
      revision: accountRows[0]!.revision ?? undefined,
      items: rows.map((row) => ({ entry: mapRecord(row), saldoCorrenteCents: openingBalanceCents + Number(row.saldo_corrente_cents) })),
      totals: { inflowCents, outflowCents, netCents: inflowCents - outflowCents, count: total },
      total,
      accountBalanceCents,
      boundaryBalanceCents,
    };
  }
}

// A mesma fotografia contém a conta, o alcance e os lançamentos usados pelo extrato e pelo saldo.
export class RlsPrismaFinancialStatementReader implements FinancialStatementReader {
  constructor(private readonly prismaClient: PrismaClient) {}

  listStatement(input: FinancialStatementInput, _openingBalanceCents: number): Promise<FinancialStatementPage> {
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.tenantId);
        const reader = new PrismaFinancialStatementReader(tx);
        const snapshotAccount = await new PrismaAccountReader(tx).findAccount(input.tenantId, input.accountId);
        if (!snapshotAccount) throw accountNotFoundError();
        const page = await reader.listStatement(input, Math.round(snapshotAccount.openingBalance * 100));
        return { ...page, snapshotAccount };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }

  withAccountSnapshot<T>(
    actor: { readonly tenantId: string; readonly userId: string },
    accountId: string,
    read: (snapshot: FinancialAccountReadSnapshot) => Promise<T>,
  ): Promise<T> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const account = await new PrismaAccountReader(tx).findAccount(actor.tenantId, accountId);
      if (!account) throw accountNotFoundError();
      const scope = await readFinancialScopeInTx(tx, actor);
      const reach = await readAccountReachInTx(tx, actor, scope);
      if (!reach.organizationWide && !reach.reachable.has(account.id)) throw accountNotFoundError();
      const reader = new PrismaFinancialStatementReader(tx);
      return read({
        account,
        consolidated: reach.organizationWide || reach.consolidated.has(account.id),
        visibleYardIds: [...scope.yardIds],
        readStatement: (input, openingBalanceCents) => reader.listStatement(input, openingBalanceCents),
        sumEntries: () => new PrismaFinancialEntryRepository(tx).sumByAccount(actor.tenantId, accountId),
      });
    }, { isolationLevel: "RepeatableRead" });
  }
}

export class RlsPrismaFinancialEntryRepository implements FinancialEntryRepository, FinancialEntryAggregateReader, FinancialEntryReplayReader {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialEntryInput): Promise<FinancialEntry> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      // B-O6R-02 (Ω6R-DIN-008) — trava SHARED + re-check do período DENTRO da tx que grava. Cobre o
      // lançamento avulso, o contra-lançamento do estorno E o lançamento da liquidação (payTitle),
      // sem tocar os corpos de payTitle/reverse (F3/F4). O pré-check do serviço permanece (fast-fail).
      await assertPeriodOpenSharedInTx(tx, input.tenantId, input.competencia, periodClosedError);
      return new PrismaFinancialEntryRepository(tx).create(input);
    });
  }
  list(input: ListFinancialEntryInput): Promise<ListFinancialEntryResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialEntryRepository(tx).list(input));
  }
  findById(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialEntryRepository(tx).findById(tenantId, financialEntryId));
  }
  findActiveEntryByTitleAndClientActionId(
    tenantId: string,
    titleId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaFinancialEntryRepository(tx).findActiveEntryByTitleAndClientActionId(tenantId, titleId, clientActionId),
    );
  }
  findActiveLooseEntryByClientActionId(
    tenantId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaFinancialEntryRepository(tx).findActiveLooseEntryByClientActionId(tenantId, clientActionId),
    );
  }
  update(input: UpdateFinancialEntryInput): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const repository = new PrismaFinancialEntryRepository(tx);
      const current = await repository.findById(input.tenantId, input.financialEntryId);
      if (current && current.deletedAt == null) {
        // DIN-008 — a competência da mutação é a da PRÓPRIA linha (imutável pós-create), lida na mesma tx.
        await assertPeriodOpenSharedInTx(tx, input.tenantId, current.competencia, periodClosedError);
      }
      // Inexistente/deletado NÃO trava período: o update casa 0 linhas → undefined → 404 no serviço.
      return repository.update(input);
    });
  }
  softDelete(tenantId: string, financialEntryId: string, deletedBy?: string): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const repository = new PrismaFinancialEntryRepository(tx);
      const current = await repository.findById(tenantId, financialEntryId);
      if (current && current.deletedAt == null) {
        await assertPeriodOpenSharedInTx(tx, tenantId, current.competencia, periodClosedError);
      }
      return repository.softDelete(tenantId, financialEntryId, deletedBy);
    });
  }
  reconcile(input: ReconcileFinancialEntryInput): Promise<FinancialEntry | undefined> {
    // SEM guard de período (deliberado): conciliação é META-DADO e não atravessa o chokepoint
    // (D-Ω4-5-RECONCILE-META) — o extrato chega DEPOIS do fechamento; gate-á-la congelaria a conciliação.
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialEntryRepository(tx).reconcile(input));
  }
  findActiveReversalOf(tenantId: string, originalEntryId: string): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialEntryRepository(tx).findActiveReversalOf(tenantId, originalEntryId));
  }
  hasYardSettlement(tenantId: string, entryId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialEntryRepository(tx).hasYardSettlement(tenantId, entryId));
  }
  // B-O6R-02 F4 — standalone abre a própria transação (o lock vale só até o commit imediato); o uso
  // REAL é via a porta UoW, onde `tx` é a transação da unidade do estorno.
  findByIdForUpdate(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialEntryRepository(tx).findByIdForUpdate(tenantId, financialEntryId));
  }
  sumByAccount(tenantId: string, accountId: string): Promise<{ readonly inflow: number; readonly outflow: number }> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialEntryRepository(tx).sumByAccount(tenantId, accountId));
  }
  aggregate(input: AggregateFinancialEntryInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialEntryRepository(tx).aggregate(input));
  }
}

export class RlsPrismaAccountReader implements AccountReader {
  constructor(private readonly prismaClient: PrismaClient) {}

  findAccount(tenantId: string, accountId: string): Promise<FinancialAccountRef | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAccountReader(tx).findAccount(tenantId, accountId));
  }
}

/** B-J4 (F1) — concessões, vínculos e pátios lidos do banco, cada leitura na sua transação com RLS. */
export class RlsPrismaFinancialYardAccess implements FinancialYardAccess {
  constructor(private readonly prismaClient: PrismaClient) {}

  resolveScope(actor: { readonly tenantId: string; readonly userId: string }) {
    // O alcance EFETIVO, o mesmo da trava por área: com a leitura crua, o administrador sem alcance gravado passaria pela
    // trava e veria o Financeiro vazio.
    // Id fora do formato não é pessoa cadastrada: não alcança nada, e o valor não vai ao banco.
    if (!UUID_RE.test(actor.userId)) return Promise.resolve(NO_FINANCIAL_REACH);
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => readEffectiveReachInTx(tx, actor));
  }
  postingYards(actor: { readonly tenantId: string; readonly userId: string }, accountId: string): Promise<readonly FinancialPostingYard[]> {
    const { tenantId } = actor;
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const account = await tx.financialAccount.findFirst({
        where: { tenant_id: tenantId, id: accountId, is_active: true }, select: { id: true },
      });
      if (!account) throw accountNotFoundError();
      const scope = await readFinancialScopeInTx(tx, actor);
      const linked = await linkedYardIdsTx(tx, tenantId, accountId);
      const visible = linked.filter((id) => canAccessRequiredYard(scope, id));
      if (!scope.organizationWide && visible.length === 0) throw accountNotFoundError();
      return tx.yard.findMany({
        where: { tenant_id: tenantId, active: true, id: { in: visible } },
        select: { id: true, name: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
    }, { isolationLevel: "RepeatableRead" });
  }

  async assertUsable(actor: { readonly tenantId: string; readonly userId: string }, yardId: string): Promise<void> {
    const reachable = canAccessRequiredYard(await this.resolveScope(actor), yardId);
    const exists =
      reachable &&
      (await withTenantRls(this.prismaClient, actor.tenantId, (tx) => tx.yard.count({ where: { tenant_id: actor.tenantId, id: yardId } }))) === 1;
    if (!exists) throw yardNotFoundError();
  }
  linkedYardIds(tenantId: string, accountId: string): Promise<readonly string[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => linkedYardIdsTx(tx, tenantId, accountId));
  }
  involvedYardIds(tenantId: string, accountId: string): Promise<readonly string[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const linked = await linkedYardIdsTx(tx, tenantId, accountId);
      const stamped = await tx.financialEntry.groupBy({
        by: ["yard_id"],
        where: { tenant_id: tenantId, account_id: accountId, deleted_at: null },
      });
      return [...new Set([...linked, ...stamped.map((row) => row.yard_id ?? LEGACY_WITHOUT_YARD)])];
    });
  }
  accountReach(actor: { readonly tenantId: string; readonly userId: string }): Promise<AccountReach> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => readAccountReachInTx(tx, actor));
  }
}

export async function readFinancialScopeInTx(
  tx: Prisma.TransactionClient,
  actor: { readonly tenantId: string; readonly userId: string },
): Promise<EffectiveUserAccessScope> {
  return UUID_RE.test(actor.userId) ? readEffectiveReachInTx(tx, actor) : NO_FINANCIAL_REACH;
}

export async function readAccountReachInTx(
  tx: Prisma.TransactionClient,
  actor: { readonly tenantId: string; readonly userId: string },
  snapshotScope?: EffectiveUserAccessScope,
): Promise<AccountReach> {
  const scope = snapshotScope ?? await readFinancialScopeInTx(tx, actor);
  if (scope.organizationWide) {
    const ids = await tx.financialAccount.findMany({ where: { tenant_id: actor.tenantId }, select: { id: true } });
    // Organização inteira: todas as contas são alcançáveis e vistas por inteiro (saldo de abertura sempre sai).
    return { organizationWide: true, reachable: new Set(ids.map((a) => a.id)), consolidated: new Set(ids.map((a) => a.id)) };
  }
  const links = await tx.$queryRaw<Array<{ account_id: string; yard_id: string }>>`
    SELECT account_id, yard_id FROM financial_account_yards WHERE tenant_id = ${actor.tenantId}::uuid
    UNION
    SELECT financial_account_id AS account_id, id AS yard_id FROM yards WHERE tenant_id = ${actor.tenantId}::uuid AND financial_account_id IS NOT NULL
  `;
  const entries = await tx.financialEntry.groupBy({
    by: ["account_id", "yard_id"],
    where: { tenant_id: actor.tenantId, deleted_at: null },
  });
  return accountReachFromYards(links, entries, scope.yardIds);
}

export async function createPrismaFinancialEntryRepository(): Promise<RlsPrismaFinancialEntryRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialEntryRepository(prisma);
}

export async function createPrismaAccountReader(): Promise<RlsPrismaAccountReader> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaAccountReader(prisma);
}

export async function createPrismaFinancialStatementReader(): Promise<RlsPrismaFinancialStatementReader> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialStatementReader(prisma);
}

function buildWhere(input: ListFinancialEntryInput): Prisma.FinancialEntryWhereInput {
  const and: Prisma.FinancialEntryWhereInput[] = [];
  if (input.accountId !== undefined) and.push({ account_id: input.accountId });
  if (input.yardIds !== undefined) and.push({ yard_id: { in: [...input.yardIds] } });
  if (input.direction !== undefined) and.push({ direction: input.direction });
  if (input.category !== undefined) and.push({ category: input.category });
  if (input.paymentMethod !== undefined) {
    and.push({
      payment_method: input.paymentMethod === "other"
        ? { notIn: [...FINANCIAL_ENTRY_PAYMENT_METHODS] }
        : input.paymentMethod,
    });
  }
  if (input.reconciled !== undefined) and.push({ reconciled: input.reconciled });
  if (input.divergenceType !== undefined) and.push({ divergence_type: input.divergenceType });
  if (input.occurredFrom !== undefined) and.push({ occurred_at: { gte: input.occurredFrom } });
  if (input.occurredTo !== undefined) and.push({ occurred_at: { lte: input.occurredTo } });

  return {
    tenant_id: input.tenantId,
    ...(input.includeDeleted ? {} : { deleted_at: null }),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

// Lista vazia não casa nada (ator sem pátio nenhum), e lançamento sem pátio nunca casa.
function yardFilter(yardIds: readonly string[]): Prisma.Sql {
  if (yardIds.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`yard_id IN (${Prisma.join(yardIds.map((id) => Prisma.sql`${id}::uuid`))})`;
}

function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly account_id: string;
  readonly title_id: string | null;
  readonly yard_id: string | null;
  readonly settlement_batch_id: string | null;
  readonly cash_session_id: string | null;
  readonly cash_out_request_id: string | null;
  readonly direction: string;
  readonly amount: Prisma.Decimal | string;
  readonly currency: string;
  readonly payment_method: string;
  readonly category: string | null;
  readonly financial_category_id: string | null;
  readonly occurred_at: Date;
  readonly competencia: string;
  readonly description: string | null;
  readonly reversal_of: string | null;
  readonly reconciled: boolean;
  readonly divergence_type: string | null;
  readonly reconciliation_ref: string | null;
  readonly reconciled_at: Date | null;
  readonly reconciled_by: string | null;
  readonly client_action_id: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
}): FinancialEntry {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    accountId: record.account_id,
    titleId: record.title_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    settlementBatchId: record.settlement_batch_id ?? undefined,
    cashSessionId: record.cash_session_id ?? undefined,
    cashOutRequestId: record.cash_out_request_id ?? undefined,
    direction: record.direction,
    amount: Number(record.amount),
    currency: record.currency,
    paymentMethod: record.payment_method,
    category: record.category ?? undefined,
    financialCategoryId: record.financial_category_id ?? undefined,
    occurredAt: record.occurred_at,
    competencia: record.competencia,
    description: record.description ?? undefined,
    reversalOf: record.reversal_of ?? undefined,
    reconciled: record.reconciled,
    divergenceType: record.divergence_type ?? undefined,
    reconciliationRef: record.reconciliation_ref ?? undefined,
    reconciledAt: record.reconciled_at ?? undefined,
    reconciledBy: record.reconciled_by ?? undefined,
    clientActionId: record.client_action_id ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at ?? undefined,
  };
}

// P2002 → o índice PARCIAL de idempotência (só no SQL da migration) → 409 duplicate_payment (replay do
// mesmo pagamento). P2003 → FK composta inválida (conta/título inexistente ou de outro tenant); nesta
// fatia o alvo prático é a conta (o título já foi resolvido antes na liquidação) → 400.
function translatePersistenceError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    return duplicatePaymentError();
  }
  if (isPrismaError(error, "P2003")) {
    return invalidAccountReferenceError();
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
