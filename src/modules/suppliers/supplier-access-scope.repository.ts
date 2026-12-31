import type { Prisma, PrismaClient } from "@prisma/client";

import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  UserAccessScopeRepository,
  resolveCanonicalUserAccessScopes,
} from "../core-saas/repositories/user-access-scope.repository.js";
import {
  buildSupplierChildParentWhere,
  isManageableSupplierScope,
  scopeKey,
  type SupplierAccessScopeItem,
  type SupplierAccessScopeRecord,
  type SupplierAccessScopeType,
  type SupplierActorAccess,
} from "./supplier-access-scope.js";
import type { Supplier, CreateSupplierInput } from "./supplier.types.js";
import { SupplierError } from "./supplier.types.js";

// B-LEG-M09-03a-v — porta de UMA transação do cadastro de prestador. Tudo o que decide visibilidade,
// alçada e reconciliação roda dentro dela (Prisma: um withTenantRls; memória: unidade com rollback).
export type SupplierUnitActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export type SupplierCommonUpdate = Partial<
  Pick<
    Supplier,
    "name" | "document" | "email" | "phone" | "address" | "category" | "isWorkshop" | "workshopSpecialties" | "notes" | "status" | "isActive"
  >
>;

export interface SupplierAccessUnit {
  resolveAccess(): Promise<SupplierActorAccess>;
  resolveWriteScope(): Promise<EffectiveUserAccessScope>;
  lockSupplier(supplierId: string): Promise<boolean>;
  findFirst(where: Prisma.SupplierWhereInput): Promise<Supplier | undefined>;
  findMany(where: Prisma.SupplierWhereInput, page?: { readonly take: number; readonly skip: number }): Promise<Supplier[]>;
  count(where: Prisma.SupplierWhereInput): Promise<number>;
  listLinks(supplierId: string): Promise<SupplierAccessScopeRecord[]>;
  targetsExist(items: readonly SupplierAccessScopeItem[]): Promise<boolean>;
  createSupplier(input: CreateSupplierInput): Promise<Supplier>;
  updateSupplier(supplierId: string, data: SupplierCommonUpdate, updatedBy: string): Promise<Supplier>;
  insertLink(supplierId: string, item: SupplierAccessScopeItem, actorId: string): Promise<void>;
  setLinkActive(linkId: string, isActive: boolean, actorId: string): Promise<void>;
  recordScopeAudit(supplierId: string, actorId: string, metadata: Record<string, unknown>): Promise<void>;
}

// Instrumentação de TESTE (injetada só pela composição de teste; produção não passa nada).
export type SupplierWriteProbes = {
  readonly beforeLock?: (supplierId: string) => Promise<void>;
  readonly afterSupplierWrite?: () => Promise<void>;
  readonly afterFirstScopeWrite?: () => Promise<void>;
};

// Acesso de LEITURA do ator dentro da tx corrente (motorista ativo + leitor CANÔNICO, Q-VOLTA-01 = A).
// Usado pela unidade do Supplier e pelos filhos ProviderVehicle/TowDriver (462 §3).
export async function resolveSupplierActorAccessInTx(
  tx: Prisma.TransactionClient,
  actor: SupplierUnitActor,
): Promise<SupplierActorAccess> {
  const driver = await tx.towDriver.findFirst({
    where: { tenant_id: actor.tenantId, user_id: actor.userId, is_active: true },
    select: { supplier_id: true },
    orderBy: [{ created_at: "asc" }],
  });
  const visibilityScope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
    actor,
  );
  return { isLinkedDriver: driver !== null, ownSupplierId: driver?.supplier_id ?? null, visibilityScope };
}

// Conjunção de visibilidade do PAI para os filhos (null = ORGANIZATION de não motorista, sem conjunção).
export async function resolveSupplierChildParentWhereInTx(
  tx: Prisma.TransactionClient,
  actor: SupplierUnitActor,
): Promise<Prisma.SupplierWhereInput | null> {
  return buildSupplierChildParentWhere(actor, await resolveSupplierActorAccessInTx(tx, actor));
}

export async function lockSupplierForAccessScopeWrite(
  tx: Prisma.TransactionClient,
  tenantId: string,
  supplierId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM suppliers
    WHERE tenant_id = ${tenantId}::uuid AND id = ${supplierId}::uuid
    FOR UPDATE`;
  return rows.length === 1;
}

// C_depois = (C_antes menos M) união P, para P ⊆ M (validado antes). Nunca escreve fora de M.
export async function reconcileSupplierAccessScopes(
  unit: SupplierAccessUnit,
  actor: SupplierUnitActor,
  supplierId: string,
  scope: EffectiveUserAccessScope,
  desired: readonly SupplierAccessScopeItem[],
  existing: readonly SupplierAccessScopeRecord[],
  probes: SupplierWriteProbes = {},
): Promise<{ activated: number; deactivated: number }> {
  const desiredKeys = new Set(desired.map((item) => scopeKey(item)));
  const manageableExisting = existing.filter(item => isManageableSupplierScope(scope, item));
  const toDeactivate = manageableExisting.filter(item => item.isActive && !desiredKeys.has(scopeKey(item)));
  let writes = 0;
  const afterWrite = async () => {
    writes += 1;
    if (writes === 1 && probes.afterFirstScopeWrite) await probes.afterFirstScopeWrite();
  };
  let activated = 0;
  for (const item of desired) {
    const key = scopeKey(item);
    const historic = existing.find((link) => scopeKey(link) === key);
    if (historic?.isActive) continue;
    if (historic) {
      await unit.setLinkActive(historic.id, true, actor.userId);
    } else {
      await unit.insertLink(supplierId, item, actor.userId);
    }
    activated += 1;
    await afterWrite();
  }
  for (const item of toDeactivate) {
    await unit.setLinkActive(item.id, false, actor.userId);
    await afterWrite();
  }
  return { activated, deactivated: toDeactivate.length };
}

export class PrismaSupplierAccessUnit implements SupplierAccessUnit {
  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly prismaClient: PrismaClient,
    private readonly actor: SupplierUnitActor,
  ) {}

  async resolveAccess(): Promise<SupplierActorAccess> {
    return resolveSupplierActorAccessInTx(this.tx, this.actor);
  }

  async resolveWriteScope(): Promise<EffectiveUserAccessScope> {
    const tx = this.tx;
    const writeScopeReader = new UserAccessScopeRepository(tx);
    return resolveActorAccessScope(writeScopeReader, this.actor);
  }

  lockSupplier(supplierId: string): Promise<boolean> {
    return lockSupplierForAccessScopeWrite(this.tx, this.actor.tenantId, supplierId);
  }

  async findFirst(where: Prisma.SupplierWhereInput): Promise<Supplier | undefined> {
    const record = await this.tx.supplier.findFirst({ where });
    return record ? mapSupplierRecord(record) : undefined;
  }

  async findMany(where: Prisma.SupplierWhereInput, page?: { readonly take: number; readonly skip: number }): Promise<Supplier[]> {
    const records = await this.tx.supplier.findMany({
      where,
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      ...(page ? { take: page.take, skip: page.skip } : {}),
    });
    return records.map(mapSupplierRecord);
  }

  count(where: Prisma.SupplierWhereInput): Promise<number> {
    return this.tx.supplier.count({ where });
  }

  async listLinks(supplierId: string): Promise<SupplierAccessScopeRecord[]> {
    const rows = await this.tx.supplierAccessScope.findMany({
      where: { tenant_id: this.actor.tenantId, supplier_id: supplierId },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      type: row.scope_type as SupplierAccessScopeType,
      resourceId: (row.branch_id ?? row.yard_id ?? row.jurisdiction_profile_id)!,
      isActive: row.is_active,
    }));
  }

  async targetsExist(items: readonly SupplierAccessScopeItem[]): Promise<boolean> {
    const tenantId = this.actor.tenantId;
    const ids = (type: SupplierAccessScopeType) => [...new Set(items.filter((item) => item.type === type).map((item) => item.resourceId))];
    const [branches, yards, profiles] = [ids("BRANCH"), ids("YARD"), ids("AUTHORITY")];
    const [b, y, p] = await Promise.all([
      branches.length ? this.tx.branch.count({ where: { tenant_id: tenantId, id: { in: branches } } }) : 0,
      yards.length ? this.tx.yard.count({ where: { tenant_id: tenantId, id: { in: yards } } }) : 0,
      profiles.length ? this.tx.jurisdictionProfile.count({ where: { tenant_id: tenantId, id: { in: profiles } } }) : 0,
    ]);
    return b === branches.length && y === yards.length && p === profiles.length;
  }

  async createSupplier(input: CreateSupplierInput): Promise<Supplier> {
    try {
      const record = await this.tx.supplier.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          document: input.document ?? null,
          email: input.email ?? null,
          phone: input.phone ?? null,
          address: input.address ?? null,
          category: input.category ?? null,
          is_workshop: input.isWorkshop ?? false,
          workshop_specialties: [...(input.workshopSpecialties ?? [])],
          notes: input.notes ?? null,
          status: input.status,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapSupplierRecord(record);
    } catch (error) {
      throw mapConflict(error);
    }
  }

  async updateSupplier(supplierId: string, data: SupplierCommonUpdate, updatedBy: string): Promise<Supplier> {
    try {
      const record = await this.tx.supplier.update({
        where: { tenant_id_id: { tenant_id: this.actor.tenantId, id: supplierId } },
        data: {
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.document !== undefined ? { document: data.document } : {}),
          ...(data.email !== undefined ? { email: data.email } : {}),
          ...(data.phone !== undefined ? { phone: data.phone } : {}),
          ...(data.address !== undefined ? { address: data.address } : {}),
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.isWorkshop !== undefined ? { is_workshop: data.isWorkshop } : {}),
          ...(data.workshopSpecialties !== undefined ? { workshop_specialties: [...data.workshopSpecialties] } : {}),
          ...(data.notes !== undefined ? { notes: data.notes } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.isActive !== undefined ? { is_active: data.isActive } : {}),
          updated_by: updatedBy,
        },
      });
      return mapSupplierRecord(record);
    } catch (error) {
      throw mapConflict(error);
    }
  }

  async insertLink(supplierId: string, item: SupplierAccessScopeItem, actorId: string): Promise<void> {
    await this.tx.supplierAccessScope.create({
      data: {
        tenant_id: this.actor.tenantId,
        supplier_id: supplierId,
        scope_type: item.type,
        branch_id: item.type === "BRANCH" ? item.resourceId : null,
        yard_id: item.type === "YARD" ? item.resourceId : null,
        jurisdiction_profile_id: item.type === "AUTHORITY" ? item.resourceId : null,
        is_active: true,
        created_by: actorId,
        updated_by: actorId,
      },
    });
  }

  async setLinkActive(linkId: string, isActive: boolean, actorId: string): Promise<void> {
    await this.tx.supplierAccessScope.update({
      where: { tenant_id_id: { tenant_id: this.actor.tenantId, id: linkId } },
      data: { is_active: isActive, updated_by: actorId },
    });
  }

  async recordScopeAudit(supplierId: string, actorId: string, metadata: Record<string, unknown>): Promise<void> {
    await this.tx.auditLog.create({
      data: {
        tenant_id: this.actor.tenantId,
        actor_user_id: actorId,
        action: "supplier.access_scopes_reconciled",
        entity: "supplier",
        entity_id: supplierId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }
}

/** Vínculos do fornecedor recém-criado por carga: a mesma escrita e a mesma auditoria do cadastro. O chamador já provou os pátios. */
export async function linkNewSupplierYards(
  tx: Prisma.TransactionClient, actor: SupplierUnitActor, supplierId: string, yardIds: readonly string[],
): Promise<void> {
  const unit = new PrismaSupplierAccessUnit(tx, tx as PrismaClient, actor);
  for (const resourceId of yardIds) await unit.insertLink(supplierId, { type: "YARD", resourceId }, actor.userId);
  await unit.recordScopeAudit(supplierId, actor.userId, { activated: yardIds.length, deactivated: 0 });
}

export function mapSupplierRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly document: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: string | null;
  readonly category: string | null;
  readonly is_workshop?: boolean | null;
  readonly workshop_specialties?: readonly string[] | null;
  readonly notes: string | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Supplier {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    document: record.document ?? undefined,
    email: record.email ?? undefined,
    phone: record.phone ?? undefined,
    address: record.address ?? undefined,
    category: record.category ?? undefined,
    isWorkshop: record.is_workshop ?? false,
    workshopSpecialties: [...(record.workshop_specialties ?? [])],
    notes: record.notes ?? undefined,
    status: record.status,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapConflict(error: unknown): unknown {
  if (typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002") {
    return new SupplierError(409, "SUPPLIER_CONFLICT", "duplicate_name", "A supplier with this name already exists.");
  }
  return error;
}
