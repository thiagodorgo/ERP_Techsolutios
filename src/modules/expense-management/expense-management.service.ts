import { parseBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { canManageUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import {
  InMemoryExpenseManagementRepository,
  hashExpensePayload,
  type ExpenseDomainRepository,
  type ExpenseManagementRepository,
  type ExpenseSyncTransactionRepository,
} from "./expense-management.repository.js";
import {
  ExpenseManagementError,
  ExpenseVehicleOutOfReachError,
  FIELD_EXPENSE_CATEGORIES,
  FIELD_EXPENSE_REVIEW_STATUSES,
  fieldExpenseCategory,
  type CreateExpenseItemInput,
  type CreateExpenseReportInput,
  type ExpenseActorContext,
  type ExpenseCategory,
  type ExpenseItem,
  type ExpenseReport,
  type ExpenseReportReview,
  type ExpenseReviewAction,
  type ExpenseReviewContext,
  type ListResult,
  type SyncExpenseActionResult,
  type SyncExpenseActionsResult,
} from "./expense-management.types.js";
import {
  EXPENSE_SYNC_EVENT_TYPE,
  SyncActionAlreadyClaimedError,
  decodeSyncReceiptKey,
  isCompleteSyncReceipt,
  mapTransientSyncFailure,
  parseCreateItemCommand,
  parseCreateReportCommand,
  assertReportCostCenter,
  prepareSyncAction,
  syncBusyError,
  syncCommandReportId,
  type ExpenseSyncCommand,
  type ExpenseSyncConflictCode,
  type PreparedSyncAction,
} from "./expense-sync.js";
import {
  optionalString,
  parseLimit,
  parseNonNegativeNumber,
  parseOffset,
  parseOptionalDate,
  parseOptionalUuid,
  parseReportIds,
  parseReportStatus,
  parseExpensePolicy,
  parseRequiredUuid,
} from "./expense-management.validators.js";

type RawRecord = Record<string, unknown>;

const editableStatuses = new Set(["draft", "returned"]);
const decidableStatuses = new Set(["submitted", "approved_manager"]);
const expenseCategories: ExpenseCategory[] = [
  { key: "fuel", label: "Combustível", receiptRequired: true, defaultLimit: 300 },
  { key: "meal", label: "Alimentação", receiptRequired: true, defaultLimit: 150 },
  { key: "hotel", label: "Hotel", receiptRequired: true, defaultLimit: 800 },
  { key: "toll", label: "Pedágio", receiptRequired: true },
  { key: "parking", label: "Estacionamento", receiptRequired: true },
  { key: "transport", label: "Transporte", receiptRequired: true },
  { key: "materials", label: "Materiais emergenciais", receiptRequired: true },
  { key: "other", label: "Outros", receiptRequired: false },
  { key: "damage", label: "Dano", receiptRequired: true },
  { key: "maintenance", label: "Manutenção", receiptRequired: true },
];

type SyncEffect = {
  readonly resultRef: string;
  /** relatório ORIGINAL do efeito — agregado do evento de prova (v2 §4.5: o evento de item aponta o relatório) */
  readonly aggregateId: string;
};

export class ExpenseManagementService {
  constructor(private readonly repository: ExpenseManagementRepository) {}

  listPolicies(actor: ExpenseActorContext, query: RawRecord) {
    return this.repository.listPolicies({
      tenantId: actor.tenantId,
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  writePolicy(actor: ExpenseActorContext, body: RawRecord, previousId?: string) {
    const policy = parseExpensePolicy(body);
    return this.repository.writePolicy({
      ...policy, tenantId: actor.tenantId,
      previousId: previousId === undefined ? undefined : parseRequiredUuid(previousId, "policyId"),
    });
  }

  listCategories(): ListResult<ExpenseCategory> {
    return {
      items: expenseCategories,
      total: expenseCategories.length,
      limit: expenseCategories.length,
      offset: 0,
    };
  }

  listReports(actor: ExpenseActorContext, query: RawRecord) {
    const canReadAll = hasPermission(actor, "expense_report:read");
    return this.repository.listReports({
      tenantId: actor.tenantId,
      employeeUserId: canReadAll ? optionalString(query.employeeUserId ?? query.employee_user_id, 80) : actor.userId,
      status: parseReportStatus(query.status),
      missingCostCenter: (query.missing_cost_center ?? query.missingCostCenter) === "true",
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  /** Sempre os do próprio ator, mesmo para quem lê todos: é o que o aplicativo acompanha. */
  listOwnReportSituations(actor: ExpenseActorContext, query: RawRecord) {
    return this.repository.listOwnReportSituations({
      tenantId: actor.tenantId,
      employeeUserId: actor.userId,
      reportIds: parseReportIds(query.report_ids),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async listFuelExpenses(actor: ExpenseActorContext, query: RawRecord) {
    if (!hasPermission(actor, "expense_report:read")) {
      throw new ExpenseManagementError(403, "FORBIDDEN", "permission_required", "Você não tem permissão para consultar os gastos de campo.");
    }
    const fieldView = query.view === "field";
    const category = query.category;
    const fieldCategory = FIELD_EXPENSE_CATEGORIES.find((known) => known === category);
    if (fieldView && category !== undefined && !fieldCategory) {
      throw new ExpenseManagementError(400, "EXPENSE_INVALID", "invalid_category", "Tipo de gasto inválido.");
    }
    const reportStatus = fieldView && query.report_status !== undefined
      ? FIELD_EXPENSE_REVIEW_STATUSES.find((known) => known === query.report_status) : undefined;
    if (fieldView && query.report_status !== undefined && !reportStatus) {
      throw new ExpenseManagementError(400, "EXPENSE_INVALID", "invalid_status", "Situação inválida.");
    }
    const fieldCategories = !fieldView ? undefined
      : expenseCategories.map(({ key }) => key).filter((key) => !fieldCategory || fieldExpenseCategory(key) === fieldCategory);
    return this.repository.listFuelExpenses({
      fieldCategories,
      fieldReportStatus: reportStatus,
      fieldItemId: fieldView ? parseOptionalUuid(query.item_id, "item_id") : undefined,
      fieldMaintenanceOrderId: fieldView ? parseOptionalUuid(query.maintenance_order_id, "maintenance_order_id") : undefined,
      fieldDateOrder: fieldView && query.order === "asc" ? "asc" : undefined,
      tenantId: actor.tenantId,
      userId: actor.userId,
      yardId: parseOptionalUuid(query.yard_id, "yard_id")?.toLowerCase(),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  getReport(actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    return this.loadReadableReport(this.repository, actor, reportId);
  }

  async createReport(actor: ExpenseActorContext, body: RawRecord): Promise<ExpenseReport> {
    const input = parseCreateReportCommand(actor, body);

    return this.applyCreateReport(this.repository, actor, input);
  }

  async updateReport(actor: ExpenseActorContext, reportId: string, body: RawRecord): Promise<ExpenseReport> {
    try {
      return await this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
        const current = await this.loadLockedReadableReport(repository, actor, reportId);
        if (!editableStatuses.has(current.status)) {
          throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_editable", "Only draft or returned reports can be updated.");
        }

        const periodStart = parseOptionalDate(body.periodStart ?? body.period_start, "periodStart");
        const periodEnd = parseOptionalDate(body.periodEnd ?? body.period_end, "periodEnd");
        const advanceAmountValue = body.advanceAmount ?? body.advance_amount;
        const updated = await repository.updateReport({
          tenantId: actor.tenantId,
          reportId,
          periodStart,
          periodEnd,
          origin: optionalString(body.origin, 80),
          workOrderId: parseOptionalUuid(body.workOrderId ?? body.work_order_id, "workOrderId"),
          projectId: optionalString(body.projectId ?? body.project_id, 120),
          costCenter: optionalString(body.costCenter ?? body.cost_center, 120),
          city: optionalString(body.city, 120),
          advanceAmount: advanceAmountValue === undefined
            ? undefined
            : parseNonNegativeNumber(advanceAmountValue, "advanceAmount"),
          policyVersion: optionalString(body.policyVersion ?? body.policy_version, 80),
        });

        await this.recordEvent(repository, actor, updated.id, "expense_report.updated", { status: updated.status });

        return updated;
      });
    } catch (error) {
      throw mapTransientSyncFailure(error);
    }
  }

  async addItem(actor: ExpenseActorContext, reportId: string, body: RawRecord) {
    const input = parseCreateItemCommand(actor.tenantId, reportId, body, actor.userId);
    try {
      return await this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
        await this.loadReportReceivingItems(repository, actor, reportId);
        return this.insertItem(repository, actor, input);
      });
    } catch (error) {
      throw mapTransientSyncFailure(error);
    }
  }

  async submitReport(actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    try {
      // Conserto c1 do #525 (§2(b)3) — a submissão HTTP lê e grava na MESMA transação, com a linha do relatório
      // travada: serializa com o comprovante (que trava a mesma linha) nos dois repositórios.
      return await this.repository.withSyncTransaction(actor.tenantId, (repository) => this.applySubmitReport(repository, actor, reportId));
    } catch (error) {
      // §12.2 item 4 — falha transitória de banco (o 55P03 do teto da trava inclusive) sai 503 `sync_busy`, nunca 400.
      throw mapTransientSyncFailure(error);
    }
  }

  /**
   * B-O6R-03a (Ω6R-DIN-009) — sync de despesas do app de campo. Por ação, em ordem:
   *   1. valida e normaliza o comando e calcula o fingerprint v2 — SEM tocar o banco (400 antes de qualquer tx);
   *   2. lookup compatível (chave crua do legado + K2t), resolvido sem efeito se a ação já existe;
   *   3. uma transação por ação: repete o lookup, faz o CLAIM como primeira escrita, executa o efeito, completa o
   *      recibo e grava o evento de prova — tudo no mesmo commit;
   *   4. quem perde a corrida na PK relê FORA da transação abortada e resolve; não achou recibo completo → 503.
   * A ação pertence a quem a enviou primeiro (`D-03a-MESMA-CHAVE-OUTRO-ATOR = A`): outro ator recebe conflito.
   * Erro na ação k deixa 1..k-1 confirmadas, como antes; o reenvio delas é reconhecido.
   */
  async syncExpenseActions(actor: ExpenseActorContext, body: RawRecord): Promise<SyncExpenseActionsResult> {
    const actions = body.actions;
    if (!Array.isArray(actions)) {
      throw new ExpenseManagementError(400, "EXPENSE_SYNC_INVALID", "invalid_actions", "actions must be an array.");
    }

    const results: SyncExpenseActionResult[] = [];
    for (const action of actions) {
      if (!isRecord(action)) {
        throw new ExpenseManagementError(400, "EXPENSE_SYNC_INVALID", "invalid_action", "Each action must be an object.");
      }

      // passo 1 — validação e normalização PURAS: erro sintático sai 400 sem abrir transação (A10).
      const prepared = prepareSyncAction(actor, action);
      results.push(await this.runSyncAction(actor, prepared));
    }

    return { results };
  }

  private async runSyncAction(actor: ExpenseActorContext, prepared: PreparedSyncAction): Promise<SyncExpenseActionResult> {
    try {
      const recorded = await this.repository.withSyncTransaction(actor.tenantId, (repository) =>
        this.resolveRecordedAction(repository, actor, prepared),
      );
      if (recorded) return recorded;

      return await this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
        const concurrent = await this.resolveRecordedAction(repository, actor, prepared);
        if (concurrent) return concurrent;

        const claim = await repository.claimMobileActionReceipt({
          tenantId: actor.tenantId,
          receiptKey: prepared.receiptKey,
          actorUserId: actor.userId,
          actionType: prepared.actionType,
        });
        const effect = await this.applySyncCommand(repository, actor, prepared.command);
        await repository.completeMobileActionReceipt(claim, { resultRef: effect.resultRef, processedAt: new Date() });
        await repository.createEvent({
          tenantId: actor.tenantId,
          aggregateId: effect.aggregateId,
          eventType: EXPENSE_SYNC_EVENT_TYPE,
          payloadHash: prepared.fingerprint,
          actorUserId: actor.userId,
        });

        return syncResult(prepared, "processed", effect.resultRef, false, null);
      });
    } catch (error) {
      if (error instanceof SyncActionAlreadyClaimedError) return this.resolveAfterLostClaim(actor, prepared);
      // Nada foi gravado e a chave segue livre: o aparelho guarda o gasto, e reenviar a mesma ação vale quando a viatura entrar no alcance.
      if (error instanceof ExpenseVehicleOutOfReachError) return syncResult(prepared, "conflict", undefined, false, "invalid_vehicle_reference");
      throw mapTransientSyncFailure(error);
    }
  }

  /** Perdedor da PK: a transação dele já rolou para trás; relê numa transação NOVA e nunca refaz o efeito. */
  private async resolveAfterLostClaim(actor: ExpenseActorContext, prepared: PreparedSyncAction): Promise<SyncExpenseActionResult> {
    let resolved: SyncExpenseActionResult | undefined;
    try {
      resolved = await this.repository.withSyncTransaction(actor.tenantId, (repository) =>
        this.resolveRecordedAction(repository, actor, prepared),
      );
    } catch (error) {
      throw mapTransientSyncFailure(error);
    }
    if (!resolved) throw syncBusyError();

    return resolved;
  }

  /**
   * A ação já tem recibo? Resolve SEM escrita (v2 §2.1, §4.2; v3). `undefined` = ação nova.
   * Ordem fail-closed: dono → ambiguidade → legado → K2t (completo, tipo, agregado original, prova do MESMO ator).
   */
  private async resolveRecordedAction(
    repository: ExpenseSyncTransactionRepository,
    actor: ExpenseActorContext,
    prepared: PreparedSyncAction,
  ): Promise<SyncExpenseActionResult | undefined> {
    const { legacy, current } = await repository.findSyncActionReceipts({
      tenantId: actor.tenantId,
      clientActionId: prepared.clientActionId,
    });
    if (!legacy && !current) return undefined;

    // v3 + D-03a-MESMA-CHAVE-OUTRO-ATOR = A: a ação pertence a quem a enviou primeiro.
    if ((legacy && legacy.actorUserId !== actor.userId) || (current && current.actorUserId !== actor.userId)) {
      return conflict(prepared, "action_owned_by_other_actor", undefined);
    }
    if (legacy && current) return conflict(prepared, "receipt_ambiguous", undefined);

    if (legacy) {
      // O evento antigo hasheava só {type, clientActionId}: não há prova do payload. Responder processed seria
      // autenticação falsa; o pedido atual NUNCA é promovido a prova (M13).
      if (legacy.actionType !== prepared.actionType) return conflict(prepared, "payload_mismatch", legacy.resultRef);
      if (!isCompleteSyncReceipt(legacy)) return conflict(prepared, "receipt_unverifiable", undefined);
      return conflict(prepared, "legacy_payload_unverifiable", legacy.resultRef);
    }

    const receipt = current!;
    if (decodeSyncReceiptKey(receipt.clientActionId) !== prepared.clientActionId) return conflict(prepared, "receipt_unverifiable", undefined);
    if (!isCompleteSyncReceipt(receipt)) return conflict(prepared, "receipt_unverifiable", undefined);
    if (receipt.actionType !== prepared.actionType) return conflict(prepared, "payload_mismatch", receipt.resultRef);

    // O agregado vem do RECIBO e da relação persistida, nunca do novo payload (A13).
    const aggregateId = await repository.findSyncReceiptAggregate({ tenantId: actor.tenantId, receipt });
    if (!aggregateId) return conflict(prepared, "receipt_unverifiable", undefined);
    const requestedReportId = syncCommandReportId(prepared.command);
    if (requestedReportId !== undefined && requestedReportId !== aggregateId) {
      return conflict(prepared, "payload_mismatch", receipt.resultRef);
    }

    const proof = await repository.findExpenseEvent({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      aggregateId,
      eventType: EXPENSE_SYNC_EVENT_TYPE,
      payloadHash: prepared.fingerprint,
    });
    if (!proof) {
      const ownSyncEvents = await repository.countExpenseEvents({
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        aggregateId,
        eventType: EXPENSE_SYNC_EVENT_TYPE,
      });
      return ownSyncEvents > 0
        ? conflict(prepared, "payload_mismatch", receipt.resultRef)
        : conflict(prepared, "receipt_unverifiable", undefined);
    }

    // Um hash não concede permissão: a leitura do agregado é conferida AGORA.
    await this.loadReadableReport(repository, actor, aggregateId);

    return syncResult(prepared, "processed", receipt.resultRef, true, null);
  }

  /** Efeito do comando no repositório da transação. Regras de transição só rodam aqui — nunca num replay (A7). */
  private async applySyncCommand(
    repository: ExpenseSyncTransactionRepository,
    actor: ExpenseActorContext,
    command: ExpenseSyncCommand,
  ): Promise<SyncEffect> {
    if (command.type === "expense_report.create") {
      const report = await this.applyCreateReport(repository, actor, command.input);
      return { resultRef: report.id, aggregateId: report.id };
    }
    if (command.type === "expense_item.create") {
      await this.loadReportReceivingItems(repository, actor, command.reportId);
      const item = await this.insertItem(repository, actor, command.input);
      return { resultRef: item.id, aggregateId: item.reportId };
    }

    if (command.type === "expense_item.withdraw") {
      await this.applyWithdrawItem(repository, actor, command);
      return { resultRef: command.itemId, aggregateId: command.reportId };
    }

    const report = await this.applySubmitReport(repository, actor, command.reportId);
    return { resultRef: report.id, aggregateId: report.id };
  }

  // ---------- rotinas internas compartilhadas por REST e sync (o repositório decide a transação) ----------

  private async loadReadableReport(repository: ExpenseDomainRepository, actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    const report = await repository.getReport({ tenantId: actor.tenantId, reportId });
    if (!report) throw notFound();
    this.assertCanReadReport(actor, report);

    return report;
  }

  private async loadLockedReadableReport(repository: ExpenseSyncTransactionRepository, actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    const report = await repository.lockReportForUpdate({ tenantId: actor.tenantId, reportId });
    if (!report) throw notFound();
    this.assertCanReadReport(actor, report);
    return report;
  }

  private async loadReportReceivingItems(repository: ExpenseSyncTransactionRepository, actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    const current = await this.loadLockedReadableReport(repository, actor, reportId);
    if (!editableStatuses.has(current.status)) {
      throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_editable", "Only draft or returned reports can receive new items.");
    }

    return current;
  }

  private async applyCreateReport(repository: ExpenseDomainRepository, actor: ExpenseActorContext, input: CreateExpenseReportInput): Promise<ExpenseReport> {
    assertReportCostCenter(input);
    assertCreationRequirements("expenseReport", {
      period_start: input.periodStart, period_end: input.periodEnd, origin: input.origin, cost_center: input.costCenter,
    });
    const report = await repository.createReport(input);
    await this.recordEvent(repository, actor, report.id, "expense_report.created", { status: report.status });

    return report;
  }

  private async insertItem(repository: ExpenseDomainRepository, actor: ExpenseActorContext, input: CreateExpenseItemInput): Promise<ExpenseItem> {
    const item = await repository.addItem(input);
    await this.recordEvent(repository, actor, input.reportId, "expense_item.created", { itemId: item.id, amount: item.amount });

    return item;
  }

  /**
   * O autor corrige um gasto do relatório DEVOLVIDO retirando-o e lançando de novo. A pessoa é travada antes do
   * relatório, como em toda decisão; o reenvio e a aprovação disputam a mesma trava do relatório.
   */
  private async applyWithdrawItem(
    repository: ExpenseSyncTransactionRepository,
    actor: ExpenseActorContext,
    { reportId, itemId, reason }: Extract<ExpenseSyncCommand, { type: "expense_item.withdraw" }>,
  ): Promise<void> {
    const context = await repository.readReviewContext({ tenantId: actor.tenantId, actorUserId: actor.userId, reportId, lockActor: true });
    if (!context) throw notFound();
    const report = await this.loadLockedReadableReport(repository, actor, reportId);
    if (!isSamePerson(report.employeeUserId, actor.userId)) {
      throw new ExpenseManagementError(403, "FORBIDDEN", "author_only", "Só o autor do relatório pode retirar um gasto.");
    }
    if (report.status !== "returned") {
      throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_withdrawable", "Só dá para retirar gasto de relatório devolvido.");
    }
    if (report.withdrawnItems.some(({ id }) => id === itemId)) {
      throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "item_already_withdrawn", "Este gasto já foi retirado do relatório.");
    }
    const withdrawn = await repository.withdrawItem({
      tenantId: actor.tenantId, reportId, itemId, actorUserId: actor.userId, reason, withdrawnAt: new Date(), financeEnabled: context.financeEnabled,
    });
    if (!withdrawn) throw notFound();
    await this.recordEvent(repository, actor, reportId, "expense_item.withdrawn", { itemId, reason });
  }

  async approveReportAsManager(actor: ExpenseActorContext, rawReportId: string): Promise<ExpenseReport> {
    if (!hasPermission(actor, "expense_report:approve_manager")) {
      throw new ExpenseManagementError(403, "FORBIDDEN", "permission_required", "A aprovação exige a permissão de gestor.");
    }
    const reportId = parseRequiredUuid(rawReportId, "reportId");

    try {
      return await this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
        const report = await this.loadLockedReadableReport(repository, actor, reportId);
        if (isSamePerson(report.createdBy, actor.userId) || isSamePerson(report.employeeUserId, actor.userId)) {
          throw new ExpenseManagementError(403, "FORBIDDEN", "self_approval_forbidden", "Você não pode aprovar o próprio relatório de despesas.");
        }

        const reach = await repository.readApprovalReach({
          tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [report.employeeUserId],
        });
        if (!canManageUserTarget(reach.actorScope, reach.scopeOf(report.employeeUserId), false)) throw notFound();

        if (report.status === "approved_manager") return report;
        if (report.status !== "submitted") {
          throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_approvable", "Só relatórios enviados podem ser aprovados.");
        }

        const approved = await repository.approveReportAsManager(report);
        await this.recordEvent(repository, actor, approved.id, "expense_report.approved_manager", { status: approved.status });
        return approved;
      });
    } catch (error) {
      throw mapTransientSyncFailure(error);
    }
  }

  /** O relatório inteiro para quem avalia: gastos de toda categoria, última decisão, conta e ações possíveis agora. */
  async reviewReport(actor: ExpenseActorContext, rawReportId: string): Promise<ExpenseReportReview> {
    if (!hasPermission(actor, "expense_report:read")) throw reviewForbidden();
    const reportId = parseRequiredUuid(rawReportId, "reportId");
    return this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
      const context = await repository.readReviewContext({ tenantId: actor.tenantId, actorUserId: actor.userId, reportId, lockActor: false });
      const report = await repository.getReport({ tenantId: actor.tenantId, reportId });
      if (!context || !report) throw notFound();
      return this.buildReview(repository, actor, report, context);
    });
  }

  /**
   * O gestor aprova, o Financeiro lança a conta e paga (RODADA-13, item 4). Devolver reabre o relatório para o autor;
   * recusar encerra. Aprovar no Financeiro grava a situação, o passo e a conta na MESMA transação: ou tudo, ou nada.
   */
  async decideReport(actor: ExpenseActorContext, rawReportId: string, decision: "return" | "reject" | "approve_finance", body: RawRecord): Promise<ExpenseReportReview> {
    if (!hasPermission(actor, "expense_report:read") || !hasPermission(actor, `expense_report:${decision}`)) throw reviewForbidden();
    const reportId = parseRequiredUuid(rawReportId, "reportId");
    const reason = optionalString(body.reason, 500);
    if (decision !== "approve_finance" && !reason) {
      throw new ExpenseManagementError(422, "EXPENSE_REPORT_INVALID", "reason_required", "Informe o motivo.", "reason");
    }
    const dueDate = parseDueDate(body.dueDate ?? body.due_date);

    try {
      return await this.repository.withSyncTransaction(actor.tenantId, async (repository) => {
        const context = await repository.readReviewContext({ tenantId: actor.tenantId, actorUserId: actor.userId, reportId, lockActor: true });
        const report = context && await repository.lockReportForUpdate({ tenantId: actor.tenantId, reportId });
        if (!context || !report) throw notFound();
        const reach = await this.readReviewReach(repository, actor, report, context);
        if (!reach.finance && !(decision === "return" && reach.manager)) throw notFound();
        if (isOwnReport(actor, report)) {
          throw new ExpenseManagementError(403, "FORBIDDEN", "self_approval_forbidden", "Você não pode avaliar o próprio relatório de despesas.");
        }

        const decidedAt = new Date();
        if (decision !== "approve_finance") {
          const target = decision === "return" ? "returned" : "rejected";
          if (report.status === target) return this.buildReview(repository, actor, report, context);
          if (!decidableStatuses.has(report.status)) throw notDecidable();
          const stepType = reach.finance ? "finance" as const : "manager" as const;
          const decided = await repository.recordReportDecision({ report, actorUserId: actor.userId, stepType, decision: target, reason, decidedAt });
          await this.recordEvent(repository, actor, report.id, `expense_report.${target}`, { status: decided.status });
          return this.buildReview(repository, actor, decided, context);
        }

        if (report.status !== "approved_manager" && report.status !== "approved_finance") {
          throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "manager_approval_required", "O gestor precisa aprovar o relatório antes do Financeiro.");
        }
        if (!context.financeEnabled) {
          throw new ExpenseManagementError(403, "FORBIDDEN", "module_not_enabled", "O módulo Financeiro não está habilitado.");
        }
        const existing = await repository.findReimbursement({ tenantId: actor.tenantId, reportId });
        if (report.reimbursementAmount > 0 && !existing) {
          if (!dueDate) throw new ExpenseManagementError(422, "EXPENSE_REPORT_INVALID", "due_date_required", "Informe o vencimento do reembolso.", "dueDate");
          await repository.launchReimbursement(report, context, { actorUserId: actor.userId, dueDate, issueDate: decidedAt });
        }
        if (report.status === "approved_finance") return this.buildReview(repository, actor, report, context);
        const approved = await repository.recordReportDecision({ report, actorUserId: actor.userId, stepType: "finance", decision: "approved", decidedAt });
        await this.recordEvent(repository, actor, report.id, "expense_report.approved_finance", { status: approved.status });
        return this.buildReview(repository, actor, approved, context);
      });
    } catch (error) {
      throw mapTransientSyncFailure(error);
    }
  }

  private async readReviewReach(repository: ExpenseSyncTransactionRepository, actor: ExpenseActorContext, report: ExpenseReport, context: ExpenseReviewContext) {
    const reach = await repository.readApprovalReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [report.employeeUserId] });
    return {
      finance: hasPermission(actor, "expense_report:approve_finance") && canSeeFinancialRow(context.yardScope, context.yardId),
      manager: hasPermission(actor, "expense_report:approve_manager") && canManageUserTarget(reach.actorScope, reach.scopeOf(report.employeeUserId), false),
    };
  }

  private async buildReview(repository: ExpenseSyncTransactionRepository, actor: ExpenseActorContext, report: ExpenseReport, context: ExpenseReviewContext): Promise<ExpenseReportReview> {
    const reach = await this.readReviewReach(repository, actor, report, context);
    if (!reach.finance && !reach.manager && !canSeeFinancialRow(context.yardScope, context.yardId)) throw notFound();
    const reimbursement = await repository.findReimbursement({ tenantId: actor.tenantId, reportId: report.id });
    const actions: ExpenseReviewAction[] = [];
    if (!isOwnReport(actor, report)) {
      const launchable = report.status === "approved_manager" || (report.status === "approved_finance" && report.reimbursementAmount > 0 && !reimbursement);
      if (reach.manager && report.status === "submitted") actions.push("approve_manager");
      if (reach.finance && context.financeEnabled && launchable) actions.push("approve_finance");
      if (decidableStatuses.has(report.status)) {
        if ((reach.finance || reach.manager) && hasPermission(actor, "expense_report:return")) actions.push("return");
        if (reach.finance && hasPermission(actor, "expense_report:reject")) actions.push("reject");
      }
    }
    return {
      report, employeeName: context.employeeName, reimbursement, actions,
      lastDecision: await repository.findLastReportDecision({ tenantId: actor.tenantId, reportId: report.id }),
    };
  }

  private async applySubmitReport(repository: ExpenseSyncTransactionRepository, actor: ExpenseActorContext, reportId: string): Promise<ExpenseReport> {
    // Conserto c1 do #525 (§2(b)3) — a trava primeiro; só então a leitura e o UPDATE de sempre. O `reportSubmit` do
    // lote roda em `withSyncTransaction` e herda a trava.
    const current = await this.loadLockedReadableReport(repository, actor, reportId);
    if (!editableStatuses.has(current.status) && current.status !== "ready_to_submit") {
      throw new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_submittable", "Only draft, returned or ready_to_submit reports can be submitted.");
    }
    if (current.items.length === 0) {
      throw new ExpenseManagementError(422, "EXPENSE_REPORT_INVALID", "empty_report", "At least one expense item is required before submit.");
    }

    const submitted = await repository.submitReport({
      tenantId: actor.tenantId,
      reportId,
      submittedAt: new Date(),
    });
    await this.recordEvent(repository, actor, submitted.id, "expense_report.submitted", { status: submitted.status });

    return submitted;
  }

  private assertCanReadReport(actor: ExpenseActorContext, report: ExpenseReport): void {
    if (hasPermission(actor, "expense_report:read")) return;
    if (hasPermission(actor, "expense_report:read_own") && report.employeeUserId === actor.userId) return;

    throw new ExpenseManagementError(403, "FORBIDDEN", "permission_required", "Report is not visible for this actor.");
  }

  private recordEvent(repository: ExpenseDomainRepository, actor: ExpenseActorContext, aggregateId: string, eventType: string, payload: RawRecord) {
    return repository.createEvent({
      tenantId: actor.tenantId,
      aggregateId,
      eventType,
      payloadHash: hashExpensePayload(payload),
      actorUserId: actor.userId,
    });
  }
}

const memoryRepository = new InMemoryExpenseManagementRepository();
let defaultServicePromise: Promise<ExpenseManagementService> | undefined;

export function createMemoryExpenseManagementService(): ExpenseManagementService {
  return new ExpenseManagementService(memoryRepository);
}

export function getMemoryExpenseManagementRepositoryForTests(): InMemoryExpenseManagementRepository {
  return memoryRepository;
}

export async function createDefaultExpenseManagementService(): Promise<ExpenseManagementService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryExpenseManagementService();
  }

  defaultServicePromise ??= createPrismaExpenseManagementService();

  return defaultServicePromise;
}

export function resetExpenseManagementRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaExpenseManagementService(): Promise<ExpenseManagementService> {
  const { createPrismaExpenseManagementRepository } = await import("./expense-management-prisma.repository.js");
  const repository = await createPrismaExpenseManagementRepository();

  return new ExpenseManagementService(repository);
}

function syncResult(
  prepared: PreparedSyncAction,
  status: SyncExpenseActionResult["status"],
  resultRef: string | undefined,
  replayed: boolean,
  errorCode: ExpenseSyncConflictCode | null,
): SyncExpenseActionResult {
  return { clientActionId: prepared.clientActionId, type: prepared.actionType, status, resultRef, replayed, errorCode };
}

/** Conflito por ação: não aborta o lote, não grava nada, e não altera o recibo original (v2 §4.2). */
function conflict(prepared: PreparedSyncAction, errorCode: ExpenseSyncConflictCode, resultRef: string | undefined): SyncExpenseActionResult {
  return syncResult(prepared, "conflict", resultRef, true, errorCode);
}

function hasPermission(actor: ExpenseActorContext, permission: Permission): boolean {
  return actor.permissions.includes(permission);
}

function isOwnReport(actor: ExpenseActorContext, report: ExpenseReport): boolean {
  return isSamePerson(report.createdBy, actor.userId) || isSamePerson(report.employeeUserId, actor.userId);
}

function reviewForbidden(): ExpenseManagementError {
  return new ExpenseManagementError(403, "FORBIDDEN", "permission_required", "Seu perfil não inclui a avaliação de despesas.");
}

function notDecidable(): ExpenseManagementError {
  return new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", "status_not_decidable", "A situação do relatório mudou. Atualize e confira de novo.");
}

function parseDueDate(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = parseBusinessDate(value);
  if (Number.isNaN(parsed.getTime())) throw new ExpenseManagementError(422, "EXPENSE_REPORT_INVALID", "invalid_due_date", "Vencimento inválido.", "dueDate");
  return parsed;
}

function notFound(): ExpenseManagementError {
  return new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Expense report was not found.");
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
