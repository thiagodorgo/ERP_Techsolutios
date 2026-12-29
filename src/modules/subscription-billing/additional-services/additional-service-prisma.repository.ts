import { Prisma, type AdditionalServiceCatalogItem as PrismaItem } from "@prisma/client";

import type { AdditionalServiceRepository } from "./additional-service.repository.js";
import type { AdditionalServiceCatalogItem, AdditionalServicePatch } from "./additional-service.types.js";

// Catálogo global da plataforma. O modelo não tem tenant_id.
export class PrismaAdditionalServiceRepository implements AdditionalServiceRepository {
  constructor(private readonly client: Pick<Prisma.TransactionClient, "additionalServiceCatalogItem">) {}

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
