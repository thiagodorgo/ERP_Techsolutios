import { env } from "../../config/env.js";
import { resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { maskName } from "../parties/party.dto.js";
import { ExportJobStore } from "./report.export-jobs.js";
import { buildProcessMovementsExport, buildProcessSheetExport, buildRemovalsExport } from "./report.process.export.js";
import { memoryProcessReportRepository, PrismaProcessReportRepository, type InMemoryProcessReportRepository, type ProcessReportRepository } from "./report.process.repository.js";
import type {
  ExpressedExport,
  ProcessExportKind,
  ProcessMovementDto,
  ProcessMovementFilters,
  ProcessMovementQuery,
  ProcessMovementRow,
  ProcessReportBase,
  ProcessSheetFacts,
  RemovalsDto,
  RemovalsFilters,
  RemovalsQuery,
  RemovalRow,
  VehicleTypeAggregation,
} from "./report.process.types.js";
import { EXPORT_PAGE_SIZE, SYNC_EXPORT_LIMIT } from "./report.service.js";
import type { ReportActor, ReportExportFile, ReportExportFormat } from "./report.types.js";
import { ReportError } from "./report.types.js";

type Pagination = { readonly limit: number; readonly offset: number };
type Scope = { readonly organizationWide: boolean; readonly branchIds: ReadonlySet<string>; readonly yardIds: ReadonlySet<string>; readonly teamIds: ReadonlySet<string>; readonly authorityIds: ReadonlySet<string> };

export class ProcessReportService {
  private readonly jobs = new ExportJobStore();

  constructor(private readonly repository: ProcessReportRepository, private readonly accessScopes?: UserAccessScopeReader) {}

  async queryMovements(actor: ReportActor, filters: ProcessMovementFilters, pagination: Pagination): Promise<ProcessMovementDto> {
    const scope = await this.scope(actor);
    const query = await this.movementQuery(actor, filters, pagination, scope);
    const baseWhere = this.baseWhere(actor, filters, scope);
    const period = { from: filters.from, toExclusive: filters.toExclusive };
    const listTask = this.repository.listMovements(query);
    const byTypeTask = this.repository.aggregateByType(query);
    const groupCounts = await this.repository.countGroups(baseWhere, period);
    const [byType, list] = await Promise.all([byTypeTask, listTask]);
    const personal = actor.permissions.includes("parties:read_personal");
    const total = byType.reduce((sum, entry) => sum + entry.quantity, 0);
    const byVehicleType: VehicleTypeAggregation[] = [];
    for (const entry of byType) {
      const vehicleTypeId = entry.vehicleTypeId;
      const bucket = vehicleTypeId ?? "sem-tipo";
      byVehicleType.push({
        vehicleTypeId,
        name: bucket === "sem-tipo" ? "Sem tipo informado" : entry.name,
        quantity: entry.quantity,
        percent: this.percentOf(entry.quantity, total),
      });
    }
    return {
      items: list.items.map((row) => this.movementItem(row, personal)),
      pagination: { limit: query.limit, offset: query.offset, total: list.total },
      groups: groupCounts,
      byVehicleType,
      totalVehicles: total,
    };
  }

  async queryRemovals(actor: ReportActor, filters: RemovalsFilters, pagination: Pagination): Promise<RemovalsDto> {
    const scope = await this.scope(actor);
    const query = this.removalsQuery(actor, filters, pagination, scope);
    const list = await this.repository.listRemovals({ ...query, includeAuthorityTotals: true });
    const personal = actor.permissions.includes("parties:read_personal");
    return {
      items: list.items.map((row) => this.removalItem(row, personal)),
      pagination: { limit: query.limit, offset: query.offset, total: list.total },
      totalVehicles: list.total,
      byAuthority: list.byAuthority ?? [],
    };
  }

  async exportReport(actor: ReportActor, filters: ProcessMovementFilters | RemovalsFilters, format: ReportExportFormat, kind: ProcessExportKind): Promise<ExpressedExport> {
    // A planilha de Processos traz lacre, chassi e fotos: vale a mesma leitura que a lista de Processos cobra.
    if (isProcessSheet(filters, kind) && !actor.permissions.includes("impound:read")) throw forbidden("process_sheet_forbidden");
    const scope = await this.scope(actor);
    const count = kind === "process_movements"
      ? (await this.repository.listMovements(await this.movementQuery(actor, filters as ProcessMovementFilters, { limit: 1, offset: 0 }, scope))).total
      : await this.repository.countRemovals(this.removalsQuery(actor, filters as RemovalsFilters, { limit: 1, offset: 0 }, scope));
    if (count <= SYNC_EXPORT_LIMIT) {
      const file = await this.generate(actor, filters, format, kind, count);
      return { status: 200, file };
    }
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, kind);
    setImmediate(() => { void this.finishJob(jobId, actor, filters, format, kind, count); });
    return { status: 202, jobId };
  }

  getExport(actor: ReportActor, jobId: string, kind: ProcessExportKind): { status: 202; jobId: string } | { status: 200; file: ReportExportFile } {
    const job = this.jobs.get(jobId, actor, kind);
    if (!job) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    if (job.status === "failed") throw new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }

  private async finishJob(jobId: string, actor: ReportActor, filters: ProcessMovementFilters | RemovalsFilters, format: ReportExportFormat, kind: ProcessExportKind, total: number): Promise<void> {
    try {
      const file = await this.generate(actor, filters, format, kind, total);
      this.jobs.markReady(jobId, file);
    } catch {
      this.jobs.markFailed(jobId);
    }
  }

  private async generate(actor: ReportActor, filters: ProcessMovementFilters | RemovalsFilters, format: ReportExportFormat, kind: ProcessExportKind, total: number): Promise<ReportExportFile> {
    const personal = actor.permissions.includes("parties:read_personal");
    const rows: ProcessMovementRow[] | RemovalRow[] = [];
    const sheet = isProcessSheet(filters, kind);
    const facts = new Map<string, ProcessSheetFacts>();
    const scope = await this.scope(actor);
    for (let offset = 0; offset < total; offset += EXPORT_PAGE_SIZE) {
      const limit = Math.min(EXPORT_PAGE_SIZE, total - offset);
      if (kind === "process_movements") {
        const page = await this.repository.listMovements(await this.movementQuery(actor, filters as ProcessMovementFilters, { limit, offset }, scope));
        (rows as ProcessMovementRow[]).push(...page.items);
        if (sheet) for (const [id, fact] of await this.repository.listProcessSheetFacts(actor.tenantId, page.items.map((row) => row.id))) facts.set(id, fact);
      } else {
        const page = await this.repository.listRemovals(this.removalsQuery(actor, filters as RemovalsFilters, { limit, offset }, scope));
        (rows as RemovalRow[]).push(...page.items);
      }
    }
    const file = sheet
      ? buildProcessSheetExport(format, rows as ProcessMovementRow[], facts, actor.permissions.includes("fiscal_documents:read"))
      : kind === "process_movements"
      ? buildProcessMovementsExport(format, rows as ProcessMovementRow[], personal)
      : buildRemovalsExport(format, rows as RemovalRow[], personal);
    await this.repository.recordExport(actor.tenantId, actor.userId, this.exportMetadata(filters, format, kind, file.rowCount));
    return file;
  }

  private exportMetadata(filters: ProcessMovementFilters | RemovalsFilters, format: ReportExportFormat, kind: ProcessExportKind, rowCount: number) {
    return {
      report: kind,
      ...(isProcessSheet(filters, kind) ? { layout: "processes" } : {}),
      group: kind === "process_movements" ? (filters as ProcessMovementFilters).group ?? null : null,
      date_type: filters.dateType,
      from: filters.from?.toISOString() ?? null,
      to_exclusive: filters.toExclusive?.toISOString() ?? null,
      branch_id: filters.branchId ?? null,
      yard_id: filters.yardId ?? null,
      uop_id: filters.uopId ?? null,
      profile_id: filters.profileId ?? null,
      vehicle_type_id: filters.vehicleTypeId ?? null,
      supplier_id: (filters as ProcessMovementFilters).supplierId ?? null,
      tow_driver_id: (filters as ProcessMovementFilters).towDriverId ?? null,
      status: kind === "process_movements" ? (filters as ProcessMovementFilters).status ?? null : null,
      format,
      record_count: rowCount,
    };
  }

  private movementItem(row: ProcessMovementRow, personal: boolean) {
    const columns = this.processColumns({ plate: row.plate, brand: row.brand, model: row.model, drv: row.drv, ownerName: row.ownerName ?? undefined }, personal);
    return {
      ...columns,
      ownerName: columns.ownerName ?? null,
      status: row.status,
      statusLabel: row.statusLabel,
      yardName: row.yardName,
      enteredAt: row.enteredAt,
      releasedAt: row.releasedAt,
      id: row.id,
      vehicleTypeId: row.vehicleTypeId,
      vehicleTypeName: row.vehicleTypeName,
      branchName: row.branchName,
      uopName: row.uopName,
      profileName: row.profileName,
      originAuthority: row.originAuthority,
      entryCount: row.entryCount,
    };
  }

  private removalItem(row: RemovalRow, personal: boolean) {
    const columns = this.processColumns({ plate: row.plate, brand: row.brand, model: row.model, drv: row.drv, ownerName: row.ownerName ?? undefined }, personal);
    return {
      ...columns,
      ownerName: columns.ownerName ?? null,
      driverName: personal ? row.driverName : maskName(row.driverName ?? undefined),
      uopName: row.uopName,
      yardName: row.yardName,
      enteredAt: row.enteredAt,
      releasedAt: row.releasedAt,
      id: row.id,
    };
  }

  private processColumns(row: { readonly plate: string | null; readonly brand: string | null; readonly model: string | null; readonly drv: string | null; readonly ownerName: string | undefined }, personal: boolean) {
    return {
      plate: row.plate,
      brand: row.brand,
      model: row.model,
      drv: row.drv,
      ownerName: personal ? row.ownerName : maskName(row.ownerName),
    };
  }

  private percentOf(quantity: number, totalVehicles: number): number | null {
    if (totalVehicles === 0) return null;
    return Math.round((quantity * 1000) / totalVehicles) / 10;
  }

  private async movementQuery(actor: ReportActor, filters: ProcessMovementFilters, pagination: Pagination, scope: Scope): Promise<ProcessMovementQuery> {
    // A unidade de Órgãos e unidades não é filial e não se concede: ela só estreita as linhas que o alcance já libera.
    // A UOP de filial continua exigindo a concessão dela.
    const { uopId, ...rest } = filters;
    const unit = uopId !== undefined && !scope.organizationWide && !scope.branchIds.has(uopId) && (await this.repository.isAuthorityUnit(actor.tenantId, uopId));
    this.assertFiltersInScope(unit ? rest : filters, scope);
    return { tenantId: actor.tenantId, ...filters, ...pagination, ...this.scopeSuffix(scope) };
  }

  private removalsQuery(actor: ReportActor, filters: RemovalsFilters, pagination: Pagination, scope: Scope): RemovalsQuery {
    // UOP e delegacia são valores do filtro dentro dos pátios concedidos, inclusive quando
    // a autorização de pátio veio sem uma concessão direta para cada UOP ou delegacia.
    this.assertFiltersInScope({ branchId: filters.branchId, yardId: filters.yardId }, scope);
    return {
      tenantId: actor.tenantId,
      ...filters,
      ...pagination,
      ...(scope.organizationWide ? {} : { allowedYardIds: [...scope.yardIds] }),
    };
  }

  private baseWhere(actor: ReportActor, filters: ProcessMovementFilters | RemovalsFilters, scope: Scope): ProcessReportBase {
    return {
      tenantId: actor.tenantId,
      ...(filters.branchId !== undefined ? { branchId: filters.branchId } : {}),
      ...(filters.yardId !== undefined ? { yardId: filters.yardId } : {}),
      ...(filters.uopId !== undefined ? { uopId: filters.uopId } : {}),
      ...(filters.profileId !== undefined ? { profileId: filters.profileId } : {}),
      ...(filters.vehicleTypeId !== undefined ? { vehicleTypeId: filters.vehicleTypeId } : {}),
      ...("supplierId" in filters ? { supplierId: filters.supplierId } : {}),
      ...("towDriverId" in filters ? { towDriverId: filters.towDriverId } : {}),
      ...(filters.origin !== undefined ? { origin: filters.origin } : {}),
      ...this.scopeSuffix(scope),
    };
  }

  private scopeSuffix(scope: Scope) {
    return scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds], allowedTeamIds: [...scope.teamIds], allowedAuthorityIds: [...scope.authorityIds] };
  }

  private assertFiltersInScope(filters: { readonly branchId?: string; readonly yardId?: string; readonly uopId?: string; readonly profileId?: string }, scope: Scope): void {
    if (scope.organizationWide) return;
    const outside =
      (filters.branchId !== undefined && !scope.branchIds.has(filters.branchId)) ||
      (filters.yardId !== undefined && !scope.yardIds.has(filters.yardId)) ||
      (filters.uopId !== undefined && !scope.branchIds.has(filters.uopId)) ||
      (filters.profileId !== undefined && !scope.authorityIds.has(filters.profileId));
    if (outside) throw forbidden("scope_forbidden");
  }

  private scope(actor: ReportActor): Promise<Scope> {
    if (!this.accessScopes) {
      return Promise.resolve({ organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() });
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

function isProcessSheet(filters: ProcessMovementFilters | RemovalsFilters, kind: ProcessExportKind): boolean {
  return kind === "process_movements" && (filters as ProcessMovementFilters).layout === "processes";
}

function forbidden(reason: string): never {
  throw new ReportError(403, "FORBIDDEN", reason, "Acesso não permitido.");
}

let defaultServicePromise: Promise<ProcessReportService> | undefined;

export function createMemoryProcessReportService(): ProcessReportService {
  return new ProcessReportService(memoryProcessReportRepository);
}
export function getMemoryProcessReportRepositoryForTests(): InMemoryProcessReportRepository {
  return memoryProcessReportRepository;
}
export function resetProcessReportRuntimeForTests(): void {
  memoryProcessReportRepository.reset();
  defaultServicePromise = undefined;
}
export async function createDefaultProcessReportService(): Promise<ProcessReportService> {
  defaultServicePromise ??= env.CORE_SAAS_PERSISTENCE !== "prisma"
    ? Promise.resolve(createMemoryProcessReportService())
    : (async () => { const { prisma } = await import("../../database/prisma.js"); return new ProcessReportService(new PrismaProcessReportRepository(prisma), new RlsUserAccessScopeRepository(prisma)); })();
  return defaultServicePromise;
}
