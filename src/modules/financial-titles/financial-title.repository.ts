import { randomUUID } from "node:crypto";

import type {
  ChangeFinancialTitleStatusInput,
  CreateFinancialTitleInput,
  FinancialTitle,
  FinancialTitleListAggregate,
  DeleteFinancialTitleResult,
  GuardedTitlePaymentInput,
  ListFinancialTitleInput,
  ListFinancialTitleResult,
  UpdateFinancialTitleInput,
  UpdateFinancialTitleResult,
} from "./financial-title.types.js";
import { FinancialTitleError } from "./financial-title.types.js";
import { civilDueDate, isTitleOverdue, normalizeSearchText, roundMoney } from "./financial-title.validators.js";

export interface FinancialTitleRepository {
  create(input: CreateFinancialTitleInput): Promise<FinancialTitle>;
  list(input: ListFinancialTitleInput): Promise<ListFinancialTitleResult>;
  findById(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined>;
  // Ω4-3 (D-Ω4-C2) → B-SAN3-02 — título ORIGINAL ATIVO (deleted_at NULL E parent_title_id NULL) de uma OS+direção.
  // "Ativo" é exatamente o que o índice chama de ativo: o STATUS não entra (um original cancelado por status
  // continua sendo o original ativo). Sob o índice financial_titles_wo_direction_original_active_key há no
  // máximo UMA linha assim por (tenant, OS, direção) — leitura determinística sem ORDER BY. Sustenta a
  // decisão original × complementar do faturamento (a rede real do 2º original é o índice → P2002).
  findActiveByWorkOrder(tenantId: string, workOrderId: string, direction: string): Promise<FinancialTitle | undefined>;
  // Ω4C PR-02 (D-Ω4C-FIN-ORIGEM) — título ATIVO (deleted_at NULL) de uma fonte de frota (source_type+
  // source_id)+direção. Sustenta o PRE-CHECK de idempotência do lançamento por origem E o badge derivado
  // (findActiveBySource no GET). A rede real é o índice parcial financial_titles_source_direction_active_key.
  findActiveBySource(tenantId: string, sourceType: string, sourceId: string, direction: string): Promise<FinancialTitle | undefined>;
  update(input: UpdateFinancialTitleInput): Promise<UpdateFinancialTitleResult>;
  changeStatus(input: ChangeFinancialTitleStatusInput): Promise<FinancialTitle | undefined>;
  softDelete(tenantId: string, financialTitleId: string, deletedBy?: string): Promise<DeleteFinancialTitleResult>;
  // B-O6R-02 F3 (Ω6R-DIN-001) — leitura ESTÁVEL para CLASSIFICAR o erro quando o CAS casa 0 linhas
  // (distinguir 404 / title_cancelled / title_already_paid / overpayment sobre a tupla travada).
  // No Prisma é SELECT ... FOR UPDATE dentro da transação corrente; no InMemory é findById (o mutex
  // por tenant do runner de memória já serializa a unidade inteira).
  findByIdForUpdate(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined>;
  // B-O6R-02 F3 (Ω6R-DIN-001) — liquidação GUARDADA (CAS): incrementa paid_amount e deriva o status
  // ('paid' quando quita, senão 'partially_paid') num ÚNICO UPDATE condicional
  // (`status NOT IN ('paid','cancelled') AND paid_amount + X <= amount`). O perdedor da corrida
  // re-avalia o predicado contra a tupla nova e recebe undefined — DENTRO da mesma transação do
  // lançamento, o 422 do chamador aborta e o lançamento morre junto (zero órfão).
  applyPaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined>;
  // B-O6R-02 F4 (Ω6R-DIN-002) — estorno GUARDADO (CAS): decrementa paid_amount e recalcula o status
  // (`= 0 → open`, `0 < x < amount → partially_paid`) num ÚNICO UPDATE condicional
  // (`status IN ('paid','partially_paid') AND paid_amount - X >= 0`). undefined = título não
  // restaurável (deletado/estado legado) — o chamador aborta a unidade inteira (fail-closed).
  restorePaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined>;
  // B-LEG-M04-02b (§3.4/§3.5/E1-3) — os títulos de um lançamento (INCLUSIVE os excluídos logicamente,
  // em ordem de parcela; sustenta o replay), o título MAIS ANTIGO com a chave legada client_action_id
  // (janela E1-3: criados antes do merge) e o maior `document` PURAMENTE NUMÉRICO (^[0-9]{1,9}$) entre
  // os títulos não excluídos da organização e da direção (next-document; sem nenhum -> undefined).
  listByLaunch(tenantId: string, launchId: string): Promise<FinancialTitle[]>;
  findFirstByClientActionId(tenantId: string, actorUserId: string, clientActionId: string): Promise<FinancialTitle | undefined>;
  findMaxNumericDocument(tenantId: string, direction: string): Promise<string | undefined>;
  reset?(): void;
}

// B-LEG-M04-03a (R8) — contagem e somas do RECORTE INTEIRO da lista, pelo MESMO predicado do `list` e
// antes de limit/offset. Vive FORA de `FinancialTitleRepository` de propósito (mesmo desenho do
// `FinancialEntryAggregateReader` do Ω4-4): é leitura de relatório, e o embrulho de journal da unidade
// de trabalho (financial-uow) enumera os membros do contrato — a unidade nunca lista. Implementado pelo
// InMemory e pelo Prisma (com e sem RLS); o serviço FALHA FECHADO se a vista for pedida sem ele.
export interface FinancialTitleListAggregator {
  aggregate(input: ListFinancialTitleInput): Promise<FinancialTitleListAggregate>;
}

export function isFinancialTitleListAggregator(repository: unknown): repository is FinancialTitleListAggregator {
  return (
    typeof repository === "object" &&
    repository !== null &&
    typeof (repository as { readonly aggregate?: unknown }).aggregate === "function"
  );
}

// M2 (Ω4-6) — LAR ÚNICO do conjunto de status que BLOQUEIA escrita: {closing, closed}. Os dois
// isPeriodClosed (InMemory abaixo e Prisma em financial-title-prisma.repository.ts) e o re-check
// in-tx do DIN-008 (B-O6R-02) leem DESTA constante — a mesma verdade nunca vive em dois literais.
export const PERIOD_WRITE_BLOCKING_STATUSES = ["closing", "closed"] as const;

// CHOKEPOINT (D-Ω4-A3) — fonte da verdade do fechamento de período. Ω4-6 povoa a tabela (fechar/reabrir);
// a fiação é REAL: toda escrita de título/lançamento consulta isPeriodClosed.
export interface FinancialPeriodCloseRepository {
  isPeriodClosed(tenantId: string, period: string): Promise<boolean>;
  reset?(): void;
}

// Ω4-6 — LINHA COMPLETA do fechamento de período. O singleton InMemory (compartilhado pelo guard E pelo
// endpoint de Ω4-6) guarda o record inteiro; a definição vive AQUI (financial-titles é importado PELO módulo
// de fechamento, nunca o contrário → sem ciclo). `snapshot` é JSON opaco (o módulo de fechamento tipa como
// StoredSnapshot). `closingStartedAt` é reservado (defensivo/futuro; v1 nunca o escreve).
export type FinancialPeriodCloseRow = {
  id: string;
  tenantId: string;
  period: string;
  status: string;
  closedAt?: Date;
  closedBy?: string;
  reopenedAt?: Date;
  reopenedBy?: string;
  reopenReason?: string;
  closingStartedAt?: Date;
  snapshot?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export function titleNotFoundError(): FinancialTitleError {
  return new FinancialTitleError(404, "FINANCIAL_TITLE_NOT_FOUND", "title_not_found", "Financial title was not found.");
}

export function invalidAccountReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_account_reference",
    "The referenced financial account does not exist for this tenant.",
  );
}

export function invalidCostCenterReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_cost_center_reference",
    "The referenced cost center does not exist for this tenant or is inactive.",
  );
}

export function invalidFinancialCategoryReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_financial_category_reference",
    "The referenced financial category does not exist for this tenant or is inactive.",
  );
}

export function periodClosedError(competencia: string): FinancialTitleError {
  return new FinancialTitleError(
    422,
    "FINANCIAL_TITLE_UNPROCESSABLE",
    "period_closed",
    `The financial period ${competencia} is closed for new entries.`,
  );
}

// Ω4-4 — guards da LIQUIDAÇÃO (dinheiro entra/sai contra um título).
export function titleCancelledError(): FinancialTitleError {
  return new FinancialTitleError(422, "FINANCIAL_TITLE_UNPROCESSABLE", "title_cancelled", "A cancelled financial title cannot be settled.");
}

export function titleAlreadyPaidError(): FinancialTitleError {
  return new FinancialTitleError(422, "FINANCIAL_TITLE_UNPROCESSABLE", "title_already_paid", "This financial title is already fully paid.");
}

export function overpaymentError(): FinancialTitleError {
  return new FinancialTitleError(422, "FINANCIAL_TITLE_UNPROCESSABLE", "overpayment", "Payment amount exceeds the outstanding balance of the title.");
}

export function titleStatusConflictError(): FinancialTitleError {
  return new FinancialTitleError(
    409,
    "FINANCIAL_TITLE_CONFLICT",
    "title_status_conflict",
    "The financial title status changed concurrently; retry the operation.",
  );
}

export function amountBelowPaidError(): FinancialTitleError {
  return new FinancialTitleError(
    422,
    "FINANCIAL_TITLE_UNPROCESSABLE",
    "amount_below_paid",
    "The title amount cannot be lower than the amount already paid.",
  );
}

export function titleHasActiveAbatementError(): FinancialTitleError {
  return new FinancialTitleError(
    422,
    "FINANCIAL_TITLE_UNPROCESSABLE",
    "title_has_active_abatement",
    "The title amount cannot change while an abatement is active.",
  );
}

export function titleHasPaymentsError(): FinancialTitleError {
  return new FinancialTitleError(
    422,
    "FINANCIAL_TITLE_UNPROCESSABLE",
    "title_has_payments",
    "A financial title with payments must be reversed before it can be deleted.",
  );
}

// Ω4-3 (D-Ω4-C2) — rede do índice PARCIAL de idempotência: um 2º título ATIVO para a mesma OS+direção.
// 409 no nível do título; o módulo de faturamento traduz para `already_invoiced` na resposta da rota.
export function workOrderAlreadyInvoicedError(): FinancialTitleError {
  return new FinancialTitleError(
    409,
    "FINANCIAL_TITLE_CONFLICT",
    "work_order_already_invoiced",
    "An active financial title already exists for this work order and direction.",
  );
}

// B-SAN3-02 (emenda v2.1, B1/B5) — o pai de um título COMPLEMENTAR é inválido (de outra OS/direção, removido,
// ele próprio complementar, inexistente) ou a FK de 4 colunas recusou a referência. NÃO é conflito de negócio:
// é referência inválida, como o resto da tradução P2003 da casa (400). Inalcançável pelo produto — o
// faturamento só passa o pai que findActiveByWorkOrder devolveu —, é defesa contra bug, com o código certo.
export function invalidParentTitleReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_parent_title_reference",
    "The referenced parent title is not the active original title of this work order and direction.",
  );
}

// Ω4C PR-02 (D-Ω4C-FIN-ORIGEM) — rede do índice PARCIAL de idempotência por origem: um 2º título ATIVO
// para a mesma fonte (source_type+source_id)+direção. Espelha workOrderAlreadyInvoicedError. 409 no nível
// do título; a rota traduz para o badge "já lançado" (relançar exige retirar antes — delete lógico).
export function sourceAlreadyLaunchedError(): FinancialTitleError {
  return new FinancialTitleError(
    409,
    "FINANCIAL_TITLE_CONFLICT",
    "source_already_launched",
    "An active accounts-payable title already exists for this source and direction.",
  );
}

// B-LEG-M04-02b (§3.4/§3.6) — referência de ORIGEM inválida: categoria inexistente, não visível à
// organização, inativa ou de kind diferente de ORIGEM. Rede da FK simples + validação do serviço.
export function invalidOriginCategoryReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_origin_category_reference",
    "The referenced origin category does not exist, is not visible to this organization, is inactive, or is not an origin category.",
  );
}

// B-LEG-M04-02b (§3.6) — referência de FORMA DE PAGAMENTO prevista inválida: DocumentType inexistente
// na organização ou inativo. Rede da FK composta (tenant_id, document_type_id) + validação do serviço.
export function invalidDocumentTypeReferenceError(): FinancialTitleError {
  return new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_document_type_reference",
    "The referenced document type does not exist for this organization or is inactive.",
  );
}

export class InMemoryFinancialTitleRepository implements FinancialTitleRepository, FinancialTitleListAggregator {
  private readonly titles = new Map<string, FinancialTitle>();

  async create(input: CreateFinancialTitleInput): Promise<FinancialTitle> {
    // Ω4-3 (D-Ω4-C2) → B-SAN3-02 — SIMULA o índice PARCIAL do Postgres financial_titles_wo_direction_original_active_key
    // (unique tenant+work_order+direction WHERE deleted_at IS NULL AND work_order_id IS NOT NULL AND
    // parent_title_id IS NULL): rejeita um 2º ORIGINAL ativo da mesma OS+direção; COMPLEMENTARES (parentTitleId
    // setado) ficam fora do predicado. Só o caminho de faturamento popula workOrderId/parentTitleId.
    if (
      input.workOrderId &&
      !input.parentTitleId &&
      (await this.findActiveByWorkOrder(input.tenantId, input.workOrderId, input.direction))
    ) {
      throw workOrderAlreadyInvoicedError();
    }

    // Ω4C PR-02 → B-FROTA-INTERLIGADA F4-SEGURO — SIMULA os DOIS índices PARCIAIS de idempotência por
    // origem da migration 20270118140000 (substituiu financial_titles_source_direction_active_key):
    // financial_titles_source_single_active_key (título SEM parcela: unique tenant+source_type+source_id+
    // direction WHERE deleted_at IS NULL AND source_id IS NOT NULL AND source_installment IS NULL) e
    // financial_titles_source_installment_active_key (a mesma chave + source_installment, PARA títulos com
    // parcela). Um 2º título ATIVO da mesma fonte+direção+parcela é rejeitado; retirar (delete lógico)
    // libera relançar. A mistura título único + agenda segue barrada no APLICATIVO (pré-checa de zero
    // títulos ativos na transação do lançamento e no createForSource).
    if (input.sourceId && input.sourceType) {
      const clash = [...this.titles.values()].find(
        (title) =>
          title.tenantId === input.tenantId &&
          title.sourceType === input.sourceType &&
          title.sourceId === input.sourceId &&
          title.direction === input.direction &&
          title.deletedAt == null &&
          (title.sourceInstallment ?? null) === (input.sourceInstallment ?? null),
      );
      if (clash) throw sourceAlreadyLaunchedError();
    }

    const now = new Date();
    const title: FinancialTitle = {
      ...input,
      id: randomUUID(),
      // paid_amount nasce SEMPRE 0 (dirigido por pagamentos no Ω4-4). work_order_id vem do faturamento
      // (Ω4-3, createForWorkOrder); service_quote_id ainda NÃO tem caminho de escrita (sempre undefined).
      // source_type/source_id vêm do lançamento por origem (Ω4C PR-02, createForSource).
      paidAmount: 0,
      abatementAmount: 0,
      workOrderId: input.workOrderId,
      serviceQuoteId: undefined,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceInstallment: input.sourceInstallment,
      parentTitleId: input.parentTitleId,
      createdAt: now,
      updatedAt: now,
      deletedAt: undefined,
    };
    this.titles.set(title.id, title);
    return title;
  }

  async findActiveByWorkOrder(tenantId: string, workOrderId: string, direction: string): Promise<FinancialTitle | undefined> {
    return [...this.titles.values()].find(
      (title) =>
        title.tenantId === tenantId &&
        title.workOrderId === workOrderId &&
        title.direction === direction &&
        title.parentTitleId == null &&
        title.deletedAt == null,
    );
  }

  async findActiveBySource(
    tenantId: string,
    sourceType: string,
    sourceId: string,
    direction: string,
  ): Promise<FinancialTitle | undefined> {
    return [...this.titles.values()].find(
      (title) =>
        title.tenantId === tenantId &&
        title.sourceType === sourceType &&
        title.sourceId === sourceId &&
        title.direction === direction &&
        title.deletedAt == null,
    );
  }

  // B-LEG-M04-02b — títulos do lançamento em ordem de parcela (inclui excluídos: o replay mostra
  // active=false). Desempate por id, como o sorted() da casa.
  async listByLaunch(tenantId: string, launchId: string): Promise<FinancialTitle[]> {
    return [...this.titles.values()]
      .filter((title) => title.tenantId === tenantId && title.launchId === launchId)
      .sort((left, right) => (left.installmentNumber ?? 0) - (right.installmentNumber ?? 0) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }

  // E1-3 — janela da chave legada: o título MAIS ANTIGO DAQUELE ator com a mesma client_action_id
  // (criado antes do merge; N-1 podia ter duplicado — devolve o primeiro do ator, determinístico).
  async findFirstByClientActionId(tenantId: string, actorUserId: string, clientActionId: string): Promise<FinancialTitle | undefined> {
    return [...this.titles.values()]
      .filter((title) => title.tenantId === tenantId && title.createdBy === actorUserId && title.clientActionId === clientActionId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))[0];
  }

  // §3.4 — next-document: o maior document PURAMENTE NUMÉRICO entre os títulos não excluídos da
  // organização e da direção (espelho do WHERE regex do Prisma).
  async findMaxNumericDocument(tenantId: string, direction: string): Promise<string | undefined> {
    const numericPattern = /^[0-9]{1,9}$/;
    let max: bigint | undefined;
    let maxDocument: string | undefined;
    for (const title of this.titles.values()) {
      if (title.tenantId !== tenantId || title.direction !== direction || title.deletedAt != null) continue;
      const document = title.document;
      if (document === undefined || !numericPattern.test(document)) continue;
      const value = BigInt(document);
      if (max === undefined || value > max) {
        max = value;
        maxDocument = document;
      }
    }
    return maxDocument;
  }

  // Ω4-6 — leitura ESTREITA por competência (títulos ATIVOS do tenant nessa competência) que alimenta o
  // snapshot de fechamento. tenant_id filtrado EXPLICITAMENTE (g/ataque), não só por confiança em camada acima.
  async findByCompetencia(tenantId: string, competencia: string): Promise<FinancialTitle[]> {
    return [...this.titles.values()].filter(
      (title) => title.tenantId === tenantId && title.competencia === competencia && title.deletedAt == null,
    );
  }

  // B-LEG-M04-03a (R8) — o PREDICADO ÚNICO da lista: linhas, contagem e somas saem daqui, com e sem
  // vista. Mudar um filtro aqui muda os dois (é o que impede o total de divergir das linhas).
  private matches(title: FinancialTitle, input: ListFinancialTitleInput, now: Date): boolean {
    if (title.tenantId !== input.tenantId) return false;
    if (!input.includeDeleted && title.deletedAt != null) return false;
    // B-LEG-M04-03a (§5.1) — a vista traz as situações de aberto (o serviço as resolve; nunca o corpo).
    if (input.statuses !== undefined && !input.statuses.includes(title.status)) return false;
    if (input.direction !== undefined && title.direction !== input.direction) return false;
    // B-LEG-M04-02a (§3.1) — recorte por lados permitidos: vale nas linhas E no total.
    if (input.directions !== undefined && !input.directions.includes(title.direction)) return false;
    if (input.sourceTypes !== undefined && (title.sourceType === undefined || !input.sourceTypes.includes(title.sourceType))) return false;
    if (input.sourceId !== undefined && title.sourceId !== input.sourceId) return false;
    if (input.status !== undefined && title.status !== input.status) return false;
    if (input.partyType !== undefined && title.partyType !== input.partyType) return false;
    if (input.costCenterId !== undefined && title.costCenterId !== input.costCenterId) return false;
    // B-LEG-M12-08b-a (§3) — o espelho do cost_center_id IS NULL do SQL.
    if (input.withoutCostCenter === true && title.costCenterId !== undefined) return false;
    if (input.financialCategoryId !== undefined && title.financialCategoryId !== input.financialCategoryId) return false;
    if (input.accountId !== undefined && title.accountId !== input.accountId) return false;
    // B-SEG-FINANCEIRO-PATIO — recorte de pátio; título sem pátio fica de fora.
    if (input.yardIds !== undefined && (title.yardId === undefined || !input.yardIds.includes(title.yardId))) return false;
    // B-LEG-M04-02b (§3.6) — filtros novos da lista.
    if (input.launchId !== undefined && title.launchId !== input.launchId) return false;
    if (input.originCategoryId !== undefined && title.originCategoryId !== input.originCategoryId) return false;
    if (input.documentTypeId !== undefined && title.documentTypeId !== input.documentTypeId) return false;
    // B-LEG-M04-03a (§5.1) — pessoa e busca livre NORMALIZADAS (sem acento, sem maiúsculas): o mesmo
    // efeito do translate(...) do SQL. `search` procura no documento, nome ou descrição conforme o acesso.
    if (input.partyId !== undefined && title.partyId !== input.partyId) return false;
    if (input.partyName !== undefined && !normalizeSearchText(title.partyName).includes(normalizeSearchText(input.partyName))) return false;
    if (input.search !== undefined) {
      const needle = normalizeSearchText(input.search);
      const fields = input.searchDocumentOnly ? [title.document] : [title.document, title.partyName];
      if (!input.searchDocumentOnly && input.view === undefined) fields.push(title.description);
      if (!fields.some((value) => normalizeSearchText(value ?? "").includes(needle))) return false;
    }
    if (input.overdue !== undefined && isTitleOverdue(title.status, title.dueDate, now) !== input.overdue) return false;
    if (input.dueFrom !== undefined && title.dueDate.getTime() < input.dueFrom.getTime()) return false;
    if (input.dueTo !== undefined && title.dueDate.getTime() > input.dueTo.getTime()) return false;
    // B-LEG-M04-03a (R9) — o período da vista é a DATA CIVIL do vencimento, inclusivo nos dois limites.
    if (input.dueCivilFrom !== undefined && civilDueDate(title.dueDate) < input.dueCivilFrom) return false;
    if (input.dueCivilTo !== undefined && civilDueDate(title.dueDate) > input.dueCivilTo) return false;
    return true;
  }

  // B-LEG-M04-03a (§5.1, R9) — a vista de aberto ordena pela DATA CIVIL do vencimento, crescente
  // (desempate por id decrescente): a mesma expressão do ORDER BY do SQL, para as duas implementações
  // devolverem a mesma ordem. Sem vista, a ordem de sempre (criação decrescente).
  private sortedFor(input: ListFinancialTitleInput): FinancialTitle[] {
    const rows = this.sorted();
    if (input.view === undefined) return rows;
    return rows.sort((left, right) => {
      const leftCivil = civilDueDate(left.dueDate);
      const rightCivil = civilDueDate(right.dueDate);
      if (leftCivil !== rightCivil) return leftCivil < rightCivil ? -1 : 1;
      return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
    });
  }

  async list(input: ListFinancialTitleInput): Promise<ListFinancialTitleResult> {
    const now = new Date();
    const filtered = this.sortedFor(input).filter((title) => this.matches(title, input, now));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  // B-LEG-M04-03a (R8) — totais do recorte inteiro, em centavos (R1), pelo MESMO `matches` do list.
  async aggregate(input: ListFinancialTitleInput): Promise<FinancialTitleListAggregate> {
    const now = new Date();
    let count = 0;
    let amountCents = 0;
    let paidCents = 0;
    let abatementCents = 0;
    for (const title of this.titles.values()) {
      if (!this.matches(title, input, now)) continue;
      count += 1;
      amountCents += Math.round(title.amount * 100);
      paidCents += Math.round(title.paidAmount * 100);
      abatementCents += Math.round(title.abatementAmount * 100);
    }
    return {
      count,
      amountCents,
      paidCents,
      ...(abatementCents !== 0 ? { abatementCents } : {}),
      balanceCents: amountCents - paidCents - abatementCents,
    };
  }

  async findById(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    const title = this.titles.get(financialTitleId);
    return title?.tenantId === tenantId ? title : undefined;
  }

  async update(input: UpdateFinancialTitleInput): Promise<UpdateFinancialTitleResult> {
    const current = await this.findById(input.tenantId, input.financialTitleId);
    // PATCH em título deletado → trata como inexistente (→404), simétrico ao re-delete (lição M1 do Ω4-1).
    if (!current || current.deletedAt != null) return { outcome: "not_found" };
    if (input.amount !== undefined && current.abatementAmount > 0) {
      return { outcome: "title_has_active_abatement" };
    }
    if (input.amount !== undefined && current.paidAmount > input.amount) {
      return { outcome: "amount_below_paid" };
    }

    const updated: FinancialTitle = {
      ...current,
      ...definedFields({
        partyType: input.partyType,
        partyId: input.partyId,
        partyName: input.partyName,
        costCenterId: input.costCenterId,
        financialCategoryId: input.financialCategoryId,
        amount: input.amount,
        issueDate: input.issueDate,
        competencia: input.competencia,
        dueDate: input.dueDate,
        accountId: input.accountId,
        // B-LEG-M04-02b (§3.6) — origem e forma editáveis (ausente = não muda).
        originCategoryId: input.originCategoryId,
        documentTypeId: input.documentTypeId,
        updatedBy: input.updatedBy,
      }),
      document: input.document === undefined ? current.document : (input.document ?? undefined),
      category: input.category === undefined ? current.category : (input.category ?? undefined),
      description: input.description === undefined ? current.description : (input.description ?? undefined),
      ...(input.amount !== undefined && current.paidAmount > 0
        ? { status: current.paidAmount === input.amount ? "paid" : "partially_paid" }
        : {}),
      updatedAt: new Date(),
    };
    this.titles.set(updated.id, updated);
    return { outcome: "updated", title: updated };
  }

  async changeStatus(input: ChangeFinancialTitleStatusInput): Promise<FinancialTitle | undefined> {
    const current = this.titles.get(input.financialTitleId);
    if (!current || current.tenantId !== input.tenantId || current.deletedAt != null) return undefined;
    if (current.status !== input.fromStatus) return undefined;

    const updated: FinancialTitle = {
      ...current,
      status: input.status,
      ...(input.updatedBy !== undefined ? { updatedBy: input.updatedBy } : {}),
      updatedAt: new Date(),
    };
    this.titles.set(updated.id, updated);
    return updated;
  }

  // B-O6R-02 F3 — no InMemory a leitura "estável" é o próprio findById: o mutex por tenant do runner
  // de memória (financial-uow) serializa a unidade inteira, então não existe tupla mudando por baixo.
  async findByIdForUpdate(tenantId: string, financialTitleId: string): Promise<FinancialTitle | undefined> {
    return this.findById(tenantId, financialTitleId);
  }

  // B-O6R-02 F3 — CAS da liquidação (espelho do UPDATE condicional do Prisma): o predicado inteiro é
  // avaliado SINCRONAMENTE contra a linha atual (sem await entre leitura e escrita) e o não-casamento
  // devolve undefined — mesma semântica de "0 linhas" do Postgres.
  async applyPaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    const current = this.titles.get(input.financialTitleId);
    if (!current || current.tenantId !== input.tenantId || current.deletedAt != null) return undefined;
    if (current.status === "paid" || current.status === "cancelled") return undefined;
    const newPaid = roundMoney(current.paidAmount + input.amount);
    const newAbatement = roundMoney(current.abatementAmount + (input.abatementAmount ?? 0));
    if (newPaid + newAbatement > current.amount) return undefined;
    if ((input.abatementAmount ?? 0) > 0 && newPaid + newAbatement !== current.amount) return undefined;

    const updated: FinancialTitle = {
      ...current,
      paidAmount: newPaid,
      abatementAmount: newAbatement,
      ...(input.abatementOrigin === "legacy" && newAbatement > 0 ? { legacyDifference: true as const } : {}),
      status: newPaid + newAbatement >= current.amount ? "paid" : "partially_paid",
      ...(input.updatedBy !== undefined ? { updatedBy: input.updatedBy } : {}),
      updatedAt: new Date(),
    };
    this.titles.set(updated.id, updated);
    return updated;
  }

  // B-O6R-02 F4 — CAS do estorno (espelho do UPDATE condicional do Prisma): só título com pagamento
  // (paid/partially_paid — a máquina de status garante que cancelled nunca tem paid_amount > 0) e com
  // saldo suficiente para devolver; `= 0 → open`, parcial → partially_paid.
  async restorePaymentGuarded(input: GuardedTitlePaymentInput): Promise<FinancialTitle | undefined> {
    const current = this.titles.get(input.financialTitleId);
    if (!current || current.tenantId !== input.tenantId || current.deletedAt != null) return undefined;
    if (current.status !== "paid" && current.status !== "partially_paid") return undefined;
    const newPaid = roundMoney(current.paidAmount - input.amount);
    const abatementAmount = input.abatementAmount ?? 0;
    if (abatementAmount === 0 && current.abatementAmount !== 0) return undefined;
    const newAbatement = roundMoney(current.abatementAmount - abatementAmount);
    if (newPaid < 0 || newAbatement < 0) return undefined;

    const updated: FinancialTitle = {
      ...current,
      paidAmount: newPaid,
      abatementAmount: newAbatement,
      status: newPaid + newAbatement <= 0 ? "open" : "partially_paid",
      ...(input.updatedBy !== undefined ? { updatedBy: input.updatedBy } : {}),
      updatedAt: new Date(),
    };
    this.titles.set(updated.id, updated);
    return updated;
  }

  async softDelete(tenantId: string, financialTitleId: string, deletedBy?: string): Promise<DeleteFinancialTitleResult> {
    const current = await this.findById(tenantId, financialTitleId);
    // Já deletado → trata como inexistente (re-delete → 404).
    if (!current || current.deletedAt != null) return { outcome: "not_found" };
    if (current.paidAmount > 0) return { outcome: "title_has_payments" };

    const removed: FinancialTitle = {
      ...current,
      ...(deletedBy !== undefined ? { updatedBy: deletedBy } : {}),
      updatedAt: new Date(),
      deletedAt: new Date(),
    };
    this.titles.set(removed.id, removed);
    return { outcome: "deleted", title: removed };
  }

  reset(): void {
    this.titles.clear();
  }

  // B-O6R-02 — par snapshot/restore do UNDO-LOG do runner de memória (financial-uow). Dublê honesto:
  // NÃO é evidência de atomicidade (a prova real é a suíte -db contra Postgres); existe só para o
  // rollback dos fluxos multi-write manter as provas de memória vivas. Escopo por tenant, cópia rasa
  // por linha (as linhas são tratadas como imutáveis pelos writers InMemory — sempre `set` de objeto novo).
  snapshotTenantForUow(tenantId: string): FinancialTitle[] {
    return [...this.titles.values()].filter((title) => title.tenantId === tenantId).map((title) => ({ ...title }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly FinancialTitle[]): void {
    for (const [id, title] of [...this.titles]) {
      if (title.tenantId === tenantId) this.titles.delete(id);
    }
    for (const row of rows) this.titles.set(row.id, { ...row });
  }

  private sorted(): FinancialTitle[] {
    // Desempate por id quando created_at empata (mesmo ms): paginação determinística e paridade com o
    // Postgres (que sem desempate devolve ordem arbitrária). Espelha o InMemory do Ω4-1.
    return [...this.titles.values()].sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
    );
  }
}

export class InMemoryFinancialPeriodCloseRepository implements FinancialPeriodCloseRepository {
  // Ω4-6 — o Map guarda a LINHA COMPLETA (antes era só o status). setPeriodStatus segue fazendo upsert só do
  // status → os testes existentes continuam válidos; e o guard passa a ler o record inteiro.
  private readonly closes = new Map<string, FinancialPeriodCloseRow>();

  // M2 (Ω4-6) — {closing, closed} bloqueiam a escrita; {open, reopened} liberam. reconcile NÃO chama o guard
  // (financial-entry.service.ts) → fica exento por construção mesmo com o período fechado.
  async isPeriodClosed(tenantId: string, period: string): Promise<boolean> {
    const row = this.closes.get(closeKey(tenantId, period));
    return row != null && (PERIOD_WRITE_BLOCKING_STATUSES as readonly string[]).includes(row.status);
  }

  // Helper (testes + fiação do Ω4-6): registra SÓ o status de fechamento de uma competência do tenant (upsert).
  setPeriodStatus(tenantId: string, period: string, status: string): void {
    const key = closeKey(tenantId, period);
    const existing = this.closes.get(key);
    const now = new Date();
    if (existing) {
      this.closes.set(key, { ...existing, status, updatedAt: now });
      return;
    }
    this.closes.set(key, { id: randomUUID(), tenantId, period, status, createdAt: now, updatedAt: now });
  }

  // Ω4-6 STORE — find/create/update/list da linha de fechamento (o módulo financial-period-closes delega a
  // este singleton para compartilhar UM estado com o guard).
  findRow(tenantId: string, period: string): FinancialPeriodCloseRow | undefined {
    return this.closes.get(closeKey(tenantId, period));
  }

  createRow(row: FinancialPeriodCloseRow): FinancialPeriodCloseRow {
    this.closes.set(closeKey(row.tenantId, row.period), row);
    return row;
  }

  updateRow(row: FinancialPeriodCloseRow): FinancialPeriodCloseRow {
    this.closes.set(closeKey(row.tenantId, row.period), row);
    return row;
  }

  listRows(tenantId: string): FinancialPeriodCloseRow[] {
    return [...this.closes.values()]
      .filter((row) => row.tenantId === tenantId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
  }

  reset(): void {
    this.closes.clear();
  }
}

function closeKey(tenantId: string, period: string): string {
  return `${tenantId}:${period}`;
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
