import { Prisma, type PrismaClient, type AdditionalServiceCatalogItem as PrismaItem, type AdditionalServiceRequest as PrismaRequest } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type { AdditionalServiceRepository } from "./additional-service.repository.js";
import type {
  AdditionalServiceCatalogItem, AdditionalServicePatch, AdditionalServiceRequestInput,
  AdditionalServiceRequestResult,
} from "./additional-service.types.js";

type RequestSnapshotRow = Pick<PrismaRequest, "id" | "code" | "label" | "unit_price" | "created_at">;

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

      // A atualização da oferta espera este retrato até o fim da transação.
      const [item] = await tx.$queryRaw<Pick<PrismaItem, "code" | "label" | "unit_price">[]>`
        SELECT code, label, unit_price
        FROM additional_service_catalog_items
        WHERE code = ${input.code} AND active = TRUE
        FOR SHARE
      `;
      if (!item) {
        // A oferta pode ter sido desativada depois de outro pedido confirmar a mesma chave.
        const winner = await tx.additionalServiceRequest.findUnique({ where });
        return winner ? requestResult(winner, input.code, "replayed") : { kind: "unavailable" };
      }

      const [created] = await tx.$queryRaw<RequestSnapshotRow[]>`
        INSERT INTO additional_service_requests (tenant_id, requested_by, client_action_id, code, label, unit_price)
        VALUES (${key.tenant_id}::uuid, ${key.requested_by}::uuid, ${key.client_action_id},
                ${item.code}, ${item.label}, ${item.unit_price.toFixed(2)}::numeric)
        ON CONFLICT ON CONSTRAINT additional_service_request_action_key DO NOTHING
        RETURNING id, code, label, unit_price, created_at
      `;
      if (created) return requestResult(created, input.code, "created");

      // Em Read Committed, esta instrução enxerga o pedido concorrente que venceu a chave.
      const winner = await tx.additionalServiceRequest.findUniqueOrThrow({ where });
      return requestResult(winner, input.code, "replayed");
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
  row: RequestSnapshotRow,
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
