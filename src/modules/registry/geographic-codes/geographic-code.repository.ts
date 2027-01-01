import { randomUUID } from "node:crypto";

import type {
  GeographicCode,
  CreateGeographicCodeInput,
  ListGeographicCodeInput,
  ListGeographicCodeResult,
  UpdateGeographicCodeInput,
} from "./geographic-code.types.js";
import { GeographicCodeError } from "./geographic-code.types.js";

export interface GeographicCodeRepository {
  create(input: CreateGeographicCodeInput): Promise<GeographicCode>;
  createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]>;
  list(input: ListGeographicCodeInput): Promise<ListGeographicCodeResult>;
  findById(tenantId: string, codeId: string): Promise<GeographicCode | undefined>;
  update(input: UpdateGeographicCodeInput): Promise<GeographicCode | undefined>;
  reset?(): void;
}

// Repositório em memória: enxerga catálogo global (tenantId null) + linhas do próprio tenant,
// espelhando a política RLS `tenant_id IS NULL OR tenant_id = :tenant`.
export class InMemoryGeographicCodeRepository implements GeographicCodeRepository {
  private readonly codes = new Map<string, GeographicCode>();

  async create(input: CreateGeographicCodeInput): Promise<GeographicCode> {
    this.assertUnique(input.tenantId, input.kind, input.code, input.version);
    const now = new Date();
    const code: GeographicCode = {
      id: randomUUID(),
      tenantId: input.tenantId,
      kind: input.kind,
      code: input.code,
      name: input.name,
      uf: input.uf,
      version: input.version,
      isAttended: input.isAttended ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.codes.set(code.id, code);
    return code;
  }

  async createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]> {
    const staged = new Map(this.codes);
    const created = inputs.map((input) => {
      this.assertUnique(input.tenantId, input.kind, input.code, input.version, staged);
      const now = new Date();
      const code: GeographicCode = {
        id: randomUUID(),
        tenantId: input.tenantId,
        kind: input.kind,
        code: input.code,
        name: input.name,
        uf: input.uf,
        version: input.version,
        isAttended: input.isAttended ?? true,
        createdAt: now,
        updatedAt: now,
      };
      staged.set(code.id, code);
      return code;
    });
    this.codes.clear();
    for (const [id, code] of staged) this.codes.set(id, code);
    return created;
  }

  async list(input: ListGeographicCodeInput): Promise<ListGeographicCodeResult> {
    const filtered = this.sorted()
      .filter((code) => code.tenantId === null || code.tenantId === input.tenantId)
      .filter((code) => input.kind === undefined || code.kind === input.kind)
      .filter((code) => input.uf === undefined || code.uf === input.uf)
      .filter((code) => input.attendedOnly !== true || code.isAttended)
      .filter((code) => matchesSearch(code, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, codeId: string): Promise<GeographicCode | undefined> {
    const code = this.codes.get(codeId);
    if (!code) return undefined;
    return code.tenantId === null || code.tenantId === tenantId ? code : undefined;
  }

  async update(input: UpdateGeographicCodeInput): Promise<GeographicCode | undefined> {
    const current = await this.findById(input.tenantId, input.codeId);
    if (!current || current.tenantId !== input.tenantId) return undefined;

    const updated: GeographicCode = {
      ...current,
      name: input.name ?? current.name,
      uf: input.uf === undefined ? current.uf : input.uf ?? undefined,
      isAttended: input.isAttended ?? current.isAttended,
      updatedAt: new Date(),
    };
    this.codes.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.codes.clear();
  }

  private assertUnique(
    tenantId: string | null,
    kind: string,
    code: string,
    version: string,
    source: ReadonlyMap<string, GeographicCode> = this.codes,
  ): void {
    const duplicate = [...source.values()].some(
      (entry) =>
        entry.kind === kind &&
        entry.code === code &&
        entry.version === version &&
        (tenantId === null ? entry.tenantId === null : entry.tenantId === tenantId),
    );
    if (duplicate) {
      throw new GeographicCodeError(409, "GEO_CONFLICT", "duplicate_code", "A geographic code with this kind/code/version already exists.");
    }
  }

  private sorted(): GeographicCode[] {
    return [...this.codes.values()].sort((left, right) =>
      left.name.localeCompare(right.name) || left.code.localeCompare(right.code) || left.version.localeCompare(right.version) || left.id.localeCompare(right.id));
  }
}

function matchesSearch(code: GeographicCode, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [code.name, code.uf, code.code]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}
