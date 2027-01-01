import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { canAccessScopedResource, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import type { YardPriceSheetRepository } from "./yard-price-sheet.repository.js";
import type {
  CreateYardPriceSheetInput,
  CreateYardPriceSheetItemInput,
  ListYardPriceSheetInput,
  ListYardPriceSheetResult,
  OutOfYardScope,
  PricingMode,
  UpdateYardPriceSheetItemInput,
  YardPriceSheet,
  YardPriceSheetItem,
  YardScopeActor,
  YardScopedWrites,
} from "./yard-price-sheet.types.js";
import { OUT_OF_YARD_SCOPE, YardPriceSheetError } from "./yard-price-sheet.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaYardPriceSheetRepository implements YardPriceSheetRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet> {
    try {
      const created = await this.client.yardPriceSheet.create({
        data: {
          tenant_id: input.tenantId,
          yard_id: input.yardId,
          vehicle_category: input.vehicleCategory,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapSheet(created);
    } catch (error) {
      throw translateSheetError(error);
    }
  }

  async listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult> {
    const where: Prisma.YardPriceSheetWhereInput = {
      tenant_id: input.tenantId,
      ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
      ...(input.allowedYardIds !== undefined ? { AND: [{ yard_id: { in: [...input.allowedYardIds] } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.client.yardPriceSheet.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.yardPriceSheet.count({ where }),
    ]);
    return { items: items.map(mapSheet), total, limit: input.limit, offset: input.offset };
  }

  async findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined> {
    const sheet = await this.client.yardPriceSheet.findFirst({ where: { tenant_id: tenantId, id: sheetId } });
    return sheet ? mapSheet(sheet) : undefined;
  }

  async listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    const rows = await this.client.yardPriceSheetItem.findMany({
      where: { tenant_id: tenantId, yard_price_sheet_id: sheetId },
      orderBy: [{ created_at: "asc" }],
    });
    return rows.map(mapItem);
  }

  async createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem> {
    try {
      const created = await this.client.yardPriceSheetItem.create({
        data: {
          tenant_id: input.tenantId,
          yard_price_sheet_id: input.yardPriceSheetId,
          name: input.name,
          pricing_mode: input.pricingMode,
          value: input.value,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapItem(created);
    } catch (error) {
      throw translateItemError(error);
    }
  }

  async findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined> {
    const item = await this.client.yardPriceSheetItem.findFirst({ where: { tenant_id: tenantId, id: itemId } });
    return item ? mapItem(item) : undefined;
  }

  async updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined> {
    try {
      const updated = await this.client.yardPriceSheetItem.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.itemId },
        data: compact({
          name: input.name,
          pricing_mode: input.pricingMode,
          value: input.value,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapItem(updated[0]) : undefined;
    } catch (error) {
      throw translateItemError(error);
    }
  }
}

const anyUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ganchos de teste (interleaving determinístico). Ausentes no produto: nenhuma espera, nenhum desvio. */
export type YardPriceSheetScopeTestHooks = {
  /** Dentro da transação da escrita, antes de travar pátio e ator (o pré-portão do serviço já passou). */
  readonly beforeScopeLockInTx?: (actor: YardScopeActor) => Promise<void>;
  /** Depois das travas e do predicado, antes de qualquer escrita. */
  readonly afterScopeLockInTx?: (actor: YardScopeActor) => Promise<void>;
};

let scopeHooks: YardPriceSheetScopeTestHooks = {};

export function setYardPriceSheetScopeHooksForTests(hooks: YardPriceSheetScopeTestHooks = {}): void {
  scopeHooks = hooks;
}

// B-SEG-ROTAS-ESCOPO-PATIO (R-CRIT-C5 §2) — ordem única das travas, a do precedente da cobrança
// (charge.process-access.ts): pátio FOR SHARE → ator FOR SHARE → releitura canônica das concessões NESTA transação →
// predicado. A troca de concessões trava a mesma linha do ator (FOR NO KEY UPDATE) antes de apagar: ou a revogação
// confirma antes e esta leitura já a vê, ou ela espera a escrita terminar.
export async function yardPriceSheetYardInScopeInTx(
  tx: Prisma.TransactionClient,
  actor: YardScopeActor,
  yardId: string,
): Promise<boolean> {
  if (!anyUuid.test(actor.userId)) return false;
  const yards = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM yards WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${yardId}::uuid FOR SHARE /* seg-rotas-planilha yard-lock */
  `;
  if (yards.length === 0) return false;
  const users = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid FOR SHARE /* seg-rotas-planilha scope-lock */
  `;
  if (users.length === 0) return false;
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
    actor,
  );
  return canAccessScopedResource(scope, { yardId });
}

export class RlsPrismaYardPriceSheetRepository implements YardPriceSheetRepository, YardScopedWrites {
  constructor(private readonly prismaClient: PrismaClient) {}

  createSheetInYardScope(actor: YardScopeActor, input: CreateYardPriceSheetInput): Promise<YardPriceSheet | OutOfYardScope> {
    return this.inYardScope(actor, async () => input.yardId, (repository) => repository.createSheet(input));
  }

  createItemInYardScope(actor: YardScopeActor, input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem | OutOfYardScope> {
    return this.inYardScope(
      actor,
      async (tx) => (await new PrismaYardPriceSheetRepository(tx).findSheetById(input.tenantId, input.yardPriceSheetId))?.yardId,
      (repository) => repository.createItem(input),
    );
  }

  updateItemInYardScope(
    actor: YardScopeActor,
    input: UpdateYardPriceSheetItemInput,
  ): Promise<YardPriceSheetItem | undefined | OutOfYardScope> {
    return this.inYardScope(
      actor,
      async (tx) => {
        const repository = new PrismaYardPriceSheetRepository(tx);
        const item = await repository.findItemById(input.tenantId, input.itemId);
        return item ? (await repository.findSheetById(input.tenantId, item.yardPriceSheetId))?.yardId : undefined;
      },
      (repository) => repository.updateItem(input),
    );
  }

  private inYardScope<T>(
    actor: YardScopeActor,
    readYardId: (tx: Prisma.TransactionClient) => Promise<string | undefined>,
    write: (repository: PrismaYardPriceSheetRepository) => Promise<T>,
  ): Promise<T | OutOfYardScope> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      if (scopeHooks.beforeScopeLockInTx) await scopeHooks.beforeScopeLockInTx(actor);
      const yardId = await readYardId(tx);
      const inScope = yardId !== undefined && (await yardPriceSheetYardInScopeInTx(tx, actor, yardId));
      if (!inScope) return OUT_OF_YARD_SCOPE;
      if (scopeHooks.afterScopeLockInTx) await scopeHooks.afterScopeLockInTx(actor);
      return write(new PrismaYardPriceSheetRepository(tx));
    });
  }

  createSheet(input: CreateYardPriceSheetInput): Promise<YardPriceSheet> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).createSheet(input));
  }

  listSheets(input: ListYardPriceSheetInput): Promise<ListYardPriceSheetResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).listSheets(input));
  }

  findSheetById(tenantId: string, sheetId: string): Promise<YardPriceSheet | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).findSheetById(tenantId, sheetId));
  }

  listItemsBySheet(tenantId: string, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).listItemsBySheet(tenantId, sheetId));
  }

  createItem(input: CreateYardPriceSheetItemInput): Promise<YardPriceSheetItem> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).createItem(input));
  }

  findItemById(tenantId: string, itemId: string): Promise<YardPriceSheetItem | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).findItemById(tenantId, itemId));
  }

  updateItem(input: UpdateYardPriceSheetItemInput): Promise<YardPriceSheetItem | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardPriceSheetRepository(tx).updateItem(input));
  }
}

export async function createPrismaYardPriceSheetRepository(): Promise<RlsPrismaYardPriceSheetRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaYardPriceSheetRepository(prisma);
}

function mapSheet(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly vehicle_category: string;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardPriceSheet {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    yardId: record.yard_id,
    vehicleCategory: record.vehicle_category,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapItem(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_price_sheet_id: string;
  readonly name: string;
  readonly pricing_mode: string;
  readonly value: Prisma.Decimal;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): YardPriceSheetItem {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    yardPriceSheetId: record.yard_price_sheet_id,
    name: record.name,
    pricingMode: record.pricing_mode as PricingMode,
    value: Number(record.value),
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function translateSheetError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new YardPriceSheetError(409, "YARD_PRICE_SHEET_CONFLICT", "duplicate_sheet", "A price sheet already exists for this yard and vehicle category.");
  }
  if (isForeignKeyViolation(error)) {
    return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
  }
  return error;
}

function translateItemError(error: unknown): unknown {
  if (isUniqueViolation(error)) {
    return new YardPriceSheetError(409, "YARD_PRICE_SHEET_ITEM_CONFLICT", "duplicate_item", "An item with this name already exists in the sheet.");
  }
  if (isForeignKeyViolation(error)) {
    return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_sheet_reference", "The referenced sheet does not exist for this tenant.");
  }
  return error;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2003";
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}