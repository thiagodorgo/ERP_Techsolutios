import { randomUUID } from "node:crypto";

import type {
  CreateFinancialInstitutionInput,
  FinancialInstitution,
  ListFinancialInstitutionsInput,
  ListFinancialInstitutionsResult,
  UpdateFinancialInstitutionInput,
} from "./financial-institution.types.js";
import { FinancialInstitutionError } from "./financial-institution.types.js";

export interface FinancialInstitutionRepository {
  create(input: CreateFinancialInstitutionInput): Promise<FinancialInstitution>;
  list(input: ListFinancialInstitutionsInput): Promise<ListFinancialInstitutionsResult>;
  findById(tenantId: string, financialInstitutionId: string): Promise<FinancialInstitution | undefined>;
  update(input: UpdateFinancialInstitutionInput): Promise<FinancialInstitution | undefined>;
  reset?(): void;
}

type StoredFinancialInstitution = {
  id: string;
  tenantId?: string;
  name: string;
  isActive: boolean;
  aliases?: readonly string[];
  createdBy?: string;
  updatedBy?: string;
  createdAt: Date;
  updatedAt: Date;
};

function keyName(name: string): string {
  return name.trim().toLowerCase();
}

export class InMemoryFinancialInstitutionRepository implements FinancialInstitutionRepository {
  private readonly institutions = new Map<string, StoredFinancialInstitution>();

  async create(input: CreateFinancialInstitutionInput): Promise<FinancialInstitution> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new FinancialInstitutionError(409, "FINANCIAL_INSTITUTION_CONFLICT", "duplicate_name", "A financial institution with this name already exists.");
    }

    const now = new Date();
    const stored: StoredFinancialInstitution = {
      id: randomUUID(),
      tenantId: input.tenantId,
      name: input.name,
      isActive: input.isActive ?? true,
      aliases: input.aliases,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };

    this.institutions.set(stored.id, stored);

    return { ...stored };
  }

  async list(input: ListFinancialInstitutionsInput): Promise<ListFinancialInstitutionsResult> {
    const filtered = [...this.institutions.values()]
      .filter((institution) => institution.tenantId === undefined || institution.tenantId === input.tenantId)
      .filter((institution) => input.isActive === undefined || institution.isActive === input.isActive)
      .filter((institution) => matchesSearch(institution, input.search))
      .sort((left, right) => left.name.localeCompare(right.name));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, financialInstitutionId: string): Promise<FinancialInstitution | undefined> {
    const stored = this.institutions.get(financialInstitutionId);

    if (!stored) return undefined;
    if (stored.tenantId !== undefined && stored.tenantId !== tenantId) return undefined;

    return { ...stored };
  }

  async update(input: UpdateFinancialInstitutionInput): Promise<FinancialInstitution | undefined> {
    const current = this.institutions.get(input.financialInstitutionId);
    if (!current || (current.tenantId !== undefined && current.tenantId !== input.tenantId)) return undefined;

    if (input.name !== undefined && keyName(input.name) !== keyName(current.name) && this.hasName(input.tenantId, input.name)) {
      throw new FinancialInstitutionError(409, "FINANCIAL_INSTITUTION_CONFLICT", "duplicate_name", "A financial institution with this name already exists.");
    }

    const updated: StoredFinancialInstitution = {
      ...current,
      name: input.name ?? current.name,
      aliases: input.aliases ?? current.aliases,
      isActive: input.isActive ?? current.isActive,
      updatedBy: input.updatedBy,
      updatedAt: new Date(),
    };
    this.institutions.set(updated.id, updated);

    return { ...updated };
  }

  reset(): void {
    this.institutions.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    const normalized = keyName(name);
    return [...this.institutions.values()].some(
      (institution) =>
        (institution.tenantId === undefined || institution.tenantId === tenantId) &&
        keyName(institution.name) === normalized,
    );
  }
}

function matchesSearch(institution: StoredFinancialInstitution, search?: string): boolean {
  if (!search) return true;
  const haystack = institution.name.toLowerCase();
  return haystack.includes(search.toLowerCase());
}
