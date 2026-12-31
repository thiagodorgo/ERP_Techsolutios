import { Prisma, type PrismaClient } from "@prisma/client";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { getMemoryAuthorityUnitRepository } from "../authority/authority-unit.repository.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { FiscalDocumentRepository } from "../fiscal/fiscal-document.repository.js";
import { getMemoryImpoundDocumentRepositoryForTests } from "../impound/impound.document.service.js";
import type { InMemoryImpoundRepository } from "../impound/impound.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import { moneyFromDecimalStrings } from "../reports/report.export.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { findActiveSoldRound, type InMemoryAuctionRepository } from "./auction.repository.js";
import { AuctionError } from "./auction.types.js";
import { listHistoricalPickups } from "./auction-pickup-report-history.repository.js";
import type { AuctionPickupReportFilters, AuctionPickupReportPage, AuctionPickupReportRow } from "./auction-pickup-report.types.js";
import { normalizePickupPlate } from "./auction-pickup-report.validators.js";
import { canReadPickupProcess, pickupRequestedReachSql, pickupScopeSql } from "./auction-pickup-scope.js";

type ReadPickupPages<T> = (page: (limit: number, offset: number) => Promise<AuctionPickupReportPage>) => Promise<T>;
type PickupListProjection = { includeReleaseTerm?: boolean; includeOwnerReference?: boolean };

export interface AuctionPickupReportRepository {
  assertFilterReach(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters): Promise<void>;
  withExportPages<T>(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, read: ReadPickupPages<T>, includeOwnerReference?: boolean): Promise<T>;
  list(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, projection?: PickupListProjection): Promise<AuctionPickupReportPage>;
}

type SqlRow = Omit<AuctionPickupReportRow, "dfe" | "historical"> & {
  readonly allowed: boolean;
  readonly total: bigint;
  readonly exact_total: Prisma.Decimal | null;
  readonly dfeType: string | null;
  readonly dfeNumber: string | null;
  readonly dfeIssuedAt: Date | null;
  readonly dfeStatus: string | null;
};

const SQL_SORT_COLUMN = {
  released_at: Prisma.sql`page."releasedAt"`,
  entered_at: Prisma.sql`page."enteredAt"`,
  plate: Prisma.sql`page.plate COLLATE "C"`,
} satisfies Record<AuctionPickupReportFilters["sort"], Prisma.Sql>;

export class PrismaAuctionPickupReportRepository implements AuctionPickupReportRepository {
  constructor(
    private readonly client: PrismaClient,
    private readonly historicalCutoverDate?: string,
  ) {}

  assertFilterReach(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [reach] = await tx.$queryRaw<{ allowed: boolean }[]>(pickupRequestedReachSql(tenantId, scope, filters));
      if (!reach?.allowed) throw pickupFilterNotFound();
    });
  }

  list(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, { includeReleaseTerm, includeOwnerReference }: PickupListProjection = {}): Promise<AuctionPickupReportPage> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      if (filters.source === "legacy") {
        return slicePickupPage(await this.listLegacySelection(tx, tenantId, scope, filters), filters);
      }
      const page = await this.listCurrentPage(tx, tenantId, scope, filters, includeOwnerReference);
      if (!includeReleaseTerm) return page;

      const eligible = page.items.filter((row): row is AuctionPickupReportRow & { processId: string } =>
        row.processId !== null && canAccessRequiredYard(scope, row.yardId));
      // A emissão no ato cria a V1. Reemissões preservam sourceAct, mas não substituem a V1 na relação.
      if (eligible.length === 0) return page;
      const terms = await tx.impoundProcessDocument.findMany({
        where: {
          tenant_id: tenantId,
          document_type: "AUCTION_RELEASE_TERM",
          version: 1,
          OR: eligible.map((row) => ({
            process_id: row.processId,
            AND: [
              { payload: { path: ["sourceAct", "kind"], equals: "AUCTION_PICKUP" } },
              { payload: { path: ["sourceAct", "id"], equals: row.id } },
            ],
          })),
        },
        select: { process_id: true, document_id: true, version: true, issued_at: true },
      });
      return {
        ...page,
        items: page.items.map((row) => {
          const [term, duplicate] = terms.filter((item) => item.process_id === row.processId);
          return term && !duplicate ? {
            ...row,
            releaseTerm: { documentId: term.document_id, version: term.version, issuedAt: term.issued_at },
          } : row;
        }),
      };
    });
  }

  async withExportPages<T>(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, read: ReadPickupPages<T>, includeOwnerReference = false): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      if (filters.source === "legacy") {
        const selection = await this.listLegacySelection(tx, tenantId, scope, filters);
        return read(async (limit, offset) => slicePickupPage(selection, { limit, offset }));
      }
      return read((limit, offset) => this.listCurrentPage(tx, tenantId, scope, { ...filters, limit, offset }, includeOwnerReference));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 });
  }

  private async listLegacySelection(tx: Prisma.TransactionClient, tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters): Promise<AuctionPickupReportPage> {
    const { rows, pendingReviewCount } = await listHistoricalPickups(tx, tenantId, scope, filters, this.historicalCutoverDate);
    return {
      total: rows.length,
      summary: { exactTotal: null, pendingReviewCount },
      items: rows.sort((left, right) => comparePickupRows(left, right, filters)),
    };
  }

  private async listCurrentPage(tx: Prisma.TransactionClient, tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, includeOwnerReference = false): Promise<AuctionPickupReportPage> {
    const scopePredicate = pickupScopeSql(scope);
    const sortDirection = filters.order === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const order = Prisma.sql`${SQL_SORT_COLUMN[filters.sort]} ${sortDirection} NULLS LAST, page.id ASC`;
    // O nome do processo pode sobreviver a uma troca de proprietário. Só associe
    // a referência quando o retrato do único papel vigente confirma o nome.
    const ownerReference = includeOwnerReference ? Prisma.sql`
      (SELECT CASE WHEN count(*) = 1 AND bool_and(owner.snapshot->>'displayName' = page."ownerName")
                   THEN (array_agg(owner.party_id))[1] END
       FROM process_party_roles owner
       WHERE owner.tenant_id = page.tenant_id AND owner.process_id = page."processId"
         AND owner.role = 'OWNER' AND owner.ended_at IS NULL) AS "ownerPartyId",
    ` : Prisma.empty;

    const rows = await tx.$queryRaw<SqlRow[]>`
        WITH requested_reach AS (${pickupRequestedReachSql(tenantId, scope, filters)}),
        pickup_rows AS MATERIALIZED (
          SELECT ap.id, ap.tenant_id, ap.authorization_id, ap.picked_up_by_party_id, p.id AS "processId",
                 p.vehicle_plate AS plate, p.vehicle_brand AS brand, p.vehicle_model AS model,
                 p.vehicle_color AS color, p.seal_number AS seal, p.entered_at AS "enteredAt",
                 ap.picked_up_at AS "releasedAt", y.id AS "yardId", y.name AS "yardName",
                 b.id AS "branchId", b.name AS "branchName",
                 vt.name AS "vehicleType", p.removal_document_number AS "removalDocument",
                 p.vehicle_chassis AS chassis, p.status AS "processStatus",
                 p.owner_name AS "ownerName", COALESCE(unit.name, uop.name) AS "uopName",
                 dfe.document_type AS "dfeType", dfe.number AS "dfeNumber", dfe.issued_at AS "dfeIssuedAt", dfe.status AS "dfeStatus",
                 sale.sold_amount
          FROM auction_pickups ap
          JOIN impound_processes p ON p.tenant_id = ap.tenant_id AND p.id = ap.process_id
          LEFT JOIN yards y ON y.tenant_id = ap.tenant_id AND y.id = p.yard_id
          LEFT JOIN branches b ON b.tenant_id = ap.tenant_id AND b.id = y.branch_id
          LEFT JOIN branches uop ON uop.tenant_id = p.tenant_id AND uop.id = p.uop_id
          LEFT JOIN authority_units unit ON unit.tenant_id = p.tenant_id AND unit.id = p.authority_unit_id
          LEFT JOIN vehicle_types vt ON vt.tenant_id = p.tenant_id AND vt.id = p.vehicle_type_id
          LEFT JOIN LATERAL (
            SELECT d.document_type, d.number, d.issued_at, d.status
            FROM fiscal_documents d
            WHERE d.tenant_id = ap.tenant_id AND d.process_id = ap.process_id
              AND d.status IN ('CONFIRMED', 'CANCELLED')
            ORDER BY d.issued_at DESC NULLS LAST, d.id DESC
            LIMIT 1
          ) dfe ON TRUE
          LEFT JOIN LATERAL (
            SELECT s.sold_amount FROM auction_attempts s
            WHERE s.tenant_id = ap.tenant_id AND s.process_id = ap.process_id AND s.outcome = 'SOLD'
              AND NOT EXISTS (
                SELECT 1 FROM auction_attempts d
                WHERE d.tenant_id = s.tenant_id AND d.process_id = s.process_id
                  AND d.outcome = 'NO_PAYMENT' AND d.defaulted_sale_round = s.round_number
              )
            ORDER BY s.round_number DESC
            LIMIT 1
          ) sale ON TRUE
          WHERE ap.tenant_id = ${tenantId}::uuid
            AND (SELECT allowed FROM requested_reach)
            AND ${scopePredicate}
            AND (${filters.yardId ?? null}::uuid IS NULL OR p.yard_id = ${filters.yardId ?? null}::uuid)
            AND (${filters.branchId ?? null}::uuid IS NULL OR y.branch_id = ${filters.branchId ?? null}::uuid)
            AND (${filters.releasedFrom ?? null}::timestamptz IS NULL OR ap.picked_up_at >= ${filters.releasedFrom ?? null}::timestamptz)
            AND (${filters.releasedToExclusive ?? null}::timestamptz IS NULL OR ap.picked_up_at < ${filters.releasedToExclusive ?? null}::timestamptz)
            AND (${filters.plate ?? null}::text IS NULL OR regexp_replace(upper(p.vehicle_plate), '[^A-Z0-9]', '', 'g') = ${filters.plate ?? null})
            AND (${filters.dfe ?? null}::text IS NULL OR dfe.number = ${filters.dfe ?? null})
            AND (${filters.status !== "dfe_missing"} OR dfe.number IS NULL)
        ),
        page AS (
          SELECT page.* FROM pickup_rows page
          ORDER BY ${order}
          LIMIT ${filters.limit} OFFSET ${filters.offset}::bigint
        )
        SELECT page.id, page."processId", page.plate, page.brand, page.model, page.color, page.seal,
               page."enteredAt", page."releasedAt", page."yardId", page."yardName", page."branchId", page."branchName",
               page."vehicleType", page."removalDocument", page.chassis, page."processStatus", page."ownerName", page."uopName",
               ${ownerReference}
               CASE WHEN page.picked_up_by_party_id = a.collector_party_id
                    THEN a.party_snapshot->'collector'->>'displayName' END AS "collectorName",
               CASE WHEN page.picked_up_by_party_id = a.collector_party_id
                    THEN a.collector_party_id END AS "collectorPartyId",
               page."dfeType", page."dfeNumber", page."dfeIssuedAt", page."dfeStatus",
               r.allowed, summary.total, summary.exact_total, edict.event_id AS "eventId", lot.lot_number AS "lotNumber",
               CASE WHEN a.transport_snapshot->>'modality' IN ('DRIVEN', 'TOWED', 'CARRIER')
                    THEN a.transport_snapshot->>'modality' END AS "transportModality",
               page.sold_amount::text AS "soldAmount"
        FROM requested_reach r
        CROSS JOIN (
          SELECT count(*) AS total,
                 CASE WHEN count(*) = 0 THEN 0.00 ELSE SUM(v.sold_amount) END AS exact_total
          FROM pickup_rows v
        ) summary
        LEFT JOIN page ON TRUE
        LEFT JOIN auction_pickup_authorizations a
          ON a.tenant_id = page.tenant_id AND a.process_id = page."processId" AND a.id = page.authorization_id
        LEFT JOIN auction_edicts edict
          ON edict.tenant_id = a.tenant_id AND edict.process_id = a.process_id AND edict.round_number = a.sold_round
        LEFT JOIN auction_attempts lot
          ON lot.tenant_id = a.tenant_id AND lot.process_id = a.process_id AND lot.round_number = a.sold_round AND lot.outcome = 'SOLD'
        ORDER BY ${order}
    `;

    if (!rows[0].allowed) throw pickupFilterNotFound();
    return {
      total: Number(rows[0].total),
      summary: { exactTotal: rows[0].exact_total?.toFixed(2) ?? null },
      items: rows.filter((row) => row.id !== null).map(({ allowed, total, exact_total, dfeType, dfeNumber, dfeIssuedAt, dfeStatus, ...row }) => ({
        ...row,
        dfe: dfeType && dfeStatus ? { type: dfeType, number: dfeNumber, issuedAt: dfeIssuedAt, status: dfeStatus } : null,
      })),
    };
  }
}

export class MemoryAuctionPickupReportRepository implements AuctionPickupReportRepository {
  constructor(
    private readonly auction: InMemoryAuctionRepository,
    private readonly impound: InMemoryImpoundRepository,
    private readonly yards: YardRepository,
    private readonly branches: BranchRepository,
    private readonly fiscal: FiscalDocumentRepository,
  ) {}

  async assertFilterReach(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters): Promise<void> {
    await this.listSelection(tenantId, scope, filters);
  }

  async list(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, { includeReleaseTerm, includeOwnerReference }: PickupListProjection = {}): Promise<AuctionPickupReportPage> {
    const page = slicePickupPage(await this.listSelection(tenantId, scope, filters, includeOwnerReference), filters);
    if (!includeReleaseTerm) return page;

    const documents = getMemoryImpoundDocumentRepositoryForTests();
    const items = await Promise.all(page.items.map(async (row) => {
      if (!row.processId || !canAccessRequiredYard(scope, row.yardId)) return row;
      const versions = await documents.listDocumentsForProcess(tenantId, row.processId);
      const [term, duplicate] = versions.filter((version) => {
        const act = version.payload.sourceAct;
        return version.documentType === "AUCTION_RELEASE_TERM" && version.version === 1 &&
          act !== null && typeof act === "object" && !Array.isArray(act) &&
          "kind" in act && act.kind === "AUCTION_PICKUP" && "id" in act && act.id === row.id;
      });
      return term && !duplicate ? {
        ...row,
        releaseTerm: { documentId: term.documentId, version: term.version, issuedAt: term.issuedAt },
      } : row;
    }));
    return { ...page, items };
  }

  async withExportPages<T>(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, read: ReadPickupPages<T>, includeOwnerReference = false): Promise<T> {
    const selection = await this.listSelection(tenantId, scope, filters, includeOwnerReference);
    return read(async (limit, offset) => slicePickupPage(selection, { limit, offset }));
  }

  private async listSelection(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters, includeOwnerReference = false): Promise<AuctionPickupReportPage> {
    if (filters.source === "legacy") {
      throw new AuctionError(503, "SERVICE_UNAVAILABLE", "legacy_pickup_report_unavailable", "Acervo histórico indisponível.");
    }

    const { items: processes } = await this.impound.listProcesses({ tenantId, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const allowedYard = (yard: { id: string; branchId?: string }) =>
      scope.organizationWide || scope.yardIds.has(yard.id) || (yard.branchId !== undefined && scope.branchIds.has(yard.branchId)) ||
      processes.some((process) => process.yardId === yard.id && scope.authorityIds.has(process.profileId));

    if (filters.yardId) {
      const yard = await this.yards.findYardById(tenantId, filters.yardId);
      if (!yard || !allowedYard(yard)) throw pickupFilterNotFound();
    }
    if (filters.branchId) {
      const branch = await this.branches.findById(tenantId, filters.branchId);
      if (!branch) throw pickupFilterNotFound();
      if (!scope.organizationWide && !scope.branchIds.has(branch.id)) {
        const { items } = await this.yards.listYards({ tenantId, branchId: branch.id, offset: 0, limit: Number.MAX_SAFE_INTEGER });
        if (!items.some(allowedYard)) throw pickupFilterNotFound();
      }
    }

    const rows: AuctionPickupReportRow[] = [];
    for (const process of processes) {
      if (filters.yardId && process.yardId !== filters.yardId) continue;
      const yard = process.yardId ? await this.yards.findYardById(tenantId, process.yardId) : undefined;
      if (filters.branchId && yard?.branchId !== filters.branchId) continue;
      if (!canReadPickupProcess(scope, { yardId: process.yardId, yardBranchId: yard?.branchId, profileId: process.profileId })) continue;

      const act = this.auction.findRecordedPickup(tenantId, process.id);
      if (!act) continue;
      const { pickup, authorization } = act;
      const { pickedUpAt } = pickup;
      if (filters.releasedFrom && pickedUpAt < filters.releasedFrom) continue;
      if (filters.releasedToExclusive && pickedUpAt >= filters.releasedToExclusive) continue;
      if (filters.plate && normalizePickupPlate(process.vehiclePlate ?? "") !== filters.plate) continue;

      const documents = await this.fiscal.listByProcessIds(tenantId, [process.id]);
      const head = [...documents].reverse().find((document) => document.status === "CONFIRMED" || document.status === "CANCELLED");
      const fullHead = head ? await this.fiscal.findById(tenantId, head.id) : undefined;
      const dfe = head ? { type: head.documentType, number: fullHead?.number ?? null, issuedAt: head.issuedAt, status: head.status } : null;
      if (filters.dfe !== undefined && dfe?.number !== filters.dfe) continue;
      if (filters.status === "dfe_missing" && dfe?.number != null) continue;

      const state = await this.auction.getState(tenantId, process.id);
      const attempts = state?.attempts ?? [];
      const activeRound = findActiveSoldRound(attempts);
      const sale = attempts.find((attempt) => attempt.roundNumber === activeRound);
      const pickupSale = attempts.find((attempt) => attempt.roundNumber === authorization.soldRound && attempt.outcome === "SOLD");
      const edict = state?.edicts.find((item) => item.roundNumber === authorization.soldRound);
      const branch = yard?.branchId ? await this.branches.findById(tenantId, yard.branchId) : undefined;
      const uop = process.authorityUnitId
        ? await getMemoryAuthorityUnitRepository().findById(tenantId, process.authorityUnitId)
        : process.uopId ? await this.branches.findById(tenantId, process.uopId) : undefined;
      const owners = includeOwnerReference && process.ownerName?.trim()
        ? await getMemoryProcessPartyRoleRepositoryForTests().findActiveByRole(tenantId, process.id, "OWNER")
        : [];
      const ownerPartyId = owners.length === 1 && owners[0].snapshot.displayName === process.ownerName
        ? owners[0].partyId
        : null;
      const { collector } = (authorization.partySnapshot ?? {}) as { collector?: { displayName?: unknown } };
      const collectorPartyId = pickup.pickedUpByPartyId === authorization.collectorPartyId ? pickup.pickedUpByPartyId : null;
      rows.push({
        id: pickup.id, processId: process.id, eventId: edict?.eventId ?? null, lotNumber: pickupSale?.lotNumber ?? null,
        seal: process.sealNumber ?? null, plate: process.vehiclePlate ?? null, brand: process.vehicleBrand ?? null,
        model: process.vehicleModel ?? null, color: process.vehicleColor ?? null,
        vehicleType: process.vehicleTypeName ?? null, removalDocument: process.removalDocumentNumber ?? null,
        chassis: process.vehicleChassis ?? null, processStatus: process.status, ownerName: process.ownerName ?? null,
        ownerPartyId,
        collectorPartyId,
        collectorName: collectorPartyId && typeof collector?.displayName === "string" ? collector.displayName : null,
        uopName: uop?.name ?? null,
        yardId: yard?.id ?? null, yardName: yard?.name ?? null, branchId: branch?.id ?? null, branchName: branch?.name ?? null,
        enteredAt: process.enteredAt ?? null, releasedAt: pickedUpAt, dfe, transportModality: authorization.transport.modality,
        soldAmount: sale?.soldAmount ?? null,
      });
    }

    const amounts = rows.flatMap((row) => row.soldAmount === null ? [] : [row.soldAmount]);
    const exactTotal = rows.length > 0 && amounts.length === 0 ? null : moneyFromDecimalStrings(amounts);
    return {
      total: rows.length,
      summary: { exactTotal },
      items: rows.sort((left, right) => comparePickupRows(left, right, filters)),
    };
  }
}

function slicePickupPage(selection: AuctionPickupReportPage, { limit, offset }: Pick<AuctionPickupReportFilters, "limit" | "offset">): AuctionPickupReportPage {
  return { ...selection, items: selection.items.slice(offset, offset + limit) };
}

function comparePickupRows(left: AuctionPickupReportRow, right: AuctionPickupReportRow, filters: AuctionPickupReportFilters): number {
  const field = { plate: "plate", entered_at: "enteredAt", released_at: "releasedAt" } as const;
  const a = left[field[filters.sort]];
  const b = right[field[filters.sort]];
  if (a === null && b !== null) return 1;
  if (b === null && a !== null) return -1;
  const sorted = a !== null && b !== null ? (a < b ? -1 : a > b ? 1 : 0) : 0;
  return (filters.order === "asc" ? sorted : -sorted) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function pickupFilterNotFound(): AuctionError {
  return new AuctionError(404, "NOT_FOUND", "not_found", "Recurso não encontrado.");
}
