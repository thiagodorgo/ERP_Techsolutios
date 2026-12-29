import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultUserAccessScopeStore } from "../core-saas/services/user-access-scope.service.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { getMemoryFiscalDocumentRepositoryForTests } from "../fiscal/fiscal-document.service.js";
import { canReadAuctionCommitmentTerm } from "../impound/impound.document.service.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { maskName } from "../parties/party.dto.js";
import { PrismaPartyRepository } from "../parties/party-prisma.repository.js";
import { getMemoryPartyRepositoryForTests } from "../parties/party.service.js";
import { REPORT_PERMISSIONS } from "../reports/report.routes.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { getMemoryAuctionRepositoryForTests } from "./auction.service.js";
import { AuctionError } from "./auction.types.js";
import { MemoryAuctionPickupReportRepository, PrismaAuctionPickupReportRepository, type AuctionPickupReportRepository } from "./auction-pickup-report.repository.js";
import type { AuctionPickupReportFilters, AuctionPickupReportRow } from "./auction-pickup-report.types.js";
import { parseAuctionPickupReportFilters } from "./auction-pickup-report.validators.js";

export class AuctionPickupReportService {
  constructor(
    private readonly repository: AuctionPickupReportRepository,
    private readonly accessScopes: UserAccessScopeReader,
    private readonly logPersonalReads?: (actor: AuthenticatedActor, partyIds: readonly string[]) => Promise<void>,
  ) {
    if (!accessScopes) throw new Error("auction_pickup_scope_reader_required");
  }

  async list(actor: AuthenticatedActor, query: Record<string, unknown>) {
    if (!canReadAuctionPickupReport(actor)) {
      throw new AuctionError(403, "FORBIDDEN", "permission_required", "Permissão insuficiente para consultar retiradas.");
    }

    const filters = parseAuctionPickupReportFilters(query);
    const { scope, canReadMoney, canReadPersonal } = await this.resolveAccess(actor);
    const canReadReleaseTerm = canReadAuctionCommitmentTerm(actor);
    const logPersonalReads = canReadPersonal ? this.logPersonalReads : undefined;
    const page = await this.repository.list(actor.tenantId, scope, filters, {
      includeReleaseTerm: canReadReleaseTerm,
      includeOwnerReference: logPersonalReads !== undefined,
    });
    if (logPersonalReads) {
      const partyIds = new Set<string>();
      for (const row of page.items) {
        if (row.ownerName?.trim() && row.ownerPartyId) partyIds.add(row.ownerPartyId);
        if (row.collectorName?.trim() && row.collectorPartyId) partyIds.add(row.collectorPartyId);
      }
      if (partyIds.size) {
        try {
          await logPersonalReads(actor, [...partyIds]);
        } catch {
          throw new AuctionError(503, "SERVICE_UNAVAILABLE", "personal_read_audit_failed", "A trilha de acesso aos dados pessoais não foi gravada.");
        }
      }
    }
    const visibleTotal = canReadMoney ? page.summary.exactTotal : null;
    return {
      items: page.items.map((row) => ({
        ...toPublicItem(row, canReadMoney, logPersonalReads !== undefined && Boolean(row.ownerPartyId), logPersonalReads !== undefined),
        release_term: canReadReleaseTerm && row.releaseTerm ? {
          document_id: row.releaseTerm.documentId,
          version: row.releaseTerm.version,
          issued_at: row.releaseTerm.issuedAt.toISOString(),
          available: true,
        } : null,
      })),
      total: page.total,
      total_sold_amount: visibleTotal,
      limit: filters.limit,
      offset: filters.offset,
      money_restricted: !canReadMoney,
      ...(page.summary.pendingReviewCount === undefined ? {} : { pending_review_count: page.summary.pendingReviewCount }),
    };
  }

  async resolveAccess(actor: AuthenticatedActor) {
    return {
      scope: await resolveEffectiveActorAccessScope(this.accessScopes, actor),
      canReadMoney: actor.permissions.includes(REPORT_PERMISSIONS.money),
      canReadPersonal: actor.permissions.includes("parties:read_personal"),
    };
  }

  async assertExportFilterReach(tenantId: string, access: Awaited<ReturnType<AuctionPickupReportService["resolveAccess"]>>, filters: AuctionPickupReportFilters) {
    if (filters.yardId || filters.branchId) await this.repository.assertFilterReach(tenantId, access.scope, filters);
  }

  readExportProjection(
    tenantId: string,
    access: Awaited<ReturnType<AuctionPickupReportService["resolveAccess"]>>,
    filters: AuctionPickupReportFilters,
    includeOwnerReference = false,
  ) {
    const withOwnerReference = includeOwnerReference && access.canReadPersonal;
    const project = (row: AuctionPickupReportRow) => ({
      ...toPublicItem(row, access.canReadMoney, access.canReadPersonal),
      owner_party_id: withOwnerReference ? row.ownerPartyId ?? null : null,
    });
    return this.repository.withExportPages(tenantId, access.scope, filters, async (read) => {
      const first = await read(PICKUP_EXPORT_PAGE_SIZE, 0);
      if (!Number.isSafeInteger(first.total) || first.total < 0 ||
        first.items.length !== Math.min(PICKUP_EXPORT_PAGE_SIZE, first.total)) {
        throw new Error("auction_pickup_export_incomplete_selection");
      }

      const items = first.items.map(project);
      for (let offset = PICKUP_EXPORT_PAGE_SIZE; offset < first.total; offset += PICKUP_EXPORT_PAGE_SIZE) {
        const limit = Math.min(PICKUP_EXPORT_PAGE_SIZE, first.total - offset);
        const page = await read(limit, offset);
        if (page.total !== first.total || page.items.length !== limit) {
          throw new Error("auction_pickup_export_incomplete_selection");
        }
        items.push(...page.items.map(project));
      }
      return { items, money_restricted: !access.canReadMoney };
    }, withOwnerReference);
  }
}

const PICKUP_EXPORT_PAGE_SIZE = 1_000;

export function canReadAuctionPickupReport(actor: AuthenticatedActor): boolean {
  return actor.permissions.includes("impound:read") && actor.permissions.includes("screen:patios.auctions");
}

function toPublicItem(row: AuctionPickupReportRow, canReadMoney: boolean, canReadOwnerName: boolean, canReadCollectorName = false) {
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
    owner_name: canReadOwnerName ? row.ownerName : null,
    collector_name: canReadCollectorName && row.collectorPartyId ? row.collectorName ?? null : maskName(row.collectorName ?? undefined),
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
      (actor, ids) => withTenantRls(prisma, actor.tenantId, async (tx) => {
        const parties = new PrismaPartyRepository(tx);
        for (const partyId of ids) await parties.logAccess(pickupPersonalAudit(actor, partyId));
      }),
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
    async (actor, ids) => {
      const parties = getMemoryPartyRepositoryForTests();
      for (const partyId of ids) await parties.logAccess(pickupPersonalAudit(actor, partyId));
    },
  );
}

function pickupPersonalAudit(actor: AuthenticatedActor, partyId: string) {
  return { tenantId: actor.tenantId, actorId: actor.userId, partyId, fieldClass: "PERSONAL_DATA", purpose: "auction_pickup_report" } as const;
}
