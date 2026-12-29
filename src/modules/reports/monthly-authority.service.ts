import { Prisma, type PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { personalDataAccess } from "../auth/services/personal-data-access.service.js";
import { sessionLiveness } from "../auth/services/session-liveness.service.js";
import { resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { createPersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { buildMonthlyAuthorityXlsx } from "./monthly-authority.export.js";
import { readMonthlyAuthorityMoney } from "./monthly-authority.money.js";
import { readMonthlyAuthorityProjection } from "./monthly-authority.projection.js";
import {
  PrismaMonthlyAuthorityRepository, type MonthlyAuthorityAccess, type MonthlyAuthorityCustody,
} from "./monthly-authority.repository.js";
import {
  formatMonthlyAuthorityCents, projectMonthlyAuthorityRow, type MonthlyAuthorityCoverage,
  type MonthlyAuthorityPeriod, type MonthlyAuthorityRow, type MonthlyAuthorityTotals,
} from "./monthly-authority.types.js";
import type { MonthlyAuthorityFilters } from "./monthly-authority.validators.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "./report.export-jobs.js";
import { EXPORT_PAGE_SIZE, SYNC_EXPORT_LIMIT } from "./report.service.js";
import { ReportError, type ReportActor, type ReportExportFile } from "./report.types.js";

type Prepared = Awaited<ReturnType<PrismaMonthlyAuthorityRepository["prepareRead"]>>;
type Page = { readonly limit: number; readonly offset: number };
type ReadSelection = Page | { readonly syncLimit: number } | undefined;
type Snapshot = {
  readonly period: MonthlyAuthorityPeriod;
  readonly scopeKey: string;
  readonly total: number;
  readonly totals: MonthlyAuthorityTotals;
  readonly rows: readonly MonthlyAuthorityRow[];
  readonly coverage: MonthlyAuthorityCoverage;
};
type Owner = { readonly tenantId: string; readonly userId: string };
export type MonthlyExportResult = { readonly status: number; readonly file?: ReportExportFile; readonly jobId?: string };

export interface MonthlyAuthoritySource {
  read(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters, selection: ReadSelection): Promise<Snapshot>;
  scopeKey(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters): Promise<string>;
}

export type MonthlyConsoleRevalidation = (actor: ReportActor, sessionId: string) => Promise<ReportActor | null>;

function owner(access: MonthlyAuthorityAccess): Owner {
  return access.kind === "console" ? access.actor : { tenantId: access.tenantId, userId: access.context.credentialId };
}

function gates(access: MonthlyAuthorityAccess) {
  const permissions = access.kind === "console" ? access.actor.permissions : [];
  return { personal: permissions.includes("parties:read_personal"), fiscal: permissions.includes("fiscal_documents:read") };
}

function hasConsoleAccess(actor: ReportActor, exporting: boolean): boolean {
  return actor.roles.length > 0
    && actor.permissions.includes("reports:read") && actor.permissions.includes("reports:money:read")
    && (!exporting || actor.permissions.includes("reports:export"));
}

function assertAccess(access: MonthlyAuthorityAccess, exporting: boolean) {
  if (access.kind === "console" && !hasConsoleAccess(access.actor, exporting)) {
    throw new ReportError(403, "FORBIDDEN", "permission_required", "Perfil sem acesso à prestação mensal.");
  }
}

function jobMissing() {
  return new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
}

function unavailable() {
  return new ReportError(503, "REPORT_UNAVAILABLE", "monthly_authority_unavailable", "Prestação mensal temporariamente indisponível.");
}

function jobKind(access: MonthlyAuthorityAccess) {
  return access.kind === "console" ? "monthly_authority_console" : "monthly_authority_portal";
}

function exportFile(sheet: Snapshot, access: MonthlyAuthorityAccess): ReportExportFile {
  const coverage = {
    ...sheet.coverage, groupClassificationPending: true, personalFieldsPending: access.kind === "portal",
  };
  return {
    body: buildMonthlyAuthorityXlsx({ ...sheet, coverage }),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName: "prestacao-mensal-" + sheet.period.from.slice(0, 7) + ".xlsx",
    rowCount: sheet.total,
  };
}

export class MonthlyAuthorityService {
  constructor(
    private readonly source: MonthlyAuthoritySource,
    private readonly revalidateConsole: MonthlyConsoleRevalidation,
    private readonly jobs = new ExportJobStore(),
    private readonly executor: ExportExecutor = new ImmediateExportExecutor(),
    private readonly syncLimit = SYNC_EXPORT_LIMIT,
  ) {}

  async list(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters, page: Page) {
    assertAccess(access, false);
    const { period, total, rows, totals, coverage } = await this.source.read(access, filters, page);
    return {
      period, total, items: rows, limit: page.limit, offset: page.offset,
      totals: {
        collected: totals.collected, released: totals.released, inYard: totals.inYard,
        receivedAmount: formatMonthlyAuthorityCents(totals.receivedCents),
      },
      coverage: { ...coverage, pendingPairGroups: ["L3", "L4", "L5", "L6", "L7"], personalFieldsPending: access.kind === "portal" },
    };
  }

  async exportConsole(actor: ReportActor, sessionId: string, filters: MonthlyAuthorityFilters) {
    return this.requestExport({ kind: "console", actor }, filters, async () => {
      const current = await this.revalidateConsole(actor, sessionId);
      return current === null ? null : { kind: "console", actor: current };
    });
  }

  async requestExport(
    access: MonthlyAuthorityAccess,
    filters: MonthlyAuthorityFilters,
    revalidate: () => Promise<MonthlyAuthorityAccess | null>,
  ): Promise<MonthlyExportResult> {
    assertAccess(access, true);
    const scope = owner(access);
    const kind = jobKind(access);
    const sheet = await this.source.read(access, filters, { syncLimit: this.syncLimit });
    if (sheet.total <= this.syncLimit) return { status: 200, file: exportFile(sheet, access) };

    const jobId = this.jobs.enqueue(scope.tenantId, scope.userId, kind, sheet.scopeKey, undefined, filters);
    this.executor.schedule(async () => {
      try {
        const current = await revalidate();
        if (current === null || jobKind(current) !== kind || !this.jobs.get(jobId, owner(current), kind)) {
          this.jobs.discard(jobId);
          return;
        }
        assertAccess(current, true);
        if (await this.source.scopeKey(current, filters) !== sheet.scopeKey) {
          this.jobs.discard(jobId);
          return;
        }
        const snapshot = await this.source.read(current, filters, undefined);
        if (snapshot.scopeKey !== sheet.scopeKey) {
          this.jobs.discard(jobId);
          return;
        }
        this.jobs.markReady(jobId, exportFile(snapshot, current));
      } catch (error) {
        if (error instanceof ReportError && error.statusCode === 403) this.jobs.discard(jobId);
        else this.jobs.markFailed(jobId);
      }
    });
    return { status: 202, jobId };
  }

  async getExport(access: MonthlyAuthorityAccess, jobId: string): Promise<MonthlyExportResult> {
    assertAccess(access, true);
    const job = this.jobs.get(jobId, owner(access), jobKind(access));
    if (!job?.monthlyFilters) throw jobMissing();
    if (job.scopeKey !== await this.source.scopeKey(access, job.monthlyFilters)) {
      this.jobs.discard(jobId);
      throw jobMissing();
    }
    // A execução pode ter atualizado ou invalidado o mesmo job durante a consulta de escopo.
    const current = this.jobs.get(jobId, owner(access), jobKind(access));
    if (!current) throw jobMissing();
    if (current.status === "failed") throw unavailable();
    return current.file ? { status: 200, file: current.file } : { status: 202, jobId };
  }
}

function periodFromMonth(month: string): MonthlyAuthorityPeriod {
  const [year, number] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year!, number!, 0)).getUTCDate();
  return { from: month + "-01", through: month + "-" + lastDay };
}

function historyByRow(history: Awaited<ReturnType<PrismaMonthlyAuthorityRepository["readInSnapshot"]>>["history"]) {
  const byRecord = new Map(history.map((record) => [record.identity.recordId, record]));
  const byProcess = new Map<string, (typeof history)[number] | null>();
  for (const record of history) {
    const key = record.promotedProcessId;
    if (key !== null) byProcess.set(key, byProcess.has(key) ? null : record);
  }
  return (row: MonthlyAuthorityCustody) => row.historicalRecordId === undefined
    ? byProcess.get(row.processId) ?? undefined
    : byRecord.get(row.historicalRecordId);
}

export class PrismaMonthlyAuthoritySource implements MonthlyAuthoritySource {
  private readonly custody: PrismaMonthlyAuthorityRepository;

  constructor(private readonly client: PrismaClient) {
    this.custody = new PrismaMonthlyAuthorityRepository(client);
  }

  async scopeKey(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters): Promise<string> {
    const request = await this.custody.prepareRead(access, filters);
    return withTenantRls(this.client, request.tenantId, async (tx) => (await this.readScope(tx, request)).key);
  }

  private async readScope(tx: Prisma.TransactionClient, request: Prepared) {
    const { tenantId, access, unitIds, filters } = request;
    const scope = access.kind === "console" ? await resolveActorAccessScope({
      listByUserForTenant: (userId, organizationId) => resolveCanonicalUserAccessScopes(tx, userId, organizationId),
    }, access.actor) : undefined;
    const yards = unitIds?.length === 0 ? [] : await tx.yard.findMany({
      where: {
        tenant_id: tenantId,
        AND: [
          scope?.organizationWide === false ? { id: { in: [...scope.yardIds] } } : {},
          ...(filters.yardId === undefined ? [] : [{ id: filters.yardId }]),
        ],
      },
      select: { id: true, name: true },
    });
    const key = JSON.stringify({
      gates: gates(access),
      units: unitIds === undefined ? null : [...unitIds].sort(),
      yards: yards.map(({ id }) => id).sort(),
      timeZone: request.timeZone,
    });
    return { key, yards: new Map(yards.map(({ id, name }) => [id, name])) };
  }

  async read(access: MonthlyAuthorityAccess, filters: MonthlyAuthorityFilters, selection: ReadSelection): Promise<Snapshot> {
    const request = await this.custody.prepareRead(access, filters);
    // Exporta lotes sob uma única transação interativa. O helper repassa as
    // opções ao Prisma, mantendo o vínculo RLS no mesmo snapshot.
    const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 };
    return withTenantRls(this.client, request.tenantId, async (tx) => {
      const { tenantId, window, timeZone, unitIds } = request;
      const scope = await this.readScope(tx, request);
      const period = periodFromMonth(filters.month);
      const scopeKey = scope.key;
      if (window === null || !scope.yards.size) {
        return { period, scopeKey, total: 0, rows: [], totals: { collected: 0, released: 0, inYard: 0, receivedCents: 0n }, coverage: {} };
      }
      const page = selection !== undefined && "limit" in selection ? selection : undefined;
      const custody = await this.custody.readInSnapshot(tx, request, page);
      const totals = {
        collected: custody.totals.recolhidos, released: custody.totals.liberados, inYard: custody.totals.emPatio, receivedCents: 0n,
      };
      const coverage = {
        custodyPartial: custody.custodyCoveragePartial === true
          || custody.custodies.some(({ position }) => position.coverage.length > 0),
      };
      const total = custody.total;
      if (selection !== undefined && "syncLimit" in selection && total > selection.syncLimit) {
        return { period, scopeKey, total, totals, rows: [], coverage };
      }
      const allowedYardIds = [...scope.yards.keys()];
      const money = await readMonthlyAuthorityMoney(tx, { tenantId, window, timeZone, allowedYardIds, unitIds, filters }, custody.history);
      const amounts = new Map(money.lines.map((line) => [line.key, line.amountCents]));
      const partialReceipts = new Set(money.partialLineKeys);
      const archiveFor = historyByRow(custody.history);
      const rows: MonthlyAuthorityRow[] = [];
      for (let offset = 0; offset < custody.rows.length; offset += EXPORT_PAGE_SIZE) {
        const batch = custody.rows.slice(offset, offset + EXPORT_PAGE_SIZE);
        const keys = batch.map((row) => ({
          rowId: row.historicalRecordId ?? row.processId,
          ...(row.historicalRecordId === undefined ? { processId: row.processId } : {}),
          archive: archiveFor(row)?.identity,
        }));
        const core = await tx.impoundProcess.findMany({
          where: { tenant_id: tenantId, id: { in: keys.flatMap((key) => key.processId ? [key.processId] : []) } },
          select: {
            id: true, vehicle_plate: true, vehicle_brand: true, vehicle_model: true, removal_document_number: true,
            vehicle_chassis: true, status: true, removal_called_time: true, removal_arrival_time: true, removal_distance_km: true,
            service_order: { select: { authority_unit: { select: { name: true } } } },
          },
        });
        const liveById = new Map(core.map((row) => [row.id, row]));
        const projection = await readMonthlyAuthorityProjection(tx, {
          tenantId, surface: access.kind,
          actorUserId: access.kind === "console" ? access.actor.userId : null,
          gates: gates(access), allowedYardIds,
        }, keys);
        for (const row of batch) {
          const rowId = row.historicalRecordId ?? row.processId;
          const live = row.historicalRecordId === undefined ? liveById.get(row.processId) : undefined;
          const archive = archiveFor(row);
          const { position } = row;
          const fact = filters.dateMode === "exit" || !position.recolhido ? position.exit : position.entry;
          const projected = projectMonthlyAuthorityRow({
            plate: live?.vehicle_plate ?? archive?.vehicle.plate,
            make: live?.vehicle_brand ?? archive?.vehicle.brand,
            model: live?.vehicle_model ?? archive?.vehicle.model,
            drv: live?.removal_document_number ?? archive?.vehicle.drv,
            chassis: live?.vehicle_chassis ?? archive?.vehicle.chassis,
            entryDate: position.entry?.at ?? archive?.position.entry?.at,
            exitDate: position.exit?.at,
            authorityUnit: live?.service_order?.authority_unit?.name ?? archive?.authorityUnitName,
            yard: fact ? scope.yards.get(fact.yardId) : undefined,
            vehicleStatus: live?.status ?? archive?.vehicle.status,
            callTime: live?.removal_called_time ?? archive?.vehicle.calledTime,
            arrivalTime: live?.removal_arrival_time ?? archive?.vehicle.arrivalTime,
            distanceKm: live?.removal_distance_km?.toString() ?? archive?.vehicle.traveledKm?.replace(",", "."),
            receivedAmount: amounts.get(row.processId),
            ...projection.get(rowId)?.cells,
          }, timeZone);
          rows.push(partialReceipts.has(row.processId) ? { ...projected, receiptsPartial: true } : projected);
        }
      }
      return {
        period, scopeKey, total, rows,
        totals: { ...totals, receivedCents: money.totalCents },
        coverage: { ...coverage, receiptsPartial: money.coverage.partial || money.coverage.archive.unproven > 0 },
      };
    }, transactionOptions);
  }
}

let defaultService: Promise<MonthlyAuthorityService> | undefined;

export type MonthlyAuthorityServiceResolver = () => Promise<MonthlyAuthorityService>;

export function createDefaultMonthlyAuthorityService(): Promise<MonthlyAuthorityService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw unavailable();
  defaultService ??= import("../../database/prisma.js").then(({ prisma }) => {
    const authorize = createPersistentAuthorizationResolver(prisma);
    return new MonthlyAuthorityService(new PrismaMonthlyAuthoritySource(prisma), async (actor, sessionId) => {
      if (await sessionLiveness.check({ tenantId: actor.tenantId, userId: actor.userId, sessionId }) !== "alive") return null;
      if (await personalDataAccess.check({ tenantId: actor.tenantId, userId: actor.userId })) return null;
      const current = await authorize(actor);
      return { ...actor, roles: current.roles, permissions: current.permissions, explicitPermissions: false };
    });
  });
  return defaultService;
}
