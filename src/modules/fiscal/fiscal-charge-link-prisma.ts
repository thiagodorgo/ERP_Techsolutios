import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { buildAuditMetadata } from "../core-saas/audit/audit-log.service.js";
import { PrismaPriceTableRepository } from "../price-tables/price-table-prisma.repository.js";
import { resolvePublishedPriceTableIdsScoped } from "../price-tables/price-table-resolution.js";
import { PrismaTariffRepository } from "../tariffs/tariff-prisma.repository.js";
import { resolveTariff } from "../tariffs/tariff-resolution.js";
import { mapService } from "./fiscal-prisma.repository.js";
import { fiscalTariffContexts } from "./fiscal-charge-link-inputs.js";
import type {
  ChargeFiscalKey, ClassificationChange, FiscalLinkInputs, FiscalLinkSession, FiscalLinkStore, FiscalLinkYard,
} from "./fiscal-charge-link.js";
import type { FiscalActor } from "./fiscal.types.js";

const yardFields = { id: true, name: true, branch_id: true, city_ibge_code: true, active: true } as const;

function mapYard(row: Prisma.YardGetPayload<{ select: typeof yardFields }>): FiscalLinkYard {
  return { id: row.id, name: row.name, branchId: row.branch_id, cityIbgeCode: row.city_ibge_code, active: row.active };
}

export class PrismaFiscalLinkStore implements FiscalLinkStore {
  constructor(private readonly client: PrismaClient) {}

  run<T>(actor: FiscalActor, operation: (session: FiscalLinkSession) => Promise<T>) {
    return withTenantRls(this.client, actor.tenantId, (tx) => operation(new PrismaFiscalLinkSession(tx, actor)));
  }
}

export class PrismaFiscalLinkSession implements FiscalLinkSession {
  private readonly tenantId: string;

  constructor(private readonly tx: Prisma.TransactionClient, private readonly actor: FiscalActor) {
    this.tenantId = actor.tenantId;
  }

  async yards() {
    const rows = await this.tx.yard.findMany({ where: { tenant_id: this.tenantId }, select: yardFields, orderBy: [{ name: "asc" }, { id: "asc" }] });
    return rows.map(mapYard);
  }

  async yard(id: string, lock = false) {
    if (lock) {
      await this.tx.$queryRaw`SELECT id FROM yards WHERE tenant_id = ${this.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    }
    const row = await this.tx.yard.findUnique({ where: { tenant_id_id: { tenant_id: this.tenantId, id } }, select: yardFields });
    return row ? mapYard(row) : undefined;
  }

  async inputs(yard: FiscalLinkYard): Promise<FiscalLinkInputs> {
    const [items, profiles, vehicleTypes, historical] = await Promise.all([
      this.tx.serviceCatalog.findMany({
        where: { tenant_id: this.tenantId }, select: { id: true, name: true, is_active: true, status: true }, orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      this.tx.jurisdictionProfile.findMany({
        where: { tenant_id: this.tenantId, active: true }, distinct: ["scope", "daily_service_catalog_id"],
        select: { scope: true, daily_service_catalog_id: true },
      }),
      this.tx.vehicleType.findMany({
        where: { tenant_id: this.tenantId, is_active: true }, select: { category: true }, distinct: ["category"],
      }),
      this.tx.processCharge.groupBy({
        where: {
          tenant_id: this.tenantId, settled_at: { not: null }, total_amount: { gt: 0 },
          process: { tenant_id: this.tenantId, yard_id: yard.id, status: "RELEASED" },
        },
        by: ["kind", "service_catalog_id", "billing_mode", "tariff_id"],
      }),
    ]);
    const priceTables = new PrismaPriceTableRepository(this.tx);
    const tariffs = new PrismaTariffRepository(this.tx);
    const publishedBuckets = new Map<string, Promise<ReadonlySet<string>>>();
    return {
      items: items.map((item) => ({ id: item.id, name: item.name, active: item.is_active && item.status === "active" })),
      contexts: fiscalTariffContexts(yard, profiles.map((row) => ({
        scope: row.scope, dailyServiceCatalogId: row.daily_service_catalog_id ?? undefined,
      })), vehicleTypes.map((row) => row.category)),
      historical: historical.map((row) => ({
        kind: row.kind as ChargeFiscalKey["kind"], serviceCatalogId: row.service_catalog_id,
        tariffId: row.tariff_id, billingMode: row.billing_mode,
      })),
      resolveTariff: (input) => resolveTariff(tariffs, (bucket) => {
        const key = JSON.stringify(bucket);
        const pending = publishedBuckets.get(key);
        if (pending) return pending;
        const result = resolvePublishedPriceTableIdsScoped(priceTables, bucket);
        publishedBuckets.set(key, result);
        return result;
      }, input),
    };
  }

  async link(yardId: string, key: ChargeFiscalKey, lock = false) {
    if (lock) {
      await this.tx.$queryRaw`SELECT id FROM fiscal_charge_service_links
        WHERE tenant_id = ${this.tenantId}::uuid AND yard_id = ${yardId}::uuid
          AND kind = ${key.kind} AND service_catalog_id IS NOT DISTINCT FROM ${key.serviceCatalogId}::uuid
        FOR UPDATE`;
    }
    const row = await this.tx.fiscalChargeServiceLink.findFirst({
      where: { tenant_id: this.tenantId, yard_id: yardId, kind: key.kind, service_catalog_id: key.serviceCatalogId },
      select: { classification_id: true },
    });
    return row ? { ...key, classificationId: row.classification_id } : undefined;
  }

  async hasCatalogItem(id: string) {
    return !!await this.tx.serviceCatalog.findFirst({
      where: { tenant_id: this.tenantId, id }, select: { id: true },
    });
  }

  async links(yardId: string) {
    const rows = await this.tx.fiscalChargeServiceLink.findMany({ where: { tenant_id: this.tenantId, yard_id: yardId } });
    return rows.map((row) => ({
      kind: row.kind as ChargeFiscalKey["kind"], serviceCatalogId: row.service_catalog_id, classificationId: row.classification_id,
    }));
  }

  async classifications() {
    const rows = await this.tx.fiscalServiceClassification.findMany({
      where: { tenant_id: this.tenantId }, orderBy: [{ service_code: "asc" }, { id: "asc" }],
    });
    return rows.map(mapService);
  }

  async classification(id: string, lock = false) {
    if (lock) {
      await this.tx.$queryRaw`SELECT id FROM fiscal_service_classifications WHERE tenant_id = ${this.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    }
    const row = await this.tx.fiscalServiceClassification.findUnique({ where: { tenant_id_id: { tenant_id: this.tenantId, id } } });
    return row ? mapService(row) : undefined;
  }

  async saveLink(yardId: string, key: ChargeFiscalKey, classificationId: string | null) {
    const where = { tenant_id: this.tenantId, yard_id: yardId, kind: key.kind, service_catalog_id: key.serviceCatalogId };
    const previous = await this.tx.fiscalChargeServiceLink.findFirst({ where, select: { classification_id: true } });
    if (classificationId === null) {
      await this.tx.fiscalChargeServiceLink.deleteMany({ where });
    } else if (previous) {
      await this.tx.fiscalChargeServiceLink.updateMany({ where, data: { classification_id: classificationId } });
    } else {
      await this.tx.fiscalChargeServiceLink.create({ data: { ...where, classification_id: classificationId } });
    }
    await this.audit("fiscal.charge_service_link.saved", "yard", yardId, {
      ...key, previousClassificationId: previous?.classification_id ?? null, classificationId,
    });
  }

  async changeClassification(id: string, change: ClassificationChange) {
    const where = { tenant_id_id: { tenant_id: this.tenantId, id } };
    const active = "approvedAt" in change;
    const row = await this.tx.fiscalServiceClassification.update({
      where,
      data: "approvedAt" in change ? {
        status: "ACTIVE", approved_at: change.approvedAt, approved_by: this.actor.userId, updated_by: this.actor.userId,
      } : {
        service_municipality_code: change.serviceMunicipalityCode, municipal_source_ref: change.municipalSourceRef,
        municipal_service_code: change.municipalServiceCode, updated_by: this.actor.userId,
      },
    });
    await this.audit(active ? "fiscal.service_classification.activated" : "fiscal.service_classification.municipal_evidence_recorded",
      "fiscal_configuration", id, {
        status: row.status, serviceMunicipalityCode: row.service_municipality_code, municipalSourceRef: row.municipal_source_ref,
        municipalServiceCode: row.municipal_service_code,
      });
    return mapService(row);
  }

  private async audit(action: string, resourceType: string, resourceId: string, metadata: Record<string, unknown>) {
    const input = { tenantId: this.tenantId, actorId: this.actor.userId, actorType: "user" as const, action, resourceType, resourceId, metadata };
    await this.tx.auditLog.create({
      data: {
        tenant_id: this.tenantId, actor_user_id: this.actor.userId, action, entity: resourceType, entity_id: resourceId,
        metadata: buildAuditMetadata(input),
      },
    });
  }
}
