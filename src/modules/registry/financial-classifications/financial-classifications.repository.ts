import { randomUUID } from "node:crypto";

import type {
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
  ListCostCenterInput,
  ListCostCenterResult,
  ListFinancialCategoryInput,
  ListFinancialCategoryResult,
  UpdateCostCenterInput,
  UpdateFinancialCategoryInput,
} from "./financial-classifications.types.js";
import { FinancialClassificationError } from "./financial-classifications.types.js";

export interface CostCenterRepository {
  create(input: CreateCostCenterInput): Promise<CostCenter>;
  list(input: ListCostCenterInput): Promise<ListCostCenterResult>;
  findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined>;
  update(input: UpdateCostCenterInput): Promise<CostCenter | undefined>;
  reset?(): void;
}

export interface FinancialCategoryRepository {
  create(input: CreateFinancialCategoryInput): Promise<FinancialCategory>;
  list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult>;
  findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined>;
  update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined>;
  reset?(): void;
}

export class InMemoryCostCenterRepository implements CostCenterRepository {
  private readonly costCenters = new Map<string, CostCenter>();

  async create(input: CreateCostCenterInput): Promise<CostCenter> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
    }
    const now = new Date();
    const item: CostCenter = { ...input, id: randomUUID(), isActive: input.isActive ?? true, createdAt: now, updatedAt: now };
    this.costCenters.set(item.id, item);
    return item;
  }

  async list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => matchesSearch(item.name, item.description, input.search));
    return { items: filtered.slice(input.offset, input.offset + input.limit), total: filtered.length, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    const item = this.costCenters.get(costCenterId);
    return item?.tenantId === tenantId ? item : undefined;
  }

  async update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    const current = await this.findById(input.tenantId, input.costCenterId);
    if (!current) return undefined;
    if (input.name !== undefined && input.name !== current.name && this.hasName(input.tenantId, input.name)) {
      throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
    }
    const updated: CostCenter = { ...current, ...definedFields(input), updatedAt: new Date() };
    this.costCenters.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.costCenters.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.costCenters.values()].some((item) => item.tenantId === tenantId && item.name === name);
  }

  private sorted(): CostCenter[] {
    return [...this.costCenters.values()].sort((l, r) => r.createdAt.getTime() - l.createdAt.getTime());
  }
}

export class InMemoryFinancialCategoryRepository implements FinancialCategoryRepository {
  private readonly categories = new Map<string, FinancialCategory>();

  async create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    const now = new Date();
    const item: FinancialCategory = { ...input, id: randomUUID(), isActive: input.isActive ?? true, createdAt: now, updatedAt: now };
    this.categories.set(item.id, item);
    return item;
  }

  async list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === undefined || item.tenantId === input.tenantId)
      .filter((item) => input.kind === undefined || item.kind === input.kind)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => matchesSearch(item.name, item.description, input.search));
    return { items: filtered.slice(input.offset, input.offset + input.limit), total: filtered.length, limit: input.limit, offset: input.offset };
  }

  async findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    const item = this.categories.get(financialCategoryId);
    if (!item) return undefined;
    return item.tenantId === undefined || item.tenantId === tenantId ? item : undefined;
  }

  async update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    const current = await this.findVisibleById(input.tenantId, input.financialCategoryId);
    // Global (tenantId undefined) nunca casa com input.tenantId → devolve undefined (404 no serviço).
    if (!current || current.tenantId === undefined) return undefined;
    const updated: FinancialCategory = { ...current, ...definedFields(input), updatedAt: new Date() };
    this.categories.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.categories.clear();
  }

  private sorted(): FinancialCategory[] {
    return [...this.categories.values()].sort((l, r) => r.createdAt.getTime() - l.createdAt.getTime());
  }
}

function matchesSearch(name: string, description: string | undefined, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [name, description].filter(Boolean).some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}