import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "../reports/report.export-jobs.js";
import type { ReportExportFile } from "../reports/report.types.js";
import { buildAuctionPickupExport } from "./auction-pickup-report.export.js";
import { canReadAuctionPickupReport, type AuctionPickupReportService } from "./auction-pickup-report.service.js";
import type { AuctionPickupReportFilters } from "./auction-pickup-report.types.js";
import { parseAuctionPickupReportFilters } from "./auction-pickup-report.validators.js";
import { AuctionError } from "./auction.types.js";

type ExportFormat = "csv" | "xlsx";
type Requester = Pick<AuthenticatedActor, "tenantId" | "userId">;
type PickupAccess = Awaited<ReturnType<AuctionPickupReportService["resolveAccess"]>>;
type ExportSelection = Omit<AuctionPickupReportFilters, "limit" | "offset">;

const JOB_KIND = "auction_pickups";
export const AUCTION_PICKUP_EXPORT_EVENT = "auction_pickup_export";

export interface AuctionPickupExportAuthorization {
  // Recarrega o ator e decide a permissão própria, inclusive fora da requisição HTTP.
  // A chave identifica a autorização efetiva que permitiu a exportação.
  resolve(requester: Requester): Promise<{ actor: AuthenticatedActor; key: string } | null>;
}

type ExportEvent = {
  readonly requester: Requester;
  readonly jobId: string;
  readonly format: ExportFormat;
  readonly filters: ExportSelection;
  readonly rowCount: number;
  readonly moneyRestricted: boolean;
};

type RecordExport = (event: ExportEvent) => Promise<void>;
type ExportStatus = { status: "queued" | "failed" } | { status: "ready"; file: ReportExportFile };

export class AuctionPickupExportJobs {
  constructor(
    private readonly report: AuctionPickupReportService,
    private readonly authorization: AuctionPickupExportAuthorization,
    private readonly recordExport: RecordExport,
    private readonly jobs = new ExportJobStore(),
    private readonly executor: ExportExecutor = new ImmediateExportExecutor(),
  ) {
    if (typeof authorization?.resolve !== "function" || typeof recordExport !== "function") {
      throw new Error("auction_pickup_export_dependencies_required");
    }
  }

  async requestExport(actor: AuthenticatedActor, query: Record<string, unknown>, format: ExportFormat): Promise<{ jobId: string }> {
    const requester = { tenantId: actor.tenantId, userId: actor.userId };
    const authorized = await this.resolve(requester);
    if (!authorized) {
      throw new AuctionError(403, "FORBIDDEN", "permission_required", "Permissão insuficiente para exportar retiradas.");
    }
    if (format !== "csv" && format !== "xlsx") {
      throw new AuctionError(400, "BAD_REQUEST", "invalid_format", "Formato inválido para exportar retiradas.");
    }

    const filters = parseAuctionPickupReportFilters({ ...query, limit: undefined, offset: undefined });
    const { key } = authorized;
    const jobId = this.jobs.enqueue(requester.tenantId, requester.userId, JOB_KIND, key);
    try {
      this.executor.schedule(() => this.finish(jobId, requester, filters, format, key));
    } catch {
      this.jobs.markFailed(jobId);
    }
    return { jobId };
  }

  async getExport(actor: AuthenticatedActor, jobId: string): Promise<ExportStatus | null> {
    const job = this.jobs.get(jobId, actor, JOB_KIND);
    if (!job) return null;
    const authorized = await this.resolve(actor);
    if (!authorized || authorized.key !== job.scopeKey) return null;
    // Releia após a autorização assíncrona para aplicar o TTL e devolver o estado atual.
    const current = this.jobs.get(jobId, actor, JOB_KIND);
    if (!current) return null;
    if (current.status === "ready" && current.file) return { status: "ready", file: current.file };
    return { status: current.status === "queued" ? "queued" : "failed" };
  }

  private async resolve(requester: Requester): Promise<{ access: PickupAccess; key: string } | null> {
    const grant = await this.authorization.resolve({ tenantId: requester.tenantId, userId: requester.userId });
    if (!grant?.key?.trim() || grant.actor.tenantId !== requester.tenantId || grant.actor.userId !== requester.userId ||
      !canReadAuctionPickupReport(grant.actor)) return null;

    const access = await this.report.resolveAccess(grant.actor);
    const { scope, canReadMoney, canReadPersonal } = access;
    if (!scope.organizationWide && !scope.branchIds.size && !scope.yardIds.size && !scope.authorityIds.size) return null;
    const key = JSON.stringify([
      grant.key, canReadMoney, canReadPersonal, scope.organizationWide,
      [...scope.branchIds].sort(), [...scope.yardIds].sort(), [...scope.authorityIds].sort(),
    ]);
    return { access, key };
  }

  private async finish(jobId: string, requester: Requester, filters: AuctionPickupReportFilters, format: ExportFormat, key: string): Promise<void> {
    if (this.jobs.get(jobId, requester, JOB_KIND)?.status !== "queued") return;
    try {
      const current = await this.resolve(requester);
      if (current?.key !== key) throw new Error("auction_pickup_export_authorization_changed");

      const projection = await this.report.readExportProjection(requester.tenantId, current.access, filters);
      const file = buildAuctionPickupExport(format, projection);
      const { limit: _limit, offset: _offset, ...selection } = filters;
      await this.recordExport({
        requester, jobId, format, filters: selection, rowCount: file.rowCount, moneyRestricted: projection.money_restricted,
      });
      if ((await this.resolve(requester))?.key !== key) throw new Error("auction_pickup_export_authorization_changed");
      this.jobs.markReady(jobId, file);
    } catch {
      this.jobs.markFailed(jobId);
    }
  }
}

export function recordPrismaAuctionPickupExport(client: PrismaClient, event: ExportEvent): Promise<void> {
  const { requester, jobId, filters, format, rowCount, moneyRestricted } = event;
  return withTenantRls(client, requester.tenantId, async (tx) => {
    await tx.auditLog.create({
      data: {
        tenant_id: requester.tenantId,
        actor_user_id: requester.userId,
        action: AUCTION_PICKUP_EXPORT_EVENT,
        entity: JOB_KIND,
        entity_id: jobId,
        metadata: {
          source: filters.source,
          format,
          record_count: rowCount,
          money_restricted: moneyRestricted,
          personal_data: false,
          yard_id: filters.yardId ?? null,
          branch_id: filters.branchId ?? null,
          released_from: filters.releasedFrom?.toISOString() ?? null,
          released_to_exclusive: filters.releasedToExclusive?.toISOString() ?? null,
          plate_filtered: filters.plate !== undefined,
          dfe_filtered: filters.dfe !== undefined,
          status: filters.status,
          sort: filters.sort,
          order: filters.order,
        },
      },
    });
  });
}