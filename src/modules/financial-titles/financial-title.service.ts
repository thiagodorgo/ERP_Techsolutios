import { assertNoPendingCheque, assertNotFleetManaged, dueDateToIso, updatedChanges } from "./title-edit-in-unit.js";
import { createHash } from "node:crypto";
import { findVisibleSupplierById } from "../suppliers/supplier.service.js";
import {
  accountNotLinkedToYardError,
  yardRequiredError,
  type FinancialYardAccess,
} from "../financial-entries/financial-entry.repository.js";
import { canReachAccount, canSeeFinancialRow, financialYardSlice } from "../financial-entries/financial-yard-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { env } from "../../config/env.js";
import { creationRequirementMissing } from "../creation-requirements/creation-requirements.js";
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
  titleHasActiveAbatementError,
  isFinancialTitleListAggregator,
  invalidAccountReferenceError,
  invalidCostCenterReferenceError,
  invalidDocumentTypeReferenceError,
  invalidFinancialCategoryReferenceError,
  invalidOriginCategoryReferenceError,
  invalidParentTitleReferenceError,
  overpaymentError,
  periodClosedError,
  sourceAlreadyLaunchedError,
  titleAlreadyPaidError,
  titleCancelledError,
  titleHasPaymentsError,
  titleNotFoundError,
  titleStatusConflictError,
  type FinancialPeriodCloseRepository,
  type FinancialTitleRepository,
} from "./financial-title.repository.js";
import { createDefaultChequePendingReader } from "./cheque-pending-reader.js";
import {
  buildInstallmentPreview,
  buildLaunchFingerprint,
  centavosToAmount,
  installmentLabel,
  parseAmountCentavos,
  parseInstallmentsInput,
  type InstallmentGrade,
} from "./financial-title.installments.js";
import {
  InMemoryFinancialTitleLaunchRepository,
  clientActionConflictError,
  clientActionIdRequiredError,
  type FinancialTitleLaunch,
  type FinancialTitleLaunchRepository,
} from "./financial-title-launch.repository.js";
import {
  InMemoryFinancialTitleChangeRepository,
  type FinancialTitleChangeRepository,
  type FinancialTitleHistoryItem,
} from "./financial-title-change.repository.js";
import { allowedTitleDirections, assertTitleDirection, assertTitleScreen, canActOnTitle, directionForbiddenError } from "./financial-title.access.js";
import {
  createDefaultPartyBridge,
  invalidPartyReferenceError,
  invalidQuickPartyTypeError,
  partyConflictError,
  quickPartyPermissionError,
  RepoPartyBridge,
  type PartyBridge,
} from "./financial-title-party-bridge.js";
import type { TitleAsRead } from "./financial-title.dto.js";
import { FINANCIAL_TITLE_OPEN_STATUSES, FinancialTitleError } from "./financial-title.types.js";
import type {
  CreateFinancialTitleForSourceInput,
  CreateFinancialTitleForWorkOrderInput,
  CreateFinancialTitleInput,
  FinancialTitle,
  FinancialTitleActorContext,
  FinancialTitleListAggregate,
  ListFinancialTitleInput,
  QuickPartyPayload,
  QuickPartyType,
  ListFinancialTitleResult,
  PartyBridgeResult,
} from "./financial-title.types.js";
import {
  assertStatusTransition,
  deriveCompetencia,
  optionalString,
  parseAmount,
  parseCivilFilterDate,
  parseCurrency,
  parseDirection,
  parseDueDate,
  parseFilterToken,
  parseHistoryLimit,
  parseInitialStatus,
  parseIssueDate,
  parseLimit,
  parseListSourceTypes,
  parseListView,
  parseOffset,
  parseOptionalCategory,
  parseOptionalClientActionId,
  parseOptionalDescription,
  parseOptionalDocument,
  parseOptionalCivilFilterDate,
  parseOptionalFilterDate,
  parseOptionalUuid,
  parsePartyName,
  parsePartyType,
  parseQuickPartyPayload,
  parseRequiredUuid,
  parseSourceType,
  parseTargetStatus,
  readOptionalBoolean,
  readOptionalFilterFlag,
  roundMoney,
} from "./financial-title.validators.js";

type RawRecord = Record<string, unknown>;

function assertTitleAccountRequired(accountId: string | undefined): void {
  if (accountId === undefined) { // title_account_required (M-33)
    throw creationRequirementMissing("financialTitle", "account_id");
  }
}

// account_id é validado por FK composta (tenant_id, account_id) → financial_accounts(tenant_id, id).
// No caminho Prisma a FK é a autoridade (P2003 → 400 invalid_account_reference); no InMemory o resolver
// consulta o repositório de Contas (surrogate da FK). Retorna true se existir uma conta do tenant.
export type AccountResolver = (tenantId: string, accountId: string) => Promise<boolean>;

// B-LEG-M12-08 — valida a referência de classificação (lista fechada): o centro de custo tem de ser
// ativo do tenant; a categoria, ativa e visível (global OU do tenant).
export type FinancialClassificationResolver = {
  costCenter: (tenantId: string, costCenterId: string) => Promise<boolean>;
  financialCategory: (tenantId: string, financialCategoryId: string) => Promise<boolean>;
  // B-LEG-M04-02b (§3.6) — origem da conta (categoria ATIVA, VISÍVEL e kind=ORIGEM) e forma de
  // pagamento prevista (DocumentType ATIVO da organização). Opcionais: ausente = permissivo
  // (mesmo idioma do default; a FK composta é o backstop de existência).
  originCategory?: (tenantId: string, originCategoryId: string) => Promise<boolean>;
  documentType?: (tenantId: string, documentTypeId: string) => Promise<boolean>;
};

// B-LEG-M04-02b (§3.4) — resultado do lançamento em parcelas: o ato de lançar (imutável), os títulos
// em ordem de parcela e, no cadastro rápido, a pessoa criada/reusada. replayed=true → repetição da
// mesma chave com o mesmo pedido (200; party não volta — o vínculo está no partyId de cada título).
export type InstallmentLaunchResult = {
  readonly launch: FinancialTitleLaunch;
  readonly titles: readonly FinancialTitle[];
  readonly party?: PartyBridgeResult;
  readonly replayed: boolean;
};

// B-LEG-M04-03a (§5.1, R8, R9) — a entrada da lista, resolvida do ATOR e da query (pura: sem repositório).
// SEM `view`, é exatamente o comportamento de hoje: filtros lenientes e o recorte de lado só quando o ator
// não tem os dois. COM `view`: a vista é validada (fora da lista fechada -> 400 invalid_view), o lado da
// vista que o ator não pode -> 403 direction_forbidden ANTES de qualquer consulta, o recorte de lado fica
// limitado ao lado da vista (vale nas linhas E no total), as situações são as de aberto e `from`/`to` são
// datas CIVIS estritas no fuso do negócio (R9). `view` x `direction` conflitantes -> recorte vazio (zeros),
// sem erro novo.
export function buildFinancialTitleListInput(actor: FinancialTitleActorContext, query: RawRecord): ListFinancialTitleInput {
  // B-LEG-M04-02a (§3.1) — o lado pedido e não permitido é 403; sem lado pedido, a lista vem só dos
  // lados que o ator pode (itens E total). Quem tem a chave geral continua vendo os dois.
  const directions = allowedTitleDirections(actor, "read");
  const requestedDirection = parseFilterToken(query.direction);
  assertTitleScreen(actor, requestedDirection);
  if (requestedDirection !== undefined && !(directions as readonly string[]).includes(requestedDirection)) {
    throw directionForbiddenError();
  }
  const includeDeleted = readOptionalBoolean(query.include_deleted ?? query.includeDeleted, "includeDeleted") ?? false;
  const shared = {
    tenantId: actor.tenantId,
    direction: requestedDirection,
    sourceTypes: parseListSourceTypes(query.source_group),
    search: optionalString(query.search),
    searchDocumentOnly: !actor.permissions.includes("parties:read_personal"),
    status: parseFilterToken(query.status),
    partyType: parseFilterToken(query.party_type ?? query.partyType),
    costCenterId: parseFilterToken(query.cost_center_id ?? query.costCenterId),
    // B-LEG-M12-08b-a (§3, t2-14) — "sem centro de custo" (IS NULL no SQL); vale com e sem vista.
    withoutCostCenter: readOptionalFilterFlag(query.without_cost_center ?? query.withoutCostCenter, "withoutCostCenter"),
    financialCategoryId: parseFilterToken(query.financial_category_id ?? query.financialCategoryId),
    accountId: parseFilterToken(query.account_id ?? query.accountId),
    // B-LEG-M04-02b (§3.6) — filtros novos (lenientes, como os demais).
    launchId: parseFilterToken(query.launch_id ?? query.launchId),
    originCategoryId: parseFilterToken(query.origin_category_id ?? query.originCategoryId),
    documentTypeId: parseFilterToken(query.document_type_id ?? query.documentTypeId),
    overdue: readOptionalBoolean(query.overdue, "overdue"),
    limit: parseLimit(query.limit),
    offset: parseOffset(query.offset),
  };

  const view = parseListView(query.view ?? query.listView);
  if (view === undefined) {
    return {
      ...shared,
      includeDeleted,
      partyId: parseOptionalUuid(query.party_id ?? query.partyId, "partyId"), // B-LEG-M04-07: todos os títulos da pessoa
      ...(directions.length < 2 ? { directions } : {}),
      dueFrom: parseOptionalFilterDate(query.from ?? query.dueFrom),
      dueTo: parseOptionalFilterDate(query.to ?? query.dueTo),
      dueCivilFrom: parseOptionalCivilFilterDate(query.from ?? query.dueFrom),
      dueCivilTo: parseOptionalCivilFilterDate(query.to ?? query.dueTo),
    };
  }

  const viewDirection = view === "receivable_open" ? "receivable" : "payable";
  assertTitleScreen(actor, viewDirection);
  if (!canActOnTitle(actor, "read", viewDirection)) {
    throw directionForbiddenError();
  }
  // O recorte de lado da vista: o lado da vista, se o ator o tem (e se o `direction` pedido não o exclui).
  const scopedDirections = directions.filter(
    (direction) => direction === viewDirection && (requestedDirection === undefined || requestedDirection === direction),
  );
  const personal = actor.permissions.includes("parties:read_personal");
  const partyName = optionalString(query.party_name ?? query.partyName);
  if (partyName !== undefined && !personal) {
    throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "permission_denied", "A pesquisa por nome exige acesso a dados pessoais.");
  }
  return {
    ...shared,
    // Aberto nunca inclui o excluído (§5.1), ainda que a query peça.
    includeDeleted: false,
    view,
    statuses: FINANCIAL_TITLE_OPEN_STATUSES,
    directions: scopedDirections,
    partyId: optionalString(query.party_id ?? query.partyId),
    partyName,
    dueCivilFrom: parseCivilFilterDate(query.from ?? query.dueFrom, "from"),
    dueCivilTo: parseCivilFilterDate(query.to ?? query.dueTo, "to"),
  };
}

/** Marca a conta a pagar lida pelo Financeiro geral; a receber e os outros perfis seguem como estão. */
function asReadBy<T extends FinancialTitle>(actor: FinancialTitleActorContext, title: T): T | (T & TitleAsRead) {
  return title.direction === "payable" && actor.roles.includes("finance") ? { ...title, showsPayeeName: true as const } : title;
}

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
    // B-LEG-M04-02b (§3.4, passo 3) — repositório de lançamentos da LEITURA RÁPIDA da chave (fora da
    // unidade; a reivindicação é sempre ctx.launches DENTRO dela).
    private readonly resolveLaunchRepository: () => Promise<FinancialTitleLaunchRepository> = createDefaultFinancialTitleLaunchRepository,
    // B-LEG-M04-02c (§3.8) — repositório do histórico na LEITURA (GET …/history, fora da unidade; a
    // gravação é sempre ctx.titleChanges DENTRO dela, na mesma transação da alteração).
    private readonly resolveChangeRepository: () => Promise<FinancialTitleChangeRepository> = createDefaultFinancialTitleChangeRepository,
    // B-SEG-FINANCEIRO-PATIO — alcance por pátio. Só as fábricas de memória ficam sem ele; a de produção sempre o injeta.
    private readonly yardAccess?: FinancialYardAccess,
  ) {}

  async list(actor: FinancialTitleActorContext, query: RawRecord): Promise<ListFinancialTitleResult> {
    const input = { ...buildFinancialTitleListInput(actor, query), ...financialYardSlice(await this.actorScope(actor)) }; // recorte titulos
    // SEM vista, a lista responde exatamente como antes (B-LEG-M04-03a, §5.1).
    if (input.view === undefined) {
      const plain = await this.repository.list(input);
      return { ...plain, items: plain.items.map((title) => asReadBy(actor, title)) };
    }
    // B-LEG-M04-03a (R8) — linhas e totais saem do MESMO predicado: o aggregate recebe a entrada INTEIRA,
    // com o recorte de lado. Aplicar o recorte só nas linhas mudaria o total (M9).
    const [page, aggregate] = await Promise.all([this.repository.list(input), this.aggregateOf(input)]);
    // No Prisma, a página vazia não traz o COUNT da janela. A contagem do recorte filtrado vem do agregado.
    return { ...page, items: page.items.map((title) => asReadBy(actor, title)), ...(input.sourceTypes !== undefined ? { total: aggregate.count } : {}), aggregate };
  }

  // B-LEG-M04-03a (R8) — os totais do recorte. Falha FECHADO se o repositório não os calcula: uma lista
  // de dinheiro sem total é pior do que um erro (o embrulho de journal da unidade nunca lista).
  private async aggregateOf(input: ListFinancialTitleInput): Promise<FinancialTitleListAggregate> {
    if (!isFinancialTitleListAggregator(this.repository)) {
      throw new FinancialTitleError(
        500,
        "FINANCIAL_TITLE_INVALID",
        "aggregate_unavailable",
        "The financial title repository cannot total the list slice.",
      );
    }
    return this.repository.aggregate(input);
  }

  async create(actor: FinancialTitleActorContext, body: RawRecord): Promise<FinancialTitle> {
    return (await this.createTitle(actor, body)).title;
  }

  // B-LEG-M04-02b (§3.5) — entrada ÚNICA do POST /financial-titles. SEM client_action_id o comportamento
  // é o de hoje (título nasce sem lançamento e sem parcela; cadastro rápido `party` incluído). COM a
  // chave, o lançamento simples deixa de duplicar (N-1): o título nasce ligado a um lançamento 1/1 e a
  // repetição do MESMO pedido devolve o MESMO título (replayed=true → 200); pedido diferente → 409.
  async createTitle(
    actor: FinancialTitleActorContext,
    body: RawRecord,
  ): Promise<{ title: FinancialTitle; party?: PartyBridgeResult; replayed: boolean }> {
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    if (clientActionId === undefined) {
      // B-LEG-M04-01 — cadastro rápido de pessoa no ato (campo `party`). Sem `party`, fluxo normal.
      if (body.party !== undefined && body.party !== null) {
        const { title, party } = await this.createWithParty(actor, body);
        return { title, party, replayed: false };
      }
      // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
      const input = await this.buildCreateInput(actor, body);
      await this.assertPartyReference(actor, input);
      assertTitleAccountRequired(input.accountId);
      // B-LEG-M04-02c (§3.8) — o POST simples também grava a linha `launched` do histórico, e grava NA
      // MESMA transação do título (A20): por isso este caminho passa a correr na unidade de trabalho.
      const uow = await this.resolveUow();
      const title = await uow.run(actor.tenantId, async (ctx) => {
        await ctx.assertPeriodOpenShared(input.competencia, periodClosedError);
        const created = await ctx.titles.create(input);
        await this.recordLaunched(ctx, actor, created);
        return created;
      });
      return { title: asReadBy(actor, title), replayed: false };
    }
    const launched = await this.createWithClientAction(actor, body, clientActionId);
    return { ...launched, title: asReadBy(actor, launched.title) };
  }

  // B-LEG-M04-01 — VÍNCULO determinístico: party_id informado tem de existir no tenant como o party_type
  // declarado (customer/supplier). party_type=other segue polimórfico (sem alvo cadastrado). A checagem
  // roda DEPOIS do chokepoint de período (mesma precedência do fluxo original) e ANTES de gravar.
  private async assertPartyReference(actor: FinancialTitleActorContext, input: CreateFinancialTitleInput): Promise<void> {
    if (input.partyId !== undefined && (input.partyType === "customer" || input.partyType === "supplier")) {
      const bridge = await this.partyBridgeResolver();
      if (!(await bridge.exists(actor, input.partyType, input.partyId))) {
        throw invalidPartyReferenceError();
      }
    }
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
    assertTitleAccountRequired(input.accountId);
    // A-02 — pessoa e título na MESMA unidade de trabalho tenant-scoped: qualquer falha posterior
    // (inclusive a FK de conta no banco, que só falha depois da pessoa) desfaz a pessoa criada. A ponte é
    // montada a partir dos repositórios do contexto da unidade — nunca dos wrappers RLS, que abririam
    // transações independentes. O período é rechecado DENTRO da unidade (DIN-008); a validação antecipada
    // acima continua só para erro de entrada, sem ser tratada como rollback.
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      await ctx.assertPeriodOpenShared(input.competencia, periodClosedError);
      const bridge = new RepoPartyBridge(ctx.customers, ctx.suppliers);
      const party = await bridge.resolveOrCreate(actor, partyType, payload);
      const title = await ctx.titles.create({ ...input, partyId: party.id, partyName: party.name });
      await this.recordLaunched(ctx, actor, title);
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
    // B-LEG-M04-02b (§3.4/§3.5, R4) — o caminho COM CHAVE pula o chokepoint AQUI: a leitura rápida da
    // chave (replay) não depende do mês estar aberto; a pré-checagem roda depois dela e a trava real é
    // a shared DENTRO da unidade.
    // B-SEG-FINANCEIRO-PATIO (§4.3, 4-bis) — com chave, o pátio que o sistema DERIVA também espera a leitura da chave
    // (`resolveTitleYard`, no chamador): a repetição não depende do alcance nem do vínculo da conta de hoje.
    options: { skipPeriodChokepoint?: boolean; deferYard?: boolean } = {},
  ): Promise<CreateFinancialTitleInput> {
    // B-LEG-M04-02a (§3.1) — a direção do corpo decide o lado exigido. Vale para o lançamento simples e
    // para o cadastro rápido (`createWithParty`), ANTES de qualquer gravação ou cadastro de pessoa.
    const direction = parseDirection(body.direction);
    assertTitleScreen(actor, direction);
    assertTitleDirection(actor, "create", direction);
    // §4.3 — o pátio que a pessoa ESCREVEU e não alcança é o primeiro 404, também na repetição.
    const requestedYardId = readRequestedYard(body);
    if (requestedYardId) await this.yardAccess?.assertUsable(actor, requestedYardId);
    const issueDate = parseIssueDate(body.issue_date ?? body.issueDate);
    const competencia = deriveCompetencia(issueDate);
    const accountId = parseOptionalUuid(body.account_id ?? body.accountId, "accountId"); // conferida com o pátio, em resolveTitleYard
    const costCenterId = parseOptionalUuid(body.cost_center_id ?? body.costCenterId, "costCenterId");
    if (costCenterId !== undefined && !(await this.classificationResolver.costCenter(actor.tenantId, costCenterId))) {
      throw invalidCostCenterReferenceError();
    }
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    if (financialCategoryId !== undefined && !(await this.classificationResolver.financialCategory(actor.tenantId, financialCategoryId))) {
      throw invalidFinancialCategoryReferenceError();
    }
    // B-LEG-M04-02b (§3.6) — origem (categoria kind=ORIGEM ativa e visível) e forma prevista (DocumentType
    // ativo da organização). financial_category_id NÃO muda de regra (histórico continua aceitando qualquer
    // tipo; estreitar quebraria contrato em uso — M12-08/#707).
    const originCategoryId = parseOptionalUuid(body.origin_category_id ?? body.originCategoryId, "originCategoryId");
    if (originCategoryId !== undefined && !(await this.classificationResolver.originCategory?.(actor.tenantId, originCategoryId) ?? true)) {
      throw invalidOriginCategoryReferenceError();
    }
    const documentTypeId = parseOptionalUuid(body.document_type_id ?? body.documentTypeId, "documentTypeId");
    if (documentTypeId !== undefined && !(await this.classificationResolver.documentType?.(actor.tenantId, documentTypeId) ?? true)) {
      throw invalidDocumentTypeReferenceError();
    }

    const yardId = options.deferYard ? undefined : await this.resolveTitleYard(actor, accountId, requestedYardId);

    // CHOKEPOINT — toda escrita atravessa ANTES de gravar (competência fechada → 422 period_closed).
    if (!options.skipPeriodChokepoint) {
      await this.assertPeriodOpen(actor.tenantId, competencia);
    }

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
      yardId,
      originCategoryId,
      documentTypeId,
      clientActionId: parseOptionalClientActionId(body.client_action_id ?? body.clientActionId),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // B-LEG-M04-02b (§3.4/§3.5) — LANÇAMENTO EM PARCELAS E CHAVE CONTRA DUPLICIDADE
  //
  // Ordem do plano (§3.4), a que a junta confere: (1) valida a entrada inteira e as referências SEM
  // escrever; (2) regra de lado; (3) leitura RÁPIDA da chave FORA de transação (replay × 409 — a
  // repetição não toma trava nem depende do mês estar aberto); (4) pré-checagem de período; (5)
  // unidade de trabalho na ordem de travas período -> lançamento -> pessoa -> títulos. Qualquer
  // falha em (5) desfaz TUDO (lançamento, pessoa nova e as N parcelas).
  // ---------------------------------------------------------------------------------------------

  /** `POST /financial-titles/installments` (§3.4) — N parcelas, UM lançamento, UMA chave. */
  async createInstallments(actor: FinancialTitleActorContext, body: RawRecord): Promise<InstallmentLaunchResult> {
    const clientActionId = parseOptionalClientActionId(body.client_action_id ?? body.clientActionId);
    if (clientActionId === undefined) {
      throw clientActionIdRequiredError();
    }
    const prepared = await this.prepareInstallmentLaunch(actor, body);

    // (3) leitura rápida da chave, fora de transação.
    const launchRepository = await this.resolveLaunchRepository();
    const existing = await launchRepository.findByKey(actor.tenantId, actor.userId, clientActionId);
    const scope = await this.actorScope(actor);
    if (existing) {
      const titles = await replayLaunchTitles(this.repository, actor.tenantId, existing, prepared.requestFingerprint);
      assertReplayVisible(scope, titles);
      return { launch: existing, titles, replayed: true };
    }
    const yardId = await this.resolveTitleYard(actor, prepared.baseInput.accountId, readRequestedYard(body));

    // (4) pré-checagem de período (erro rápido; a trava REAL é a shared dentro da unidade).
    await this.assertPeriodOpen(actor.tenantId, prepared.baseInput.competencia);

    // (5) unidade de trabalho: período -> lançamento -> pessoa -> N títulos.
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx): Promise<InstallmentLaunchResult> => {
      await ctx.assertPeriodOpenShared(prepared.baseInput.competencia, periodClosedError);
      const claimed = await ctx.launches.claim({
        tenantId: actor.tenantId,
        direction: prepared.baseInput.direction,
        installmentsCount: prepared.grades.length,
        totalAmount: centavosToAmount(prepared.totalCentavos),
        currency: prepared.baseInput.currency,
        clientActionId,
        requestFingerprint: prepared.requestFingerprint,
        createdBy: actor.userId,
      });
      if (!claimed) {
        // Outra transação ganhou a chave: o INSERT ... ON CONFLICT DO NOTHING ESPEROU ela decidir.
        // Relê o vencedor e classifica pela impressão digital (replay × 409). Nada mais é escrito.
        const winner = await ctx.launches.findByKey(actor.tenantId, actor.userId, clientActionId);
        if (!winner) throw clientActionConflictError();
        const titles = await replayLaunchTitles(ctx.titles, actor.tenantId, winner, prepared.requestFingerprint);
        // A espera pelo vencedor pode ter durado uma retirada de concessão: o alcance é relido aqui (memória: o de antes).
        assertReplayVisible((await ctx.lockActorYardScope(actor.userId)) ?? scope, titles);
        return { launch: winner, titles, replayed: true };
      }
      assertTitleAccountRequired(prepared.baseInput.accountId);
      const party = await this.resolveLaunchParty(ctx, actor, prepared);
      const titles: FinancialTitle[] = [];
      for (const grade of prepared.grades) {
        // §3.4 (5d) — o MESMO document, pessoa, emissão, competência e situação inicial em todas as
        // parcelas; só o valor, o vencimento e o número mudam. A chave mora no LANÇAMENTO: o
        // client_action_id do título fica nulo.
        const title = await ctx.titles.create({
          ...prepared.baseInput,
          yardId,
          ...(party ? { partyId: party.id, partyName: party.name } : {}),
          amount: centavosToAmount(grade.amountCentavos),
          dueDate: grade.dueDate,
          launchId: claimed.id,
          installmentNumber: grade.number,
          installmentTotal: prepared.grades.length,
          clientActionId: undefined,
        });
        titles.push(title);
        // B-LEG-M04-02c (§3.8, T-C8) — UMA linha `launched` por parcela, na mesma transação: falha no
        // histórico desfaz o lançamento inteiro (títulos, lançamento e pessoa nova).
        await this.recordLaunched(ctx, actor, title);
      }
      return { launch: claimed, titles, ...(party ? { party } : {}), replayed: false };
    });
  }

  /**
   * `POST /financial-titles/installments/preview` (§3.4) — a ÚNICA fonte da grade para a tela (a tela
   * não soma nem divide). Mesma entrada sem `client_action_id`, NÃO escreve nada e NÃO valida
   * período; usa a MESMA função do §3.3 do lançamento.
   */
  async previewInstallments(actor: FinancialTitleActorContext, body: RawRecord) {
    const prepared = await this.prepareInstallmentLaunch(actor, body);
    await this.resolveTitleYard(actor, prepared.baseInput.accountId, readRequestedYard(body)); // a prévia recusa o que o lançamento recusaria
    return buildInstallmentPreview(prepared.totalCentavos, prepared.grades);
  }

  /**
   * `GET /financial-titles/next-document?direction=receivable|payable` (§3.4) — sugestão: o maior
   * `document` PURAMENTE NUMÉRICO (^[0-9]{1,9}$) entre os títulos NÃO EXCLUÍDOS da organização e da
   * direção, mais 1; sem nenhum -> "1". É só sugestão: não reserva e não é único (como no velho).
   */
  async nextDocument(actor: FinancialTitleActorContext, query: RawRecord): Promise<{ suggestion: string }> {
    const direction = parseDirection(query.direction);
    assertTitleScreen(actor, direction);
    assertTitleDirection(actor, "create", direction);
    const max = await this.repository.findMaxNumericDocument(actor.tenantId, direction);
    return { suggestion: max === undefined ? "1" : (BigInt(max) + 1n).toString() };
  }

  /**
   * §3.5 — `POST /financial-titles` COM `client_action_id`: o título nasce dentro de um lançamento
   * (`installments_count = 1`, parcela 1/1) e a repetição da mesma chave com o mesmo pedido devolve o
   * título existente (200 replayed); pedido diferente -> 409. Vale para o caminho com `party`.
   * SEM a chave, nada muda (o título nasce sem lançamento e sem parcela, como hoje).
   */
  private async createWithClientAction(
    actor: FinancialTitleActorContext,
    body: RawRecord,
    clientActionId: string,
  ): Promise<{ title: FinancialTitle; party?: PartyBridgeResult; replayed: boolean }> {
    const quickParty = readQuickPartyRequest(actor, body);
    const baseInput = await this.buildCreateInput(
      actor,
      body,
      quickParty ? { partyType: quickParty.partyType, partyName: quickParty.payload.name } : {},
      { skipPeriodChokepoint: true, deferYard: true },
    );
    const totalCentavos = amountToCentavos(baseInput.amount);
    const grades: InstallmentGrade[] = [
      { number: 1, label: installmentLabel(1, 1), dueDate: baseInput.dueDate, amountCentavos: totalCentavos },
    ];
    const requestFingerprint = buildLaunchFingerprint(
      buildNormalizedLaunchRequest(baseInput, body, grades, totalCentavos, quickParty?.payload),
    );

    // (3) leitura rápida da chave, fora de transação.
    const launchRepository = await this.resolveLaunchRepository();
    const existing = await launchRepository.findByKey(actor.tenantId, actor.userId, clientActionId);
    const scope = await this.actorScope(actor);
    if (existing) {
      const [title] = await replayLaunchTitles(this.repository, actor.tenantId, existing, requestFingerprint);
      if (title) {
        assertReplayVisible(scope, [title]);
        return { title, replayed: true };
      }
    }
    // E1-3 — janela da chave LEGADA: título criado ANTES do merge com a mesma chave pelo MESMO ator.
    // A consulta filtra por tenant + ator + client_action_id. Devolve o título do ator como replay;
    // título de outro ator não é replay e o ator cria o próprio.
    const legacy = await this.repository.findFirstByClientActionId(actor.tenantId, actor.userId, clientActionId);
    if (legacy) {
      assertReplayVisible(scope, [legacy]);
      return { title: legacy, replayed: true };
    }
    const yardId = await this.resolveTitleYard(actor, baseInput.accountId, readRequestedYard(body));

    // (4) pré-checagem de período (erro rápido).
    await this.assertPeriodOpen(actor.tenantId, baseInput.competencia);

    // (5) unidade de trabalho.
    const uow = await this.resolveUow();
    return uow.run(
      actor.tenantId,
      async (ctx): Promise<{ title: FinancialTitle; party?: PartyBridgeResult; replayed: boolean }> => {
        await ctx.assertPeriodOpenShared(baseInput.competencia, periodClosedError);
        const claimed = await ctx.launches.claim({
          tenantId: actor.tenantId,
          direction: baseInput.direction,
          installmentsCount: 1,
          totalAmount: baseInput.amount,
          currency: baseInput.currency,
          clientActionId,
          requestFingerprint,
          createdBy: actor.userId,
        });
        if (!claimed) {
          const winner = await ctx.launches.findByKey(actor.tenantId, actor.userId, clientActionId);
          if (!winner) throw clientActionConflictError();
          const [replayed] = await replayLaunchTitles(ctx.titles, actor.tenantId, winner, requestFingerprint);
          if (!replayed) throw clientActionConflictError();
          // Idem: alcance relido depois da espera pelo vencedor (memória: o de antes).
          assertReplayVisible((await ctx.lockActorYardScope(actor.userId)) ?? scope, [replayed]);
          return { title: replayed, replayed: true };
        }
        // Uma recusa aqui também desfaz a reserva da chave na unidade de trabalho.
        assertTitleAccountRequired(baseInput.accountId);
        const titleInput: CreateFinancialTitleInput = {
          ...baseInput,
          yardId,
          launchId: claimed.id,
          installmentNumber: 1,
          installmentTotal: 1,
          clientActionId: undefined,
        };
        const party = await this.resolveLaunchParty(ctx, actor, { baseInput, quickParty });
        const title = await ctx.titles.create(
          party ? { ...titleInput, partyId: party.id, partyName: party.name } : titleInput,
        );
        // B-LEG-M04-02c (§3.8) — o lançamento simples (1/1) também grava `launched`, com o vínculo.
        await this.recordLaunched(ctx, actor, title);
        return { title, ...(party ? { party } : {}), replayed: false };
      },
    );
  }

  /**
   * Passo (1)+(2) do §3.4: valida o dinheiro pela REGRA DO CENTAVO (§3.3), calcula a grade, valida as
   * referências e a regra de lado pelo parser compartilhado do create (sem escrever) e monta a
   * impressão digital do pedido normalizado (E1-2: padrões resolvidos ANTES do hash).
   */
  private async prepareInstallmentLaunch(
    actor: FinancialTitleActorContext,
    body: RawRecord,
  ): Promise<PreparedInstallmentLaunch> {
    const totalCentavos = parseAmountCentavos(body.total_amount ?? body.totalAmount);
    const grades = parseInstallmentsInput(totalCentavos, body.installments);
    const quickParty = readQuickPartyRequest(actor, body);
    const baseInput = await this.buildCreateInput(
      actor,
      // O corpo do endpoint de parcelas traz `total_amount` + `installments`; o parser compartilhado
      // do create lê `amount`/`due_date`. A grade já foi calculada pela regra do centavo: os valores
      // da PRIMEIRA parcela servem só para validar o resto — cada título recebe o seu próprio par.
      { ...body, amount: centavosToAmount(grades[0].amountCentavos), due_date: grades[0].dueDate.toISOString() },
      quickParty ? { partyType: quickParty.partyType, partyName: quickParty.payload.name } : {},
      { skipPeriodChokepoint: true, deferYard: true },
    );
    const requestFingerprint = buildLaunchFingerprint(
      buildNormalizedLaunchRequest(baseInput, body, grades, totalCentavos, quickParty?.payload),
    );
    return { grades, totalCentavos, baseInput, requestFingerprint, quickParty };
  }

  /**
   * Passo (5c) do §3.4 — pessoa: cadastro rápido (`party`, mesmas permissões e regras do #707, pela
   * ponte montada com os repositórios DA UNIDADE) ou `party_id` validado na organização DENTRO da
   * transação. Nunca pelos wrappers RLS, que abririam transações independentes.
   */
  private async resolveLaunchParty(
    ctx: FinancialUowContext,
    actor: FinancialTitleActorContext,
    prepared: { baseInput: CreateFinancialTitleInput; quickParty?: QuickPartyRequest },
  ): Promise<PartyBridgeResult | undefined> {
    if (prepared.quickParty) {
      const bridge = new RepoPartyBridge(ctx.customers, ctx.suppliers);
      return bridge.resolveOrCreate(actor, prepared.quickParty.partyType, prepared.quickParty.payload);
    }
    const { partyId, partyType } = prepared.baseInput;
    if (partyId !== undefined && (partyType === "customer" || partyType === "supplier")) {
      const entity =
        partyType === "customer"
          ? await ctx.customers.findById(actor.tenantId, partyId)
          : await ctx.suppliers.withAccessUnit(actor, (unit) => findVisibleSupplierById(unit, actor, partyId));
      if (!entity) throw invalidPartyReferenceError();
    }
    return undefined;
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
  /** Resolve o mesmo pátio da criação financeira para a origem que grava em unidade própria. */
  async resolveSourceYard(actor: FinancialTitleActorContext, yardId?: string): Promise<string | undefined> {
    if (yardId) await this.yardAccess?.assertUsable(actor, yardId);
    return this.resolveTitleYard(actor, undefined, yardId);
  }

  async createForSource(actor: FinancialTitleActorContext, input: CreateFinancialTitleForSourceInput): Promise<FinancialTitle> {
    // B-FROTA-INTERLIGADA F4-SEGURO — a porta única NÃO se mistura com a agenda de parcelas: qualquer título
    // ATIVO da fonte (único OU parcela da agenda) barra o lançamento (409 source_already_launched). A
    // pré-checa é do APLICATIVO porque os dois índices parciais da migration 20270118140000 só colidem entre
    // chaves iguais (título único contra parcela NÃO colide no banco); na memória a simulação já recusava.
    const existing = await this.repository.findActiveBySource(
      actor.tenantId,
      parseSourceType(input.sourceType),
      parseRequiredUuid(input.sourceId, "sourceId"),
      parseDirection(input.direction),
    );
    if (existing) throw sourceAlreadyLaunchedError();
    const issueDate = input.issueDate ?? new Date();
    const competencia = deriveCompetencia(issueDate);
    await this.assertPeriodOpen(actor.tenantId, competencia);
    // B-SEG-FINANCEIRO-PATIO (§4.3-3) — o pátio nasce pela mesma regra do título simples (aqui não há conta).
    if (input.yardId) await this.yardAccess?.assertUsable(actor, input.yardId);
    const yardId = await this.resolveTitleYard(actor, undefined, input.yardId);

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
      yardId,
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

  // B-SEG-FINANCEIRO-PATIO (§4.3-5) — o que se MOSTRA da origem: título fora do alcance não aparece. O pré-check acima segue
  // sem recorte: ele guarda o "ou um, ou outro" da multa, e recortá-lo deixaria lançar a mesma dívida duas vezes.
  async findVisibleBySource(actor: FinancialTitleActorContext, sourceType: string, sourceId: string): Promise<FinancialTitle | undefined> {
    const active = await this.findActiveBySource(actor, sourceType, sourceId);
    if (active === undefined) return undefined;
    if (!canSeeFinancialRow(await this.actorScope(actor), active.yardId)) return undefined; // recorte por origem
    return active;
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
    // B-SEG-FINANCEIRO-PATIO (§4.3-1) — fora do alcance é inexistente, e o 404 vem antes do 403 de lado.
    if (!canSeeFinancialRow(await this.actorScope(actor), title.yardId)) throw titleNotFoundError(); // recorte detalhe de titulo
    // B-LEG-M04-02a (§3.1) — o 404 de outra organização vem SEMPRE antes do 403 de lado.
    assertTitleScreen(actor, title.direction);
    assertTitleDirection(actor, "read", title.direction);
    return asReadBy(actor, title);
  }

  /**
   * B-LEG-M04-02c (§3.8) — `GET /financial-titles/:id/history?limit=`: o histórico de negócio do
   * título, do mais novo para o mais antigo. Permissão de LEITURA do lado do título; vale para título
   * EXCLUÍDO (é como "o excluído continua consultável"); 404 de outra organização antes do 403 de lado.
   */
  async listHistory(
    actor: FinancialTitleActorContext,
    financialTitleId: string,
    query: RawRecord,
  ): Promise<{ items: readonly FinancialTitleHistoryItem[] }> {
    const title = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialTitleId, "financialTitleId"));
    if (!title) {
      throw titleNotFoundError();
    }
    if (!canSeeFinancialRow(await this.actorScope(actor), title.yardId)) throw titleNotFoundError(); // recorte historico de titulo
    assertTitleDirection(actor, "read", title.direction);
    const limit = parseHistoryLimit(query.limit);
    const changes = await this.resolveChangeRepository();
    return { items: await changes.listByTitle(actor.tenantId, title.id, limit) };
  }

  async classify(actor: FinancialTitleActorContext, financialTitleId: string, body: RawRecord) {
    const current = await this.getWritable(actor, financialTitleId);
    assertTitleDirection(actor, "update", current.direction);
    if (Object.prototype.hasOwnProperty.call(body, "financial_category_id") || Object.prototype.hasOwnProperty.call(body, "financialCategoryId")) {
      throw new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", "invalid_field", "financial_category_id is not accepted.");
    }
    const costCenterId = parseRequiredUuid(body.cost_center_id, "cost_center_id");
    const originCategoryId = parseRequiredUuid(body.origin_category_id, "origin_category_id");
    const clientActionId = parseOptionalClientActionId(body.client_action_id);
    if (!clientActionId) throw clientActionIdRequiredError();
    const requestHash = createHash("sha256").update(JSON.stringify({ title_id: current.id, cost_center_id: costCenterId, origin_category_id: originCategoryId })).digest("hex");
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      const scope = await ctx.lockActorYardScope(actor.userId);
      if (!canSeeFinancialRow(scope, current.yardId)) throw titleNotFoundError();
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null || !canSeeFinancialRow(scope, locked.yardId)) throw titleNotFoundError();
      assertTitleDirection(actor, "update", locked.direction);
      const existing = await ctx.classificationActions.findByKey(actor.tenantId, actor.userId, clientActionId);
      if (existing) {
        if (existing.requestHash !== requestHash) throw clientActionConflictError();
        return existing;
      }
      const valid = ctx.validateClassification ? await ctx.validateClassification(costCenterId, originCategoryId) : {
        center: await this.classificationResolver.costCenter(actor.tenantId, costCenterId),
        origin: this.classificationResolver.originCategory ? await this.classificationResolver.originCategory(actor.tenantId, originCategoryId) : false,
      };
      if (!valid.center) throw invalidCostCenterReferenceError();
      if (!valid.origin) throw invalidOriginCategoryReferenceError();
      const receipt = await ctx.classificationActions.claim({ tenantId: actor.tenantId, actorUserId: actor.userId, clientActionId, requestHash, titleId: locked.id, costCenterId, originCategoryId });
      if (!receipt) {
        const previous = await ctx.classificationActions.findByKey(actor.tenantId, actor.userId, clientActionId);
        if (!previous || previous.requestHash !== requestHash) throw clientActionConflictError();
        return previous;
      }
      const updated = await ctx.titles.update({ tenantId: actor.tenantId, financialTitleId: locked.id, costCenterId, originCategoryId, updatedBy: actor.userId });
      if (updated.outcome === "not_found") throw titleNotFoundError();
      if (updated.outcome === "amount_below_paid") throw amountBelowPaidError();
      if (updated.outcome === "title_has_active_abatement") throw titleHasActiveAbatementError();
      const changes = updatedChanges(locked, updated.title);
      if (Object.keys(changes).length) await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: locked.id, kind: "updated", changes, actorUserId: actor.userId });
      return receipt;
    });
  }
  async update(actor: FinancialTitleActorContext, financialTitleId: string, body: RawRecord): Promise<FinancialTitle> {
    return asReadBy(actor, (await this.updateInternal(actor, financialTitleId, body)).title);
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
    // O título nasce com conta (M-33): `null` escrito não a apaga. O título antigo que não tem conta continua editável.
    if ((body.account_id === null || body.accountId === null) && current.accountId !== undefined) assertTitleAccountRequired(accountId);
    if (accountId !== undefined && !(await this.accountResolver(actor.tenantId, accountId))) {
      throw invalidAccountReferenceError();
    }
    await this.assertAccountServesTitleYard(actor, accountId, current.yardId);
    const costCenterId = parseOptionalUuid(body.cost_center_id ?? body.costCenterId, "costCenterId");
    if (costCenterId !== undefined && !(await this.classificationResolver.costCenter(actor.tenantId, costCenterId))) {
      throw invalidCostCenterReferenceError();
    }
    const financialCategoryId = parseOptionalUuid(body.financial_category_id ?? body.financialCategoryId, "financialCategoryId");
    if (financialCategoryId !== undefined && !(await this.classificationResolver.financialCategory(actor.tenantId, financialCategoryId))) {
      throw invalidFinancialCategoryReferenceError();
    }
    // B-LEG-M04-02b (§3.6) — PATCH: origem (categoria ATIVA, VISÍVEL e kind=ORIGEM) e forma prevista
    // (DocumentType ATIVO da organização). Semântica atual do PATCH: ausente = não muda (não há "limpar").
    const originCategoryId = parseOptionalUuid(body.origin_category_id ?? body.originCategoryId, "originCategoryId");
    if (originCategoryId !== undefined && !(await this.classificationResolver.originCategory?.(actor.tenantId, originCategoryId) ?? true)) {
      throw invalidOriginCategoryReferenceError();
    }
    const documentTypeId = parseOptionalUuid(body.document_type_id ?? body.documentTypeId, "documentTypeId");
    if (documentTypeId !== undefined && !(await this.classificationResolver.documentType?.(actor.tenantId, documentTypeId) ?? true)) {
      throw invalidDocumentTypeReferenceError();
    }    // B-SAN3-12a (§4.3, corolário do "Só cheque do valor exato") — com cheque pendente vinculado, o valor do título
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
      document: body.document === null ? null : parseOptionalDocument(body.document),
      category: body.category === null ? null : parseOptionalCategory(body.category),
      costCenterId,
      financialCategoryId,
      description: body.description === null ? null : parseOptionalDescription(body.description),
      amount,
      dueDate: rawDueDate === undefined ? undefined : parseDueDate(rawDueDate),
      accountId,
      originCategoryId,
      documentTypeId,
      updatedBy: actor.userId,
    };

    // B-SAN3-12a, ciclo 2 (A29; C4-03) — a escrita roda NA UNIDADE, espelho do `payTitle`: trava SHARED do período (a
    // standalone a fazia por dentro; o repositório da unidade não) → FOR UPDATE da linha do título (o vínculo de cheque
    // trava a MESMA linha) → re-check do conjunto pendente SOB o lock → escrita. Vínculo que commitou depois do fast-fail
    // é visto aqui → 422; vínculo que chega depois espera este lock e relê o valor novo → cheque_amount_mismatch.
    // Ordem de travas: período → título → leitura de cheques (sem trava), a mesma do `payTitle`.
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      // B-SEG-FINANCEIRO-PATIO (§4.3-2) — a primeira trava é a da pessoa: o alcance é relido na transação, antes do período.
      const scope = await ctx.lockActorYardScope(actor.userId);
      if (!canSeeFinancialRow(scope, current.yardId)) throw titleNotFoundError();
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null || !canSeeFinancialRow(scope, locked.yardId)) throw titleNotFoundError();
      if ((amount !== undefined && amount !== locked.amount) ||
          (input.dueDate !== undefined && input.dueDate.getTime() !== locked.dueDate.getTime()) ||
          (input.partyName !== undefined && input.partyName !== locked.partyName) ||
          (explicitPartyId !== undefined && explicitPartyId !== locked.partyId) || quickPartyPayload !== undefined) {
        await assertNotFleetManaged(ctx, locked);
      }
      if (amount !== undefined && amount !== locked.amount) {
        if (locked.sourceType === "impound_process") {
          throw new FinancialTitleError(
            422, "FINANCIAL_TITLE_UNPROCESSABLE", "yard_settlement_title_amount_immutable",
            "O valor do título deve permanecer igual ao do recibo de quitação do pátio.",
          );
        }
        await assertNoPendingCheque(ctx.cheques, actor.tenantId, locked.id);
      }
      const bridge = new RepoPartyBridge(ctx.customers, ctx.suppliers);
      let party: PartyBridgeResult | undefined;
      if (quickPartyPayload) {
        party = await bridge.resolveOrCreate(
          actor,
          locked.partyType as "customer" | "supplier",
          quickPartyPayload,
        );
      } else if (explicitPartyId !== undefined) {
        const entity = locked.partyType === "customer"
          ? await ctx.customers.findById(actor.tenantId, explicitPartyId)
          : await ctx.suppliers.withAccessUnit(actor, (unit) => findVisibleSupplierById(unit, actor, explicitPartyId));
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
      if (result.outcome === "title_has_active_abatement") throw titleHasActiveAbatementError();
      // B-LEG-M04-02c (§3.8, A19) — o histórico na MESMA transação da correção: o "antes" vem da linha
      // TRAVADA (findByIdForUpdate), nunca da leitura anterior à unidade; PATCH que não mudou nada não
      // grava linha. Recusa (404/422) sai acima, antes de qualquer gravação.
      const changes = updatedChanges(locked, result.title);
      if (Object.keys(changes).length > 0) {
        await ctx.titleChanges.record({
          tenantId: actor.tenantId,
          titleId: result.title.id,
          kind: "updated",
          changes,
          actorUserId: actor.userId,
        });
      }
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

    // B-LEG-M04-02c (§3.8, A20) — a mudança de situação corre na unidade financeira: trava SHARED do
    // período → CAS na linha do título → histórico, tudo na MESMA transação (se o histórico falha, a
    // situação não muda). A trava da linha é adquirida pelo próprio UPDATE do CAS — é nela que o perdedor
    // de uma corrida bloqueia (R6: período primeiro, linha depois). A corrida tem DUAS unidades curtas e a
    // relêitura fresca do CAS-miss corre no POOL, ENTRE as unidades (fora de qualquer transação): é essa
    // relêitura que a coreografia determinística do T-K11h porta num gate, e mantê-la dentro de uma
    // transação aberta faz o timeout do Prisma matar o perdedor no meio do gate (medido: P2028, a
    // retentativa do T-K11h(2) nunca bloqueia). O molde literal do §3.8 (unidade única + pré-leitura FOR
    // UPDATE) é incompatível com a relêitura fresca portada que B-LEG-M12-03V introduziu: findByIdForUpdate
    // não dispara o gate (que conta findById) e a transação única estoura o timeout. "Verde sem tocar
    // asserção" (A23/T-C9) é o aceite e prevalece sobre o molde. Comportamento externo idêntico ao da main:
    // 404, 422 invalid_status_transition, 422 period_closed e o 409 title_status_conflict da retentativa
    // única quando o estado mudou duas vezes debaixo do chamador.
    const uow = await this.resolveUow();

    // Tentativa 1: CAS contra o estado lido na entrada (getWritable). Se casar, o histórico commita na
    // mesma transação (A20); se não, a unidade fecha sem tocar nada (não segura trava de linha).
    const first = await uow.run(actor.tenantId, async (ctx) => {
      if (!canSeeFinancialRow(await ctx.lockActorYardScope(actor.userId), current.yardId)) throw titleNotFoundError();
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      if (target === "cancelled" && current.sourceType === "fuel_log") {
        const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
        if (locked && !locked.deletedAt) await assertNotFleetManaged(ctx, locked);
      }
      const updated = await ctx.titles.changeStatus({
        tenantId: actor.tenantId,
        financialTitleId: current.id,
        fromStatus: current.status,
        status: target,
        updatedBy: actor.userId,
      });
      if (!updated) return null;
      await this.recordStatusChange(ctx, actor, current.status, updated);
      return updated;
    });
    if (first) return first;

    // O CAS não casou: o estado mudou debaixo do chamador. Relêitura fresca no POOL (READ COMMITTED, fora
    // da unidade — é exatamente aqui que o gate do T-K11h espera), depois valida a transição sobre o fresco.
    const fresh = await this.repository.findById(actor.tenantId, current.id);
    if (!fresh || fresh.deletedAt != null) throw titleNotFoundError();
    assertStatusTransition(fresh.status as never, target);

    // Tentativa 2 (retentativa única): CAS contra o estado fresco, com o histórico na mesma unidade. Se não
    // casar de novo (o estado mudou duas vezes) → 409 title_status_conflict, nunca uma terceira tentativa.
    return uow.run(actor.tenantId, async (ctx) => {
      if (!canSeeFinancialRow(await ctx.lockActorYardScope(actor.userId), current.yardId)) throw titleNotFoundError();
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      if (target === "cancelled" && fresh.sourceType === "fuel_log") {
        const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, fresh.id);
        if (locked && !locked.deletedAt) await assertNotFleetManaged(ctx, locked);
      }
      const retried = await ctx.titles.changeStatus({
        tenantId: actor.tenantId,
        financialTitleId: fresh.id,
        fromStatus: fresh.status,
        status: target,
        updatedBy: actor.userId,
      });
      if (!retried) throw titleStatusConflictError();
      await this.recordStatusChange(ctx, actor, fresh.status, retried);
      return retried;
    });
  }

  // Ω4-4 — guard-only read usado pela LIQUIDAÇÃO (módulo financial-entries) ANTES de gravar o lançamento
  // de caixa: 404 (inexistente/deletado); cancelado → 422 title_cancelled; já pago → 422 title_already_paid;
  // paid_amount + amount > amount → 422 overpayment. NÃO muta (o lançamento é criado depois; se falhar,
  // o título ainda não foi tocado). Retorna o título ESCREVÍVEL (direção/moeda que a liquidação lê).
  async assertPayable(actor: FinancialTitleActorContext, financialTitleId: string, amount: number): Promise<FinancialTitle> {
    const current = await this.getWritable(actor, financialTitleId);
    assertTitleDirection(actor, "read", current.direction);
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
    if (roundMoney(title.paidAmount + title.abatementAmount + amount) > title.amount) {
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
    return this.deleteInternal(actor, current, true);
  }

  private async deleteInternal(actor: FinancialTitleActorContext, current: FinancialTitle, sourceRemoval = false): Promise<FinancialTitle> {
    await this.assertPeriodOpen(actor.tenantId, current.competencia);
    // B-SAN3-12a (§4.3; fecha P-SAN3-20-DELETE-TITULO-COM-CHEQUE na origem) — título com cheque pendente vinculado
    // não se apaga: o cheque compensaria contra um título que sumiu. FAST-FAIL pelo pool; a corrida é fechada abaixo.
    await assertNoPendingCheque(await createDefaultChequePendingReader(), actor.tenantId, current.id);

    // B-SAN3-12a, ciclo 2 (A29; C4-04) — o mesmo conserto do `update`: período → FOR UPDATE do título → re-check do
    // conjunto pendente SOB o lock → soft-delete, tudo na unidade (um vínculo que commitou no meio → 422, nada apagado).
    const uow = await this.resolveUow();
    return uow.run(actor.tenantId, async (ctx) => {
      const scope = await ctx.lockActorYardScope(actor.userId);
      if (!canSeeFinancialRow(scope, current.yardId)) throw titleNotFoundError();
      await ctx.assertPeriodOpenShared(current.competencia, periodClosedError);
      const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
      if (!locked || locked.deletedAt != null || !canSeeFinancialRow(scope, locked.yardId)) throw titleNotFoundError();
      await assertNotFleetManaged(ctx, locked, sourceRemoval);
      await assertNoPendingCheque(ctx.cheques, actor.tenantId, locked.id);
      const result = await ctx.titles.softDelete(actor.tenantId, locked.id, actor.userId);
      if (result.outcome === "not_found") throw titleNotFoundError();
      if (result.outcome === "title_has_payments") throw titleHasPaymentsError();
      // B-LEG-M04-02c (§3.8, A19) — `deleted` com o estado do momento, na MESMA transação do
      // soft-delete. Vale também para o "retirar" de frota, que reusa esta exclusão.
      await ctx.titleChanges.record({
        tenantId: actor.tenantId,
        titleId: locked.id,
        kind: "deleted",
        changes: { status: locked.status, amount: locked.amount },
        actorUserId: actor.userId,
      });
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
    if (!canSeeFinancialRow(await this.actorScope(actor), current.yardId)) throw titleNotFoundError(); // recorte escrita de titulo
    return current;
  }

  // O alcance efetivo de quem pede; só a memória devolve `undefined` (sem recorte).
  private async actorScope(actor: FinancialTitleActorContext): Promise<EffectiveUserAccessScope | undefined> {
    return this.yardAccess?.resolveScope(actor);
  }

  // B-SEG-FINANCEIRO-PATIO (§4.3-3) — o pátio do título novo: o pedido (já conferido por quem chama), o único pátio da conta
  // ou o único pátio da pessoa. Sem nenhum, a organização grava sem pátio e o restrito escolhe um. `null` escrito é despesa
  // geral: só a organização, mesmo com conta de um pátio só.
  private async resolveTitleYard(
    actor: FinancialTitleActorContext,
    accountId: string | undefined,
    requestedYardId: string | null | undefined,
  ): Promise<string | undefined> {
    // A conta que não existe e a que está fora do alcance são recusadas no mesmo ponto e com a mesma resposta.
    if (accountId !== undefined && !(await this.accountResolver(actor.tenantId, accountId))) throw invalidAccountReferenceError();
    const access = this.yardAccess;
    if (access === undefined) return requestedYardId ?? undefined;
    const scope = await access.resolveScope(actor);
    const linked = accountId === undefined ? [] : await this.reachableAccountYards(access, scope, actor.tenantId, accountId);
    const onlyOwnYard = !scope.organizationWide && scope.yardIds.size === 1 ? [...scope.yardIds][0] : undefined;
    const yardId = requestedYardId === null ? undefined : (requestedYardId ?? (linked.length === 1 ? linked[0] : onlyOwnYard));
    if (yardId === undefined) {
      if (!scope.organizationWide) throw yardRequiredError(); // titulo sem patio
      return undefined;
    }
    if (accountId !== undefined && !linked.includes(yardId)) throw accountNotLinkedToYardError(); // conta nao serve ao titulo
    return yardId;
  }

  // §4.3-4 — trocar a conta no PATCH segue a conferência do nascimento.
  private async assertAccountServesTitleYard(
    actor: FinancialTitleActorContext,
    accountId: string | undefined,
    yardId: string | undefined,
  ): Promise<void> {
    if (accountId === undefined || this.yardAccess === undefined) return;
    const scope = await this.yardAccess.resolveScope(actor);
    const linked = await this.reachableAccountYards(this.yardAccess, scope, actor.tenantId, accountId);
    if (yardId !== undefined && !linked.includes(yardId)) throw accountNotLinkedToYardError();
  }

  /** Os pátios da conta. Conta fora do alcance de quem pede responde como a inexistente. */
  private async reachableAccountYards(
    access: FinancialYardAccess,
    scope: EffectiveUserAccessScope,
    tenantId: string,
    accountId: string,
  ): Promise<readonly string[]> {
    const linked = await access.linkedYardIds(tenantId, accountId);
    if (!canReachAccount(scope, linked)) throw invalidAccountReferenceError(); // conta alheia no titulo
    return linked;
  }

  // CHOKEPOINT reutilizável (D-Ω4-A3): consulta financial_period_closes por (tenant_id, period=competencia).
  // period ∈ {closing, closed} → 422 period_closed (guard M2, Ω4-6). Desde o Ω4-6 o endpoint de fechar POVOA a
  // tabela e o guard BLOQUEIA de verdade (reconcile NÃO passa por aqui → fica exento, D-Ω4-5-RECONCILE-META).
  private async assertPeriodOpen(tenantId: string, competencia: string): Promise<void> {
    if (await this.periodCloseRepository.isPeriodClosed(tenantId, competencia)) {
      throw periodClosedError(competencia);
    }
  }

  /**
   * B-LEG-M04-02c (§3.8) — a linha `launched` do ato de lançar: só os campos do contrato (vínculo de
   * parcela quando existe, valor e vencimento). Sempre DENTRO da unidade da criação.
   */
  private async recordLaunched(
    ctx: FinancialUowContext,
    actor: FinancialTitleActorContext,
    title: FinancialTitle,
  ): Promise<void> {
    await ctx.titleChanges.record({
      tenantId: actor.tenantId,
      titleId: title.id,
      kind: "launched",
      changes: launchedChanges(title),
      actorUserId: actor.userId,
    });
  }

  /** §3.8 — `status_changed` só quando a situação mudou de fato: pedir a que já está não grava linha. */
  private async recordStatusChange(
    ctx: FinancialUowContext,
    actor: FinancialTitleActorContext,
    fromStatus: string,
    title: FinancialTitle,
  ): Promise<void> {
    if (fromStatus === title.status) return;
    await ctx.titleChanges.record({
      tenantId: actor.tenantId,
      titleId: title.id,
      kind: "status_changed",
      changes: { status: { from: fromStatus, to: title.status } },
      actorUserId: actor.userId,
    });
  }
}

// B-SAN3-12a (§4.3) — enquanto o conjunto "cheque pendente do título" (porta estreita `cheque-pending-reader.ts`) não
// estiver vazio, o saldo do título só muda pela compensação do cheque ou pelo desvínculo → 422 title_has_pending_cheque.
// Ciclo 2 (A29) — o leitor entra por parâmetro (idioma `poolUndoReaders`/`unitUndoReaders` do serviço de lançamentos):
// a porta do pool no fast-fail, `ctx.cheques` (a transação da unidade) no re-check sob o lock.
// -----------------------------------------------------------------------------------------------
// B-LEG-M04-02b (§3.4/§3.5) — auxiliares do lançamento (fora da classe: são puros)
// -----------------------------------------------------------------------------------------------

/** Cadastro rápido (`party`) já validado: tipo, permissões do lado, conflito com `party_id` e payload. */
type QuickPartyRequest = { readonly partyType: QuickPartyType; readonly payload: QuickPartyPayload };

type PreparedInstallmentLaunch = {
  readonly grades: readonly InstallmentGrade[];
  readonly totalCentavos: number;
  readonly baseInput: CreateFinancialTitleInput;
  readonly requestFingerprint: string;
  readonly quickParty?: QuickPartyRequest;
};

// Mesmas regras do #707 (createWithParty), extraídas para valer também no endpoint de parcelas.
function readQuickPartyRequest(actor: FinancialTitleActorContext, body: RawRecord): QuickPartyRequest | undefined {
  if (body.party === undefined || body.party === null) return undefined;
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
  return { partyType, payload: parseQuickPartyPayload(body.party, partyType) };
}

/** O pátio escrito no pedido. `null` escrito é "despesa geral, sem pátio"; campo ausente é outra coisa: o sistema decide. */
export function readRequestedYard(body: RawRecord): string | null | undefined {
  const raw = body.yard_id !== undefined ? body.yard_id : body.yardId;
  return raw === null ? null : parseOptionalUuid(raw, "yardId")?.toLowerCase();
}

/** 4-bis — a repetição não devolve título que saiu do alcance de quem pede: 409, sem nada do título. */
function assertReplayVisible(scope: EffectiveUserAccessScope | undefined, titles: readonly FinancialTitle[]): void {
  if (titles.some((title) => !canSeeFinancialRow(scope, title.yardId))) throw clientActionConflictError(); // repeticao fora do alcance
}

/** Dinheiro do título (numeric(12,2), já arredondado a 2 casas) -> centavos inteiros. */
function amountToCentavos(amount: number): number {
  return Math.round(amount * 100);
}

/** Vencimento como ISO para o histórico. Títulos criados por `createForSource` podem não trazer o
 * campo em runtime, então a serialização tolera ausência/null em vez de quebrar o PATCH inteiro. */
// -----------------------------------------------------------------------------------------------
// B-LEG-M04-02c (§3.8) — montagem do `changes` do histórico. Lista FECHADA de campos: só o que o
// contrato enumera, e nunca texto livre. O que entrou aqui é o que a junta confere (A19).
// -----------------------------------------------------------------------------------------------

/** `launched`: o vínculo de parcela quando o título nasceu de um lançamento, mais valor e vencimento. */
function launchedChanges(title: FinancialTitle): Record<string, unknown> {
  return {
    ...(title.launchId === undefined ? {} : { launchId: title.launchId }),
    ...(title.installmentNumber === undefined ? {} : { installmentNumber: title.installmentNumber }),
    ...(title.installmentTotal === undefined ? {} : { installmentTotal: title.installmentTotal }),
    amount: title.amount,
    dueDate: dueDateToIso(title.dueDate),
  };
}

/**
 * `updated`: um par { from, to } por campo QUE MUDOU entre a linha travada e a linha gravada.
 * `partyName` e `description` entram só como { changed: true } — nome de pessoa e texto livre nunca
 * vão para o histórico (M22). Campo que não mudou não aparece; se nada mudou, o chamador não grava.
 */
/**
 * Replay (§3.4, passo 3): impressão digital IGUAL -> os títulos do lançamento, em ordem de parcela
 * (INCLUSIVE os excluídos logicamente, marcados active=false pelo DTO); DIFERENTE -> 409
 * client_action_conflict (nunca sobrescrever em silêncio). `titles` é o repositório do contexto
 * quando chamado dentro da unidade, e o do pool na leitura rápida.
 */
async function replayLaunchTitles(
  titles: Pick<FinancialTitleRepository, "listByLaunch">,
  tenantId: string,
  launch: FinancialTitleLaunch,
  requestFingerprint: string,
): Promise<FinancialTitle[]> {
  if (launch.requestFingerprint !== requestFingerprint) {
    throw clientActionConflictError();
  }
  return titles.listByLaunch(tenantId, launch.id);
}

// §3.4 + E1-2 — impressão digital do pedido: sha-256 do JSON canônico dos campos COMO VIERAM,
// normalizados pelos MESMOS parsers e com os padrões resolvidos ANTES do hash (interval_months
// omitido = 1, status "open", currency "BRL", a grade já calculada pelo §3.3). Assim um reenvio
// semanticamente igual devolve o MESMO lançamento (replay), nunca 409. Valor derivado (competência,
// "agora") não entra; `issue_date` só entra se informado.
function buildNormalizedLaunchRequest(
  input: CreateFinancialTitleInput,
  body: RawRecord,
  grades: readonly InstallmentGrade[],
  totalCentavos: number,
  quickParty?: QuickPartyPayload,
): Record<string, unknown> {
  return {
    direction: input.direction,
    party_type: input.partyType,
    party_id: input.partyId ?? null,
    party: quickParty ? { ...quickParty } : null,
    party_name: input.partyName ?? null,
    document: input.document ?? null,
    description: input.description ?? null,
    category: input.category ?? null,
    issue_date: body.issue_date === undefined && body.issueDate === undefined ? undefined : input.issueDate.toISOString(),
    status: input.status,
    currency: input.currency,
    account_id: input.accountId ?? null,
    cost_center_id: input.costCenterId ?? null,
    financial_category_id: input.financialCategoryId ?? null,
    origin_category_id: input.originCategoryId ?? null,
    document_type_id: input.documentTypeId ?? null,
    // O pátio PEDIDO, nunca o resolvido: a mesma chave com outro pátio é 409. Nulo escrito entra como nulo; campo ausente
    // fica de fora, e a impressão dos pedidos anteriores ao B-J4 não muda.
    ...(readRequestedYard(body) === undefined ? {} : { yard_id: readRequestedYard(body) }),
    total_centavos: totalCentavos,
    installments: grades.map((grade) => ({
      number: grade.number,
      due_date: grade.dueDate.toISOString(),
      amount_centavos: grade.amountCentavos,
    })),
  };
}
const memoryTitleRepository = new InMemoryFinancialTitleRepository();
const memoryPeriodCloseRepository = new InMemoryFinancialPeriodCloseRepository();
// B-LEG-M04-02b (§3.4, passo 3) — singleton de memória dos lançamentos: é o MESMO objeto que a
// unidade de trabalho de memória journala (createFinancialUnitOfWork), senão a leitura rápida da
// chave não enxergaria o que a unidade gravou.
const memoryLaunchRepository = new InMemoryFinancialTitleLaunchRepository();
// B-LEG-M04-02c (§3.8) — singleton de memória do histórico: é o MESMO objeto que a unidade de
// trabalho de memória journala (createFinancialUnitOfWork), senão a leitura do …/history não
// enxergaria o que a unidade gravou.
const memoryChangeRepository = new InMemoryFinancialTitleChangeRepository();
let defaultServicePromise: Promise<FinancialTitleService> | undefined;
let defaultLaunchRepositoryPromise: Promise<FinancialTitleLaunchRepository> | undefined;
let defaultChangeRepositoryPromise: Promise<FinancialTitleChangeRepository> | undefined;

// Default PERMISSIVO: os caminhos diretos (tests -db) que montam o serviço manualmente não validam
// classificação; o FK (Prisma) é a autoridade de existência e a lista fechada ativa é do produto.
const permissiveClassificationResolver: FinancialClassificationResolver = {
  costCenter: async () => true,
  financialCategory: async () => true,
  // B-LEG-M04-02b (§3.6) — origem e forma: a FK (simples/composta) é a autoridade de existência.
  originCategory: async () => true,
  documentType: async () => true,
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
  // B-LEG-M04-02b (§3.6) — origem: categoria ATIVA, VISÍVEL à organização (global OU do tenant) e de
  // kind=ORIGEM (categoria HISTORICO em origin_category_id -> 400; T-B12/M15).
  originCategory: async (tenantId, originCategoryId) => {
    const item = await getMemoryFinancialCategoryRepositoryForTests().findVisibleById(tenantId, originCategoryId);
    return item !== undefined && item.isActive && item.kind === "ORIGEM";
  },
  // B-LEG-M04-02b (§3.6) — forma prevista: DocumentType ATIVO da organização (#697). Import dinâmico
  // para não criar ciclo entre módulos.
  documentType: async (tenantId, documentTypeId) => {
    const { getMemoryDocumentTypeRepositoryForTests } = await import("../document-types/document-types.service.js");
    const item = await getMemoryDocumentTypeRepositoryForTests().findById(tenantId, documentTypeId);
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

/** B-LEG-M04-02b — o repositório de lançamentos da LEITURA RÁPIDA da chave (fora da unidade). */
export async function createDefaultFinancialTitleLaunchRepository(): Promise<FinancialTitleLaunchRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryLaunchRepository;
  }
  defaultLaunchRepositoryPromise ??= (async () => {
    const { createPrismaFinancialTitleLaunchRepository } = await import("./financial-title-launch-prisma.repository.js");
    return createPrismaFinancialTitleLaunchRepository();
  })();
  return defaultLaunchRepositoryPromise;
}

export function getMemoryFinancialTitleLaunchRepositoryForTests(): InMemoryFinancialTitleLaunchRepository {
  return memoryLaunchRepository;
}

/** B-LEG-M04-02c — o repositório do histórico na LEITURA (GET …/history, fora da unidade). */
export async function createDefaultFinancialTitleChangeRepository(): Promise<FinancialTitleChangeRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return memoryChangeRepository;
  }
  defaultChangeRepositoryPromise ??= (async () => {
    const { createPrismaFinancialTitleChangeRepository } = await import("./financial-title-change-prisma.repository.js");
    return createPrismaFinancialTitleChangeRepository();
  })();
  return defaultChangeRepositoryPromise;
}

export function getMemoryFinancialTitleChangeRepositoryForTests(): InMemoryFinancialTitleChangeRepository {
  return memoryChangeRepository;
}

export function resetFinancialTitleRuntimeForTests(): void {
  memoryTitleRepository.reset();
  memoryPeriodCloseRepository.reset();
  memoryLaunchRepository.reset();
  memoryChangeRepository.reset();
  defaultServicePromise = undefined;
  defaultLaunchRepositoryPromise = undefined;
  defaultChangeRepositoryPromise = undefined;
}

async function createPrismaFinancialTitleService(): Promise<FinancialTitleService> {
  const { createPrismaFinancialTitleRepository, createPrismaFinancialPeriodCloseRepository } = await import(
    "./financial-title-prisma.repository.js"
  );
  const [repository, periodCloseRepository] = await Promise.all([
    createPrismaFinancialTitleRepository(),
    createPrismaFinancialPeriodCloseRepository(),
  ]);
  // A FK composta segue como a autoridade da referência de conta (P2003 → 400).
  // A classificação é validada CONTRA O BANCO (lista fechada): centro de custo ativo do tenant e categoria
  // ativa visível (global OU do tenant). A FK é o backstop de existência; aqui checa-se o estado ativo.
  const { createPrismaCostCenterRepository, createPrismaFinancialCategoryRepository } = await import(
    "../registry/financial-classifications/index.js"
  );
  const { createPrismaDocumentTypeRepository } = await import("../document-types/document-types-prisma.repository.js");
  const [costCenters, categories, documentTypes] = await Promise.all([
    createPrismaCostCenterRepository(),
    createPrismaFinancialCategoryRepository(),
    createPrismaDocumentTypeRepository(),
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
    // B-LEG-M04-02b (§3.6) — origem: categoria ATIVA, VISÍVEL e kind=ORIGEM. A FK simples é o
    // backstop de existência; aqui checa-se visibilidade, estado e tipo.
    originCategory: async (tenantId, originCategoryId) => {
      const item = await categories.findVisibleById(tenantId, originCategoryId);
      return item !== undefined && item.isActive && item.kind === "ORIGEM";
    },
    // B-LEG-M04-02b (§3.6) — forma prevista: DocumentType ATIVO da organização. A FK composta
    // (tenant_id, document_type_id) é o backstop de existência e de isolamento.
    documentType: async (tenantId, documentTypeId) => {
      const item = await documentTypes.findById(tenantId, documentTypeId);
      return item !== undefined && item.isActive;
    },
  };
  const [{ prisma }, { RlsPrismaFinancialYardAccess, createPrismaAccountReader }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../financial-entries/financial-entry-prisma.repository.js"),
  ]);
  const yards = new RlsPrismaFinancialYardAccess(prisma);
  const accounts = await createPrismaAccountReader();
  return new FinancialTitleService(
    repository,
    periodCloseRepository,
    // B-SEG-FINANCEIRO-PATIO — conta desconhecida responde 400 antes da conferência de pátio, e a alheia responde igual.
    async (tenantId, accountId) => (await accounts.findAccount(tenantId, accountId)) !== undefined,
    createDefaultFinancialUnitOfWork,
    classificationResolver,
    undefined,
    undefined,
    undefined,
    yards,
  );
}
