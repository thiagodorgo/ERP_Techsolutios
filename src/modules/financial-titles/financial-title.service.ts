import { env } from "../../config/env.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import { getMemoryCostCenterRepositoryForTests, getMemoryFinancialCategoryRepositoryForTests } from "../registry/financial-classifications/index.js";
import {
  createDefaultFinancialUnitOfWork,
  type FinancialUowContext,
  type FinancialUowResolver,
} from "../financial-uow/index.js";
import {
  InMemoryFinancialPeriodCloseRepository,
  InMemoryFinancialTitleRepository,
  amountBelowPaidError,
  invalidAccountReferenceError,
  invalidCostCenterReferenceError,
  invalidFinancialCategoryReferenceError,
  invalidParentTitleReferenceError,
  overpaymentError,
  periodClosedError,
  titleAlreadyPaidError,
  titleCancelledError,
  titleHasPaymentsError,
  titleNotFoundError,
  titleStatusConflictError,
  type FinancialPeriodCloseRepository,
  type FinancialTitleRepository,
} from "./financial-title.repository.js";
import { createDefaultChequePendingReader, type ChequePendingReader } from "./cheque-pending-reader.js";
import { allowedTitleDirections, assertTitleDirection, directionForbiddenError } from "./financial-title.access.js";
import {
  createDefaultPartyBridge,
  invalidPartyReferenceError,
  invalidQuickPartyTypeError,
  partyConflictError,
  quickPartyPermissionError,
  RepoPartyBridge,
  type PartyBridge,
} from "./financial-title-party-bridge.js";
import { FinancialTitleError } from "./financial-title.types.js";
import type {
  CreateFinancialTitleForSourceInput,
  CreateFinancialTitleForWorkOrderInput,
  CreateFinancialTitleInput,
  FinancialTitle,
  FinancialTitleActorContext,
  ListFinancialTitleInput,
  ListFinancialTitleResult,
  PartyBridgeResult,
} from "./financial-title.types.js";
import {
  assertStatusTransition,
  deriveCompetencia,
  parseAmount,
  parseCurrency,
  parseDirection,
  parseDueDate,
  parseFilterToken,
  parseInitialStatus,
  parseIssueDate,
  parseLimit,
  parseOffset,
  parseOptionalCategory,
  parseOptionalClientActionId,
  parseOptionalDescription,
  parseOptionalDocument,
  parseOptionalFilterDate,
  parseOptionalUuid,
  parsePartyName,
  parsePartyType,
  parseQuickPartyPayload,
  parseRequiredUuid,
  parseSourceType,
  parseTargetStatus,
  readOptionalBoolean,
  roundMoney,
} from "./financial-title.validators.js";

type RawRecord = Record<string, unknown>;

// account_id é validado por FK composta (tenant_id, account_id) → financial_accounts(tenant_id, id).
// No caminho Prisma a FK é a autoridade (P2003 → 400 invalid_account_reference); no InMemory o resolver
// consulta o repositório de Contas (surrogate da FK). Retorna true se existir uma conta do tenant.
export type AccountResolver = (tenantId: string, accountId: string) => Promise<boolean>;

// B-LEG-M12-08 — valida a referência de classificação (lista fechada): o centro de custo tem de ser
// ativo do tenant; a categoria, ativa e visível (global OU do tenant).
export type FinancialClassificationResolver = {
  costCenter: (tenantId: string, costCenterId: string) => Promise<boolean>;
  financialCategory: (tenantId: string, financialCategoryId: string) => Promise<boolean>;
};

export class FinancialTitleService {
  constructor(
    private readonly repository: FinancialTitleRepository,
    private readonly periodCloseRepository: FinancialPeriodCloseRepository,
    private readonly accountResolver: AccountResolver,
    // B-SAN3-02 (D3) — porta de Unit of Work: o createForWorkOrder legado DELEGA à variante da unidade numa
    // unidade própria (uma receita só). Default = o resolver por env, como o FinancialEntryService.
    private readonly resolveUow: FinancialUowResolver = createDefaultFinancialUnitOfWork,
    private readonly classificationResolver: FinancialClassificationResolver = permissiveClassificationResolver,
    // B-LEG-M04-01 — ponte determinística pessoa→título (vínculo party_id + cadastro rápido `party`).
    private readonly partyBridgeResolver: () => Promise<PartyBridge> = createDefaultPartyBridge,
  ) {}

  async list(actor: FinancialTitleActorContext, query: RawRecord): Promise<ListFinancialTitleResult> {
    // B-LEG-M04-02a (§3.1) — o lado pedido e não permitido é 403; sem lado pedido, a lista vem só dos
    // lados que o ator pode (itens E total). Quem tem a chave geral continua vendo os dois.
    const directions = allowedTitleDirections(actor, "read");
    const requestedDirection = parseFilterToken(query.direction);
    if (requestedDirection !== undefined && !(directions as readonly string[]).includes(requestedDirection)) {
      throw directionForbiddenError();
    }
    const input: ListFinancialTitleInput = {
      tenantId: actor.tenantId,
      includeDeleted: readOptionalBoolean(query.include_deleted ?? query.includeDeleted, "includeDeleted") ?? false,
      direction: requestedDirection,
      ...(directions.length < 2 ? { directions } : {}),
      status: parseFilterToken(query.status),
      partyType: parseFilterToken(query.party_type ?? query.partyType),
      costCenterId: parseFilterToken(query.cost_center_id ?? query.costCenterId),
      financialCategoryId: parseFilterToken(query.financial_category_id ?? query.financialCategoryId),
      accountId: parseFilterToken(query.account_id ?? query.accountId),
      overdue: readOptionalBoolean(query.overdue, "overdue"),
      dueFrom: parseOptionalFilterDate(query.from ?? query.dueFrom),
      dueTo: parseOptionalFilterDate(query.to ?? query.dueTo),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: FinancialTitleActorContext, body: RawRecord): Promise<FinancialTitle> {
    // B-LEG-M04-01 — cadastro rápido de pessoa no ato (campo `party`): cria/reusa o cliente/fornecedor e
    // vincula o título na mesma operação, devolvendo a entidade (createWithParty). Sem `party`, fluxo normal.
    if (body.party !== undefined && body.party !== null) {
      return (await this.createWithParty(actor, body)).title;
    }
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const input = await this.buildCreateInput(actor, body);
    // B-LEG-M04-01 — VÍNCULO determinístico: party_id informado tem de existir no tenant como o party_type
    // declarado (customer/supplier). party_type=other segue polimórfico (sem alvo cadastrado). A checagem
    // roda DEPOIS do chokepoint de período (mesma precedência do fluxo original) e ANTES de gravar.
    if (input.partyId !== undefined && (input.partyType === "customer" || input.partyType === "supplier")) {
      const bridge = await this.partyBridgeResolver();
      if (!(await bridge.exists(actor.tenantId, input.partyType, input.partyId))) {
        throw invalidPartyReferenceError();
      }
    }
    return this.repository.create(input);
  }

  // B-LEG-M04-01 — cadastro rápido preserva o formulário em curso: o payload `party` cria (ou reusa por
  // documento EXATO) a pessoa no módulo alvo e o título nasce vinculado (party_id/party_name snapshot).
  // O backend exige create E read do módulo da pessoa (customers/suppliers): o reuso por documento LÊ o
  // cadastro existente, então read é necessário mesmo sem documento no payload; quem não lê a pessoa
  // direto também não pode obtê-la de volta pelo atalho. Não escalonamos: quem não cria a pessoa direto
  // também não cria pelo atalho.
  // Toda a validação do título (referências + período fechado) roda ANTES de criar a pessoa: competência
  // fechada não deixa cadastro órfão. Reuso por documento torna a re-tentativa idempotente (sem duplicar).
  async createWithParty(actor: FinancialTitleActorContext, body: RawRecord): Promise<{ title: FinancialTitle; party: PartyBridgeResult }> {
    const partyType = parsePartyType(body.party_type ?? body.partyType);
    if (partyType !== "customer" && partyType !== "supplier") {
      throw invalidQuickPartyTypeError();
    }
    const requiredPermissions =
      partyType === "customer" ? (["customers:read", "customers:create"] as const) : (["suppliers:read", "suppliers:create"] as const);
    for (const requiredPermission of requiredPermissions) {
      if (!actor.permissions.includes(requiredPermission)) {
        throw quickPartyPermissionError(requiredPermission);
      }
    }
    if (body.party_id !== undefined || body.partyId !== undefined) {
      throw partyConflictError();
    }
    const payload = parseQuickPartyPayload(body.party, partyType);
    // Valida o título inteiro (inclui o CHOKEPOINT de período) com o nome do payload como snapshot provisório.
    const input = await this.buildCreateInput(actor, body, { partyType, partyName: payload.name });
    // A-02 — pessoa e título na MESMA unidade de trabalho tenant-scoped: qualquer falha posterior
    // (inclusive a FK de conta no banco, que só falha depois da pessoa) desfaz a pessoa criada. A ponte é
    // montada a partir dos repositórios do contexto da unidade — nunca dos wrappers RLS, que abririam
    // transações independentes. O período é rechecado DENTRO da unidade (DIN-008); a validação antecipada
    // acima continua só para erro de entrada, sem ser tratada como rollback.
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      await ctx.assertPeriodOpenShared(input.competencia, periodClosedError);
      const bridge = new RepoPartyBridge(ctx.customers, ctx.suppliers);
      const party = await bridge.resolveOrCreate(actor.tenantId, partyType, payload, actor.userId);
      const title = await ctx.titles.create({ ...input, partyId: party.id, partyName: party.name });
      return { title, party };
    });
  }

  // Parser compartilhado do create/createWithParty: valida referências (conta/centro/categoria) e o
  // CHOKEPOINT de período ANTES de montar o input. `overrides` injeta party_type/party_name do cadastro
  // rápido (o corpo não traz party_name nesse fluxo); sem overrides, lê tudo do corpo como no fluxo normal.
  private async buildCreateInput(
    actor: FinancialTitleActorContext,
    body: RawRecord,
    overrides: { partyType?: string; partyName?: string } = {},
  ): Promise<CreateFinancialTitleInput> {
    // B-LEG-M04-02a (§3.1) — a direção do corpo decide o lado exigido. Vale para o lançamento simples e
    // para o cadastro rápido (`createWithParty`), ANTES de qualquer gravação ou cadastro de pessoa.
    const direction = parseDirection(body.direction);
    assertTitleDirection(actor, "create", direction);
    const issueDate = parseIssueDate(body.issue_date ?? body.issueDate);
    const competencia = deriveCompetencia(issueDate);
    const accountId = parseOptionalUuid(body.account_id ?? body.accountId, "accountId");
    if (accountId !== undefined && !(await this.accountResolver(actor.tenantId, accountId))) {
      throw invalidAccountReferenceError();
    }
    const costCenterId = parseOptionalUuid(body.cost_center_id ?? body.costCenterId, "costCenterId");
    if (costCenterId !== undefined && !(await this.classificationResolver.costCenter(actor.tenantId, costCenterId))) {
      throw invalidCostCenterReferenceError();
    }
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    if (financialCategoryId !== undefined && !(await this.classificationResolver.financialCategory(actor.tenantId, financialCategoryId))) {
      throw invalidFinancialCategoryReferenceError();
    }

    // CHOKEPOINT — toda escrita atravessa ANTES de gravar (competência fechada → 422 period_closed).
    await this.assertPeriodOpen(actor.tenantId, competencia);

    return {
      tenantId: actor.tenantId,
      direction,
      partyType: overrides.partyType ?? parsePartyType(body.party_type ?? body.partyType),
      partyId: parseOptionalUuid(body.party_id ?? body.partyId, "partyId"),
      partyName: overrides.partyName ?? parsePartyName(body.party_name ?? body.partyName),
      document: parseOptionalDocument(body.document),
      category: parseOptionalCategory(body.category),
      costCenterId,
      financialCategoryId,
      description: parseOptionalDescription(body.description),
      amount: parseAmount(body.amount),
      currency: parseCurrency(body.currency),
      issueDate,
      dueDate: parseDueDate(body.due_date ?? body.dueDate),
      status: parseInitialStatus(body.status),
      competencia,
      accountId,
      clientActionId: parseOptionalClientActionId(body.client_action_id ?? body.clientActionId),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
  }

  // Ω4-3 (D-Ω4-C1/C2) — FATURAMENTO OS→Título. Chamado (via dynamic import) pelo módulo de faturamento
  // com o agregado JÁ CONGELADO (amount/currency somados lá; este caminho NUNCA relê tarifa). Grava
  // work_order_id (proveniência + âncora do índice parcial). status nasce 'open'; competencia derivada de
  // issueDate. Passa pelo CHOKEPOINT (competência fechada → 422 period_closed). A idempotência (2º título
  // ativo da OS) é a rede do repositório: P2002 (Prisma) / índice simulado (InMemory) → 409
  // work_order_already_invoiced, que o faturamento traduz para `already_invoiced`.
  //
  // B-SAN3-02 (D3) — o legado PERMANECE (paridade InMemory) e DELEGA à variante da unidade numa unidade própria:
  // uma receita só para o título de faturamento.
  async createForWorkOrder(actor: FinancialTitleActorContext, input: CreateFinancialTitleForWorkOrderInput): Promise<FinancialTitle> {
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, (ctx) => this.createForWorkOrderInUnit(ctx, actor, input));
  }

  // B-SAN3-02 (D1/D3) — o título de FATURAMENTO criado DENTRO de uma unidade financeira (`ctx`), pelo repositório da
  // unidade: o título e o carimbo dos itens commitam ou morrem juntos. Re-chama `ctx.assertPeriodOpenShared` por
  // contrato próprio (trava SHARED reentrante + re-check, DIN-008): não depende de o chamador já ter travado.
  // `parentTitleId` undefined → ORIGINAL; id → COMPLEMENTAR, e o pai é validado AQUI (emenda v2.1, B5 item 4 —
  // defesa em profundidade; a FK de 4 colunas é o backstop do banco): tem de ser o ORIGINAL ATIVO da MESMA OS e
  // direção. Senão 400 invalid_parent_title_reference e nada é criado.
  async createForWorkOrderInUnit(
    ctx: FinancialUowContext,
    actor: FinancialTitleActorContext,
    input: CreateFinancialTitleForWorkOrderInput,
  ): Promise<FinancialTitle> {
    const issueDate = input.issueDate;
    const competencia = deriveCompetencia(issueDate);
    await ctx.assertPeriodOpenShared(competencia, periodClosedError);

    const direction = parseDirection(input.direction);
    if (input.parentTitleId !== undefined) {
      const parent = await ctx.titles.findById(actor.tenantId, input.parentTitleId);
      if (
        !parent ||
        parent.workOrderId !== input.workOrderId ||
        parent.direction !== direction ||
        parent.deletedAt != null ||
        parent.parentTitleId != null
      ) {
        throw invalidParentTitleReferenceError();
      }
    }

    return ctx.titles.create({
      tenantId: actor.tenantId,
      direction,
      partyType: parsePartyType(input.partyType),
      partyId: input.partyId,
      partyName: parsePartyName(input.partyName),
      amount: parseAmount(input.amount),
      currency: parseCurrency(input.currency),
      issueDate,
      dueDate: input.dueDate,
      status: "open",
      competencia,
      workOrderId: input.workOrderId,
      parentTitleId: input.parentTitleId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  // Pré-check do faturamento: existe título ORIGINAL ATIVO para (OS, direção)? (B-SAN3-02: complementares não contam.)
  async findActiveByWorkOrder(
    actor: FinancialTitleActorContext,
    workOrderId: string,
    direction: string,
  ): Promise<FinancialTitle | undefined> {
    return this.repository.findActiveByWorkOrder(actor.tenantId, workOrderId, direction);
  }

  // Ω4C PR-02 (D-Ω4C-FIN-ORIGEM) — CONTAS A PAGAR POR ORIGEM. Chamado pela route-factory dos módulos de
  // frota (fuel-logs/maintenance-orders/insurance-policies) DEPOIS que o resolveOwnership provou a posse da
  // fonte (get() do módulo → 404 cross-tenant). Espelha createForWorkOrder: direção 'payable', status nasce
  // 'open', competencia derivada de issueDate (default = now), grava source_type/source_id, atravessa o
  // CHOKEPOINT assertPeriodOpen (competência fechada → 422 period_closed). A idempotência (2º título ATIVO
  // da mesma fonte+direção) é a rede do repositório: P2002 (Prisma) / índice simulado (InMemory) → 409
  // source_already_launched. Revalida os campos defensivamente (mesmo padrão de createForWorkOrder).
  async createForSource(actor: FinancialTitleActorContext, input: CreateFinancialTitleForSourceInput): Promise<FinancialTitle> {
    const issueDate = input.issueDate ?? new Date();
    const competencia = deriveCompetencia(issueDate);
    await this.assertPeriodOpen(actor.tenantId, competencia);

    return this.repository.create({
      tenantId: actor.tenantId,
      direction: parseDirection(input.direction),
      partyType: parsePartyType(input.partyType),
      partyId: input.partyId,
      partyName: parsePartyName(input.partyName),
      description: parseOptionalDescription(input.description),
      amount: parseAmount(input.amount),
      currency: parseCurrency(input.currency),
      issueDate,
      dueDate: input.dueDate,
      status: "open",
      competencia,
      sourceType: parseSourceType(input.sourceType),
      sourceId: parseRequiredUuid(input.sourceId, "sourceId"),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  // Ω4C PR-02 — pré-check de idempotência + badge derivado: existe título ATIVO para (fonte, direção)?
  async findActiveBySource(
    actor: FinancialTitleActorContext,
    sourceType: string,
    sourceId: string,
    direction = "payable",
  ): Promise<FinancialTitle | undefined> {
    return this.repository.findActiveBySource(actor.tenantId, sourceType, sourceId, direction);
  }

  // Ω4C PR-02 (RN-FIN-ORIGEM-04) — RETIRAR o lançamento por origem = REUSA o soft-delete delete() (que já
  // roda assertPeriodOpen → 422 se a competência fechou). Reversível: relançar depois volta a criar (o
  // índice parcial só conta os ATIVOS). Sem título ativo → 404.
  async removeForSource(
    actor: FinancialTitleActorContext,
    sourceType: string,
    sourceId: string,
    direction = "payable",
  ): Promise<FinancialTitle> {
    const active = await this.repository.findActiveBySource(actor.tenantId, sourceType, sourceId, direction);
    if (!active) {
      throw titleNotFoundError();
    }
    return this.deleteUnchecked(actor, active.id);
  }

  async get(actor: FinancialTitleActorContext, financialTitleId: string): Promise<FinancialTitle> {
    const title = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialTitleId, "financialTitleId"));
    if (!title) {
      throw titleNotFoundError();
    }
    // B-LEG-M04-02a (§3.1) — o 404 de outra organização vem SEMPRE antes do 403 de lado.
    assertTitleDirection(actor, "read", title.direction);
    return title;
  }

  async update(actor: FinancialTitleActorContext, financialTitleId: string, body: RawRecord): Promise<FinancialTitle> {
    return (await this.updateInternal(actor, financialTitleId, body)).title;
  }

  async updateWithParty(
    actor: FinancialTitleActorContext,
    financialTitleId: string,
    body: RawRecord,
  ): Promise<{ title: FinancialTitle; party: PartyBridgeResult }> {
    const result = await this.updateInternal(actor, financialTitleId, body);
    if (!result.party) {
      throw new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", "invalid_party", "party is required for quick registration.");
    }
    return { title: result.title, party: result.party };
  }

  private async updateInternal(
    actor: FinancialTitleActorContext,
    financialTitleId: string,
    body: RawRecord,
  ): Promise<{ title: FinancialTitle; party?: PartyBridgeResult }> {
    // PATCH em título deletado/inexistente/cross-tenant → 404 (o current serve o chokepoint e o 404).
    const current = await this.getWritable(actor, financialTitleId);
    assertTitleDirection(actor, "update", current.direction);
    await this.assertPeriodOpen(actor.tenantId, current.competencia);

    const hasQuickParty = body.party !== undefined && body.party !== null;
    const rawPartyId = body.party_id ?? body.partyId;
    if (hasQuickParty && rawPartyId !== undefined) throw partyConflictError();
    const explicitPartyId = hasQuickParty ? undefined : parseOptionalUuid(rawPartyId, "partyId");
    let quickPartyPayload: ReturnType<typeof parseQuickPartyPayload> | undefined;
    if (hasQuickParty) {
      if (current.partyType !== "customer" && current.partyType !== "supplier") throw invalidQuickPartyTypeError();
      const requiredPermissions = current.partyType === "customer"
        ? (["customers:read", "customers:create"] as const)
        : (["suppliers:read", "suppliers:create"] as const);
      for (const requiredPermission of requiredPermissions) {
        if (!actor.permissions.includes(requiredPermission)) throw quickPartyPermissionError(requiredPermission);
      }
      quickPartyPayload = parseQuickPartyPayload(body.party, current.partyType);
    }
    if (explicitPartyId !== undefined && current.partyType !== "customer" && current.partyType !== "supplier") {
      throw invalidPartyReferenceError();
    }

    const rawDueDate = body.due_date ?? body.dueDate;
    const rawAmount = body.amount;
    const accountId = parseOptionalUuid(body.account_id ?? body.accountId, "accountId");
    if (accountId !== undefined && !(await this.accountResolver(actor.tenantId, accountId))) {
      throw invalidAccountReferenceError();
    }
    const costCenterId = parseOptionalUuid(body.cost_center_id ?? body.costCenterId, "costCenterId");
    if (costCenterId !== undefined && !(await this.classificationResolver.costCenter(actor.tenantId, costCenterId))) {
      throw invalidCostCenterReferenceError();
    }
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    if (financialCategoryId !== undefined && !(await this.classificationResolver.financialCategory(actor.tenantId, financialCategoryId))) {
      throw invalidFinancialCategoryReferenceError();
    }
    // B-SAN3-12a (§4.3, corolário do "Só cheque do valor exato") — com cheque pendente vinculado, o valor do título
    // não muda: o cheque foi vinculado pelo saldo exato, e mudar o valor faria dele complemento (ou sobra).
    // FAST-FAIL pelo pool (precedência pública; nenhuma transação abre). A corrida com o vínculo é fechada pelo re-check
    // SOB o lock, na unidade abaixo (ciclo 2, A29).
    const amount = rawAmount === undefined ? undefined : parseAmount(rawAmount);
    if (amount !== undefined && amount !== current.amount) {
      await assertNoPendingCheque(await createDefaultChequePendingReader(), actor.tenantId, current.id);
    }

    // Editáveis: party_name/document/category/description/amount/due_date/account_id. NÃO altera
    // status/paid_amount/competencia/direction/party_type (imutáveis pós-create nesta fatia).
    const input = {
      tenantId: actor.tenantId,
      financialTitleId: current.id,
      partyName: body.party_name === undefined && body.partyName === undefined ? undefined : parsePartyName(body.party_name ?? body.partyName),
      document: parseOptionalDocument(body.document),
      category: parseOptionalCategory(body.category),
      costCenterId,
      financialCategoryId,
      description: parseOptionalDescription(body.description),
      amount,
      dueDate: rawDueDate === undefined ? undefined : parseDueDate(rawDueDate),
      accountId,
      updatedBy: actor.userId,
    };

    // B-SAN3-12a, ciclo 2 (A29; C4-03) — a escrita roda NA UNIDADE, espelho do `payTitle`: trava SHARED do período (a
    // standalone a fazia por dentro; o repositório da unidade não) → FOR UPDATE da linha do título (o vínculo de cheque
    // trava a MESMA linha) → re-check do conjunto pendente SOB o lock → escrita. Vínculo que commitou depois do fast-fail
    // é visto aqui → 422; vínculo que chega depois espera este lock e relê o valor novo → cheque_amount_mismatch.
    // Ordem de travas: período → título → leitura de cheques (sem trava), a mesma do `payTitle`.
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null) throw titleNotFoundError();
      if (amount !== undefined && amount !== locked.amount) {
        await assertNoPendingCheque(ctx.cheques, actor.tenantId, locked.id);
      }
      const bridge = new RepoPartyBridge(ctx.customers, ctx.suppliers);
      let party: PartyBridgeResult | undefined;
      if (quickPartyPayload) {
        party = await bridge.resolveOrCreate(
          actor.tenantId,
          locked.partyType as "customer" | "supplier",
          quickPartyPayload,
          actor.userId,
        );
      } else if (explicitPartyId !== undefined) {
        const entity = locked.partyType === "customer"
          ? await ctx.customers.findById(actor.tenantId, explicitPartyId)
          : await ctx.suppliers.findById(actor.tenantId, explicitPartyId);
        if (!entity) throw invalidPartyReferenceError();
        party = {
          type: locked.partyType as "customer" | "supplier",
          id: entity.id,
          name: entity.name,
          document: entity.document,
          created: false,
        };
      }
      const result = await ctx.titles.update({
        ...input,
        ...(party ? { partyId: party.id, partyName: party.name } : {}),
      });
      if (result.outcome === "not_found") throw titleNotFoundError();
      if (result.outcome === "amount_below_paid") throw amountBelowPaidError();
      return { title: result.title, ...(party ? { party } : {}) };
    });
  }

  async changeStatus(actor: FinancialTitleActorContext, financialTitleId: string, body: RawRecord): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    assertTitleDirection(actor, "update", current.direction);

    // CHOKEPOINT primeiro: competência fechada congela QUALQUER mutação, mesmo transição válida.
    await this.assertPeriodOpen(actor.tenantId, current.competencia);

    const target = parseTargetStatus(body.status);
    // partially_paid/paid não são destinos manuais (dirigidos por pagamentos no Ω4-4). Transição fora da
    // tabela (inclui cancelar depois de pago) → 422 invalid_status_transition.
    assertStatusTransition(current.status as never, target);

    const updated = await this.repository.changeStatus({
      tenantId: actor.tenantId,
      financialTitleId: current.id,
      fromStatus: current.status,
      status: target,
      updatedBy: actor.userId,
    });
    if (updated) return updated;

    const fresh = await this.repository.findById(actor.tenantId, current.id);
    if (!fresh || fresh.deletedAt != null) throw titleNotFoundError();
    assertStatusTransition(fresh.status as never, target);

    const retried = await this.repository.changeStatus({
      tenantId: actor.tenantId,
      financialTitleId: fresh.id,
      fromStatus: fresh.status,
      status: target,
      updatedBy: actor.userId,
    });
    if (!retried) throw titleStatusConflictError();
    return retried;
  }

  // Ω4-4 — guard-only read usado pela LIQUIDAÇÃO (módulo financial-entries) ANTES de gravar o lançamento
  // de caixa: 404 (inexistente/deletado); cancelado → 422 title_cancelled; já pago → 422 title_already_paid;
  // paid_amount + amount > amount → 422 overpayment. NÃO muta (o lançamento é criado depois; se falhar,
  // o título ainda não foi tocado). Retorna o título ESCREVÍVEL (direção/moeda que a liquidação lê).
  async assertPayable(actor: FinancialTitleActorContext, financialTitleId: string, amount: number): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    this.guardPayable(current, amount);
    return current;
  }

  // Ω4-4 — WRITE-PATH da liquidação: incrementa paid_amount e seta status ('paid' quando quita, senão
  // 'partially_paid') JUNTOS, contornando assertStatusTransition — é o ÚNICO caminho que alcança
  // partially_paid/paid. Re-valida a invariante (guardPayable) antes de gravar (defesa contra corrida).
  async applyPayment(actor: FinancialTitleActorContext, financialTitleId: string, amount: number): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    this.guardPayable(current, amount);
    const updated = await this.repository.applyPaymentGuarded({
      tenantId: actor.tenantId,
      financialTitleId: current.id,
      amount,
      updatedBy: actor.userId,
    });
    if (updated) return updated;

    const fresh = await this.repository.findById(actor.tenantId, current.id);
    if (!fresh || fresh.deletedAt != null) throw titleNotFoundError();
    this.guardPayable(fresh, amount);
    const retried = await this.repository.applyPaymentGuarded({
      tenantId: actor.tenantId,
      financialTitleId: fresh.id,
      amount,
      updatedBy: actor.userId,
    });
    if (!retried) throw overpaymentError();
    return retried;
  }

  // Invariante da liquidação: título liquidável e paid_amount + amount <= amount (sem overpayment).
  private guardPayable(title: FinancialTitle, amount: number): void {
    if (title.status === "cancelled") {
      throw titleCancelledError();
    }
    if (title.status === "paid") {
      throw titleAlreadyPaidError();
    }
    if (roundMoney(title.paidAmount + amount) > title.amount) {
      throw overpaymentError();
    }
  }

  async delete(actor: FinancialTitleActorContext, financialTitleId: string): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    // B-LEG-M04-02a (§3.1) — excluir é chave PRÓPRIA e cobra o lado do título.
    assertTitleDirection(actor, "delete", current.direction);
    return this.deleteInternal(actor, current);
  }

  // B-LEG-M04-02a (§3.1, N-7 declarado) — caminho INTERNO de exclusão (retirar o lançamento de frota).
  // Mantém a guarda que a rota de origem já tem (`financial_titles:update`) e NÃO passa pela regra de lado.
  // A tela de frota compara `financial_titles:update`; alinhá-la é pendência do §9.3, não desta fatia.
  async deleteUnchecked(actor: FinancialTitleActorContext, financialTitleId: string): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    return this.deleteInternal(actor, current);
  }

  private async deleteInternal(actor: FinancialTitleActorContext, current: FinancialTitle): Promise<FinancialTitle> {
    await this.assertPeriodOpen(actor.tenantId, current.competencia);
    // B-SAN3-12a (§4.3; fecha P-SAN3-20-DELETE-TITULO-COM-CHEQUE na origem) — título com cheque pendente vinculado
    // não se apaga: o cheque compensaria contra um título que sumiu. FAST-FAIL pelo pool; a corrida é fechada abaixo.
    await assertNoPendingCheque(await createDefaultChequePendingReader(), actor.tenantId, current.id);

    // B-SAN3-12a, ciclo 2 (A29; C4-04) — o mesmo conserto do `update`: período → FOR UPDATE do título → re-check do
    // conjunto pendente SOB o lock → soft-delete, tudo na unidade (um vínculo que commitou no meio → 422, nada apagado).
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null) throw titleNotFoundError();
      await assertNoPendingCheque(ctx.cheques, actor.tenantId, locked.id);
      const result = await ctx.titles.softDelete(actor.tenantId, locked.id, actor.userId);
      if (result.outcome === "not_found") throw titleNotFoundError();
      if (result.outcome === "title_has_payments") throw titleHasPaymentsError();
      return result.title;
    });
  }

  // Localiza um título ESCREVÍVEL (existe, do tenant, não deletado). Fonte do 404 e da competência que o
  // chokepoint consulta antes de qualquer escrita (update/changeStatus/delete).
  private async getWritable(actor: FinancialTitleActorContext, financialTitleId: string): Promise<FinancialTitle> {
    const current = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialTitleId, "financialTitleId"));
    if (!current || current.deletedAt != null) {
      throw titleNotFoundError();
    }
    return current;
  }

  // CHOKEPOINT reutilizável (D-Ω4-A3): consulta financial_period_closes por (tenant_id, period=competencia).
  // period ∈ {closing, closed} → 422 period_closed (guard M2, Ω4-6). Desde o Ω4-6 o endpoint de fechar POVOA a
  // tabela e o guard BLOQUEIA de verdade (reconcile NÃO passa por aqui → fica exento, D-Ω4-5-RECONCILE-META).
  private async assertPeriodOpen(tenantId: string, competencia: string): Promise<void> {
    if (await this.periodCloseRepository.isPeriodClosed(tenantId, competencia)) {
      throw periodClosedError(competencia);
    }
  }
}

// B-SAN3-12a (§4.3) — enquanto o conjunto "cheque pendente do título" (porta estreita `cheque-pending-reader.ts`) não
// estiver vazio, o saldo do título só muda pela compensação do cheque ou pelo desvínculo → 422 title_has_pending_cheque.
// Ciclo 2 (A29) — o leitor entra por parâmetro (idioma `poolUndoReaders`/`unitUndoReaders` do serviço de lançamentos):
// a porta do pool no fast-fail, `ctx.cheques` (a transação da unidade) no re-check sob o lock.
async function assertNoPendingCheque(reader: ChequePendingReader, tenantId: string, financialTitleId: string): Promise<void> {
  const pending = await reader.findPendingByTitle(tenantId, financialTitleId);
  if (pending.length > 0) {
    throw new FinancialTitleError(
      422,
      "FINANCIAL_TITLE_UNPROCESSABLE",
      "title_has_pending_cheque",
      "The financial title has a linked cheque awaiting clearance; unlink the cheque before changing or deleting the title.",
    );
  }
}

const memoryTitleRepository = new InMemoryFinancialTitleRepository();
const memoryPeriodCloseRepository = new InMemoryFinancialPeriodCloseRepository();
let defaultServicePromise: Promise<FinancialTitleService> | undefined;

// Default PERMISSIVO: os caminhos diretos (tests -db) que montam o serviço manualmente não validam
// classificação; o FK (Prisma) é a autoridade de existência e a lista fechada ativa é do produto.
const permissiveClassificationResolver: FinancialClassificationResolver = {
  costCenter: async () => true,
  financialCategory: async () => true,
};

// Resolver InMemory: a FK composta ao Conta financeira é validada consultando o repositório InMemory de
// Contas (mesmo singleton usado pelo módulo Ω4-1). Existe row do tenant ⇒ FK satisfeita (independe de is_active).
const memoryAccountResolver: AccountResolver = async (tenantId, accountId) =>
  (await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId)) !== undefined;

// Resolver InMemory de classificação: lista fechada = centro de custo ATIVO do tenant e categoria ATIVA
// visível (global OU do tenant).
const memoryClassificationResolver: FinancialClassificationResolver = {
  costCenter: async (tenantId, costCenterId) => {
    const item = await getMemoryCostCenterRepositoryForTests().findById(tenantId, costCenterId);
    return item !== undefined && item.isActive;
  },
  financialCategory: async (tenantId, financialCategoryId) => {
    const item = await getMemoryFinancialCategoryRepositoryForTests().findVisibleById(tenantId, financialCategoryId);
    return item !== undefined && item.isActive;
  },
};

export function createMemoryFinancialTitleService(): FinancialTitleService {
  return new FinancialTitleService(memoryTitleRepository, memoryPeriodCloseRepository, memoryAccountResolver, createDefaultFinancialUnitOfWork, memoryClassificationResolver);
}

export function getMemoryFinancialTitleRepositoryForTests(): InMemoryFinancialTitleRepository {
  return memoryTitleRepository;
}

export function getMemoryFinancialPeriodCloseRepositoryForTests(): InMemoryFinancialPeriodCloseRepository {
  return memoryPeriodCloseRepository;
}

export async function createDefaultFinancialTitleService(): Promise<FinancialTitleService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialTitleService();
  }
  defaultServicePromise ??= createPrismaFinancialTitleService();
  return defaultServicePromise;
}

export function resetFinancialTitleRuntimeForTests(): void {
  memoryTitleRepository.reset();
  memoryPeriodCloseRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialTitleService(): Promise<FinancialTitleService> {
  const { createPrismaFinancialTitleRepository, createPrismaFinancialPeriodCloseRepository } = await import(
    "./financial-title-prisma.repository.js"
  );
  const [repository, periodCloseRepository] = await Promise.all([
    createPrismaFinancialTitleRepository(),
    createPrismaFinancialPeriodCloseRepository(),
  ]);
  // No Prisma a FK composta é a autoridade da referência de conta (P2003 → 400); o resolver não pré-checa.
  // A classificação é validada CONTRA O BANCO (lista fechada): centro de custo ativo do tenant e categoria
  // ativa visível (global OU do tenant). A FK é o backstop de existência; aqui checa-se o estado ativo.
  const { createPrismaCostCenterRepository, createPrismaFinancialCategoryRepository } = await import(
    "../registry/financial-classifications/index.js"
  );
  const [costCenters, categories] = await Promise.all([
    createPrismaCostCenterRepository(),
    createPrismaFinancialCategoryRepository(),
  ]);
  const classificationResolver: FinancialClassificationResolver = {
    costCenter: async (tenantId, costCenterId) => {
      const item = await costCenters.findById(tenantId, costCenterId);
      return item !== undefined && item.isActive;
    },
    financialCategory: async (tenantId, financialCategoryId) => {
      const item = await categories.findVisibleById(tenantId, financialCategoryId);
      return item !== undefined && item.isActive;
    },
  };
  return new FinancialTitleService(repository, periodCloseRepository, async () => true, createDefaultFinancialUnitOfWork, classificationResolver);
}
