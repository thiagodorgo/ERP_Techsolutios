import { Prisma, type PrismaClient, type AdditionalServiceCatalogItem as PrismaItem } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type { AdditionalServiceRepository } from "./additional-service.repository.js";
import type {
  AdditionalServiceCatalogItem, AdditionalServicePatch, AdditionalServiceRequestInput,
  AdditionalServiceRequestResult,
} from "./additional-service.types.js";

// Catálogo global da plataforma. O modelo não tem tenant_id.
export class PrismaAdditionalServiceRepository implements AdditionalServiceRepository {
  constructor(
    private readonly client: Pick<Prisma.TransactionClient, "additionalServiceCatalogItem">,
    private readonly requestClient?: PrismaClient,
  ) {}

  async submit(input: AdditionalServiceRequestInput): Promise<AdditionalServiceRequestResult> {
    if (!this.requestClient) throw new Error("Request persistence requires a Prisma root client.");
    return withTenantRls(this.requestClient, input.tenantId, async (tx) => {
      const key = { tenant_id: input.tenantId, requested_by: input.userId, client_action_id: input.clientActionId };
      const where = { additional_service_request_action_key: key };
      const existing = await tx.additionalServiceRequest.findUnique({ where });
      if (existing) return requestResult(existing, input.code, "replayed");

      const item = await tx.additionalServiceCatalogItem.findUnique({ where: { code: input.code, active: true } });
      if (!item) return { kind: "unavailable" };

      const { count } = await tx.additionalServiceRequest.createMany({
        data: { ...key, code: item.code, label: item.label, unit_price: item.unit_price },
        skipDuplicates: true,
      });
      const request = await tx.additionalServiceRequest.findUniqueOrThrow({ where });
      return requestResult(request, input.code, count === 1 ? "created" : "replayed");
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async listAll(): Promise<readonly AdditionalServiceCatalogItem[]> {
    const rows = await this.client.additionalServiceCatalogItem.findMany({ orderBy: { code: "asc" } });
    return rows.map(toItem);
  }

  async listActive(): Promise<readonly AdditionalServiceCatalogItem[]> {
    const rows = await this.client.additionalServiceCatalogItem.findMany({
      where: { active: true },
      orderBy: { code: "asc" },
    });
    return rows.map(toItem);
  }

  async create(item: AdditionalServiceCatalogItem): Promise<AdditionalServiceCatalogItem | null> {
    try {
      const row = await this.client.additionalServiceCatalogItem.create({
        data: {
          code: item.code,
          label: item.label,
          description: item.description,
          active: item.active,
          unit_price: item.unitPrice,
        },
      });
      return toItem(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    }
  }

  async update(code: string, { unitPrice, ...patch }: AdditionalServicePatch): Promise<AdditionalServiceCatalogItem | null> {
    try {
      const row = await this.client.additionalServiceCatalogItem.update({
        where: { code },
        data: { ...patch, ...(unitPrice === undefined ? {} : { unit_price: unitPrice }) },
      });
      return toItem(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
      throw error;
    }
  }
}

function toItem(row: PrismaItem): AdditionalServiceCatalogItem {
  return {
    code: row.code,
    label: row.label,
    description: row.description,
    active: row.active,
    unitPrice: row.unit_price.toFixed(2),
  };
}

function requestResult(
  row: Pick<PrismaItem, "code" | "label" | "unit_price"> & { id: string; created_at: Date },
  code: string,
  kind: "created" | "replayed",
): AdditionalServiceRequestResult {
  if (row.code !== code) return { kind: "conflict" };
  return { kind, request: {
    id: row.id,
    code: row.code,
    label: row.label,
    unitPrice: row.unit_price.toFixed(2),
    createdAt: row.created_at.toISOString(),
  } };
}
