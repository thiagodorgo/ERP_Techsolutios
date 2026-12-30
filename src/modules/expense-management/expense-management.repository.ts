import { resolveUsersReach, type UsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { createHash, randomUUID } from "node:crypto";
import { createDefaultFinancialUnitOfWork } from "../financial-uow/financial-uow.js";
import { ExpenseManagementError, expenseReportBalance, fieldExpenseCategory, FIELD_EXPENSE_ORIGINS } from "./expense-management.types.js";
import { findExpenseReimbursementInUnit, launchExpenseReimbursementInUnit } from "./expense-reimbursement.js";
import { expenseAmountInWholeCents, sumExpenseItemAmounts } from "./expense-management.validators.js";

import {
  SyncActionAlreadyClaimedError,
  findCompatibleSyncReceipts,
  issueSyncClaim,
  type ClaimMobileActionReceiptInput,
  type SyncClaim,
  type SyncReceiptLookup,
} from "./expense-sync.js";
import type {
  CompleteMobileActionReceiptInput,
  CountExpenseEventsInput,
  CreateExpenseEventInput,
  CreateExpenseItemInput,
  CreateExpenseReceiptInput,
  CreateExpenseReportInput,
  ExpenseEvent,
  ExpenseItem,
  ExpensePolicy,
  WriteExpensePolicyInput,
  ExpenseReceiptRecord,
  ExpenseReport,
  FindExpenseEventInput,
  ListExpenseReportsInput,
  ListOwnReportSituationsInput,
  OwnReportSituation,
  ListFuelExpensesInput,
  FuelExpenseRow,
  ExpenseReimbursement,
  ExpenseReportDecision,
  ExpenseReviewContext,
  FieldExpenseSummary,
  ListResult,
  MobileActionReceipt,
  UpdateExpenseReportInput,
  WithdrawExpenseItemInput,
} from "./expense-management.types.js";

/** Operações de domínio de despesa — as mesmas fora e dentro da transação de sync. */
export interface ExpenseDomainRepository {
  listPolicies(input: { readonly tenantId: string; readonly limit: number; readonly offset: number }): Promise<ListResult<ExpensePolicy>>;
  writePolicy(input: WriteExpensePolicyInput): Promise<ExpensePolicy>;
  listReports(input: ListExpenseReportsInput): Promise<ListResult<ExpenseReport>>;
  listOwnReportSituations(input: ListOwnReportSituationsInput): Promise<ListResult<OwnReportSituation>>;
  getReport(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined>;
  createReport(input: CreateExpenseReportInput): Promise<ExpenseReport>;
  updateReport(input: UpdateExpenseReportInput): Promise<ExpenseReport>;
  addItem(input: CreateExpenseItemInput): Promise<ExpenseItem>;
  submitReport(input: { readonly tenantId: string; readonly reportId: string; readonly submittedAt: Date }): Promise<ExpenseReport>;
  createEvent(input: CreateExpenseEventInput): Promise<ExpenseEvent>;
  // B-RDV-COMPROVANTE — comprovante persistido (modelo ExpenseReceipt já existente; sem migração).
  findExpenseItem(input: { readonly tenantId: string; readonly reportId: string; readonly itemId: string }): Promise<ExpenseItem | undefined>;
  createExpenseReceipt(input: CreateExpenseReceiptInput): Promise<ExpenseReceiptRecord>;
  findLatestStoredExpenseReceipt(input: { readonly tenantId: string; readonly itemId: string }): Promise<ExpenseReceiptRecord | undefined>;
  findExpenseReceiptById(input: { readonly tenantId: string; readonly receiptId: string }): Promise<ExpenseReceiptRecord | undefined>;
  findReportIdForExpenseItem(input: { readonly tenantId: string; readonly itemId: string }): Promise<string | undefined>;
}

/**
 * B-O6R-03a — repositório LIGADO a uma transação de sync. Só existe dentro de `withSyncTransaction`: claim,
 * efeito, recibo e eventos usam a mesma transação. Não tem `withSyncTransaction` — a rotina interna nunca abre
 * transação aninhada nem readquire a fila da memória (v2 §4.3).
 */
export interface ExpenseSyncTransactionRepository extends ExpenseDomainRepository {
  readApprovalReach(input: Parameters<typeof resolveUsersReach>[0]): Promise<UsersReach>;
  approveReportAsManager(report: ExpenseReport): Promise<ExpenseReport>;
  /** Alcance financeiro de quem decide. `lockActor` prende a pessoa e vem ANTES da trava do relatório (usuário → relatório → período → título). */
  readReviewContext(input: { readonly tenantId: string; readonly actorUserId: string; readonly reportId: string; readonly lockActor: boolean }): Promise<ExpenseReviewContext | undefined>;
  /** Grava a situação e o passo da decisão (motivo inclusive) na mesma transação. */
  recordReportDecision(input: RecordExpenseDecisionInput): Promise<ExpenseReport>;
  findLastReportDecision(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReportDecision | undefined>;
  launchReimbursement(report: ExpenseReport, context: ExpenseReviewContext, input: { readonly actorUserId: string; readonly dueDate: Date; readonly issueDate: Date }): Promise<ExpenseReimbursement>;
  findReimbursement(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReimbursement | undefined>;
  /** Marca o gasto como retirado, desfaz o que ele criou na Frota e refaz o total, tudo nesta transação. Nada se apaga. */
  withdrawItem(input: WithdrawExpenseItemInput): Promise<ExpenseItem | undefined>;
  /** Busca EXATA pela chave gravada (crua do legado ou K2t). */
  findMobileActionReceipt(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<MobileActionReceipt | undefined>;
  /** Lookup compatível: chave crua E K2t do mesmo id externo, origem discriminada pela busca. */
  findSyncActionReceipts(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<SyncReceiptLookup>;
  /** PRIMEIRA escrita da transação: INSERT puro, status processed, resultado nulo transitório. Colisão → SyncActionAlreadyClaimedError. */
  claimMobileActionReceipt(input: ClaimMobileActionReceiptInput): Promise<SyncClaim>;
  /** Completa o recibo do claim desta transação com o resultado, antes do commit. */
  completeMobileActionReceipt(claim: SyncClaim, completion: CompleteMobileActionReceiptInput): Promise<void>;
  /** Prova de replay: tenant + ATOR + agregado + tipo + hash — o ator é obrigatório no predicado. */
  findExpenseEvent(input: FindExpenseEventInput): Promise<ExpenseEvent | undefined>;
  countExpenseEvents(input: CountExpenseEventsInput): Promise<number>;
  /** Relatório ORIGINAL de um recibo, no tenant: create/submit → resultRef; item → item persistido → relatório. */
  findSyncReceiptAggregate(input: { readonly tenantId: string; readonly receipt: MobileActionReceipt }): Promise<string | undefined>;
  /**
   * Conserto c1 do #525 (§2(b)1, §12.4) — TRAVA a linha do relatório nesta transação e devolve o relatório relido. Só
   * existe dentro da transação. No Prisma: `lock_timeout` LOCAL de 2 s e `SELECT … FOR UPDATE` (o 55P03 sai 503
   * `sync_busy`); na memória, as transações já são serializadas pela fila. Todo escritor de `expense_reports.status`
   * (comprovante, submissão HTTP e do lote; e, quando nascerem, aprovação, devolução e baixa) abre com ela.
   */
  lockReportForUpdate(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined>;
}

export interface ExpenseManagementRepository extends ExpenseDomainRepository {
  listFuelExpenses(input: ListFuelExpensesInput): Promise<FieldExpenseList>;
  /** Uma transação tenant-scoped por ação de sync; o callback recebe o repositório ligado a ela. Throw = rollback de tudo. */
  withSyncTransaction<T>(tenantId: string, work: (repository: ExpenseSyncTransactionRepository) => Promise<T>): Promise<T>;
  /**
   * Conserto c1 do #525 (§12.1) — leitura NOVA, fora de qualquer transação: existe linha de comprovante com este
   * `file_key`? É a prova que a compensação exige antes de apagar um objeto (o commit ambíguo da Q1). Rara (só na
   * compensação), não pede índice.
   */
  findExpenseReceiptByFileKey(input: { readonly tenantId: string; readonly fileKey: string }): Promise<ExpenseReceiptRecord | undefined>;
  reset?(): void;
}

export type FieldExpenseList = ListResult<FuelExpenseRow> & { readonly summary?: FieldExpenseSummary };

export type RecordExpenseDecisionInput = {
  readonly report: ExpenseReport;
  readonly actorUserId: string;
  readonly stepType: "manager" | "finance";
  readonly decision: "approved" | "returned" | "rejected";
  readonly reason?: string;
  readonly decidedAt: Date;
};

export const DECIDED_REPORT_STATUS = { approved: "approved_finance", returned: "returned", rejected: "rejected" } as const;

type MemorySnapshot = {
  readonly decisions: Map<string, ExpenseReportDecision>;
  readonly policies: Map<string, ExpensePolicy>;
  readonly reports: Map<string, ExpenseReport>;
  readonly items: Map<string, ExpenseItem>;
  readonly receipts: Map<string, MobileActionReceipt>;
  readonly events: Map<string, ExpenseEvent>;
  readonly expenseReceipts: Map<string, ExpenseReceiptRecord>;
};

export class InMemoryExpenseManagementRepository implements ExpenseManagementRepository, ExpenseSyncTransactionRepository {
  private readonly policies = new Map<string, ExpensePolicy>();
  private readonly reports = new Map<string, ExpenseReport>();
  private readonly items = new Map<string, ExpenseItem>();
  private readonly receipts = new Map<string, MobileActionReceipt>();
  private readonly events = new Map<string, ExpenseEvent>();
  private readonly decisions = new Map<string, ExpenseReportDecision>();
  // B-RDV-COMPROVANTE — comprovantes persistidos (o espelho em memória do modelo ExpenseReceipt).
  private readonly expenseReceipts = new Map<string, ExpenseReceiptRecord>();
  // B-O6R-03a (v2 §4.3, B5/M14) — fila por instância: transações de sync em memória são SERIALIZADAS. Sem ela, o
  // restore do snapshot de uma transação que falha apagaria o commit de outra que rodou no meio.
  private syncQueue: Promise<void> = Promise.resolve();

  async withSyncTransaction<T>(_tenantId: string, work: (repository: ExpenseSyncTransactionRepository) => Promise<T>): Promise<T> {
    const previous = this.syncQueue;
    let release!: () => void;
    this.syncQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    const snapshot = this.snapshot();
    try {
      return await work(this);
    } catch (error) {
      this.restore(snapshot);
      throw error;
    } finally {
      release();
    }
  }

  async listPolicies(input: { readonly tenantId: string; readonly limit: number; readonly offset: number }): Promise<ListResult<ExpensePolicy>> {
    this.ensureDefaultPolicy(input.tenantId);
    const items = [...this.policies.values()]
      .filter((policy) => policy.tenantId === input.tenantId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return paginate(items, input.limit, input.offset);
  }

  async writePolicy(input: WriteExpensePolicyInput): Promise<ExpensePolicy> {
    return this.withSyncTransaction(input.tenantId, async () => {
      const previous = input.previousId ? this.policies.get(input.previousId) : undefined;
      if (input.previousId && (!previous || previous.tenantId !== input.tenantId || previous.version === "default")) {
        throw expensePolicyNotFound();
      }
      if (previous?.effectiveTo) throw expensePolicySuperseded();
      this.ensureDefaultPolicy(input.tenantId);
      const now = new Date();
      const policy: ExpensePolicy = {
        id: randomUUID(), tenantId: input.tenantId, version: randomUUID(), name: input.name, status: "active",
        categoryRules: input.categoryRules, limits: input.limits,
        approvalRules: previous?.approvalRules ?? {}, receiptRules: previous?.receiptRules ?? {},
        effectiveFrom: now, createdAt: now, updatedAt: now,
      };
      if (previous) this.policies.set(previous.id, { ...previous, effectiveTo: now, updatedAt: now, status: "archived" });
      this.policies.set(policy.id, policy);
      return policy;
    });
  }

  async listReports(input: ListExpenseReportsInput): Promise<ListResult<ExpenseReport>> {
    const items = this.sortedReports()
      .filter((report) => report.tenantId === input.tenantId)
      .filter((report) => !input.employeeUserId || report.employeeUserId === input.employeeUserId)
      .filter((report) => !input.status || report.status === input.status)
      .filter((report) => !input.missingCostCenter || !report.costCenter?.trim());

    return paginate(items, input.limit, input.offset);
  }

  async listOwnReportSituations(input: ListOwnReportSituationsInput): Promise<ListResult<OwnReportSituation>> {
    const items = this.sortedReports()
      .filter((report) => report.tenantId === input.tenantId && report.employeeUserId === input.employeeUserId)
      .filter((report) => !input.reportIds || input.reportIds.includes(report.id))
      .map(({ id, status, submittedAt, updatedAt }) => ({ id, status, submittedAt, updatedAt, lastDecision: this.decisions.get(id) }));

    return paginate(items, input.limit, input.offset);
  }

  async listFuelExpenses(input: ListFuelExpensesInput): Promise<FieldExpenseList> {
    // O repositório em memória não guarda vínculo de OS com pátio.
    const categories: readonly string[] = input.fieldCategories ?? ["fuel"];
    const dateDirection = input.fieldDateOrder === "asc" ? 1 : -1;
    const items: FuelExpenseRow[] = input.yardId ? [] : [...this.items.values()]
      .filter((item) => item.tenantId === input.tenantId && !item.withdrawal && categories.includes(item.categoryKey)
        && (!input.fieldItemId || input.fieldItemId === item.id)
        && (!input.fieldMaintenanceOrderId || (item.fleetEffectKind === "maintenance_order" && item.fleetEffectId === input.fieldMaintenanceOrderId))
        && (!input.fieldCategories || FIELD_EXPENSE_ORIGINS.includes(this.reports.get(item.reportId)?.origin ?? "")))
      .sort((left, right) => dateDirection * (left.spentAt.getTime() - right.spentAt.getTime()) || left.id.localeCompare(right.id))
      .map(({ id, reportId, spentAt, amount, currency, categoryKey }) => ({
        id, reportId, spentAt, amount, currency, yardId: null,
        category: fieldExpenseCategory(categoryKey),
        plate: null, employeeName: null, reportStatus: this.reports.get(reportId)?.status ?? "draft",
        hasReceipt: [...this.expenseReceipts.values()].some((receipt) => receipt.itemId === id && receipt.uploadStatus === "uploaded" && Boolean(receipt.fileKey)),
      }));
    if (!input.fieldCategories) return paginate(items, input.limit, input.offset);
    const count = (status: string) => items.filter((item) => item.reportStatus === status).length;
    return {
      ...paginate(input.fieldReportStatus ? items.filter((item) => item.reportStatus === input.fieldReportStatus) : items, input.limit, input.offset),
      summary: { submitted: count("submitted"), approved_manager: count("approved_manager"), approved_finance: count("approved_finance"), returned: count("returned"), rejected: count("rejected") },
    };
  }

  async getReport(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined> {
    const report = this.reports.get(input.reportId);
    if (!report || report.tenantId !== input.tenantId) return undefined;

    return this.attachItems(report);
  }

  // Conserto c1 do #525 (§2(b)1) — na memória as transações de sync já são SERIALIZADAS pela `syncQueue`: a trava é a
  // própria fila, e a leitura devolve o relatório como está agora.
  async lockReportForUpdate(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined> {
    return this.getReport(input);
  }

  async createReport(input: CreateExpenseReportInput): Promise<ExpenseReport> {
    const now = new Date();
    const report: ExpenseReport = {
      id: randomUUID(),
      tenantId: input.tenantId,
      employeeUserId: input.employeeUserId,
      status: "draft",
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      origin: input.origin,
      workOrderId: input.workOrderId,
      projectId: input.projectId,
      costCenter: input.costCenter,
      city: input.city,
      advanceAmount: input.advanceAmount,
      totalAmount: 0,
      reimbursementAmount: 0,
      currency: input.currency,
      policyVersion: input.policyVersion,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      items: [],
      withdrawnItems: [],
    };

    this.reports.set(report.id, report);

    return report;
  }

  async updateReport(input: UpdateExpenseReportInput): Promise<ExpenseReport> {
    const current = await this.getReport({ tenantId: input.tenantId, reportId: input.reportId });
    if (!current) throw new Error("Report not found.");

    const updated = this.recalculate({
      ...current,
      periodStart: input.periodStart ?? current.periodStart,
      periodEnd: input.periodEnd ?? current.periodEnd,
      origin: input.origin ?? current.origin,
      workOrderId: input.workOrderId ?? current.workOrderId,
      projectId: input.projectId ?? current.projectId,
      costCenter: input.costCenter ?? current.costCenter,
      city: input.city ?? current.city,
      advanceAmount: input.advanceAmount ?? current.advanceAmount,
      policyVersion: input.policyVersion ?? current.policyVersion,
      updatedAt: new Date(),
    });

    this.reports.set(updated.id, { ...updated, items: [] });

    return updated;
  }

  async addItem(input: CreateExpenseItemInput): Promise<ExpenseItem> {
    const report = await this.getReport({ tenantId: input.tenantId, reportId: input.reportId });
    if (!report) throw new Error("Report not found.");

    const now = new Date();
    const item: ExpenseItem = {
      id: randomUUID(),
      tenantId: input.tenantId,
      reportId: input.reportId,
      categoryKey: input.categoryKey,
      spentAt: input.spentAt,
      city: input.city,
      vendorName: input.vendorName,
      amount: input.amount,
      currency: input.currency,
      km: input.km,
      notes: input.notes,
      policyFlags: input.policyFlags,
      vehicleId: input.vehicleId,
      fuelLiters: input.fuelLiters,
      odometerKm: input.odometerKm,
      damageDescription: input.damageDescription,
      maintenanceDescription: input.maintenanceDescription,
      createdAt: now,
      updatedAt: now,
    };

    const items = [...report.items, item];
    const total = expenseAmountInWholeCents(sumExpenseItemAmounts(items), "totalAmount");
    const updated = this.recalculate({ ...report, items, updatedAt: now }, total);
    this.items.set(item.id, item);
    this.reports.set(updated.id, { ...updated, items: [] });

    return item;
  }

  // A memória não guarda a Frota: desfazer o efeito é provado no PostgreSQL.
  async withdrawItem(input: WithdrawExpenseItemInput): Promise<ExpenseItem | undefined> {
    const report = await this.getReport(input);
    const item = report?.items.find(({ id }) => id === input.itemId);
    if (!report || !item) return undefined;
    const withdrawn: ExpenseItem = {
      ...item, updatedAt: input.withdrawnAt,
      withdrawal: { withdrawnAt: input.withdrawnAt, withdrawnBy: input.actorUserId, reason: input.reason },
    };
    this.items.set(item.id, withdrawn);
    this.reports.set(report.id, { ...this.attachItems(report), updatedAt: input.withdrawnAt, items: [] });
    return withdrawn;
  }

  async submitReport(input: { readonly tenantId: string; readonly reportId: string; readonly submittedAt: Date }): Promise<ExpenseReport> {
    const report = await this.getReport({ tenantId: input.tenantId, reportId: input.reportId });
    if (!report) throw new Error("Report not found.");
    const updated = {
      ...report,
      status: "submitted" as const,
      submittedAt: input.submittedAt,
      updatedAt: input.submittedAt,
    };
    this.reports.set(updated.id, { ...updated, items: [] });

    return updated;
  }

  readApprovalReach(input: Parameters<typeof resolveUsersReach>[0]): Promise<UsersReach> {
    return resolveUsersReach(input);
  }

  async approveReportAsManager(report: ExpenseReport): Promise<ExpenseReport> {
    const updated: ExpenseReport = { ...report, status: "approved_manager", updatedAt: new Date() };
    this.reports.set(updated.id, { ...updated, items: [] });
    return updated;
  }

  // A memória não guarda pátio, módulo nem nome de pessoa: o recorte real é provado no PostgreSQL.
  async readReviewContext(input: { readonly tenantId: string; readonly actorUserId: string; readonly reportId: string }): Promise<ExpenseReviewContext | undefined> {
    return (await this.getReport(input)) ? { employeeName: "Autor do relatório", financeEnabled: true } : undefined;
  }

  async recordReportDecision(input: RecordExpenseDecisionInput): Promise<ExpenseReport> {
    const updated: ExpenseReport = { ...input.report, status: DECIDED_REPORT_STATUS[input.decision], updatedAt: input.decidedAt };
    this.reports.set(updated.id, { ...updated, items: [] });
    this.decisions.set(updated.id, { decision: input.decision, reason: input.reason, decidedAt: input.decidedAt });
    return updated;
  }

  async findLastReportDecision(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReportDecision | undefined> {
    return (await this.getReport(input)) ? this.decisions.get(input.reportId) : undefined;
  }

  async launchReimbursement(...[report, context, input]: Parameters<ExpenseSyncTransactionRepository["launchReimbursement"]>): Promise<ExpenseReimbursement> {
    const unit = await createDefaultFinancialUnitOfWork();
    return unit.run(report.tenantId, (ctx) => launchExpenseReimbursementInUnit(ctx, report, context, input));
  }

  async findReimbursement(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReimbursement | undefined> {
    const unit = await createDefaultFinancialUnitOfWork();
    return unit.run(input.tenantId, (ctx) => findExpenseReimbursementInUnit(ctx, input.tenantId, input.reportId));
  }

  async findMobileActionReceipt(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<MobileActionReceipt | undefined> {
    const receipt = this.receipts.get(receiptKey(input.tenantId, input.clientActionId));
    return receipt?.tenantId === input.tenantId ? receipt : undefined;
  }

  findSyncActionReceipts(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<SyncReceiptLookup> {
    return findCompatibleSyncReceipts((exact) => this.findMobileActionReceipt(exact), input);
  }

  async claimMobileActionReceipt(input: ClaimMobileActionReceiptInput): Promise<SyncClaim> {
    const key = receiptKey(input.tenantId, input.receiptKey);
    if (this.receipts.has(key)) throw new SyncActionAlreadyClaimedError(input.receiptKey);

    this.receipts.set(key, {
      tenantId: input.tenantId,
      clientActionId: input.receiptKey,
      actorUserId: input.actorUserId,
      actionType: input.actionType,
      status: "processed",
      resultRef: undefined,
      processedAt: undefined,
      createdAt: new Date(),
    });

    return issueSyncClaim(input);
  }

  async completeMobileActionReceipt(claim: SyncClaim, completion: CompleteMobileActionReceiptInput): Promise<void> {
    const key = receiptKey(claim.tenantId, claim.receiptKey);
    const pending = this.receipts.get(key);
    if (!pending || pending.actorUserId !== claim.actorUserId || pending.resultRef !== undefined) {
      throw new Error("Sync claim is not pending in this transaction.");
    }

    // objeto NOVO, nunca mutação no lugar: o snapshot da transação guarda a referência antiga.
    this.receipts.set(key, { ...pending, resultRef: completion.resultRef, processedAt: completion.processedAt });
  }

  async findExpenseEvent(input: FindExpenseEventInput): Promise<ExpenseEvent | undefined> {
    return [...this.events.values()].find(
      (event) =>
        event.tenantId === input.tenantId &&
        event.actorUserId === input.actorUserId &&
        event.aggregateId === input.aggregateId &&
        event.eventType === input.eventType &&
        event.payloadHash === input.payloadHash,
    );
  }

  async countExpenseEvents(input: CountExpenseEventsInput): Promise<number> {
    return [...this.events.values()].filter(
      (event) =>
        event.tenantId === input.tenantId &&
        event.actorUserId === input.actorUserId &&
        event.aggregateId === input.aggregateId &&
        event.eventType === input.eventType,
    ).length;
  }

  async findSyncReceiptAggregate(input: { readonly tenantId: string; readonly receipt: MobileActionReceipt }): Promise<string | undefined> {
    const resultRef = input.receipt.resultRef;
    if (!resultRef) return undefined;

    if (input.receipt.actionType === "expense_item.create" || input.receipt.actionType === "expense_item.withdraw") {
      const item = this.items.get(resultRef);
      return item && item.tenantId === input.tenantId ? item.reportId : undefined;
    }

    const report = this.reports.get(resultRef);
    return report && report.tenantId === input.tenantId ? report.id : undefined;
  }

  async createEvent(input: CreateExpenseEventInput): Promise<ExpenseEvent> {
    const event: ExpenseEvent = {
      id: randomUUID(),
      tenantId: input.tenantId,
      aggregateId: input.aggregateId,
      eventType: input.eventType,
      payloadHash: input.payloadHash,
      actorUserId: input.actorUserId,
      createdAt: new Date(),
    };
    this.events.set(event.id, event);

    return event;
  }

  // B-RDV-COMPROVANTE — comprovante: item por relatório, criação e leitura do registro persistido.
  async findExpenseItem(input: { readonly tenantId: string; readonly reportId: string; readonly itemId: string }): Promise<ExpenseItem | undefined> {
    const item = this.items.get(input.itemId);
    if (!item || item.tenantId !== input.tenantId || item.reportId !== input.reportId) return undefined;
    return item;
  }

  async createExpenseReceipt(input: CreateExpenseReceiptInput): Promise<ExpenseReceiptRecord> {
    const record: ExpenseReceiptRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      itemId: input.itemId,
      localHash: input.localHash,
      mimeType: input.mimeType,
      uploadStatus: input.uploadStatus,
      fileKey: input.fileKey,
      createdAt: new Date(),
    };
    this.expenseReceipts.set(record.id, record);
    return record;
  }

  async findLatestStoredExpenseReceipt(input: { readonly tenantId: string; readonly itemId: string }): Promise<ExpenseReceiptRecord | undefined> {
    const stored = [...this.expenseReceipts.values()]
      .filter((receipt) => receipt.tenantId === input.tenantId && receipt.itemId === input.itemId && receipt.uploadStatus === "uploaded")
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    return stored[0];
  }

  async findExpenseReceiptById(input: { readonly tenantId: string; readonly receiptId: string }): Promise<ExpenseReceiptRecord | undefined> {
    const receipt = this.expenseReceipts.get(input.receiptId);
    if (!receipt || receipt.tenantId !== input.tenantId) return undefined;
    return receipt;
  }

  async findReportIdForExpenseItem(input: { readonly tenantId: string; readonly itemId: string }): Promise<string | undefined> {
    const item = this.items.get(input.itemId);
    if (!item || item.tenantId !== input.tenantId) return undefined;
    return item.reportId;
  }

  // Conserto c1 do #525 (§12.1) — a re-leitura da compensação.
  async findExpenseReceiptByFileKey(input: { readonly tenantId: string; readonly fileKey: string }): Promise<ExpenseReceiptRecord | undefined> {
    return [...this.expenseReceipts.values()].find((receipt) => receipt.tenantId === input.tenantId && receipt.fileKey === input.fileKey);
  }

  /** Só para testes: os eventos gravados, para contagem escopada. */
  listEventsForTests(tenantId: string): ExpenseEvent[] {
    return [...this.events.values()].filter((event) => event.tenantId === tenantId);
  }

  /** Só para testes: os recibos gravados, para contagem escopada. */
  listReceiptsForTests(tenantId: string): MobileActionReceipt[] {
    return [...this.receipts.values()].filter((receipt) => receipt.tenantId === tenantId);
  }

  /** Só para testes: o tamanho dos cinco mapas — é o que o rollback em memória precisa restaurar (B5). */
  countsForTests(): { policies: number; reports: number; items: number; receipts: number; events: number } {
    return {
      policies: this.policies.size,
      reports: this.reports.size,
      items: this.items.size,
      receipts: this.receipts.size,
      events: this.events.size,
    };
  }

  reset(): void {
    this.policies.clear();
    this.reports.clear();
    this.items.clear();
    this.receipts.clear();
    this.events.clear();
    this.expenseReceipts.clear();
  }

  private snapshot(): MemorySnapshot {
    return {
      decisions: new Map(this.decisions),
      policies: new Map(this.policies),
      reports: new Map(this.reports),
      items: new Map(this.items),
      receipts: new Map(this.receipts),
      events: new Map(this.events),
      expenseReceipts: new Map(this.expenseReceipts),
    };
  }

  private restore(snapshot: MemorySnapshot): void {
    restoreMap(this.decisions, snapshot.decisions);
    restoreMap(this.policies, snapshot.policies);
    restoreMap(this.reports, snapshot.reports);
    restoreMap(this.items, snapshot.items);
    restoreMap(this.receipts, snapshot.receipts);
    restoreMap(this.events, snapshot.events);
    restoreMap(this.expenseReceipts, snapshot.expenseReceipts);
  }

  private sortedReports(): ExpenseReport[] {
    return [...this.reports.values()].map((report) => this.attachItems(report)).sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  private attachItems(report: ExpenseReport): ExpenseReport {
    const items = [...this.items.values()].filter((item) => item.tenantId === report.tenantId && item.reportId === report.id);
    return this.recalculate({
      ...report, items: items.filter((item) => !item.withdrawal), withdrawnItems: items.filter((item) => item.withdrawal),
    });
  }

  private recalculate(report: ExpenseReport, totalAmount = sumExpenseItemAmounts(report.items).toNumber()): ExpenseReport {
    return {
      ...report,
      totalAmount,
      reimbursementAmount: expenseReportBalance(totalAmount, report.advanceAmount).reimbursementAmount,
    };
  }

  private ensureDefaultPolicy(tenantId: string): void {
    const key = `${tenantId}:default`;
    if (this.policies.has(key)) return;

    const now = new Date();
    this.policies.set(key, {
      id: randomUUID(),
      tenantId,
      version: "default",
      name: "Politica padrao de despesas",
      status: "active",
      categoryRules: {},
      limits: {},
      approvalRules: {},
      receiptRules: {},
      effectiveFrom: now,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export function expensePolicyNotFound(): ExpenseManagementError {
  return new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "expense_policy_not_found", "Política de despesa não encontrada.");
}

export function expensePolicySuperseded(): ExpenseManagementError {
  return new ExpenseManagementError(409, "EXPENSE_CONFLICT", "expense_policy_superseded", "Esta versão já foi substituída. Reabra a política atual.");
}

export function hashExpensePayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function receiptKey(tenantId: string, clientActionId: string): string {
  return `${tenantId}:${clientActionId}`;
}

function restoreMap<K, V>(target: Map<K, V>, source: ReadonlyMap<K, V>): void {
  target.clear();
  for (const [key, value] of source) target.set(key, value);
}

function paginate<T>(items: readonly T[], limit: number, offset: number): ListResult<T> {
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  };
}
