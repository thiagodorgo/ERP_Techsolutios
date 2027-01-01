import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessScopedResource } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach, type UsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { financialYardSlice, NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { PrismaVehicleRepository } from "../vehicles/vehicle-prisma.repository.js";
import { PrismaFuelLogRepository } from "../fuel-logs/fuel-log-prisma.repository.js";
import { FuelLogService } from "../fuel-logs/fuel-log.service.js";
import { FuelLogError } from "../fuel-logs/fuel-log.types.js";
import { MaintenanceOrderService } from "../maintenance-orders/maintenance-order.service.js";
import { MaintenanceOrderError } from "../maintenance-orders/maintenance-order.types.js";
import { PrismaMaintenanceOrderRepository } from "../maintenance-orders/maintenance-order-prisma.repository.js";
import { listVehicleTraccarOdometerSamplesPrisma } from "../maintenance-orders/maintenance-order.fleet-odometer.js";
import {
  SyncActionAlreadyClaimedError,
  findCompatibleSyncReceipts,
  isSyncReceiptKeyViolation,
  isWorkOrderForeignKeyViolation,
  issueSyncClaim,
  workOrderNotFoundError,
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
  ExpenseReimbursement,
  ExpenseReportDecision,
  ExpenseReviewContext,
  ListResult,
  MobileActionReceipt,
  UpdateExpenseReportInput,
  WithdrawExpenseItemInput,
} from "./expense-management.types.js";
import { ExpenseManagementError, ExpenseVehicleOutOfReachError, expenseReportBalance, fieldExpenseCategory, FIELD_EXPENSE_ORIGINS, FIELD_EXPENSE_REVIEW_STATUSES } from "./expense-management.types.js";
import { undoExpenseFleetEffectInTx } from "./expense-fleet-undo.js";
import { findExpenseReimbursementInUnit, launchExpenseReimbursementInUnit } from "./expense-reimbursement.js";
import { expenseAmountInWholeCents, sumExpenseItemAmounts } from "./expense-management.validators.js";
import { DECIDED_REPORT_STATUS, expensePolicyNotFound, expensePolicySuperseded, hashExpensePayload } from "./expense-management.repository.js";
import type {
  FieldExpenseList,
  RecordExpenseDecisionInput,
  ExpenseManagementRepository,
  ExpenseSyncTransactionRepository,
} from "./expense-management.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// Formato de UUID em qualquer versão — só para não mandar ao banco um `result_ref` que não é id (A11d).
const anyUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Conserto c1 do #525 (§12.4) — teto da espera pela trava do relatório: abaixo dos 5 s da transação interativa do
 * Prisma. O PostgreSQL cancela a espera com 55P03 (`lock_not_available`), que a lista transitória do módulo leva a
 * 503 `sync_busy`. É `SET LOCAL`: vale para tudo o que vem depois da trava na MESMA transação, o claim inclusive,
 * e morre com ela. Molde: `withTenantRlsBudget` (`src/database/rls.ts`), que faz o mesmo com a função `set_config`
 * e `is_local = true`. Aqui a forma é a instrução `SET LOCAL`, de efeito idêntico, porque o guard 3 de
 * `tests/auth-invariant-guards.test.ts` reserva a função ao `rls.ts` (a fronteira do GUC de identidade). O `SET`
 * não aceita parâmetro de ligação: o literal `'2000ms'` da instrução É esta constante.
 */
export const EXPENSE_REPORT_LOCK_TIMEOUT_MS = 2_000;

/**
 * Repositório sobre um executor Prisma. Na transação de sync ele é construído com o `tx` de `withTenantRls`
 * (B-O6R-03a): claim, efeito, recibo e eventos passam pelo MESMO cliente transacional.
 */
export class PrismaExpenseManagementRepository implements ExpenseSyncTransactionRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async listPolicies(input: { readonly tenantId: string; readonly limit: number; readonly offset: number }): Promise<ListResult<ExpensePolicy>> {
    await this.ensureDefaultPolicy(input.tenantId);
    const where = { tenant_id: input.tenantId };
    const [items, total] = await Promise.all([
      this.client.expensePolicy.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.expensePolicy.count({ where }),
    ]);

    return { items: items.map(mapPolicyRecord), total, limit: input.limit, offset: input.offset };
  }

  async writePolicy(input: WriteExpensePolicyInput): Promise<ExpensePolicy> {
    const previous = input.previousId ? await this.client.expensePolicy.findFirst({
      where: { tenant_id: input.tenantId, id: input.previousId, version: { not: "default" } },
    }) : undefined;
    if (input.previousId && !previous) throw expensePolicyNotFound();
    const now = new Date();
    if (previous) {
      const closed = await this.client.expensePolicy.updateMany({
        where: { tenant_id: input.tenantId, id: previous.id, effective_to: null },
        data: { effective_to: now, status: "archived" },
      });
      if (!closed.count) throw expensePolicySuperseded();
    }
    await this.ensureDefaultPolicy(input.tenantId);
    const policy = await this.client.expensePolicy.create({
      data: {
        tenant_id: input.tenantId, version: randomUUID(), name: input.name, status: "active", effective_from: now,
        category_rules: input.categoryRules as Prisma.InputJsonObject,
        limits: input.limits as Prisma.InputJsonObject,
        approval_rules: (previous?.approval_rules ?? {}) as Prisma.InputJsonValue,
        receipt_rules: (previous?.receipt_rules ?? {}) as Prisma.InputJsonValue,
      },
    });
    return mapPolicyRecord(policy);
  }

  async listReports(input: ListExpenseReportsInput): Promise<ListResult<ExpenseReport>> {
    const where: Prisma.ExpenseReportWhereInput = {
      tenant_id: input.tenantId,
      ...(input.employeeUserId ? { employee_user_id: input.employeeUserId } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.missingCostCenter ? { OR: [{ cost_center: null }, { cost_center: "" }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.client.expenseReport.findMany({
        where,
        include: reportInclude,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
      }),
      this.client.expenseReport.count({ where }),
    ]);

    return { items: items.map(mapReportRecord), total, limit: input.limit, offset: input.offset };
  }

  async listOwnReportSituations(input: ListOwnReportSituationsInput): Promise<ListResult<OwnReportSituation>> {
    const where: Prisma.ExpenseReportWhereInput = {
      tenant_id: input.tenantId,
      employee_user_id: input.employeeUserId,
      ...(input.reportIds ? { id: { in: [...input.reportIds] } } : {}),
    };
    const [records, total] = await Promise.all([
      this.client.expenseReport.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: input.limit,
        skip: input.offset,
        select: {
          id: true, status: true, submitted_at: true, updated_at: true,
          approval_steps: {
            where: { tenant_id: input.tenantId },
            orderBy: [{ created_at: "desc" }, { id: "desc" }],
            take: 1,
            select: { decision: true, reason: true, decided_at: true },
          },
        },
      }),
      this.client.expenseReport.count({ where }),
    ]);
    const items = records.map(({ id, status, submitted_at, updated_at, approval_steps: [step] }) => ({
      id, status: status as ExpenseReport["status"], submittedAt: submitted_at ?? undefined, updatedAt: updated_at,
      lastDecision: step && { decision: step.decision, reason: step.reason ?? undefined, decidedAt: step.decided_at ?? undefined },
    }));

    return { items, total, limit: input.limit, offset: input.offset };
  }

  async listFuelExpenses(input: ListFuelExpensesInput): Promise<FieldExpenseList> {
    const { tenantId, userId, yardId, limit, offset } = input;
    const scope = await readEffectiveReachInTx(this.client, { tenantId, userId });
    const { yardIds } = financialYardSlice(scope);
    const visibleYards = yardId === undefined ? yardIds : yardIds?.filter((id) => id === yardId) ?? [yardId];
    const reviewed = (status: string | undefined): Prisma.ExpenseItemWhereInput => ({
      tenant_id: tenantId,
      withdrawn_at: null,
      id: input.fieldItemId,
      ...(input.fieldMaintenanceOrderId ? { fleet_effect_kind: "maintenance_order", fleet_effect_id: input.fieldMaintenanceOrderId } : {}),
      category_key: input.fieldCategories ? { in: [...input.fieldCategories] } : "fuel",
      report: {
        status,
        ...(input.fieldCategories ? { origin: { in: [...FIELD_EXPENSE_ORIGINS] } } : {}),
        ...(visibleYards === undefined ? {} : { work_order: { yard_id: { in: [...visibleYards] } } }),
      },
    });
    const where = reviewed(input.fieldReportStatus);
    const [rows, total, counts] = await Promise.all([
      this.client.expenseItem.findMany({
        where,
        orderBy: [{ spent_at: input.fieldDateOrder ?? "desc" }, { id: "asc" }],
        skip: offset,
        take: limit,
        select: {
          id: true, report_id: true, spent_at: true, amount: true, currency: true,
          category_key: true,
          vehicle: { select: { plate: true } },
          report: { select: { status: true, work_order: { select: { yard_id: true } } } },
          receipts: { where: { upload_status: "uploaded", file_key: { not: null } }, select: { id: true }, take: 1 },
        },
      }),
      this.client.expenseItem.count({ where }),
      input.fieldCategories ? Promise.all(FIELD_EXPENSE_REVIEW_STATUSES.map((status) => this.client.expenseItem.count({ where: reviewed(status) }))) : undefined,
    ]);
    const eventHash = (row: typeof rows[number]) => hashExpensePayload({ itemId: row.id, amount: row.amount.toNumber() });
    const actors = input.fieldCategories && rows.length > 0 ? await this.client.expenseEvent.findMany({
      where: {
        tenant_id: tenantId, event_type: "expense_item.created",
        aggregate_id: { in: [...new Set(rows.map((row) => row.report_id))] },
        payload_hash: { in: rows.map(eventHash) },
      },
      select: { aggregate_id: true, payload_hash: true, actor_user: { select: { name: true } } },
    }) : [];
    const nameByEvent = new Map(actors.map((event) => [
      `${event.aggregate_id}/${event.payload_hash}`, event.actor_user?.name ?? null,
    ]));
    return {
      items: rows.map((row) => ({
        id: row.id, reportId: row.report_id, spentAt: row.spent_at,
        amount: row.amount.toNumber(), currency: row.currency, yardId: row.report.work_order?.yard_id ?? null,
        category: fieldExpenseCategory(row.category_key),
        plate: row.vehicle?.plate ?? null,
        employeeName: nameByEvent.get(`${row.report_id}/${eventHash(row)}`) ?? null,
        reportStatus: row.report.status,
        hasReceipt: row.receipts.length > 0,
      })),
      total, limit, offset,
      ...(counts ? { summary: { submitted: counts[0], approved_manager: counts[1], approved_finance: counts[2], returned: counts[3], rejected: counts[4] } } : {}),
    };
  }

  async getReport(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined> {
    const report = await this.client.expenseReport.findFirst({
      where: { tenant_id: input.tenantId, id: input.reportId },
      include: reportInclude,
    });

    return report ? mapReportRecord(report) : undefined;
  }

  // Conserto c1 do #525 (§2(b)1, §12.4) — trava a linha do relatório NESTA transação (o `client` é o `tx` do
  // `withTenantRls`; a política RLS de `expense_reports` é `FOR ALL USING tenant`, então a trava respeita a
  // organização) e relê. Molde da trava: `lockProcess` de `auction-prisma.repository.ts`.
  async lockReportForUpdate(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReport | undefined> {
    // id que não é UUID não vai ao `::uuid` do SQL cru: cai na leitura de sempre (que não acha nada).
    if (!anyUuidPattern.test(input.tenantId) || !anyUuidPattern.test(input.reportId)) return this.getReport(input);
    await this.client.$executeRaw`SET LOCAL lock_timeout = '2000ms'`; // = EXPENSE_REPORT_LOCK_TIMEOUT_MS
    await this.client.$queryRaw`
      SELECT id FROM expense_reports
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.reportId}::uuid
      FOR UPDATE
    `;
    return this.getReport(input);
  }

  async createReport(input: CreateExpenseReportInput): Promise<ExpenseReport> {
    const report = await this.client.expenseReport.create({
      data: {
        tenant_id: input.tenantId,
        employee_user_id: input.employeeUserId,
        period_start: input.periodStart,
        period_end: input.periodEnd,
        origin: input.origin,
        work_order_id: input.workOrderId ?? null,
        project_id: input.projectId ?? null,
        cost_center: input.costCenter ?? null,
        city: input.city ?? null,
        advance_amount: input.advanceAmount,
        total_amount: 0,
        reimbursement_amount: 0,
        currency: input.currency,
        policy_version: input.policyVersion ?? null,
        created_by: input.createdBy,
      },
      include: reportInclude,
    }).catch(rethrowWorkOrderForeignKey);

    return mapReportRecord(report);
  }

  async updateReport(input: UpdateExpenseReportInput): Promise<ExpenseReport> {
    const current = await this.getReport({ tenantId: input.tenantId, reportId: input.reportId });
    if (!current) throw new Error("Report not found.");

    const report = await this.client.expenseReport.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: input.reportId } },
      data: {
        ...(input.periodStart ? { period_start: input.periodStart } : {}),
        ...(input.periodEnd ? { period_end: input.periodEnd } : {}),
        ...(input.origin ? { origin: input.origin } : {}),
        ...(input.workOrderId !== undefined ? { work_order_id: input.workOrderId } : {}),
        ...(input.projectId !== undefined ? { project_id: input.projectId } : {}),
        ...(input.costCenter !== undefined ? { cost_center: input.costCenter } : {}),
        ...(input.city !== undefined ? { city: input.city } : {}),
        ...(input.advanceAmount !== undefined ? { advance_amount: input.advanceAmount } : {}),
        ...(input.policyVersion !== undefined ? { policy_version: input.policyVersion } : {}),
      },
      include: reportInclude,
    }).catch(rethrowWorkOrderForeignKey);

    return this.recalculateReport(mapReportRecord(report));
  }

  async addItem(input: CreateExpenseItemInput): Promise<ExpenseItem> {
    await assertExpenseVehicle(this.client, input);
    const item = await this.client.expenseItem.create({
      data: {
        tenant_id: input.tenantId,
        report_id: input.reportId,
        category_key: input.categoryKey,
        spent_at: input.spentAt,
        city: input.city ?? null,
        vendor_name: input.vendorName ?? null,
        amount: input.amount,
        currency: input.currency,
        km: input.km ?? null,
        notes: input.notes ?? null,
        policy_flags: input.policyFlags ? toJsonObject(input.policyFlags) : undefined,
        vehicle_id: input.vehicleId ?? null,
        fuel_liters: input.fuelLiters ?? null,
        odometer_km: input.odometerKm ?? null,
        damage_description: input.damageDescription ?? null,
        maintenance_description: input.maintenanceDescription ?? null,
      },
    });

    const routed = await routeExpenseDestination(this.client, input, item);

    await this.recalculatePersistedReport(input.tenantId, input.reportId);

    return mapItemRecord(routed);
  }

  async withdrawItem(input: WithdrawExpenseItemInput): Promise<ExpenseItem | undefined> {
    const { tenantId, reportId, itemId, actorUserId, financeEnabled } = input;
    const item = await this.client.expenseItem.findFirst({
      where: { tenant_id: tenantId, report_id: reportId, id: itemId, withdrawn_at: null },
    });
    if (!item) return undefined;
    await undoExpenseFleetEffectInTx(this.client as Prisma.TransactionClient, { tenantId, actorUserId, financeEnabled, item: mapItemRecord(item) });
    const withdrawn = await this.client.expenseItem.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: itemId }, withdrawn_at: null },
      data: { withdrawn_at: input.withdrawnAt, withdrawn_by: actorUserId, withdrawal_reason: input.reason },
    });
    await this.recalculatePersistedReport(tenantId, reportId);
    return mapItemRecord(withdrawn);
  }

  // B-RDV-COMPROVANTE — comprovante: item por relatório, criação e leitura do registro persistido.
  async findExpenseItem(input: { readonly tenantId: string; readonly reportId: string; readonly itemId: string }): Promise<ExpenseItem | undefined> {
    const item = await this.client.expenseItem.findFirst({
      where: { tenant_id: input.tenantId, report_id: input.reportId, id: input.itemId },
    });
    return item ? mapItemRecord(item) : undefined;
  }

  async createExpenseReceipt(input: CreateExpenseReceiptInput): Promise<ExpenseReceiptRecord> {
    const receipt = await this.client.expenseReceipt.create({
      data: {
        tenant_id: input.tenantId,
        item_id: input.itemId,
        local_hash: input.localHash,
        mime_type: input.mimeType,
        upload_status: input.uploadStatus,
        file_key: input.fileKey ?? null,
      },
    });
    const item = await this.client.expenseItem.findFirst({
      where: { tenant_id: input.tenantId, id: input.itemId },
      select: { report_id: true, category_key: true, fleet_effect_kind: true, fleet_effect_id: true },
    });
    // B-FROTA-RDV — o anexo do Dano da Frota só nasce do comprovante GUARDADO (`uploaded`) e é uma REFERÊNCIA ao
    // comprovante: sem `storage_key`/`storage_provider`, para que apagar o anexo no módulo de Danos nunca apague o
    // arquivo auditável do RDV (o delete de anexo remove o objeto quando há chave).
    if (
      input.uploadStatus === "uploaded"
      && item?.category_key === "damage"
      && item.fleet_effect_kind === "damage"
      && item.fleet_effect_id
    ) {
      await this.client.damageAttachment.create({
        data: {
          tenant_id: input.tenantId,
          damage_id: item.fleet_effect_id,
          file_url: `/api/v1/expense-reports/${item.report_id}/items/${input.itemId}/receipt/file`,
          mime_type: input.mimeType,
          checksum_sha256: input.localHash,
          metadata: { source: "expense_receipt", receiptId: receipt.id },
          created_by: input.actorUserId ?? null,
        },
      });
    }
    return mapExpenseReceiptRecord(receipt);
  }

  async findLatestStoredExpenseReceipt(input: { readonly tenantId: string; readonly itemId: string }): Promise<ExpenseReceiptRecord | undefined> {
    const receipt = await this.client.expenseReceipt.findFirst({
      where: { tenant_id: input.tenantId, item_id: input.itemId, upload_status: "uploaded" },
      orderBy: [{ created_at: "desc" }],
    });
    return receipt ? mapExpenseReceiptRecord(receipt) : undefined;
  }

  async findExpenseReceiptById(input: { readonly tenantId: string; readonly receiptId: string }): Promise<ExpenseReceiptRecord | undefined> {
    const receipt = await this.client.expenseReceipt.findFirst({
      where: { tenant_id: input.tenantId, id: input.receiptId },
    });
    return receipt ? mapExpenseReceiptRecord(receipt) : undefined;
  }

  async findReportIdForExpenseItem(input: { readonly tenantId: string; readonly itemId: string }): Promise<string | undefined> {
    const item = await this.client.expenseItem.findFirst({
      where: { tenant_id: input.tenantId, id: input.itemId },
      select: { report_id: true },
    });
    return item?.report_id ?? undefined;
  }

  // Conserto c1 do #525 (§12.1) — a re-leitura da compensação: linha com este `file_key` no tenant.
  async findExpenseReceiptByFileKey(input: { readonly tenantId: string; readonly fileKey: string }): Promise<ExpenseReceiptRecord | undefined> {
    const receipt = await this.client.expenseReceipt.findFirst({
      where: { tenant_id: input.tenantId, file_key: input.fileKey },
    });
    return receipt ? mapExpenseReceiptRecord(receipt) : undefined;
  }

  async submitReport(input: { readonly tenantId: string; readonly reportId: string; readonly submittedAt: Date }): Promise<ExpenseReport> {
    const report = await this.client.expenseReport.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: input.reportId } },
      data: { status: "submitted", submitted_at: input.submittedAt },
      include: reportInclude,
    });

    return mapReportRecord(report);
  }

  readApprovalReach(input: Parameters<typeof resolveUsersReach>[0]): Promise<UsersReach> {
    return resolveUsersReach(input, this.client);
  }

  async approveReportAsManager(report: ExpenseReport): Promise<ExpenseReport> {
    const updated = await this.client.expenseReport.update({
      where: { tenant_id_id: { tenant_id: report.tenantId, id: report.id } },
      data: { status: "approved_manager", reimbursement_amount: report.reimbursementAmount },
      include: reportInclude,
    });
    return mapReportRecord(updated);
  }

  async readReviewContext(input: { readonly tenantId: string; readonly actorUserId: string; readonly reportId: string; readonly lockActor: boolean }): Promise<ExpenseReviewContext | undefined> {
    const { tenantId, actorUserId, reportId, lockActor } = input;
    if (!anyUuidPattern.test(reportId)) return undefined;
    const yardScope = !UUID_RE.test(actorUserId) ? NO_FINANCIAL_REACH
      : lockActor ? await this.financeUnit(tenantId).lockActorYardScope(actorUserId)
      : await readEffectiveReachInTx(this.client, { tenantId, userId: actorUserId });
    const [report, tenant] = await Promise.all([
      this.client.expenseReport.findFirst({
        where: { tenant_id: tenantId, id: reportId },
        select: { employee: { select: { name: true } }, work_order: { select: { yard_id: true } } },
      }),
      this.client.tenant.findUnique({ where: { id: tenantId }, select: { modules: true } }),
    ]);
    if (!report) return undefined;
    return {
      employeeName: report.employee.name, yardId: report.work_order?.yard_id ?? undefined, yardScope,
      financeEnabled: normalizeModuleKeys(tenant?.modules ?? []).includes("finance"),
    };
  }

  async recordReportDecision(input: RecordExpenseDecisionInput): Promise<ExpenseReport> {
    const { report, decision } = input;
    const updated = await this.client.expenseReport.update({
      where: { tenant_id_id: { tenant_id: report.tenantId, id: report.id } },
      data: { status: DECIDED_REPORT_STATUS[decision], reimbursement_amount: report.reimbursementAmount },
      include: reportInclude,
    });
    await this.client.expenseApprovalStep.create({
      data: {
        tenant_id: report.tenantId, report_id: report.id, step_type: input.stepType, actor_user_id: input.actorUserId,
        decision, reason: input.reason ?? null, decided_at: input.decidedAt,
      },
    });
    return mapReportRecord(updated);
  }

  async findLastReportDecision(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReportDecision | undefined> {
    const step = await this.client.expenseApprovalStep.findFirst({
      where: { tenant_id: input.tenantId, report_id: input.reportId },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      select: { decision: true, reason: true, decided_at: true, actor_user: { select: { name: true } } },
    });
    return step
      ? { decision: step.decision, reason: step.reason ?? undefined, actorName: step.actor_user?.name, decidedAt: step.decided_at ?? undefined }
      : undefined;
  }

  launchReimbursement(...[report, context, input]: Parameters<ExpenseSyncTransactionRepository["launchReimbursement"]>): Promise<ExpenseReimbursement> {
    return launchExpenseReimbursementInUnit(this.financeUnit(report.tenantId), report, context, input);
  }

  findReimbursement(input: { readonly tenantId: string; readonly reportId: string }): Promise<ExpenseReimbursement | undefined> {
    return findExpenseReimbursementInUnit(this.financeUnit(input.tenantId), input.tenantId, input.reportId);
  }

  /** Só existe dentro de `withSyncTransaction`: aqui o executor é sempre o `tx` da organização. */
  private financeUnit(tenantId: string) {
    return createFinancialUowContextForTx(this.client as Prisma.TransactionClient, tenantId);
  }

  async findMobileActionReceipt(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<MobileActionReceipt | undefined> {
    const receipt = await this.client.mobileActionReceipt.findUnique({
      where: {
        tenant_id_client_action_id: {
          tenant_id: input.tenantId,
          client_action_id: input.clientActionId,
        },
      },
    });

    return receipt ? mapMobileActionReceiptRecord(receipt) : undefined;
  }

  findSyncActionReceipts(input: { readonly tenantId: string; readonly clientActionId: string }): Promise<SyncReceiptLookup> {
    return findCompatibleSyncReceipts((exact) => this.findMobileActionReceipt(exact), input);
  }

  async claimMobileActionReceipt(input: ClaimMobileActionReceiptInput): Promise<SyncClaim> {
    try {
      const tx = this.client;
      await tx.mobileActionReceipt.create({
        data: {
          tenant_id: input.tenantId,
          client_action_id: input.receiptKey,
          actor_user_id: input.actorUserId,
          action_type: input.actionType,
          status: "processed",
          result_ref: null,
          processed_at: null,
        },
      });
    } catch (error) {
      // P2002 da PK: RELANÇA sem SQL adicional — a transação está abortada; a releitura acontece fora dela.
      if (isSyncReceiptKeyViolation(error)) throw new SyncActionAlreadyClaimedError(input.receiptKey);
      throw error;
    }

    return issueSyncClaim(input);
  }

  async completeMobileActionReceipt(claim: SyncClaim, completion: CompleteMobileActionReceiptInput): Promise<void> {
    const updated = await this.client.mobileActionReceipt.updateMany({
      where: {
        tenant_id: claim.tenantId,
        client_action_id: claim.receiptKey,
        actor_user_id: claim.actorUserId,
        result_ref: null,
      },
      data: { result_ref: completion.resultRef, processed_at: completion.processedAt },
    });
    if (updated.count !== 1) throw new Error("Sync claim is not pending in this transaction.");
  }

  async findExpenseEvent(input: FindExpenseEventInput): Promise<ExpenseEvent | undefined> {
    const event = await this.client.expenseEvent.findFirst({
      where: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        aggregate_id: input.aggregateId,
        event_type: input.eventType,
        payload_hash: input.payloadHash,
      },
    });

    return event ? mapEventRecord(event) : undefined;
  }

  countExpenseEvents(input: CountExpenseEventsInput): Promise<number> {
    return this.client.expenseEvent.count({
      where: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        aggregate_id: input.aggregateId,
        event_type: input.eventType,
      },
    });
  }

  async findSyncReceiptAggregate(input: { readonly tenantId: string; readonly receipt: MobileActionReceipt }): Promise<string | undefined> {
    const resultRef = input.receipt.resultRef;
    if (!resultRef || !anyUuidPattern.test(resultRef)) return undefined;

    if (input.receipt.actionType === "expense_item.create" || input.receipt.actionType === "expense_item.withdraw") {
      const item = await this.client.expenseItem.findFirst({
        where: { tenant_id: input.tenantId, id: resultRef },
        select: { report_id: true },
      });
      return item?.report_id;
    }

    const report = await this.client.expenseReport.findFirst({
      where: { tenant_id: input.tenantId, id: resultRef },
      select: { id: true },
    });
    return report?.id;
  }

  async createEvent(input: CreateExpenseEventInput): Promise<ExpenseEvent> {
    const event = await this.client.expenseEvent.create({
      data: {
        tenant_id: input.tenantId,
        aggregate_id: input.aggregateId,
        event_type: input.eventType,
        payload_hash: input.payloadHash,
        actor_user_id: input.actorUserId ?? null,
      },
    });

    return mapEventRecord(event);
  }

  private async recalculatePersistedReport(tenantId: string, reportId: string): Promise<void> {
    const report = await this.getReport({ tenantId, reportId });
    if (!report) return;
    const totalAmount = expenseAmountInWholeCents(sumExpenseItemAmounts(report.items), "totalAmount");
    await this.recalculateReport(report, totalAmount);
  }

  private async recalculateReport(
    report: ExpenseReport,
    totalAmount = sumExpenseItemAmounts(report.items).toNumber(),
  ): Promise<ExpenseReport> {
    const { reimbursementAmount } = expenseReportBalance(totalAmount, report.advanceAmount);
    const updated = await this.client.expenseReport.update({
      where: { tenant_id_id: { tenant_id: report.tenantId, id: report.id } },
      data: { total_amount: totalAmount, reimbursement_amount: reimbursementAmount },
      include: reportInclude,
    });

    return mapReportRecord(updated);
  }

  private async ensureDefaultPolicy(tenantId: string): Promise<void> {
    await this.client.expensePolicy.upsert({
      where: {
        tenant_id_version: {
          tenant_id: tenantId,
          version: "default",
        },
      },
      update: {},
      create: {
        tenant_id: tenantId,
        version: "default",
        name: "Politica padrao de despesas",
        status: "active",
        category_rules: {},
        limits: {},
        approval_rules: {},
        receipt_rules: {},
        effective_from: new Date(),
      },
    });
  }
}

export class RlsPrismaExpenseManagementRepository implements ExpenseManagementRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  listPolicies(input: { readonly tenantId: string; readonly limit: number; readonly offset: number }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).listPolicies(input));
  }

  writePolicy(input: WriteExpensePolicyInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).writePolicy(input));
  }

  listReports(input: ListExpenseReportsInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).listReports(input));
  }

  listOwnReportSituations(input: ListOwnReportSituationsInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).listOwnReportSituations(input));
  }

  listFuelExpenses(input: ListFuelExpensesInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).listFuelExpenses(input));
  }

  getReport(input: { readonly tenantId: string; readonly reportId: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).getReport(input));
  }

  createReport(input: CreateExpenseReportInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).createReport(input));
  }

  updateReport(input: UpdateExpenseReportInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).updateReport(input));
  }

  addItem(input: CreateExpenseItemInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).addItem(input));
  }

  submitReport(input: { readonly tenantId: string; readonly reportId: string; readonly submittedAt: Date }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).submitReport(input));
  }

  // B-O6R-03a — UMA transação RLS por ação de sync: o callback recebe o repositório ligado ao `tx`.
  withSyncTransaction<T>(tenantId: string, work: (repository: ExpenseSyncTransactionRepository) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => work(new PrismaExpenseManagementRepository(tx)));
  }

  createEvent(input: CreateExpenseEventInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).createEvent(input));
  }

  // B-RDV-COMPROVANTE — delegações sob a MESMA regra RLS das demais.
  findExpenseItem(input: { readonly tenantId: string; readonly reportId: string; readonly itemId: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).findExpenseItem(input));
  }

  createExpenseReceipt(input: CreateExpenseReceiptInput) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).createExpenseReceipt(input));
  }

  findLatestStoredExpenseReceipt(input: { readonly tenantId: string; readonly itemId: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).findLatestStoredExpenseReceipt(input));
  }

  findExpenseReceiptById(input: { readonly tenantId: string; readonly receiptId: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).findExpenseReceiptById(input));
  }

  findReportIdForExpenseItem(input: { readonly tenantId: string; readonly itemId: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).findReportIdForExpenseItem(input));
  }

  // Conserto c1 do #525 (§12.1) — leitura NOVA sob a mesma regra RLS, numa transação própria.
  findExpenseReceiptByFileKey(input: { readonly tenantId: string; readonly fileKey: string }) {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaExpenseManagementRepository(tx).findExpenseReceiptByFileKey(input));
  }
}

export async function createPrismaExpenseManagementRepository(): Promise<RlsPrismaExpenseManagementRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaExpenseManagementRepository(prisma);
}

const reportInclude = {
  items: {
    orderBy: [{ spent_at: "asc" }, { created_at: "asc" }],
  },
} satisfies Prisma.ExpenseReportInclude;

function mapPolicyRecord(record: Prisma.ExpensePolicyGetPayload<Record<string, never>>): ExpensePolicy {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    version: record.version,
    name: record.name,
    status: record.status as ExpensePolicy["status"],
    categoryRules: toRecord(record.category_rules),
    limits: toRecord(record.limits),
    approvalRules: toRecord(record.approval_rules),
    receiptRules: toRecord(record.receipt_rules),
    effectiveFrom: record.effective_from,
    effectiveTo: record.effective_to ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

/**
 * B-FROTA-RDV — a viatura do gasto é da organização do ator autenticado (tenant-first), conferida ANTES de qualquer
 * escrita: viatura de outra organização responde o mesmo 404 de recurso inexistente e não grava nada.
 */
async function assertExpenseVehicle(tx: PrismaExecutor, input: CreateExpenseItemInput): Promise<void> {
  const vehicleId = input.vehicleId;
  if (!vehicleId) return;
  const actor = { tenantId: input.tenantId };
  const vehicle = await tx.vehicle.findFirst({
    where: { tenant_id: actor.tenantId, id: vehicleId },
    select: { id: true },
  });
  if (!vehicle) {
    throw new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Expense resource was not found.");
  }
}

async function routeExpenseDestination(
  tx: PrismaExecutor,
  input: CreateExpenseItemInput,
  item: Prisma.ExpenseItemGetPayload<Record<string, never>>,
): Promise<Prisma.ExpenseItemGetPayload<Record<string, never>>> {
  const tenant = await tx.tenant.findUnique({
    where: { id: input.tenantId },
    select: { modules: true },
  });
  const modules = tenant?.modules ?? [];
  const hasVehicles = modules.includes("vehicles");
  const expenseOnly = item;
  const isMaintenance = input.categoryKey === "maintenance";
  if (!isMaintenance && (!hasVehicles || (input.categoryKey !== "fuel" && input.categoryKey !== "damage"))) return expenseOnly;

  // Sem viatura escolhida, o gasto fica no RDV. Manutenção também aplica o alcance da OS
  // quando o gasto de campo não tem destino na Frota.
  const vehicleId = input.vehicleId;
  if (!vehicleId && !isMaintenance) return expenseOnly;
  const report = await tx.expenseReport.findFirst({
    where: { tenant_id: input.tenantId, id: input.reportId },
    select: { work_order_id: true },
  });
  if (!report) {
    throw new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Expense resource was not found.");
  }
  let workOrderVehicleId: string | null | undefined;
  if (report.work_order_id) {
    // Alcance do ator sobre a OS do RDV (pátio, filial, equipe), pelo predicado fail-closed compartilhado.
    // O MESMO resolvedor canônico do restante (readEffectiveReachInTx): a filial legada e o grupo materializam
    // seus pátios derivados — quem tem alcance por grupo vê os pátios do grupo, sem abrir outro grupo ou organização.
    const [workOrder, process, scope] = await Promise.all([
      tx.workOrder.findFirst({
        where: { tenant_id: input.tenantId, id: report.work_order_id },
        select: { team_id: true, vehicle_id: true },
      }),
      tx.impoundProcess.findFirst({
        where: { tenant_id: input.tenantId, service_order_id: report.work_order_id },
        select: { yard_id: true, branch_id: true },
      }),
      readEffectiveReachInTx(tx, { tenantId: input.tenantId, userId: input.actorUserId }),
    ]);
    workOrderVehicleId = workOrder?.vehicle_id;
    const allowed = canAccessScopedResource(scope, {
      yardId: process?.yard_id ?? null,
      branchId: process?.branch_id ?? null,
      teamId: workOrder?.team_id ?? null,
    });
    if (!allowed) {
      throw new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Expense resource was not found.");
    }
  }

  if (!hasVehicles || !vehicleId) return expenseOnly;
  let fleetEffect: { readonly kind: NonNullable<ExpenseItem["fleetEffectKind"]>; readonly id: string };
  if (input.categoryKey === "fuel") {
    if (!input.fuelLiters || !input.odometerKm) {
      throw new ExpenseManagementError(422, "EXPENSE_INVALID", "fuel_fields_required", "fuelLiters and odometerKm are required for a fleet fuel expense.");
    }
    const odometer = Number(input.odometerKm);
    if (!Number.isSafeInteger(odometer)) {
      throw new ExpenseManagementError(422, "EXPENSE_INVALID", "invalid_odometer", "odometerKm must be a whole number supported by Fleet.");
    }
    // A regra do abastecimento lançado na Frota: viatura do alcance de quem registra, ou a emprestada, pela OS em que rodou
    // (o alcance da OS foi conferido acima).
    const reader = { tenantId: input.tenantId, userId: input.actorUserId };
    if (!(await new PrismaVehicleRepository(tx).findVisibleById(reader, vehicleId)) && workOrderVehicleId !== vehicleId) {
      throw new ExpenseVehicleOutOfReachError();
    }
    // EMENDA A-970-02 — o abastecimento passa pelo serviço de Frota, com o repositório preso à MESMA transação do
    // sync: herda a RN-ABA-05 (odômetro regressivo → 422 `odometer_regressive`, o mesmo código da Frota) e tudo
    // reverte junto. O RDV não expõe `ignore_previous_odometer`: o técnico de campo não desliga a regra.
    const fuelLogService = new FuelLogService(new PrismaFuelLogRepository(tx), {
      isActiveOperator: async (actor, id) =>
        (await tx.user.findFirst({
          where: { tenant_id: actor.tenantId, id, status: "active" },
          select: { id: true },
        })) !== null,
      resolveVehicle: async (actor, id) =>
        (await tx.vehicle.findFirst({ where: { tenant_id: actor.tenantId, id }, select: { id: true } })) !== null,
    });
    let fuelLog: Awaited<ReturnType<FuelLogService["create"]>>["fuelLog"];
    try {
      ({ fuelLog } = await fuelLogService.createFromExpenseReport(
        { tenantId: input.tenantId, userId: input.actorUserId, roles: [], permissions: [] },
        {
          vehicle_id: vehicleId,
          work_order_id: report.work_order_id ?? undefined,
          fueled_at: input.spentAt,
          liters: input.fuelLiters,
          total_value: input.amount,
          odometer,
          station: input.vendorName,
          notes: input.notes,
        },
      ));
    } catch (error) {
      if (error instanceof FuelLogError) {
        throw new ExpenseManagementError(error.statusCode, error.code, error.reason, error.message);
      }
      throw error;
    }
    fleetEffect = { kind: "fuel_log", id: fuelLog.id };
  } else if (isMaintenance) {
    if (!input.maintenanceDescription) {
      throw new ExpenseManagementError(422, "EXPENSE_INVALID", "maintenance_description_required", "Informe o serviço realizado.");
    }
    const orders = new MaintenanceOrderService(new PrismaMaintenanceOrderRepository(tx), {
      resolveVehicle: async (actor, id) => (await tx.vehicle.findFirst({
        where: { tenant_id: actor.tenantId, id }, select: { id: true },
      })) !== null,
      maxFuelLogOdometer: (actor, id) => new PrismaFuelLogRepository(tx).maxOdometerForVehicle(actor.tenantId, id),
      enabledModulesForTenant: async () => modules,
      listTraccarOdometerSamples: (actor, id) => listVehicleTraccarOdometerSamplesPrisma(tx, actor.tenantId, id),
    });
    try {
      const order = await orders.createFromExpenseReport(
        { tenantId: input.tenantId, userId: input.actorUserId, roles: [], permissions: [] },
        {
          itemId: item.id, vehicleId,
          description: input.maintenanceDescription,
          spentAt: input.spentAt, amount: input.amount, supplier: input.vendorName,
          odometer: input.odometerKm === undefined ? undefined : Number(input.odometerKm),
        },
      );
      fleetEffect = { kind: "maintenance_order", id: order.id };
    } catch (error) {
      if (error instanceof MaintenanceOrderError) {
        if (error.reason === "invalid_vehicle_reference") {
          throw new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Expense resource was not found.");
        }
        if (error.reason === "odometer_regressive") {
          throw new ExpenseManagementError(error.statusCode, "FUEL_LOG_INVALID", error.reason, error.message);
        }
      }
      throw error;
    }
  } else {
    if (!input.damageDescription) {
      throw new ExpenseManagementError(422, "EXPENSE_INVALID", "damage_description_required", "damageDescription is required for a fleet damage expense.");
    }
    const damage = await tx.damage.create({
      data: {
        tenant_id: input.tenantId,
        vehicle_id: vehicleId,
        work_order_id: report.work_order_id,
        data: input.spentAt,
        gravidade: "moderada",
        descricao: input.damageDescription,
        status: "registrado",
        origem: "expense_report",
        custo_real: input.amount,
        // B-FROTA-DANO-APROVACAO × B-FROTA-RDV — o dano lançado pelo RDV não declara motorista
        // (responsible_operator_profile_id nulo), logo nasce `no_driver`: sem proposta e sem débito,
        // como o dano "em garagem" do serviço de danos (o CHECK damages_discount_driver_check exige isso).
        discount_status: "no_driver",
        created_by: input.actorUserId,
        updated_by: input.actorUserId,
      },
      select: { id: true },
    });
    fleetEffect = { kind: "damage", id: damage.id };
  }

  return tx.expenseItem.update({
    where: { tenant_id_id: { tenant_id: input.tenantId, id: item.id } },
    data: {
      fleet_effect_kind: fleetEffect.kind,
      fleet_effect_id: fleetEffect.id,
    },
  });
}

function mapReportRecord(record: Prisma.ExpenseReportGetPayload<{ include: typeof reportInclude }>): ExpenseReport {
  const advanceAmount = Number(record.advance_amount);
  const totalAmount = Number(record.total_amount);
  // As versões anteriores guardavam o saldo em módulo nesta coluna.
  const { reimbursementAmount } = expenseReportBalance(totalAmount, advanceAmount);
  const items = record.items.map(mapItemRecord);
  return {
    id: record.id,
    tenantId: record.tenant_id,
    employeeUserId: record.employee_user_id,
    status: record.status as ExpenseReport["status"],
    periodStart: record.period_start,
    periodEnd: record.period_end,
    origin: record.origin,
    workOrderId: record.work_order_id ?? undefined,
    projectId: record.project_id ?? undefined,
    costCenter: record.cost_center ?? undefined,
    city: record.city ?? undefined,
    advanceAmount,
    totalAmount,
    reimbursementAmount,
    currency: record.currency,
    policyVersion: record.policy_version ?? undefined,
    createdBy: record.created_by,
    submittedAt: record.submitted_at ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    items: items.filter((item) => !item.withdrawal),
    withdrawnItems: items.filter((item) => item.withdrawal),
  };
}

function mapExpenseReceiptRecord(record: {
  id: string;
  tenant_id: string;
  item_id: string;
  local_hash: string;
  mime_type: string;
  upload_status: string;
  file_key: string | null;
  created_at: Date;
}): ExpenseReceiptRecord {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    itemId: record.item_id,
    localHash: record.local_hash,
    mimeType: record.mime_type,
    uploadStatus: record.upload_status,
    fileKey: record.file_key ?? undefined,
    createdAt: record.created_at,
  };
}

function mapItemRecord(record: Prisma.ExpenseItemGetPayload<Record<string, never>>): ExpenseItem {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    reportId: record.report_id,
    categoryKey: record.category_key,
    spentAt: record.spent_at,
    city: record.city ?? undefined,
    vendorName: record.vendor_name ?? undefined,
    amount: Number(record.amount),
    currency: record.currency,
    km: record.km === null ? undefined : Number(record.km),
    notes: record.notes ?? undefined,
    policyFlags: record.policy_flags ? toRecord(record.policy_flags) : undefined,
    vehicleId: record.vehicle_id ?? undefined,
    fuelLiters: record.fuel_liters?.toString(),
    odometerKm: record.odometer_km?.toString(),
    damageDescription: record.damage_description ?? undefined,
    maintenanceDescription: record.maintenance_description ?? undefined,
    fleetEffectKind: (record.fleet_effect_kind as ExpenseItem["fleetEffectKind"]) ?? undefined,
    fleetEffectId: record.fleet_effect_id ?? undefined,
    withdrawal: record.withdrawn_at && record.withdrawn_by
      ? { withdrawnAt: record.withdrawn_at, withdrawnBy: record.withdrawn_by, reason: record.withdrawal_reason ?? "" }
      : undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapMobileActionReceiptRecord(record: Prisma.MobileActionReceiptGetPayload<Record<string, never>>): MobileActionReceipt {
  return {
    tenantId: record.tenant_id,
    clientActionId: record.client_action_id,
    actorUserId: record.actor_user_id,
    actionType: record.action_type,
    status: record.status as MobileActionReceipt["status"],
    resultRef: record.result_ref ?? undefined,
    processedAt: record.processed_at ?? undefined,
    createdAt: record.created_at,
  };
}

function mapEventRecord(record: Prisma.ExpenseEventGetPayload<Record<string, never>>): ExpenseEvent {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    aggregateId: record.aggregate_id,
    eventType: record.event_type,
    payloadHash: record.payload_hash,
    actorUserId: record.actor_user_id ?? undefined,
    createdAt: record.created_at,
  };
}

function rethrowWorkOrderForeignKey(error: unknown): never {
  throw isWorkOrderForeignKeyViolation(error) ? workOrderNotFoundError() : error;
}

function toJsonObject(value: Record<string, unknown>): Prisma.InputJsonObject {
  return value as Prisma.InputJsonObject;
}

function toRecord(value: Prisma.JsonValue): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
