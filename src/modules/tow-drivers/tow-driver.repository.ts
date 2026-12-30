import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { getMemorySupplierRepositoryForTests } from "../suppliers/supplier.service.js";

import type {
  TowDriver,
  CreateTowDriverInput,
  ListTowDriverInput,
  ListTowDriverResult,
  UpdateTowDriverInput,
  LinkUserToTowDriverInput,
} from "./tow-driver.types.js";
import { TowDriverError } from "./tow-driver.types.js";
import type { ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

export interface TowDriverRepository {
  create(input: CreateTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver>;
  list(input: ListTowDriverInput): Promise<ListTowDriverResult>;
  findById(tenantId: string, driverId: string): Promise<TowDriver | undefined>;
  // B-LEG-M09-03a-v: detalhe por ator, com a visibilidade do prestador pai (462 §3) e o recorte de filial
  // (B-SEG-RECORTE-PATIO F10b) já resolvido no serviço (reach/readable).
  findVisibleById(actor: ChildActor, driverId: string, reach: EffectiveUserAccessScope, readable: ReadableBranchResourceScope): Promise<TowDriver | undefined>;
  findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined>;
  // B-LEG-M10-01p: TODOS os vínculos ativos do usuário (bootstrap `access.tow` precisa da contagem
  // para decidir entre linked/ambiguous). Diferente de findByUserId, que devolve um só (uniquish).
  findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]>;
  linkUserToDriver(input: LinkUserToTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver>;
  // `check` roda com o registro atual, na mesma transação da gravação e com a linha travada (quando há banco).
  update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined>;
  reset?(): void;
}

export type TowDriverWriteCheck = (current: TowDriver, tx?: Prisma.TransactionClient) => Promise<void>;
export type TowDriverEquipmentCheck = (tx?: Prisma.TransactionClient) => Promise<void>;

// O equipamento usual é do fornecedor: mudou o fornecedor e ninguém escolheu outro equipamento, o antigo sai na mesma gravação.
export function usualVehiclePatch(current: TowDriver, input: UpdateTowDriverInput): string | null | undefined {
  if (input.usualVehicleId !== undefined) return input.usualVehicleId;
  return input.supplierId !== undefined && input.supplierId !== current.supplierId && current.usualVehicleId ? null : undefined;
}
export type ChildActor = { readonly tenantId: string; readonly userId: string };
export type SupplierParentFilterResolver = (actor: ChildActor) => Promise<(supplierId: string | undefined) => boolean>;

// Memória: o filtro do pai vem do cadastro de prestador em memória (mesmo construtor; fail-closed, R4).
const memorySupplierParentFilter: SupplierParentFilterResolver = (actor) =>
  getMemorySupplierRepositoryForTests().childParentFilter(actor);

export class InMemoryTowDriverRepository implements TowDriverRepository {
  private readonly drivers = new Map<string, TowDriver>();

  constructor(private readonly parentFilter: SupplierParentFilterResolver = memorySupplierParentFilter) {}

  async create(input: CreateTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    await check?.();
    const now = new Date();
    const { actorReach: _reach, readable: _readable, ...rest } = input;
    const driver: TowDriver = {
      ...rest,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.drivers.set(driver.id, driver);
    return driver;
  }

  async list(input: ListTowDriverInput): Promise<ListTowDriverResult> {
    const parentVisible = await this.parentFilter({ tenantId: input.tenantId, userId: input.actorUserId });
    const filtered = this.sorted()
      .filter((d) => d.tenantId === input.tenantId)
      .filter((d) => parentVisible(d.supplierId))
      .filter((d) => input.supplierId === undefined || d.supplierId === input.supplierId)
      .filter((d) => input.isActive === undefined || d.isActive === input.isActive)
      .filter((d) => matchesSearch(d, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findVisibleById(actor: ChildActor, driverId: string, _reach: EffectiveUserAccessScope, _readable: ReadableBranchResourceScope): Promise<TowDriver | undefined> {
    const row = await this.findById(actor.tenantId, driverId);
    if (!row) return undefined;
    const parentVisible = await this.parentFilter(actor);
    return parentVisible(row.supplierId) ? row : undefined;
  }

  async findById(tenantId: string, driverId: string): Promise<TowDriver | undefined> {
    const driver = this.drivers.get(driverId);
    return driver?.tenantId === tenantId ? driver : undefined;
  }

  async findByUserId(tenantId: string, userId: string): Promise<TowDriver | undefined> {
    for (const driver of this.drivers.values()) {
      if (driver.tenantId === tenantId && driver.userId === userId && driver.isActive) {
        return driver;
      }
    }
    return undefined;
  }

  async findActiveByUserId(tenantId: string, userId: string): Promise<TowDriver[]> {
    return [...this.drivers.values()].filter(
      (driver) => driver.tenantId === tenantId && driver.userId === userId && driver.isActive,
    );
  }

  async linkUserToDriver(input: LinkUserToTowDriverInput, check?: TowDriverEquipmentCheck): Promise<TowDriver> {
    await check?.();
    // Check for existing active driver with same user (unique partial)
    const existing = await this.findByUserId(input.tenantId, input.userId);
    if (existing) {
      // Idempotent: return existing if same supplier
      if (existing.supplierId === input.supplierId) {
        return existing;
      }
      throw new TowDriverError(409, "TOW_DRIVER_CONFLICT", "user_already_linked", "This user is already linked to another active tow driver.");
    }

    const now = new Date();
    const driver: TowDriver = {
      id: randomUUID(),
      tenantId: input.tenantId,
      userId: input.userId,
      supplierId: input.supplierId,
      fullName: input.fullName,
      yardId: input.yardId,
      usualVehicleId: input.usualVehicleId,
      isActive: true,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };

    this.drivers.set(driver.id, driver);
    return driver;
  }

  async update(input: UpdateTowDriverInput, check?: TowDriverWriteCheck): Promise<TowDriver | undefined> {
    const current = await this.findById(input.tenantId, input.driverId);
    if (!current) return undefined;
    await check?.(current);

    const { actorReach: _reach, readable: _readable, usualVehicleId: _usual, ...rest } = input;
    const usualVehicleId = usualVehiclePatch(current, input);
    const updated: TowDriver = {
      ...current,
      ...definedFields(rest),
      ...(usualVehicleId === undefined ? {} : { usualVehicleId: usualVehicleId ?? undefined }),
      updatedAt: new Date(),
    };
    this.drivers.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.drivers.clear();
  }

  private sorted(): TowDriver[] {
    return [...this.drivers.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(driver: TowDriver, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [driver.fullName]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
