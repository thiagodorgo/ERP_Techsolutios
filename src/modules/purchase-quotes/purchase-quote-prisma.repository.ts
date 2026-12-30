import { Prisma, type PrismaClient } from "@prisma/client";

import { setPurchaseQuoteShareHash, setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { CutoverInProgress } from "../legacy-import/cutover-work.js";
import { observeCutover } from "../legacy-import/cutover-write-gate.js";
import { PrismaApprovalRepository } from "../work-orders/approval-prisma.repository.js";
import type { ApprovalStatus, OperationalApproval, RequestOperationalApprovalInput } from "../work-orders/approval.types.js";
import { makeShareSnapshot, type SharedPurchaseQuote, type PurchaseQuoteRepository, type PurchaseQuoteShareMarkers, type PurchaseQuoteStore, type PurchaseQuoteTransition } from "./purchase-quote.repository.js";
import type {
  CreatePurchaseQuoteInput,
  ListPurchaseQuotesInput,
  ListPurchaseQuotesResult,
  PurchaseQuote,
  PurchaseQuoteItemInput,
  PurchaseQuoteStatus,
  UpdatePurchaseQuoteDraftInput,
} from "./purchase-quote.types.js";
import { computeQuoteTotal } from "./purchase-quote.validators.js";

// B-FROTA-COMPRAS fatia (b) — cotação no Postgres (ENABLE + FORCE ROW LEVEL SECURITY por organização), no idioma do
// repositório de aprovações: `PrismaPurchaseQuoteStore(tx)` recebe a TRANSAÇÃO; `RlsPrismaPurchaseQuoteRepository` abre
// `withTenantRls` (contexto da organização como 1ª instrução) e entrega o store. A pendência de aprovação nasce pelo
// repositório durável de aprovações na MESMA transação (envio atômico).

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

const QUOTE_INCLUDE = { items: { orderBy: { position: "asc" } } } as const satisfies Prisma.PurchaseQuoteInclude;

const QUOTE_DETAIL_OMIT = {
  share_token_hash: true,
  share_token_expires_at: true,
  share_token_used_at: true,
  share_revoked_at: true,
  share_snapshot: true,
} as const satisfies Prisma.PurchaseQuoteOmit;

type QuoteRow = Prisma.PurchaseQuoteGetPayload<{ include: typeof QUOTE_INCLUDE; omit: typeof QUOTE_DETAIL_OMIT }>;

export class PrismaPurchaseQuoteStore implements PurchaseQuoteStore {
  constructor(private readonly client: PrismaExecutor) {}

  async findById(tenantId: string, id: string): Promise<PurchaseQuote | undefined> {
    const row = await this.client.purchaseQuote.findFirst({
      where: { tenant_id: tenantId, id },
      include: QUOTE_INCLUDE,
      omit: QUOTE_DETAIL_OMIT,
    });
    return row ? toPurchaseQuote(row) : undefined;
  }

  async readShareMarkers(tenantId: string, id: string, yardId: string | null): Promise<PurchaseQuoteShareMarkers | undefined> {
    const row = await this.client.purchaseQuote.findFirst({
      where: { tenant_id: tenantId, id, yard_id: yardId },
      select: { share_token_expires_at: true, share_token_used_at: true, share_revoked_at: true, status: true },
    });
    if (!row?.share_token_expires_at) return undefined;
    return {
      expiresAt: row.share_token_expires_at,
      usedAt: row.share_token_used_at,
      revokedAt: row.share_revoked_at,
      quoteStatus: row.status,
    };
  }

  async createShare(tenantId: string, id: string, yardId: string | null, hash: string, expiresAt: Date): Promise<boolean> {
    // A trava precede a leitura dos itens: edições de rascunho também travam o cabeçalho primeiro.
    const locked = await this.client.$queryRaw<{ id: string }[]>`SELECT id FROM purchase_quotes WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    if (!locked.length) return false;
    const quote = await this.findById(tenantId, id);
    if (!quote || quote.yard_id !== yardId || quote.status === "void") return false;
    await this.client.purchaseQuote.updateMany({
      where: { tenant_id: tenantId, id },
      data: { share_token_hash: hash, share_token_expires_at: expiresAt, share_token_used_at: null, share_revoked_at: null, share_snapshot: makeShareSnapshot(quote) as unknown as Prisma.InputJsonValue },
    });
    return true;
  }

  async revokeShare(tenantId: string, id: string, yardId: string | null, at: Date): Promise<boolean> {
    const locked = await this.client.$queryRaw<{ id: string; share_token_hash: string | null; yard_id: string | null }[]>`SELECT id, share_token_hash, yard_id FROM purchase_quotes WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    if (!locked.length || locked[0]!.yard_id !== yardId) return false;
    if (locked[0]!.share_token_hash) {
      await this.client.purchaseQuote.updateMany({ where: { tenant_id: tenantId, id }, data: { share_revoked_at: at } });
      await this.client.purchaseQuoteShareAccess.create({ data: { tenant_id: tenantId, purchase_quote_id: id, opened_at: at, consumed: false } });
    }
    return true;
  }

  async list(input: ListPurchaseQuotesInput): Promise<ListPurchaseQuotesResult> {
    const where: Prisma.PurchaseQuoteWhereInput = {
      tenant_id: input.tenantId,
      ...(input.yardIds ? { yard_id: { in: [...input.yardIds] } } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.supplierId ? { supplier_id: input.supplierId } : {}),
      ...(input.vehicleId ? { vehicle_id: input.vehicleId } : {}),
      ...(input.partNumber ? { items: { some: { part_number: { equals: input.partNumber, mode: "insensitive" } } } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.client.purchaseQuote.findMany({
        where,
        include: QUOTE_INCLUDE,
        orderBy: [{ created_at: "desc" }, { id: "asc" }],
        skip: input.offset,
        take: input.limit,
      }),
      this.client.purchaseQuote.count({ where }),
    ]);
    return { items: rows.map(toPurchaseQuote), total, limit: input.limit, offset: input.offset };
  }

  async create(input: CreatePurchaseQuoteInput): Promise<PurchaseQuote> {
    const quote = await this.client.purchaseQuote.create({
      data: {
        tenant_id: input.tenantId,
        supplier_id: input.supplierId,
        supplier_name: input.supplierName,
        vehicle_id: input.vehicleId,
        yard_id: input.yardId,
        title: input.title,
        notes: input.notes,
        status: "draft",
        requested_by: input.requestedBy,
      },
    });
    await this.writeItems(input.tenantId, quote.id, input.items);
    return this.mustFind(input.tenantId, quote.id);
  }

  async updateDraft(input: UpdatePurchaseQuoteDraftInput, at: Date): Promise<PurchaseQuote | undefined> {
    const updated = await this.client.purchaseQuote.updateMany({
      where: { tenant_id: input.tenantId, id: input.id, status: "draft" },
      data: {
        ...(input.supplierId !== undefined ? { supplier_id: input.supplierId, supplier_name: input.supplierName ?? null } : {}),
        ...(input.vehicleId !== undefined ? { vehicle_id: input.vehicleId } : {}),
        ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        updated_at: at,
      },
    });
    if (updated.count === 0) return undefined;
    if (input.items !== undefined) {
      // A gravação acima já trava o rascunho: os itens lidos aqui são os que valem até o fim da transação.
      const items = typeof input.items === "function" ? input.items((await this.mustFind(input.tenantId, input.id)).items) : input.items;
      await this.client.purchaseQuoteItem.deleteMany({ where: { tenant_id: input.tenantId, purchase_quote_id: input.id } });
      await this.writeItems(input.tenantId, input.id, items);
    }
    return this.mustFind(input.tenantId, input.id);
  }

  async transition(input: PurchaseQuoteTransition): Promise<PurchaseQuote | undefined> {
    const current = await this.findById(input.tenantId, input.id);
    if (!current) return undefined;
    const updated = await this.client.purchaseQuote.updateMany({
      where: { tenant_id: input.tenantId, id: input.id, status: { in: [...input.from] } },
      data: {
        status: input.to,
        ...(input.approvalId !== undefined ? { approval_id: input.approvalId } : {}),
        ...(input.to === "submitted" ? { submitted_at: input.at } : {}),
        ...(input.to === "approved" || input.to === "rejected" ? { decided_at: input.at } : {}),
        ...(input.freeze ? { frozen_total: new Prisma.Decimal(computeQuoteTotal(current.items)), frozen_at: input.at } : {}),
        updated_at: input.at,
      },
    });
    if (updated.count === 0) return undefined;
    if (input.freeze) {
      for (const item of current.items) {
        await this.client.purchaseQuoteItem.updateMany({
          where: { tenant_id: input.tenantId, id: item.id },
          data: { frozen_unit_price: new Prisma.Decimal(item.unit_value) },
        });
      }
    }
    return this.mustFind(input.tenantId, input.id);
  }

  requestApproval(input: RequestOperationalApprovalInput): Promise<OperationalApproval> {
    return new PrismaApprovalRepository(this.client).request(input);
  }

  async readApprovalStatus(tenantId: string, approvalId: string): Promise<ApprovalStatus | undefined> {
    const row = await this.client.operationalApproval.findFirst({ where: { tenant_id: tenantId, id: approvalId }, select: { status: true } });
    return row ? (row.status as ApprovalStatus) : undefined;
  }

  private async writeItems(tenantId: string, quoteId: string, items: readonly PurchaseQuoteItemInput[]): Promise<void> {
    await this.client.purchaseQuoteItem.createMany({
      data: items.map((item, index) => ({
        tenant_id: tenantId,
        purchase_quote_id: quoteId,
        position: index + 1,
        inventory_item_id: item.inventoryItemId,
        description: item.description,
        part_number: item.partNumber,
        quantity: new Prisma.Decimal(item.quantity),
        unit_value: new Prisma.Decimal(item.unitValue),
      })),
    });
  }

  private async mustFind(tenantId: string, id: string): Promise<PurchaseQuote> {
    const quote = await this.findById(tenantId, id);
    if (!quote) throw new Error("purchase_quote_missing_after_write");
    return quote;
  }
}

export class RlsPrismaPurchaseQuoteRepository implements PurchaseQuoteRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async consumeShare(hash: string, at: Date, remoteHash: string | null): Promise<SharedPurchaseQuote | undefined> {
    return this.prismaClient.$transaction(async (tx) => {
      await setPurchaseQuoteShareHash(tx, hash);
      const available = Prisma.sql`share_token_used_at IS NULL AND share_revoked_at IS NULL
        AND status <> 'void' AND share_token_expires_at > clock_timestamp() AND share_snapshot IS NOT NULL`;
      const [target] = await tx.$queryRaw<{ tenant_id: string; available: boolean }[]>`
        SELECT tenant_id::text, (${available}) AS available
        FROM purchase_quotes WHERE share_token_hash = ${hash}`;
      if (!target) return undefined;
      await setTenantRlsContext(tx, target.tenant_id);
      if (await observeCutover(tx, target.tenant_id)) {
        if (target.available) throw new CutoverInProgress();
        return undefined;
      }

      // O UPDATE é o árbitro da corrida; o predicado é reavaliado após aguardar a trava da linha.
      const consumed = await tx.$queryRaw<{ tenant_id: string; id: string; share_snapshot: SharedPurchaseQuote }[]>`
        UPDATE purchase_quotes SET share_token_used_at = clock_timestamp()
        WHERE tenant_id = ${target.tenant_id}::uuid AND share_token_hash = ${hash}
          AND ${available}
        RETURNING tenant_id::text, id::text, share_snapshot`;
      const row = consumed[0] ?? (await tx.$queryRaw<{ tenant_id: string; id: string }[]>`
        SELECT tenant_id::text, id::text FROM purchase_quotes
        WHERE tenant_id = ${target.tenant_id}::uuid AND share_token_hash = ${hash} FOR KEY SHARE`)[0];
      if (!row) return undefined;
      await tx.purchaseQuoteShareAccess.create({ data: { tenant_id: row.tenant_id, purchase_quote_id: row.id, opened_at: at, consumed: consumed.length === 1, remote_hash: remoteHash } });
      return consumed[0]?.share_snapshot;
    }, { isolationLevel: "ReadCommitted" });
  }

  withTenant<T>(tenantId: string, work: (store: PurchaseQuoteStore) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => work(new PrismaPurchaseQuoteStore(tx)));
  }
}

function toPurchaseQuote(row: QuoteRow): PurchaseQuote {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    vehicle_id: row.vehicle_id,
    yard_id: row.yard_id,
    title: row.title,
    notes: row.notes,
    status: row.status as PurchaseQuoteStatus,
    approval_id: row.approval_id,
    frozen_total: row.frozen_total ? row.frozen_total.toFixed(2) : null,
    frozen_at: row.frozen_at,
    requested_by: row.requested_by,
    submitted_at: row.submitted_at,
    decided_at: row.decided_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    items: row.items.map((item) => ({
      id: item.id,
      position: item.position,
      inventory_item_id: item.inventory_item_id,
      description: item.description,
      part_number: item.part_number,
      quantity: item.quantity.toFixed(3),
      unit_value: item.unit_value.toFixed(2),
      frozen_unit_price: item.frozen_unit_price ? item.frozen_unit_price.toFixed(2) : null,
    })),
  };
}
