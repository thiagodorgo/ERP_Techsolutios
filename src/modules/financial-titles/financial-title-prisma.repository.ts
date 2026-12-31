import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE, deriveBusinessDate, endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";
import { acquirePeriodLockShared } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import type {
  ChangeFinancialTitleStatusInput,
  CreateFinancialTitleInput,
  DeleteFinancialTitleResult,
  FinancialTitle,
  FinancialTitleListAggregate,
  GuardedTitlePaymentInput,
  ListFinancialTitleInput,
  ListFinancialTitleResult,
  UpdateFinancialTitleInput,
  UpdateFinancialTitleResult,
} from "./financial-title.types.js";
import {
  SEARCH_ACCENTED_CHARACTERS,
  SEARCH_PLAIN_CHARACTERS,
  escapeLikeNeedle,
  normalizeSearchText,
} from "./financial-title.validators.js";
import { FinancialTitleError } from "./financial-title.types.js";
import {
  PERIOD_WRITE_BLOCKING_STATUSES,
  invalidAccountReferenceError,
  invalidDocumentTypeReferenceError,
  invalidOriginCategoryReferenceError,
  invalidParentTitleReferenceError,
  periodClosedError,
  sourceAlreadyLaunchedError,
  workOrderAlreadyInvoicedError,
  type FinancialPeriodCloseRepository,
  type FinancialTitleListAggregator,
  type FinancialTitleRepository,
} from "./financial-title.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

const NON_FINAL_EXCLUDED = ["paid", "cancelled"];

export class PrismaFinancialTitleRepository implements FinancialTitleRepository, FinancialTitleListAggregator {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFinancialTitleInput): Promise<FinancialTitle> {
    try {
      return mapRecord(await this.insert(input));
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  static async createForSource(
    tx: Prisma.TransactionClient,
    input: Omit<CreateFinancialTitleInput, "amount" | "sourceType" | "sourceId"> & {
      readonly amount: Prisma.Decimal;
      readonly sourceType: "purchase_order_receipt";
      readonly sourceId: string;
    },
  ): Promise<{ readonly id: string }> {
    return new PrismaFinancialTitleRepository(tx).insert(input);
  }

  private insert(input: Omit<CreateFinancialTitleInput, "amount"> & { readonly amount: number | Prisma.Decimal }) {
    return this.client.financialTitle.create({
      data: {
        tenant_id: input.tenantId,
        direction: input.direction,
        party_type: input.partyType,
        party_id: input.partyId ?? null,
        party_name: input.partyName,
        document: input.document ?? null,
        category: input.category ?? null,
        cost_center_id: input.costCenterId ?? null,
        financial_category_id: input.financialCategoryId ?? null,
        description: input.description ?? null,
        amount: input.amount,
        currency: input.currency,
        issue_date: input.issueDate,
        due_date: input.dueDate,
        // paid_amount nasce 0 (dirigido por pagamentos no Ω4-4). work_order_id vem do faturamento (Ω4-3);
        // service_quote_id ainda NÃO tem caminho de escrita (sempre null nesta fatia).
        paid_amount: 0,
        status: input.status,
        competencia: input.competencia,
        account_id: input.accountId ?? null,
        yard_id: input.yardId ?? null,
        // Ω4-3 — proveniência + âncora da idempotência parcial. Só o faturamento popula (create público: null).
        work_order_id: input.workOrderId ?? null,
        // Ω4C PR-02 — par genérico de proveniência (frota) + âncora da idempotência por origem. Só o
        // caminho createForSource popula (create público / faturamento OS: null).
        source_type: input.sourceType ?? null,
        source_id: input.sourceId ?? null,
        // B-FROTA-INTERLIGADA F4-SEGURO — parcela da agenda da origem (índice parcial por parcela na
        // migration 20270118140000); só launchFleetCostScheduleInUnit popula (título único: null).
        source_installment: input.sourceInstallment ?? null,
        // B-SAN3-02 — NULL = ORIGINAL; id = COMPLEMENTAR. Só o faturamento popula; a FK de 4 colunas amarra o pai
        // à mesma organização, OS e direção (migration 20260878000000).
        parent_title_id: input.parentTitleId ?? null,
        client_action_id: input.clientActionId ?? null,
        // B-LEG-M04-02b — vínculo de parcela (só os lançamentos em parcelas/create com chave populam;
        // os três nascem e morrem juntos pelo CHECK) + origem (categoria ORIGEM) + forma prevista.
        launch_id: input.launchId ?? null,
        installment_number: input.installmentNumber ?? null,
        installment_total: input.installmentTotal ?? null,
        origin_category_id: input.originCategoryId ?? null,
        document_type_id: input.documentTypeId ?? null,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });
  }

  async list(input: ListFinancialTitleInput): Promise<ListFinancialTitleResult> {
    // B-LEG-M04-03a (§5.1) — COM vista, a lista é SQL cru: a ordem é o vencimento CIVIL (R9) e o total
    // sai do MESMO predicado, contado antes do LIMIT. SEM vista, o caminho de hoje fica intocado.
    if (input.view !== undefined || input.search !== undefined) return this.listFiltered(input);
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialTitle.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.financialTitle.count({ where }),
    ]);
    return { items: await this.markLegacyDifference(input.tenantId, items.map(mapRecord)), total, limit: input.limit, offset: input.offset };
  }

  // B-LEG-M04-03a (§5.1, R8, R9) — a página da vista e o total do recorte, numa consulta só
  // (COUNT(*) OVER () roda depois do WHERE e antes do LIMIT, então a paginação não muda o total).
  private async listFiltered(input: ListFinancialTitleInput): Promise<ListFinancialTitleResult> {
    const filters = [Prisma.sql`tenant_id = ${input.tenantId}::uuid`, ...buildViewFilters(input)];
    const order = input.view === undefined ? Prisma.sql`created_at DESC, id DESC` : Prisma.sql`${DUE_CIVIL_DATE} ASC, id DESC`;
    const rows = await this.client.$queryRaw<Array<TitleRecord & { row_total: number }>>`
      SELECT financial_titles.*, COUNT(*) OVER ()::int AS row_total
        FROM financial_titles
       WHERE ${Prisma.join(filters, " AND ")}
       ORDER BY ${order}
       LIMIT ${input.limit} OFFSET ${input.offset}
    `;
    const total = rows[0]?.row_total ?? (input.view === undefined && input.offset > 0
      ? (await this.client.$queryRaw<Array<{ total: number }>>`
          SELECT COUNT(*)::int AS total FROM financial_titles WHERE ${Prisma.join(filters, " AND ")}
        `)[0]?.total ?? 0
      : 0);
    return {
      items: await this.markLegacyDifference(input.tenantId, rows.map((row) => mapRecord(row))),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  // B-LEG-M04-03a (R8) — contagem e somas do RECORTE INTEIRO, no SQL e em centavos (R1), pelo MESMO
  // predicado da página (buildViewFilters) e ANTES de qualquer LIMIT. A linha de organização é própria
  // (qualificada) para isolar a organização da soma — M6.
  async aggregate(input: ListFinancialTitleInput): Promise<FinancialTitleListAggregate> {
    const filters = [Prisma.sql`financial_titles.tenant_id = ${input.tenantId}::uuid`, ...buildViewFilters(input)];
    const rows = await this.client.$queryRaw<Array<{ row_count: number; amount_cents: string; paid_cents: string; abatement_cents: string }>>`
      SELECT COUNT(*)::int AS row_count,
             COALESCE(SUM(scope.amount_cents), 0)::bigint::text AS amount_cents,
             COALESCE(SUM(scope.paid_cents), 0)::bigint::text AS paid_cents,
             COALESCE(SUM(scope.abatement_cents), 0)::bigint::text AS abatement_cents
        FROM (
          SELECT (amount * 100)::bigint AS amount_cents,
                 (paid_amount * 100)::bigint AS paid_cents,
                 (abatement_amount * 100)::bigint AS abatement_cents
            FROM financial_titles
           WHERE ${Prisma.join(filters, " AND ")}
        ) AS scope
    `;
    const row = rows[0];
    const amountCents = Number(row?.amount_cents ?? "0");
    const paidCents = Number(row?.paid_cents ?? "0");
    const abatementCents = Number(row?.abatement_cents ?? "0");
    return {
      count: Number(row?.row_count ?? 0),
      amountCents,
      paidCents,
      ...(abatementCents !== 0 ? { abatementCents } : {}),
      balanceCents: amountCents - paidCents - abatementCents,
    };
  }

  async findById(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    // Retorna mesmo deletado (GET e o pré-check do chokepoint decidem 404 no serviço).
    const record = await this.client.financialTitle.findFirst({ where: { tenant_id: tenantId, id: financialTitleId } });
    return this.one(tenantId, record);
  }

  /** Todo título devolvido sozinho passa por aqui: a diferença do sistema antigo sai separada em qualquer resposta. */
  private async one(tenantId: string, record: TitleRecord | null | undefined): Promise<FinancialTitle | undefined> {
    return record ? (await this.markLegacyDifference(tenantId, [mapRecord(record)]))[0] : undefined;
  }

  /** Marca o título cuja redução de saldo é a diferença do sistema antigo. Só consulta quando algum da página foi reduzido. */
  private async markLegacyDifference(tenantId: string, titles: FinancialTitle[]): Promise<FinancialTitle[]> {
    const reduced = titles.filter((title) => title.abatementAmount > 0).map((title) => title.id);
    if (reduced.length === 0) return titles;
    const rows = await this.client.financialTitleAbatement.findMany({
      where: { tenant_id: tenantId, title_id: { in: reduced }, origin: "legacy" }, select: { title_id: true },
    });
    const marked = new Set(rows.map((row) => row.title_id));
    return titles.map((title) => (marked.has(title.id) ? { ...title, legacyDifference: true } : title));
  }

  async findActiveByWorkOrder(tenantId: string, workOrderId: string, direction: string): Promise<FinancialTitle | undefined> {
    const record = await this.client.financialTitle.findFirst({
      // B-SAN3-02 — ORIGINAL ativo: parent_title_id NULL. Sem ORDER BY de propósito: sob o índice parcial
      // financial_titles_wo_direction_original_active_key há no máximo UMA linha que satisfaz este WHERE.
      where: { tenant_id: tenantId, work_order_id: workOrderId, direction, deleted_at: null, parent_title_id: null },
    });
    return this.one(tenantId, record);
  }

  async findActiveBySource(
    tenantId: string,
    sourceType: string,
    sourceId: string,
    direction: string,
  ): Promise<FinancialTitle | undefined> {
    const record = await this.client.financialTitle.findFirst({
      where: { tenant_id: tenantId, source_type: sourceType, source_id: sourceId, direction, deleted_at: null },
    });
    return this.one(tenantId, record);
  }

  // B-LEG-M04-02b (§3.4) — os títulos do lançamento em ordem de parcela, INCLUSIVE os excluídos
  // logicamente (o replay os devolve com active=false). Sem filtro deleted_at de propósito.
  async listByLaunch(tenantId: string, launchId: string): Promise<FinancialTitle[]> {
    const records = await this.client.financialTitle.findMany({
      where: { tenant_id: tenantId, launch_id: launchId },
      orderBy: [{ installment_number: "asc" }, { id: "asc" }],
    });
    return this.markLegacyDifference(tenantId, records.map(mapRecord));
  }

  // E1-3 — janela da chave legada: o título MAIS ANTIGO DAQUELE ator com a mesma client_action_id
  // (criado antes do merge, quando a chave não tinha índice único). Determinístico por ator: created_at, id.
  async findFirstByClientActionId(tenantId: string, actorUserId: string, clientActionId: string): Promise<FinancialTitle | undefined> {
    const record = await this.client.financialTitle.findFirst({
      where: { tenant_id: tenantId, created_by: actorUserId, client_action_id: clientActionId },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return this.one(tenantId, record);
  }

  // §3.4 — next-document: o maior `document` PURAMENTE NUMÉRICO (^[0-9]{1,9}$) entre os títulos NÃO
  // excluídos da organização e da direção. Comparação NUMÉRICA (document é texto); sem nenhum -> undefined.
  async findMaxNumericDocument(tenantId: string, direction: string): Promise<string | undefined> {
    const rows = await this.client.$queryRaw<Array<{ document: string | null }>>`
      SELECT document FROM financial_titles
       WHERE tenant_id = ${tenantId}::uuid
         AND direction = ${direction}
         AND deleted_at IS NULL
         AND document ~ '^[0-9]{1,9}$'
       ORDER BY document::bigint DESC
       LIMIT 1
    `;
    return rows[0]?.document ?? undefined;
  }

  async update(input: UpdateFinancialTitleInput): Promise<UpdateFinancialTitleResult> {
    try {
      // DIN-004 — um UNICO UPDATE composto. O predicado monetario e o CASE de status leem a
      // mesma versao da tupla que o PostgreSQL efetivamente atualiza depois de qualquer espera
      // por row lock (EvalPlanQual). Nenhum campo lateral pode escapar se o CAS falhar.
      const updatedCount = await this.client.$executeRaw`
        UPDATE financial_titles
           SET party_type = CASE WHEN ${input.partyType !== undefined} THEN ${input.partyType ?? null} ELSE party_type END,
               party_id = CASE WHEN ${input.partyId !== undefined} THEN ${input.partyId ?? null}::uuid ELSE party_id END,
               party_name = CASE WHEN ${input.partyName !== undefined} THEN ${input.partyName ?? null} ELSE party_name END,
               document = CASE WHEN ${input.document !== undefined} THEN ${input.document ?? null} ELSE document END,
               category = CASE WHEN ${input.category !== undefined} THEN ${input.category ?? null} ELSE category END,
               cost_center_id = CASE WHEN ${input.costCenterId !== undefined} THEN ${input.costCenterId ?? null}::uuid ELSE cost_center_id END,
               financial_category_id = CASE WHEN ${input.financialCategoryId !== undefined} THEN ${input.financialCategoryId ?? null}::uuid ELSE financial_category_id END,
               description = CASE WHEN ${input.description !== undefined} THEN ${input.description ?? null} ELSE description END,
               amount = CASE WHEN ${input.amount !== undefined} THEN ${input.amount ?? null}::numeric(12,2) ELSE amount END,
               status = CASE
                 WHEN ${input.amount !== undefined} AND paid_amount > 0
                   THEN CASE WHEN paid_amount = ${input.amount ?? null}::numeric(12,2) THEN 'paid' ELSE 'partially_paid' END
                 ELSE status
               END,
               issue_date = CASE WHEN ${input.issueDate !== undefined} THEN ${input.issueDate ?? null}::timestamptz ELSE issue_date END,
               competencia = CASE WHEN ${input.competencia !== undefined} THEN ${input.competencia ?? null} ELSE competencia END,
               due_date = CASE WHEN ${input.dueDate !== undefined} THEN ${input.dueDate ?? null}::timestamptz ELSE due_date END,
               account_id = CASE WHEN ${input.accountId !== undefined} THEN ${input.accountId ?? null}::uuid ELSE account_id END,
               origin_category_id = CASE WHEN ${input.originCategoryId !== undefined} THEN ${input.originCategoryId ?? null}::uuid ELSE origin_category_id END,
               document_type_id = CASE WHEN ${input.documentTypeId !== undefined} THEN ${input.documentTypeId ?? null}::uuid ELSE document_type_id END,
               updated_by = COALESCE(${input.updatedBy ?? null}::uuid, updated_by),
               updated_at = now()
         WHERE tenant_id = ${input.tenantId}::uuid
           AND id = ${input.financialTitleId}::uuid
           AND deleted_at IS NULL
           AND (${input.amount === undefined} OR paid_amount <= ${input.amount ?? null}::numeric(12,2))
           AND (${input.amount === undefined} OR abatement_amount <= 0)
      `;
      if (updatedCount > 0) {
        const title = await this.findById(input.tenantId, input.financialTitleId);
        if (!title) throw new Error("financial title PATCH updated a row that cannot be re-read");
        return { outcome: "updated", title };
      }

      const current = await this.findByIdForUpdate(input.tenantId, input.financialTitleId);
      if (!current || current.deletedAt != null) return { outcome: "not_found" };
      if (input.amount !== undefined && current.abatementAmount > 0) return { outcome: "title_has_active_abatement" };
      if (input.amount !== undefined && current.paidAmount > input.amount) return { outcome: "amount_below_paid" };
      throw new Error("financial title PATCH CAS matched zero rows without a classified cause");
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async changeStatus(input: ChangeFinancialTitleStatusInput): Promise<FinancialTitle | undefined> {
    const updated = await this.client.financialTitle.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.financialTitleId, status: input.fromStatus, deleted_at: null },
      data: compactRecord({ status: input.status, updated_by: input.updatedBy }),
    });
    return this.one(input.tenantId, updated[0]);
  }

  async softDelete(tenantId: string, financialTitleId: string, deletedBy?: string): Promise<DeleteFinancialTitleResult> {
    // Delete LÓGICO: carimba deleted_at; a row persiste mas some dos reads (deleted_at:null → re-delete 404).
    // DIN-004: paid_amount=0 vive no proprio CAS (D8 prova que nao e guard de fachada no service).
    const updatedCount = await this.client.$executeRaw`
      UPDATE financial_titles
         SET deleted_at = now(),
             updated_by = COALESCE(${deletedBy ?? null}::uuid, updated_by),
             updated_at = now()
       WHERE tenant_id = ${tenantId}::uuid
         AND id = ${financialTitleId}::uuid
         AND deleted_at IS NULL
         AND paid_amount = 0
    `;
    if (updatedCount > 0) {
      const title = await this.findById(tenantId, financialTitleId);
      if (!title) throw new Error("financial title DELETE updated a row that cannot be re-read");
      return { outcome: "deleted", title };
    }

    const current = await this.findByIdForUpdate(tenantId, financialTitleId);
    if (!current || current.deletedAt != null) return { outcome: "not_found" };
    if (current.paidAmount > 0) return { outcome: "title_has_payments" };
    throw new Error("financial title DELETE CAS matched zero rows without a classified cause");
  }

  // B-O6R-02 F3 — SELECT ... FOR UPDATE: trava a linha na transação corrente e devolve a tupla
  // ESTÁVEL (ninguém mais a muda até o commit/rollback). Usado SÓ onde a classificação de erro
  // precisa de leitura estável — o write-path em si é o CAS abaixo. Retorna mesmo deletado (o
  // chamador decide 404), simétrico ao findById.
  async findByIdForUpdate(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM financial_titles
      WHERE tenant_id = ${tenantId}::uuid AND id = ${financialTitleId}::uuid
      FOR UPDATE
    `;
    if (rows.length === 0) return undefined;
    return this.findById(tenantId, financialTitleId);
  }

  // B-O6R-02 F3 (Ω6R-DIN-001) — o CAS que fecha a corrida da liquidação: UPDATE condicional com o
  // predicado `paid_amount + X <= amount AND status NOT IN ('paid','cancelled')` NO WHERE. A 2ª
  // transação bloqueia no row lock da vencedora e, ao destravar, RE-AVALIA o predicado contra a
  // tupla nova (READ COMMITTED / EvalPlanQual) → casa 0 linhas → undefined. O delta é castado a
  // numeric(12,2) ANTES da aritmética (float8 cru poderia fazer 0.1+0.2 estourar o predicado do
  // pagamento exato). SET referencia os valores ANTIGOS das colunas (semântica do UPDATE) — o CASE
  // do status deriva do mesmo paid_amount pré-update do predicado. updated_at manual (SQL cru não
  // passa pelo @updatedAt do Prisma).
  async applyPaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    const abatementAmount = input.abatementAmount ?? 0;
    const updatedCount = await this.client.$executeRaw`
      UPDATE financial_titles
         SET paid_amount = paid_amount + (${input.amount})::numeric(12,2),
             abatement_amount = abatement_amount + (${abatementAmount})::numeric(12,2),
             status = CASE WHEN paid_amount + abatement_amount + (${input.amount + abatementAmount})::numeric(12,2) >= amount THEN 'paid' ELSE 'partially_paid' END,
             updated_by = COALESCE(${input.updatedBy ?? null}::uuid, updated_by),
             updated_at = now()
       WHERE tenant_id = ${input.tenantId}::uuid
         AND id = ${input.financialTitleId}::uuid
         AND deleted_at IS NULL
         AND status NOT IN ('paid', 'cancelled')
         AND paid_amount + abatement_amount + (${input.amount + abatementAmount})::numeric(12,2) <= amount
         AND (${abatementAmount === 0} OR paid_amount + abatement_amount + (${input.amount + abatementAmount})::numeric(12,2) = amount)
    `;
    if (updatedCount === 0) return undefined;
    return this.findById(input.tenantId, input.financialTitleId);
  }

  // B-O6R-02 F4 (Ω6R-DIN-002) — o CAS do estorno: devolve o pagamento (`paid_amount - X`) e recalcula
  // o status (`= 0 → open`, parcial → partially_paid) num único UPDATE condicional. O predicado
  // `status IN ('paid','partially_paid')` é seguro porque a máquina de status não tem aresta
  // partially_paid/paid → cancelled (título com pagamento nunca é cancelado); `paid_amount - X >= 0`
  // espelha o CHECK do banco (backstop da migração 20260869000000). 0 linhas → undefined → o chamador
  // aborta a unidade inteira (a contrapartida NUNCA commita sem o título restaurado).
  async restorePaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    const abatementAmount = input.abatementAmount ?? 0;
    const updatedCount = await this.client.$executeRaw`
      UPDATE financial_titles
         SET paid_amount = paid_amount - (${input.amount})::numeric(12,2),
             abatement_amount = abatement_amount - (${abatementAmount})::numeric(12,2),
             status = CASE WHEN paid_amount + abatement_amount - (${input.amount + abatementAmount})::numeric(12,2) <= 0 THEN 'open' ELSE 'partially_paid' END,
             updated_by = COALESCE(${input.updatedBy ?? null}::uuid, updated_by),
             updated_at = now()
       WHERE tenant_id = ${input.tenantId}::uuid
         AND id = ${input.financialTitleId}::uuid
         AND deleted_at IS NULL
         AND status IN ('paid', 'partially_paid')
         AND paid_amount - (${input.amount})::numeric(12,2) >= 0
         AND abatement_amount - (${abatementAmount})::numeric(12,2) >= 0
         AND (${abatementAmount > 0} OR abatement_amount = 0)
    `;
    if (updatedCount === 0) return undefined;
    return this.findById(input.tenantId, input.financialTitleId);
  }
}

export class PrismaFinancialPeriodCloseRepository implements FinancialPeriodCloseRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async isPeriodClosed(tenantId: string, period: string): Promise<boolean> {
    // M2 (Ω4-6) — {closing, closed} bloqueiam a escrita; {open, reopened} liberam. reconcile não atravessa o
    // chokepoint → exento por construção.
    const record = await this.client.financialPeriodClose.findFirst({
      where: { tenant_id: tenantId, period, status: { in: [...PERIOD_WRITE_BLOCKING_STATUSES] } },
      select: { id: true },
    });
    return record != null;
  }
}

// B-O6R-02 (Ω6R-DIN-008) — guard IN-TX: toma a trava de período SHARED e re-valida isPeriodClosed
// DENTRO da MESMA transação que vai gravar. Antes deste bloco o writer só consultava o chokepoint
// NOUTRA transação (assertPeriodOpen do serviço) e podia commitar DEPOIS do snapshot do fechamento.
// O pré-check do serviço PERMANECE (fast-fail + precedência de erros preservada); este guard é a
// defesa que decide de verdade, na transação da escrita. SHARED, não exclusivo: writers do mesmo
// mês não serializam entre si (quem os serializa é o row lock da linha); o exclusivo é do close.
// O erro 422 é do CHAMADOR (título e lançamento têm códigos próprios) — vem por fábrica.
export async function assertPeriodOpenSharedInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  period: string,
  onClosed: (period: string) => Error,
): Promise<void> {
  await acquirePeriodLockShared(tx, tenantId, period);
  if (await new PrismaFinancialPeriodCloseRepository(tx).isPeriodClosed(tenantId, period)) {
    throw onClosed(period);
  }
}

export class RlsPrismaFinancialTitleRepository implements FinancialTitleRepository, FinancialTitleListAggregator {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialTitleInput): Promise<FinancialTitle> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      // DIN-008 — a competência da escrita vem do input (derivada server-side no serviço).
      await assertPeriodOpenSharedInTx(tx, input.tenantId, input.competencia, periodClosedError);
      return new PrismaFinancialTitleRepository(tx).create(input);
    });
  }
  list(input: ListFinancialTitleInput): Promise<ListFinancialTitleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleRepository(tx).list(input));
  }
  // B-LEG-M04-03a (R8) — os totais do recorte, dentro do MESMO contexto de organização da página.
  aggregate(input: ListFinancialTitleInput): Promise<FinancialTitleListAggregate> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleRepository(tx).aggregate(input));
  }
  findById(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findById(tenantId, financialTitleId));
  }
  findActiveByWorkOrder(tenantId: string, workOrderId: string, direction: string): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findActiveByWorkOrder(tenantId, workOrderId, direction));
  }
  findActiveBySource(tenantId: string, sourceType: string, sourceId: string, direction: string): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findActiveBySource(tenantId, sourceType, sourceId, direction));
  }
  // B-LEG-M04-02b — delegações RLS das leituras novas (mesmo idioma das demais).
  listByLaunch(tenantId: string, launchId: string): Promise<FinancialTitle[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).listByLaunch(tenantId, launchId));
  }
  findFirstByClientActionId(tenantId: string, actorUserId: string, clientActionId: string): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findFirstByClientActionId(tenantId, actorUserId, clientActionId));
  }
  findMaxNumericDocument(tenantId: string, direction: string): Promise<string | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findMaxNumericDocument(tenantId, direction));
  }
  update(input: UpdateFinancialTitleInput): Promise<UpdateFinancialTitleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const repository = new PrismaFinancialTitleRepository(tx);
      const current = await repository.findById(input.tenantId, input.financialTitleId);
      if (current && current.deletedAt == null) {
        // DIN-008 — a competência da mutação é a da PRÓPRIA linha (imutável pós-create), lida na mesma tx.
        await assertPeriodOpenSharedInTx(tx, input.tenantId, current.competencia, periodClosedError);
      }
      // Inexistente/deletado NÃO trava período: o update casa 0 linhas → undefined → 404 no serviço.
      return repository.update(input);
    });
  }
  changeStatus(input: ChangeFinancialTitleStatusInput): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const repository = new PrismaFinancialTitleRepository(tx);
      const current = await repository.findById(input.tenantId, input.financialTitleId);
      if (current && current.deletedAt == null) {
        await assertPeriodOpenSharedInTx(tx, input.tenantId, current.competencia, periodClosedError);
      }
      return repository.changeStatus(input);
    });
  }
  // B-O6R-02 F3/F4 — standalone as três operações abrem a própria transação (o FOR UPDATE solto vale
  // só até o commit imediato; o uso REAL delas é via a porta UoW, onde `tx` é a transação da unidade).
  findByIdForUpdate(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleRepository(tx).findByIdForUpdate(tenantId, financialTitleId));
  }
  applyPaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    // Mesma isenção de período do applyPayment (§12.1): o CAS é sobre o TÍTULO; a competência guardada
    // é a do lançamento de caixa, na mesma unidade (payTitle → assertPeriodOpenShared).
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleRepository(tx).applyPaymentGuarded(input));
  }
  restorePaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleRepository(tx).restorePaymentGuarded(input));
  }
  softDelete(tenantId: string, financialTitleId: string, deletedBy?: string): Promise<DeleteFinancialTitleResult> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const repository = new PrismaFinancialTitleRepository(tx);
      const current = await repository.findById(tenantId, financialTitleId);
      if (current && current.deletedAt == null) {
        await assertPeriodOpenSharedInTx(tx, tenantId, current.competencia, periodClosedError);
      }
      return repository.softDelete(tenantId, financialTitleId, deletedBy);
    });
  }
}

export class RlsPrismaFinancialPeriodCloseRepository implements FinancialPeriodCloseRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  isPeriodClosed(tenantId: string, period: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialPeriodCloseRepository(tx).isPeriodClosed(tenantId, period));
  }
}

export async function createPrismaFinancialTitleRepository(): Promise<RlsPrismaFinancialTitleRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialTitleRepository(prisma);
}

export async function createPrismaFinancialPeriodCloseRepository(): Promise<RlsPrismaFinancialPeriodCloseRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialPeriodCloseRepository(prisma);
}

// B-LEG-M04-03a (§5.1) — o registro cru da tabela, como o $queryRaw devolve (a forma que mapRecord lê).
type TitleRecord = Parameters<typeof mapRecord>[0];

// B-LEG-M04-03a (R9) — ESPELHO SQL de civilDueDate (financial-title.validators.ts), a função ÚNICA do
// vencimento civil: meia-noite UTC exata -> data UTC (é assim que o legado ancora vencimento "so data");
// senão, data no fuso do negócio. Paridade TS x SQL conferida por teste (T3); alvo da mutação M1.
export const DUE_CIVIL_DATE = Prisma.sql`(CASE WHEN (due_date AT TIME ZONE 'UTC')::time = '00:00:00' THEN to_char(due_date AT TIME ZONE 'UTC', 'YYYY-MM-DD') ELSE to_char(due_date AT TIME ZONE ${BUSINESS_TIMEZONE}, 'YYYY-MM-DD') END)`;

// B-LEG-M04-03a (§5.1) — busca NORMALIZADA (sem acento, sem maiúsculas). O banco não tem a extensão
// `unaccent` e a fatia não cria migração, então a normalização é um `translate` com o MESMO mapa de
// acentos dos dois lados (as constantes vêm dos validadores — uma verdade só).
function normalizedColumn(column: "party_name" | "document" | "description"): Prisma.Sql {
  return Prisma.sql`translate(lower(btrim(coalesce(${Prisma.raw(column)}, ''))), ${SEARCH_ACCENTED_CHARACTERS}, ${SEARCH_PLAIN_CHARACTERS})`;
}

function likePattern(needle: string): string {
  return `%${escapeLikeNeedle(normalizeSearchText(needle))}%`;
}

// B-LEG-M04-03a (R8) — os filtros da vista, SEM a linha da organização (cada consulta acrescenta a sua:
// a da página e a da soma). Um predicado só, usado pelas duas consultas, é o que garante que o total é o
// do recorte inteiro — cada filtro removido aqui some das linhas E do total (M3).
function buildViewFilters(input: ListFinancialTitleInput): Prisma.Sql[] {
  const filters: Prisma.Sql[] = [];
  if (!input.includeDeleted) filters.push(Prisma.sql`deleted_at IS NULL`);
  // A vista traz as situações de aberto (o serviço as resolve; nunca o corpo).
  if (input.statuses !== undefined) filters.push(Prisma.sql`status = ANY(${[...input.statuses]}::text[])`);
  if (input.direction !== undefined) filters.push(Prisma.sql`direction = ${input.direction}`);
  // B-LEG-M04-02a (§3.1) — o recorte de lados permitidos vale nas linhas E no total (M9).
  if (input.directions !== undefined) filters.push(Prisma.sql`direction = ANY(${[...input.directions]}::text[])`);
  if (input.sourceTypes !== undefined) filters.push(Prisma.sql`source_type = ANY(${[...input.sourceTypes]}::text[])`);
  if (input.sourceId !== undefined) filters.push(Prisma.sql`source_id = ${input.sourceId}::uuid`);
  if (input.status !== undefined) filters.push(Prisma.sql`status = ${input.status}`);
  if (input.partyType !== undefined) filters.push(Prisma.sql`party_type = ${input.partyType}`);
  if (input.partyId !== undefined) filters.push(Prisma.sql`party_id = ${input.partyId}::uuid`);
  if (input.costCenterId !== undefined) filters.push(Prisma.sql`cost_center_id = ${input.costCenterId}::uuid`);
  // B-LEG-M12-08b-a (§3, t2-14) — "sem centro de custo" é IS NULL, nunca igualdade com texto ou UUID.
  if (input.withoutCostCenter === true) filters.push(Prisma.sql`cost_center_id IS NULL`);
  if (input.financialCategoryId !== undefined) filters.push(Prisma.sql`financial_category_id = ${input.financialCategoryId}::uuid`);
  if (input.originCategoryId !== undefined) filters.push(Prisma.sql`origin_category_id = ${input.originCategoryId}::uuid`);
  if (input.documentTypeId !== undefined) filters.push(Prisma.sql`document_type_id = ${input.documentTypeId}::uuid`);
  if (input.accountId !== undefined) filters.push(Prisma.sql`account_id = ${input.accountId}::uuid`);
  // B-SEG-FINANCEIRO-PATIO — recorte de pátio; título sem pátio fica de fora, e lista vazia não casa nada.
  if (input.yardIds !== undefined) filters.push(Prisma.sql`yard_id = ANY(${[...input.yardIds]}::uuid[])`);
  if (input.launchId !== undefined) filters.push(Prisma.sql`launch_id = ${input.launchId}::uuid`);
  if (input.partyName !== undefined) filters.push(Prisma.sql`${normalizedColumn("party_name")} LIKE ${likePattern(input.partyName)}`);
  // O documento do título continua pesquisável com ou sem acesso a nomes.
  if (input.search !== undefined) {
    const pattern = likePattern(input.search);
    const documentMatch = Prisma.sql`${normalizedColumn("document")} LIKE ${pattern}`;
    const matches = input.searchDocumentOnly ? [documentMatch]
      : [documentMatch, Prisma.sql`${normalizedColumn("party_name")} LIKE ${pattern}`];
    if (!input.searchDocumentOnly && input.view === undefined) {
      matches.push(Prisma.sql`${normalizedColumn("description")} LIKE ${pattern}`);
    }
    filters.push(Prisma.sql`(${Prisma.join(matches, " OR ")})`);
  }
  // B-LEG-M04-03a (R9) — o período da vista é a DATA CIVIL do vencimento, inclusivo nos dois limites.
  if (input.dueCivilFrom !== undefined) filters.push(Prisma.sql`${DUE_CIVIL_DATE} >= ${input.dueCivilFrom}`);
  if (input.dueCivilTo !== undefined) filters.push(Prisma.sql`${DUE_CIVIL_DATE} <= ${input.dueCivilTo}`);
  if (input.dueFrom !== undefined) filters.push(Prisma.sql`due_date >= ${input.dueFrom}`);
  if (input.dueTo !== undefined) filters.push(Prisma.sql`due_date <= ${input.dueTo}`);
  if (input.overdue !== undefined) {
    const today = deriveBusinessDate(new Date());
    if (input.overdue === true) {
      filters.push(Prisma.sql`${DUE_CIVIL_DATE} < ${today}`, Prisma.sql`status <> ALL(${[...NON_FINAL_EXCLUDED]}::text[])`);
    } else {
      filters.push(Prisma.sql`(${DUE_CIVIL_DATE} >= ${today} OR status = ANY(${[...NON_FINAL_EXCLUDED]}::text[]))`);
    }
  }
  if (filters.length === 0) filters.push(Prisma.sql`TRUE`);
  return filters;
}

function buildWhere(input: ListFinancialTitleInput): Prisma.FinancialTitleWhereInput {
  const now = new Date();
  const and: Prisma.FinancialTitleWhereInput[] = [];
  if (input.direction !== undefined) and.push({ direction: input.direction });
  // B-LEG-M04-02a (§3.1) — recorte por lados permitidos, aplicado no WHERE (itens E total).
  if (input.directions !== undefined) and.push({ direction: { in: [...input.directions] } });
  if (input.sourceTypes !== undefined) and.push({ source_type: { in: [...input.sourceTypes] } });
  if (input.sourceId !== undefined) and.push({ source_id: input.sourceId });
  if (input.status !== undefined) and.push({ status: input.status });
  if (input.partyType !== undefined) and.push({ party_type: input.partyType });
  if (input.partyId !== undefined) and.push({ party_id: input.partyId });
  if (input.costCenterId !== undefined) and.push({ cost_center_id: input.costCenterId });
  if (input.withoutCostCenter === true) and.push({ cost_center_id: null });
  if (input.financialCategoryId !== undefined) and.push({ financial_category_id: input.financialCategoryId });
  // B-LEG-M04-01 — filtro por caixa/conta de liquidação prevista (financeiro-001 "Caixa"; T-12).
  if (input.accountId !== undefined) and.push({ account_id: input.accountId });
  // B-SEG-FINANCEIRO-PATIO — recorte de pátio; título sem pátio fica de fora.
  if (input.yardIds !== undefined) and.push({ yard_id: { in: [...input.yardIds] } });
  // B-LEG-M04-02b (§3.6) — filtros novos da lista.
  if (input.launchId !== undefined) and.push({ launch_id: input.launchId });
  if (input.originCategoryId !== undefined) and.push({ origin_category_id: input.originCategoryId });
  if (input.documentTypeId !== undefined) and.push({ document_type_id: input.documentTypeId });
  if (input.dueFrom !== undefined) and.push({ due_date: { gte: input.dueFrom } });
  if (input.dueTo !== undefined) and.push({ due_date: { lte: input.dueTo } });
  // Como em civilDueDate, a meia-noite UTC de um vencimento antigo pertence ao dia gravado.
  if (input.dueCivilFrom !== undefined) {
    const utcMidnight = new Date(input.dueCivilFrom);
    const businessMidnight = parseBusinessDate(input.dueCivilFrom);
    and.push({ OR: [{ due_date: utcMidnight }, { due_date: { gte: businessMidnight } }] });
  }
  if (input.dueCivilTo !== undefined) {
    const nextUtcMidnight = new Date(input.dueCivilTo);
    nextUtcMidnight.setUTCDate(nextUtcMidnight.getUTCDate() + 1);
    const businessEnd = endOfBusinessDay(parseBusinessDate(input.dueCivilTo));
    and.push({ due_date: { lte: businessEnd, not: nextUtcMidnight } });
  }
  // B-LEG-M04-03a (R9) — overdue DERIVADO pela data CIVIL do vencimento: vencido = civil(due_date) antes
  // de hoje no fuso do negócio, com status não-final. Espelha isTitleOverdue (InMemory). Em filtro de
  // instante: `due < Y` (meia-noite BR de hoje) E `due <> X` (meia-noite UTC de hoje) — X é o único
  // instante dentro de `due < Y` cuja data civil é hoje (ramo da meia-noite UTC, R9).
  if (input.overdue !== undefined) {
    const today = deriveBusinessDate(now);
    const utcMidnight = new Date(`${today}T00:00:00.000Z`);
    const businessMidnight = parseBusinessDate(today);
    if (input.overdue === true) {
      and.push({ due_date: { lt: businessMidnight, not: utcMidnight }, status: { notIn: NON_FINAL_EXCLUDED } });
    } else {
      and.push({ OR: [{ due_date: { gte: businessMidnight } }, { due_date: utcMidnight }, { status: { in: NON_FINAL_EXCLUDED } }] });
    }
  }

  return {
    tenant_id: input.tenantId,
    ...(input.includeDeleted ? {} : { deleted_at: null }),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

export function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly direction: string;
  readonly party_type: string;
  readonly party_id: string | null;
  readonly party_name: string;
  readonly document: string | null;
  readonly category: string | null;
  readonly cost_center_id: string | null;
  readonly financial_category_id: string | null;
  readonly description: string | null;
  readonly amount: Prisma.Decimal;
  readonly currency: string;
  readonly issue_date: Date;
  readonly due_date: Date;
  readonly paid_amount: Prisma.Decimal;
  readonly abatement_amount: Prisma.Decimal;
  readonly status: string;
  readonly competencia: string;
  readonly account_id: string | null;
  readonly work_order_id: string | null;
  readonly service_quote_id: string | null;
  readonly source_type: string | null;
  readonly source_id: string | null;
  readonly source_installment: number | null;
  readonly parent_title_id: string | null;
  readonly yard_id: string | null;
  readonly client_action_id: string | null;
  // B-LEG-M04-02b — vínculo de parcela + origem + forma.
  readonly launch_id: string | null;
  readonly installment_number: number | null;
  readonly installment_total: number | null;
  readonly origin_category_id: string | null;
  readonly document_type_id: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
}): FinancialTitle {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    direction: record.direction,
    partyType: record.party_type,
    partyId: record.party_id ?? undefined,
    partyName: record.party_name,
    document: record.document ?? undefined,
    category: record.category ?? undefined,
    costCenterId: record.cost_center_id ?? undefined,
    financialCategoryId: record.financial_category_id ?? undefined,
    description: record.description ?? undefined,
    amount: Number(record.amount),
    currency: record.currency,
    issueDate: record.issue_date,
    dueDate: record.due_date,
    paidAmount: Number(record.paid_amount),
    abatementAmount: Number(record.abatement_amount),
    status: record.status,
    competencia: record.competencia,
    accountId: record.account_id ?? undefined,
    workOrderId: record.work_order_id ?? undefined,
    serviceQuoteId: record.service_quote_id ?? undefined,
    sourceType: record.source_type ?? undefined,
    sourceId: record.source_id ?? undefined,
    sourceInstallment: record.source_installment ?? undefined,
    parentTitleId: record.parent_title_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    clientActionId: record.client_action_id ?? undefined,
    launchId: record.launch_id ?? undefined,
    installmentNumber: record.installment_number ?? undefined,
    installmentTotal: record.installment_total ?? undefined,
    originCategoryId: record.origin_category_id ?? undefined,
    documentTypeId: record.document_type_id ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at ?? undefined,
  };
}

// P2003 (FK composta inválida — conta/OS inexistente ou de outro tenant). Nesta fatia só account_id é
// populado, então o alvo esperado é a conta; mapeia por target para robustez. O tenant sempre vem da claim.
function translatePersistenceError(error: unknown): unknown {
  // Ω4-3 (D-Ω4-C2) → B-SAN3-02 — o índice PARCIAL financial_titles_wo_direction_original_active_key (só existe no
  // SQL da migration 20260878000000) dispara P2002 no 2º ORIGINAL ativo da mesma OS+direção → 409 (rede da
  // idempotência; o nome mantém `wo_direction` e não contém `source`).
  // Ω4C PR-02 — financial_titles_source_direction_active_key dispara P2002 no 2º lançamento por origem →
  // 409 source_already_launched. Desambigua pelo alvo do índice (meta.target inclui "source").
  if (isPrismaError(error, "P2002")) {
    if (foreignKeyTarget(error).includes("source")) {
      return sourceAlreadyLaunchedError();
    }
    return workOrderAlreadyInvoicedError();
  }
  if (isPrismaError(error, "P2003")) {
    const target = foreignKeyTarget(error);
    // B-SAN3-02 (emenda v2.1, B1) — FK de 4 colunas do pai: 400 de referência inválida, testado ANTES do ramo
    // `work_order` (as colunas da FK nova contêm work_order_id).
    if (target.includes("parent")) {
      return invalidParentTitleReferenceError();
    }
    // B-LEG-M04-02b — FKs novas: origem (categoria), forma (DocumentType) e lançamento.
    if (target.includes("origin_category")) {
      return invalidOriginCategoryReferenceError();
    }
    if (target.includes("document_type")) {
      return invalidDocumentTypeReferenceError();
    }
    if (target.includes("work_order")) {
      return new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", "invalid_work_order_reference", "The referenced work order does not exist for this tenant.");
    }
    return invalidAccountReferenceError();
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

// B-SAN3-02 — leitura PROFUNDA do `meta`: no Prisma 7 + adapter-pg a identidade da constraint pode vir aninhada
// (`meta.driverAdapterError.cause.constraint`), e `String(objeto)` daria "[object Object]" — o ramo `parent` do
// P2003 (FK de 4 colunas) nunca casaria. JSON contém todos os valores-texto que a leitura rasa já via.
function foreignKeyTarget(error: unknown): string {
  const meta = (error as { readonly meta?: Record<string, unknown> }).meta ?? {};
  let flat: string;
  try {
    flat = JSON.stringify(meta) ?? "";
  } catch {
    flat = Object.values(meta).map((value) => String(value)).join(" ");
  }
  return flat.toLowerCase();
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
