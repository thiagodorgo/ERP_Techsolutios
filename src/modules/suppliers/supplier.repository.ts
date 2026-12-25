import { randomUUID } from "node:crypto";

import type {
  Supplier,
  CreateSupplierInput,
  ListSupplierInput,
  ListSupplierResult,
  UpdateSupplierInput,
} from "./supplier.types.js";
import { SupplierError } from "./supplier.types.js";
import type { Prisma } from "@prisma/client";
import {
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  buildSupplierChildParentWhere,
  EMPTY_EFFECTIVE_SCOPE,
  matchesSupplierWhere,
  scopeKey,
  type SupplierAccessScopeItem,
  type SupplierAccessScopeRecord,
  type SupplierAccessScopeType,
  type SupplierActorAccess,
} from "./supplier-access-scope.js";
import type {
  SupplierAccessUnit,
  SupplierCommonUpdate,
  SupplierUnitActor,
} from "./supplier-access-scope.repository.js";

export interface SupplierRepository {
  create(input: CreateSupplierInput): Promise<Supplier>;
  list(input: ListSupplierInput): Promise<ListSupplierResult>;
  findById(tenantId: string, supplierId: string): Promise<Supplier | undefined>;
  // B-LEG-M04-01 — lookup DETERMINÍSTICO por documento EXATO no tenant (ponte do cadastro rápido).
  // Fornecedor NÃO tem unicidade de documento: pode devolver >1 → a ponte recusa fundir (espera M08).
  findByDocument(tenantId: string, document: string): Promise<Supplier[]>;
  update(input: UpdateSupplierInput): Promise<Supplier | undefined>;
  // B-LEG-M09-03a-v — UMA transação por operação do ator: visibilidade, alçada, trava e reconciliação.
  withAccessUnit<T>(actor: SupplierUnitActor, fn: (unit: SupplierAccessUnit) => Promise<T>, hooks?: SupplierUnitHooks): Promise<T>;
  reset?(): void;
}

export type SupplierUnitHooks = {
  readonly onCreated?: (supplierId: string) => void;
  readonly beforeWrite?: (supplierId: string) => Promise<void>;
};

type MemoryLink = {
  readonly id: string;
  readonly tenantId: string;
  readonly supplierId: string;
  readonly type: SupplierAccessScopeType;
  readonly resourceId: string;
  isActive: boolean;
  readonly createdBy: string;
  updatedBy: string;
  readonly createdAt: Date;
  updatedAt: Date;
};

// B-LEG-M09-03a-v (R4) — diretório de acesso do modo MEMÓRIA. Vazio por padrão: sem concessão, sem
// filial legada, sem derivado e sem vínculo de motorista → o restrito não vê nada (fail-closed, sem
// fallback por ausência). Testes semeiam concessões/vínculos aqui (forma única permitida pelo R3).
export class InMemorySupplierAccessDirectory {
  private readonly grants = new Map<string, UserAccessScope[]>();
  private readonly legacyBranches = new Map<string, string>();
  private readonly yardBranch = new Map<string, string>();
  private readonly targets = new Set<string>();
  private readonly drivers = new Map<string, string | null>();

  grant(tenantId: string, userId: string, scope: UserAccessScope): void {
    const key = `${tenantId}:${userId}`;
    this.grants.set(key, [...(this.grants.get(key) ?? []), scope]);
    if (scope.resourceId && scope.type !== "ORGANIZATION" && scope.type !== "TEAM") {
      this.registerTarget(tenantId, scope.type as SupplierAccessScopeType, scope.resourceId);
    }
  }

  revokeAll(tenantId: string, userId: string): void {
    this.grants.delete(`${tenantId}:${userId}`);
  }

  setLegacyBranch(tenantId: string, userId: string, branchId: string | null): void {
    if (branchId) this.legacyBranches.set(`${tenantId}:${userId}`, branchId);
    else this.legacyBranches.delete(`${tenantId}:${userId}`);
  }

  registerYard(tenantId: string, yardId: string, branchId: string | null): void {
    this.registerTarget(tenantId, "YARD", yardId);
    if (branchId) this.yardBranch.set(`${tenantId}:${yardId}`, branchId);
  }

  registerTarget(tenantId: string, type: SupplierAccessScopeType, resourceId: string): void {
    this.targets.add(`${tenantId}:${type}:${resourceId.toLowerCase()}`);
  }

  setDriver(tenantId: string, userId: string, supplierId: string | null): void {
    this.drivers.set(`${tenantId}:${userId}`, supplierId);
  }

  clearDriver(tenantId: string, userId: string): void {
    this.drivers.delete(`${tenantId}:${userId}`);
  }

  explicitScope(tenantId: string, userId: string): EffectiveUserAccessScope {
    const rows = this.grants.get(`${tenantId}:${userId}`) ?? [];
    return rows.length === 0 ? EMPTY_EFFECTIVE_SCOPE : resolveUserAccessScope(rows);
  }

  // Espelho, para o modo memória, do leitor canônico (filial legada só sem concessão persistida +
  // pátios derivados de toda BRANCH). A regra de produção é resolveCanonicalUserAccessScopes.
  canonicalScope(tenantId: string, userId: string): EffectiveUserAccessScope {
    const persisted = this.grants.get(`${tenantId}:${userId}`) ?? [];
    const legacy = this.legacyBranches.get(`${tenantId}:${userId}`);
    const scopes: UserAccessScope[] =
      persisted.length === 0 && legacy ? [{ type: "BRANCH", resourceId: legacy }] : [...persisted];
    const branchIds = new Set(scopes.filter((scope) => scope.type === "BRANCH").map((scope) => scope.resourceId!));
    for (const [key, branchId] of this.yardBranch) {
      const [tenant, yardId] = key.split(":");
      if (tenant === tenantId && branchIds.has(branchId)) scopes.push({ type: "YARD", resourceId: yardId! });
    }
    return scopes.length === 0 ? EMPTY_EFFECTIVE_SCOPE : resolveUserAccessScope(scopes);
  }

  driver(tenantId: string, userId: string): { readonly linked: boolean; readonly supplierId: string | null } {
    const key = `${tenantId}:${userId}`;
    return this.drivers.has(key) ? { linked: true, supplierId: this.drivers.get(key) ?? null } : { linked: false, supplierId: null };
  }

  hasTarget(tenantId: string, item: SupplierAccessScopeItem): boolean {
    return this.targets.has(`${tenantId}:${item.type}:${item.resourceId.toLowerCase()}`);
  }

  reset(): void {
    this.grants.clear();
    this.legacyBranches.clear();
    this.yardBranch.clear();
    this.targets.clear();
    this.drivers.clear();
  }
}

export class InMemorySupplierRepository implements SupplierRepository {
  private readonly suppliers = new Map<string, Supplier>();
  private readonly links = new Map<string, MemoryLink>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly accessDirectory: InMemorySupplierAccessDirectory = new InMemorySupplierAccessDirectory()) {}

  // Uma unidade por vez (serializa como a trava do Supplier) e rollback integral em erro.
  withAccessUnit<T>(actor: SupplierUnitActor, fn: (unit: SupplierAccessUnit) => Promise<T>, hooks: SupplierUnitHooks = {}): Promise<T> {
    const run = async () => {
      const suppliersBefore = new Map([...this.suppliers].map(([id, row]) => [id, { ...row }]));
      const linksBefore = new Map([...this.links].map(([id, row]) => [id, { ...row }]));
      try {
        return await fn(new InMemorySupplierAccessUnit(this, actor, hooks));
      } catch (error) {
        this.suppliers.clear();
        for (const [id, row] of suppliersBefore) this.suppliers.set(id, row);
        this.links.clear();
        for (const [id, row] of linksBefore) this.links.set(id, row);
        throw error;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Motorista vinculado (a leitura dos filhos segue o vínculo com o prestador, não o pátio). */
  async isLinkedDriver(actor: SupplierUnitActor): Promise<boolean> {
    return (await new InMemorySupplierAccessUnit(this, actor, {}).resolveAccess()).isLinkedDriver;
  }

  // Filtro do PAI para os filhos em memória (462 §3): o MESMO construtor, avaliado pelo intérprete.
  // Fail-closed (R4): sem concessão nem vínculo de motorista no diretório, nenhum filho com pai passa.
  async childParentFilter(actor: SupplierUnitActor): Promise<(supplierId: string | undefined) => boolean> {
    const access = await new InMemorySupplierAccessUnit(this, actor, {}).resolveAccess();
    const parent = buildSupplierChildParentWhere(actor, access);
    if (parent === null) return () => true;
    const linkRows = [...this.links.values()];
    return (supplierId) => {
      if (supplierId === undefined) return false;
      const row = this.suppliers.get(supplierId);
      return row !== undefined && matchesSupplierWhere(row, linkRows, parent);
    };
  }

  /** @internal porta da unidade em memória. */
  memoryRows(): { readonly suppliers: Map<string, Supplier>; readonly links: Map<string, MemoryLink> } {
    return { suppliers: this.suppliers, links: this.links };
  }

  /** Teste: vínculos crus do prestador (ativos e inativos) para snapshots independentes. */
  linksForTests(supplierId: string): Array<Omit<MemoryLink, never>> {
    return [...this.links.values()].filter((link) => link.supplierId === supplierId).map((link) => ({ ...link }));
  }

  /** Teste (forma do R3): semear vínculo cadastral no ARRANJO, sem passar pela rota. */
  seedLinkForTests(tenantId: string, supplierId: string, item: SupplierAccessScopeItem, isActive = true): string {
    const id = randomUUID();
    const now = new Date();
    this.links.set(id, {
      id, tenantId, supplierId, type: item.type, resourceId: item.resourceId, isActive,
      createdBy: "seed", updatedBy: "seed", createdAt: now, updatedAt: now,
    });
    this.accessDirectory.registerTarget(tenantId, item.type, item.resourceId);
    return id;
  }

  async create(input: CreateSupplierInput): Promise<Supplier> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new SupplierError(409, "SUPPLIER_CONFLICT", "duplicate_name", "A supplier with this name already exists.");
    }

    const now = new Date();
    const supplier: Supplier = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      // Mesmo padrão do banco (20261218120000): não é oficina e sem especialidades.
      isWorkshop: input.isWorkshop ?? false,
      workshopSpecialties: [...(input.workshopSpecialties ?? [])],
      createdAt: now,
      updatedAt: now,
    };

    this.suppliers.set(supplier.id, supplier);
    return supplier;
  }

  async list(input: ListSupplierInput): Promise<ListSupplierResult> {
    const filtered = this.sorted()
      .filter((supplier) => supplier.tenantId === input.tenantId)
      .filter((supplier) => input.isActive === undefined || supplier.isActive === input.isActive)
      .filter((supplier) => matchesSearch(supplier, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, supplierId: string): Promise<Supplier | undefined> {
    const supplier = this.suppliers.get(supplierId);
    return supplier?.tenantId === tenantId ? supplier : undefined;
  }

  async findByDocument(tenantId: string, document: string): Promise<Supplier[]> {
    return [...this.suppliers.values()].filter(
      (supplier) => supplier.tenantId === tenantId && supplier.document === document,
    );
  }

  async update(input: UpdateSupplierInput): Promise<Supplier | undefined> {
    const current = await this.findById(input.tenantId, input.supplierId);
    if (!current) return undefined;

    if (input.name !== undefined && input.name !== current.name && this.hasName(input.tenantId, input.name)) {
      throw new SupplierError(409, "SUPPLIER_CONFLICT", "duplicate_name", "A supplier with this name already exists.");
    }

    const updated: Supplier = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.suppliers.set(updated.id, updated);
    return updated;
  }

  // B-LEG-M04-01 (A-02) — portas de journal da unidade de trabalho (mesmo contrato dos repositórios InMemory
  // do financeiro): snapshot/restore por tenant para o rollback desfazer SOMENTE o que a unidade escreveu.
  snapshotTenantForUow(tenantId: string): Supplier[] {
    return [...this.suppliers.values()].filter((supplier) => supplier.tenantId === tenantId).map((supplier) => ({ ...supplier }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly Supplier[]): void {
    for (const [id, supplier] of [...this.suppliers]) {
      if (supplier.tenantId === tenantId) this.suppliers.delete(id);
    }
    for (const row of rows) this.suppliers.set(row.id, { ...row });
  }

  reset(): void {
    this.suppliers.clear();
    this.links.clear();
    this.accessDirectory.reset();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.suppliers.values()].some((supplier) => supplier.tenantId === tenantId && supplier.name === name);
  }

  private sorted(): Supplier[] {
    return [...this.suppliers.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(supplier: Supplier, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [supplier.name, supplier.document, supplier.category]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

class InMemorySupplierAccessUnit implements SupplierAccessUnit {
  constructor(
    private readonly repository: InMemorySupplierRepository,
    private readonly actor: SupplierUnitActor,
    private readonly hooks: SupplierUnitHooks,
  ) {}

  async resolveAccess(): Promise<SupplierActorAccess> {
    const directory = this.repository.accessDirectory;
    const driver = directory.driver(this.actor.tenantId, this.actor.userId);
    return {
      isLinkedDriver: driver.linked,
      ownSupplierId: driver.supplierId,
      visibilityScope: directory.canonicalScope(this.actor.tenantId, this.actor.userId),
    };
  }

  async resolveWriteScope(): Promise<EffectiveUserAccessScope> {
    return this.repository.accessDirectory.explicitScope(this.actor.tenantId, this.actor.userId);
  }

  async lockSupplier(supplierId: string): Promise<boolean> {
    const row = this.rows().suppliers.get(supplierId);
    return row?.tenantId === this.actor.tenantId;
  }

  async findFirst(where: Prisma.SupplierWhereInput): Promise<Supplier | undefined> {
    return (await this.findMany(where))[0];
  }

  async findMany(where: Prisma.SupplierWhereInput, page?: { readonly take: number; readonly skip: number }): Promise<Supplier[]> {
    const { suppliers, links } = this.rows();
    const linkRows = [...links.values()];
    const matched = [...suppliers.values()]
      .filter((row) => matchesSupplierWhere(row, linkRows, where))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
    return page ? matched.slice(page.skip, page.skip + page.take) : matched;
  }

  async count(where: Prisma.SupplierWhereInput): Promise<number> {
    return (await this.findMany(where)).length;
  }

  async listLinks(supplierId: string): Promise<SupplierAccessScopeRecord[]> {
    return [...this.rows().links.values()]
      .filter((link) => link.tenantId === this.actor.tenantId && link.supplierId === supplierId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((link) => ({ id: link.id, type: link.type, resourceId: link.resourceId, isActive: link.isActive }));
  }

  async targetsExist(items: readonly SupplierAccessScopeItem[]): Promise<boolean> {
    return items.every((item) => this.repository.accessDirectory.hasTarget(this.actor.tenantId, item));
  }

  async createSupplier(input: CreateSupplierInput): Promise<Supplier> {
    const created = await this.repository.create(input);
    this.hooks.onCreated?.(created.id);
    return created;
  }

  async updateSupplier(supplierId: string, data: SupplierCommonUpdate, updatedBy: string): Promise<Supplier> {
    await this.hooks.beforeWrite?.(supplierId);
    const updated = await this.repository.update({ tenantId: this.actor.tenantId, supplierId, ...data, updatedBy });
    if (!updated) throw new SupplierError(404, "SUPPLIER_NOT_FOUND", "not_found", "Supplier was not found.");
    return updated;
  }

  async insertLink(supplierId: string, item: SupplierAccessScopeItem, actorId: string): Promise<void> {
    const { links } = this.rows();
    const duplicate = [...links.values()].some(
      (link) => link.tenantId === this.actor.tenantId && link.supplierId === supplierId && scopeKey(link) === scopeKey(item),
    );
    if (duplicate) throw new Error("supplier_access_scopes unique violation");
    const id = randomUUID();
    const now = new Date();
    links.set(id, {
      id, tenantId: this.actor.tenantId, supplierId, type: item.type, resourceId: item.resourceId, isActive: true,
      createdBy: actorId, updatedBy: actorId, createdAt: now, updatedAt: now,
    });
  }

  async setLinkActive(linkId: string, isActive: boolean, actorId: string): Promise<void> {
    const link = this.rows().links.get(linkId);
    if (!link || link.tenantId !== this.actor.tenantId) throw new Error("supplier_access_scope_not_found");
    link.isActive = isActive;
    link.updatedBy = actorId;
    link.updatedAt = new Date();
  }

  async recordScopeAudit(): Promise<void> {
    // Modo memória: sem trilha persistida (a trilha transacional é a do Postgres).
  }

  private rows() {
    return this.repository.memoryRows();
  }
}
