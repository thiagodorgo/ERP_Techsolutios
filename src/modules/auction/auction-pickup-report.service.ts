import { env } from "../../config/env.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultUserAccessScopeStore } from "../core-saas/services/user-access-scope.service.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { getMemoryFiscalDocumentRepositoryForTests } from "../fiscal/fiscal-document.service.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { REPORT_PERMISSIONS } from "../reports/report.routes.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { getMemoryAuctionRepositoryForTests } from "./auction.service.js";
import { AuctionError } from "./auction.types.js";
import { MemoryAuctionPickupReportRepository, PrismaAuctionPickupReportRepository, type AuctionPickupReportRepository } from "./auction-pickup-report.repository.js";
import type { AuctionPickupReportRow } from "./auction-pickup-report.types.js";
import { parseAuctionPickupReportFilters } from "./auction-pickup-report.validators.js";

export class AuctionPickupReportService {
  constructor(
    private readonly repository: AuctionPickupReportRepository,
    private readonly accessScopes: UserAccessScopeReader,
  ) {
    if (!accessScopes) throw new Error("auction_pickup_scope_reader_required");
  }

  async list(actor: AuthenticatedActor, query: Record<string, unknown>) {
    if (!actor.permissions.includes("impound:read") || !actor.permissions.includes("screen:patios.auctions")) {
      throw new AuctionError(403, "FORBIDDEN", "permission_required", "Permissão insuficiente para consultar retiradas.");
    }

    const filters = parseAuctionPickupReportFilters(query);
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    const page = await this.repository.list(actor.tenantId, scope, filters);
    const canReadMoney = actor.permissions.includes(REPORT_PERMISSIONS.money);
    const canReadPersonal = actor.permissions.includes("parties:read_personal");
    const visibleTotal = canReadMoney ? page.summary.exactTotal : null;
    return {
      items: page.items.map((row) => toPublicItem(row, canReadMoney, canReadPersonal)),
      total: page.total,
      total_sold_amount: visibleTotal,
      limit: filters.limit,
      offset: filters.offset,
      money_restricted: !canReadMoney,
      ...(page.summary.pendingReviewCount === undefined ? {} : { pending_review_count: page.summary.pendingReviewCount }),
    };
  }
}

function toPublicItem(row: AuctionPickupReportRow, canReadMoney: boolean, canReadPersonal: boolean) {
  const visibleAmount = canReadMoney ? row.soldAmount : null;
  return {
    id: row.id,
    source: row.historical ? "legacy" as const : "current" as const,
    process_id: row.processId,
    auction_event_id: row.eventId,
    lot_number: row.lotNumber,
    seal: row.seal,
    plate: row.plate,
    vehicle_brand: row.brand,
    vehicle_model: row.model,
    vehicle_color: row.color,
    vehicle_type: row.vehicleType,
    removal_document: row.removalDocument,
    vehicle_chassis: row.chassis,
    process_status: row.processStatus,
    owner_name: canReadPersonal ? row.ownerName : null,
    uop_name: row.uopName,
    yard_id: row.yardId,
    yard_name: row.yardName,
    branch_id: row.branchId,
    branch_name: row.branchName,
    entered_at: row.enteredAt?.toISOString() ?? null,
    released_at: row.releasedAt.toISOString(),
    dfe: row.dfe ? { type: row.dfe.type, number: row.dfe.number, issued_at: row.dfe.issuedAt?.toISOString() ?? null, status: row.dfe.status } : null,
    transport: { modality: row.transportModality },
    sold_amount: visibleAmount,
    currency: "BRL",
    ...(row.historical ? {
      buyer: row.historical.buyer,
      amount_pending_review: row.historical.amountPendingReview,
    } : {}),
  };
}

export async function createDefaultAuctionPickupReportService(): Promise<AuctionPickupReportService> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { prisma } = await import("../../database/prisma.js");
    const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
    return new AuctionPickupReportService(
      new PrismaAuctionPickupReportRepository(prisma, env.LEGACY_M14_CUTOVER_DATE),
      new RlsUserAccessScopeRepository(prisma),
    );
  }

  return new AuctionPickupReportService(
    new MemoryAuctionPickupReportRepository(
      getMemoryAuctionRepositoryForTests(),
      getMemoryImpoundRepositoryForTests(),
      getMemoryYardRepositoryForTests(),
      getMemoryBranchRepositoryForTests(),
      getMemoryFiscalDocumentRepositoryForTests(),
    ),
    await createDefaultUserAccessScopeStore(),
  );
}
