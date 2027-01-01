import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  TowDriver,
  CreateTowDriverInput,
  ListTowDriverInput,
  ListTowDriverResult,
  UpdateTowDriverInput,
  LinkUserToTowDriverInput,
} from "./tow-driver.types.js";
import { TowDriverError } from "./tow-driver.types.js";
import { usualVehiclePatch, type ChildActor, type TowDriverEquipmentCheck, type TowDriverRepository, type TowDriverWriteCheck } from "./tow-driver.repository.js";
import { resolveSupplierActorAccessInTx } from "../suppliers/supplier-access-scope.repository.js";
import { buildSupplierChildParentWhere, type SupplierActorAccess } from "../suppliers/supplier-access-scope.js";
import { canReadBranchResource, canWriteBranchResourcesInTx, type ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// O wrapper RLS abre a transação para o cliente raiz e fornece o executor das escritas.
export class PrismaTowDriverRepository implements TowDriverRepository {
  constructor(private readonly client: Prisma.TransactionClient) {}

  async create(input: CreateTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    try {
      const actor = { tenantId: input.tenantId, userId: input.createdBy ?? "" };
      const allowed = await canWriteBranchResourcesInTx(this.client, actor, async () => {
        if (input.yardId) await this.lockActiveYards(input.tenantId, [input.yardId]);
        return {
          branchIds: [input.branchId ?? null],
          assertYardReach: (scope) => {
            if (input.yardId && !canAccessRequiredYard(scope, input.yardId)) throw yardNotFoundError();
          },
        };
      });
      if (!allowed) throw branchWriteForbidden(); // segrecorte:F10b:create predicate
      await check?.(this.client);
      const driver = await this.client.towDriver.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: input.branchId ?? null,
          supplier_id: input.supplierId ?? null,
          full_name: input.fullName ?? null,
          yard_id: input.yardId ?? null,
          user_id: input.userId ?? null,
          usual_vehicle_id: input.usualVehicleId ?? null,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapDriverRecord(driver);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }
      throw error;
    }
  }

  async list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    // B-LEG-M09-03a-v (462 §3): visibilidade do prestador pai pela relação, em adição aos filtros próprios — e o
    // recorte de filial novo (B-SEG-RECORTE-PATIO F10b) dentro da MESMA consulta, antes de busca/total/paginação. O
    // alcance e o conjunto legível chegam resolvidos do serviço (leitor de fiação); aqui só a visibilidade do prestador.
    const actor = { tenantId: input.tenantId, userId: input.actorUserId };
    const access = await resolveSupplierActorAccessInTx(this.client as Prisma.TransactionClient, actor);
    const parent = buildSupplierChildParentWhere(actor, access);
    const where: Prisma.TowDriverWhereInput = {
      AND: [
        buildWhere(input),
        ...this.yardWhere(input.actorReach),
        ...(parent ? [{ supplier: { is: parent } }] : []),
        ...this.branchReadWhere(access, input.readable),
      ],
    };
    const [items, total] = await Promise.all([
      this.client.towDriver.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.towDriver.count({ where }),
    ]);
    return { items: items.map(mapDriverRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    const driver = await this.client.towDriver.findFirst({ where: { tenant_id: tenantId, id: driverId } });
    return driver ? mapDriverRecord(driver) : undefined;
  }

  async findVisibleById(
    actor: ChildActor,
    driverId: string,
    reach: EffectiveUserAccessScope,
    readable: ReadableBranchResourceScope,
  ): Promise<TowDriver | undefined> {
    const access = await resolveSupplierActorAccessInTx(this.client as Prisma.TransactionClient, actor);
    const parent = buildSupplierChildParentWhere(actor, access);
    const driver = await this.client.towDriver.findFirst({
      where: { AND: [{ tenant_id: actor.tenantId, id: driverId }, ...this.yardWhere(reach), ...(parent ? [{ supplier: { is: parent } }] : [])] },
    });
    if (!driver) return undefined;
    // Recorte de filial no detalhe: fora da filial alcançada = o mesmo "não encontrado". Motorista vinculado segue só o prestador.
    if (!access.isLinkedDriver && !canReadBranchResource(readable, driver.branch_id ?? null)) return undefined; // segrecorte:F10b:get predicate
    return mapDriverRecord(driver);
  }

  // Leitura por pátio de lotação: quem vê a empresa inteira vê todos; quem não vê, só os dos pátios do alcance
  // efetivo. Guincheiro sem pátio não pertence a pátio nenhum e fica fora: sem pátio no alcance, filtro impossível
  // (nunca `{ OR: [] }`, que dentro de AND pode casar tudo no Prisma 7.8).
  private yardWhere(reach: EffectiveUserAccessScope): Prisma.TowDriverWhereInput[] {
    if (reach.organizationWide) return [];
    if (reach.yardIds.size === 0) return [{ yard_id: { in: [] } }]; // segrecorte:F10b:empty predicate
    return [{ yard_id: { in: [...reach.yardIds] } }];
  }

  private branchReadWhere(access: SupplierActorAccess, readable: ReadableBranchResourceScope): Prisma.TowDriverWhereInput[] {
    if (access.isLinkedDriver) return [];
    return [readableBranchWhere(readable)]; // segrecorte:F10b:list predicate
  }

  // O vínculo já existente só volta a quem alcança o pátio dele.
  private async assertReusable(existing: TowDriver, reach: EffectiveUserAccessScope): Promise<void> {
    if (!canAccessRequiredYard(reach, existing.yardId)) {
      throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
    }
  }

  async findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    const driver = await this.client.towDriver.findFirst({
      where: { tenant_id: tenantId, user_id: userId, is_active: true },
    });
    return driver ? mapDriverRecord(driver) : undefined;
  }

  async findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]> {
    const drivers = await this.client.towDriver.findMany({
      where: { tenant_id: tenantId, user_id: userId, is_active: true },
    });
    return drivers.map(mapDriverRecord);
  }

  async linkUserToDriver(input: LinkUserToTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    try {
      const actor = { tenantId: input.tenantId, userId: input.createdBy };
      const allowed = await canWriteBranchResourcesInTx(this.client, actor, async () => {
        await this.lockActiveYards(input.tenantId, [input.yardId]);
        // from-user nasce sem filial, com escrita reservada à organização inteira.
        return { branchIds: [null] };
      });
      if (!allowed) throw branchWriteForbidden(); // segrecorte:F10b:from-user predicate
      await check?.(this.client);
      // Check for existing active driver with same user (unique partial)
      const existing = await this.findByUserId(input.tenantId, input.userId);
      if (existing) {
        if (existing.supplierId === input.supplierId) {
          await this.assertReusable(existing, input.actorReach);
          return existing;
        }
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }

      const driver = await this.client.towDriver.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          supplier_id: input.supplierId,
          full_name: input.fullName,
          yard_id: input.yardId,
          usual_vehicle_id: input.usualVehicleId ?? null,
          is_active: true,
          created_by: input.createdBy,
          updated_by: input.createdBy,
        },
      });
      return mapDriverRecord(driver);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.findByUserId(input.tenantId, input.userId);
        if (existing) {
          if (existing.supplierId === input.supplierId) {
            await this.assertReusable(existing, input.actorReach);
            return existing;
          }
          throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
        }
      }
      throw error;
    }
  }

  private async lockActiveYards(tenantId: string, yardIds: readonly string[]): Promise<void> {
    const ids = [...new Set(yardIds)];
    if (ids.length === 0) return;
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yards
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${ids}::uuid[]) AND active
      ORDER BY id FOR SHARE`;
    if (rows.length !== ids.length) {
      throw yardNotFoundError();
    }
  }

  async update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined> {
    // A leitura inicial só identifica o pátio a travar antes do registro.
    const initial = await this.findById(input.tenantId, input.driverId);
    if (!initial) return undefined;
    let current: TowDriver | undefined = initial;
    const actor = { tenantId: input.tenantId, userId: input.updatedBy ?? "" };
    const allowed = await canWriteBranchResourcesInTx(this.client, actor, async () => {
      const yardIds = [initial.yardId, input.yardId].filter((id): id is string => id !== undefined);
      await this.lockActiveYards(input.tenantId, yardIds);
      const locked = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM tow_drivers
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.driverId}::uuid
          AND yard_id IS NOT DISTINCT FROM ${initial.yardId ?? null}::uuid
        FOR UPDATE`;
      current = locked.length ? await this.findById(input.tenantId, input.driverId) : undefined;
      if (!current) return { branchIds: [] };
      return {
        branchIds: [current.branchId ?? null, input.branchId ?? current.branchId ?? null],
        assertYardReach: (scope) => {
          if (yardIds.some((yardId) => !canAccessRequiredYard(scope, yardId))) throw yardNotFoundError();
        },
      };
    });
    if (!allowed) throw branchWriteForbidden(); // segrecorte:F10b:update predicate
    if (!current) return undefined;
    await check?.(current, this.client);

    try {
      const updated = await this.client.towDriver.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.driverId },
        data: compactRecord({
          full_name: input.fullName ?? undefined,
          supplier_id: nullable(input.supplierId),
          branch_id: nullable(input.branchId),
          usual_vehicle_id: usualVehiclePatch(current, input),
          yard_id: nullable(input.yardId),
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapDriverRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
      }
      throw error;
    }
  }
}

export class RlsPrismaTowDriverRepository implements TowDriverRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).create(input, check));
  }

  list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).list(input));
  }

  findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findById(tenantId, driverId));
  }

  findVisibleById(actor: ChildActor, driverId: string, reach: EffectiveUserAccessScope, readable: ReadableBranchResourceScope): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => new PrismaTowDriverRepository(tx).findVisibleById(actor, driverId, reach, readable));
  }

  findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findByUserId(tenantId, userId));
  }

  findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaTowDriverRepository(tx).findActiveByUserId(tenantId, userId));
  }

  linkUserToDriver(input: LinkUserToTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).linkUserToDriver(input, check));
  }

  update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaTowDriverRepository(tx).update(input, check));
  }
}

export async function createPrismaTowDriverRepository(): Promise<RlsPrismaTowDriverRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaTowDriverRepository(prisma);
}

function buildWhere(input: ListTowDriverInput): Prisma.TowDriverWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? {
          OR: [
            { full_name: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

// Recorte de filial (B-SEG-RECORTE-PATIO F10b) — o alcance entra em `AND` porque a busca textual já ocupa o OR do
// mesmo objeto. Sem alcance nenhum, o filtro é impossível: `{ OR: [] }` dentro de `AND` pode casar todas as linhas no Prisma.
function readableBranchWhere(readable: ReadableBranchResourceScope): Prisma.TowDriverWhereInput {
  if (readable.organizationWide) return {};
  const reachable: Prisma.TowDriverWhereInput[] = [];
  if (readable.branchIds.size > 0) reachable.push({ branch_id: { in: [...readable.branchIds] } });
  if (readable.includesGlobal) reachable.push({ branch_id: null });
  if (reachable.length === 0) return { id: { in: [] } };
  return { OR: reachable };
}

function mapDriverRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string | null;
  readonly supplier_id: string | null;
  readonly full_name: string | null;
  readonly user_id: string | null;
  readonly usual_vehicle_id: string | null;
  readonly yard_id: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): TowDriver {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    branchId: record.branch_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    fullName: record.full_name ?? undefined,
    userId: record.user_id ?? undefined,
    usualVehicleId: record.usual_vehicle_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function yardNotFoundError(): TowDriverError {
  return new TowDriverError(404, "TOW_DRIVER_YARD_NOT_FOUND", "yard_not_found", "Yard was not found or is outside the actor's reach.");
}

function branchWriteForbidden(): TowDriverError {
  return new TowDriverError(403, "FORBIDDEN", "branch_scope_forbidden", "O ator não pode gravar guincheiros desta filial.");
}