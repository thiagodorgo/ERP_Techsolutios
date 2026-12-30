import { randomUUID } from "node:crypto";

import type {
  Branch,
  CreateBranchInput,
  ListBranchInput,
  ListBranchResult,
  UpdateBranchInput,
} from "./branch.types.js";
import { BranchError } from "./branch.types.js";
import { receitaLookupNotFound } from "./branch-receita-apply.js";

export interface BranchRepository {
  create(input: CreateBranchInput): Promise<Branch>;
  list(input: ListBranchInput): Promise<ListBranchResult>;
  findById(tenantId: string, branchId: string): Promise<Branch | undefined>;
  update(input: UpdateBranchInput): Promise<Branch | undefined>;
  /** `onlyActive`: pátio desativado responde como inexistente (só a escrita nova pergunta assim). */
  findYardBranchId(tenantId: string, yardId: string, onlyActive?: boolean): Promise<string | undefined>;
  reset?(): void;
}

export class InMemoryBranchRepository implements BranchRepository {
  private readonly branches = new Map<string, Branch>();
  private readonly yards = new Map<string, { readonly tenantId: string; readonly branchId?: string; readonly active: boolean }>();

  async create(input: CreateBranchInput): Promise<Branch> {
    // As consultas da Receita existem apenas no armazenamento persistente.
    if (input.receitaLookupId) throw receitaLookupNotFound();
    if (this.hasCode(input.tenantId, input.code)) {
      throw new BranchError(409, "BRANCH_CONFLICT", "duplicate_code", "A branch with this code already exists.");
    }

    const now = new Date();
    const branch: Branch = {
      ...input,
      // O logo só entra pelas rotas dedicadas (POST /branches/:id/logo) — nunca na criação.
      logoAttachmentId: null,
      letterheadGeometry: input.letterheadGeometry ?? "letterhead_70x70_120x70",
      termTemplate: input.termTemplate ?? "DEFAULT",
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };

    this.branches.set(branch.id, branch);
    return branch;
  }

  async list(input: ListBranchInput): Promise<ListBranchResult> {
    const filtered = this.sorted()
      .filter((branch) => branch.tenantId === input.tenantId)
      .filter((branch) => input.status === undefined || branch.status === input.status)
      .filter((branch) => input.kind === undefined || branch.kind === input.kind)
      .filter((branch) => input.parentBranchId === undefined || branch.parentBranchId === input.parentBranchId)
      .filter((branch) => input.yardId === undefined || branch.yardId === input.yardId)
      .filter((branch) => input.scope === undefined || input.scope.organizationWide || this.isInReadScope(branch, input.scope.branchIds))
      .filter((branch) => matchesSearch(branch, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, branchId: string): Promise<Branch | undefined> {
    const branch = this.branches.get(branchId);
    return branch?.tenantId === tenantId ? branch : undefined;
  }

  async update(input: UpdateBranchInput): Promise<Branch | undefined> {
    const current = await this.findById(input.tenantId, input.branchId);
    if (!current) return undefined;
    if (input.receitaLookupId) throw receitaLookupNotFound();

    if (input.code !== undefined && input.code !== current.code && this.hasCode(input.tenantId, input.code)) {
      throw new BranchError(409, "BRANCH_CONFLICT", "duplicate_code", "A branch with this code already exists.");
    }

    const updated: Branch = {
      ...current,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.code === undefined ? {} : { code: input.code }),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.parentBranchId === undefined ? {} : { parentBranchId: input.parentBranchId ?? undefined }),
      ...(input.yardId === undefined ? {} : { yardId: input.yardId ?? undefined }),
      ...(input.letterheadGeometry === undefined ? {} : { letterheadGeometry: input.letterheadGeometry }),
      ...(input.termTemplate === undefined ? {} : { termTemplate: input.termTemplate }),
      // INTERNO (rotas de logo): o PATCH público não envia logoAttachmentId (o service não o lê do body).
      ...(input.logoAttachmentId === undefined ? {} : { logoAttachmentId: input.logoAttachmentId }),
      ...definedFields({
        cnpj: input.cnpj,
        tradeName: input.tradeName,
        stateRegistration: input.stateRegistration,
        phone: input.phone,
        companyEmail: input.companyEmail,
        postalCode: input.postalCode,
        street: input.street,
        number: input.number,
        complement: input.complement,
        district: input.district,
        city: input.city,
        cityIbge: input.cityIbge,
        state: input.state,
        contactName: input.contactName,
        contactEmail: input.contactEmail,
        contactPhone: input.contactPhone,
        accountantName: input.accountantName,
        accountantEmail: input.accountantEmail,
        accountantPhone: input.accountantPhone,
      }),
      updatedAt: new Date(),
    };
    this.branches.set(updated.id, updated);
    return updated;
  }

  async findYardBranchId(tenantId: string, yardId: string, onlyActive = false): Promise<string | undefined> {
    const yard = this.yards.get(yardId);
    if (!yard || yard.tenantId !== tenantId || (onlyActive && !yard.active)) return undefined;
    return yard.branchId ?? "";
  }

  registerYardForTests(tenantId: string, yardId: string, branchId?: string, active = true): void {
    this.yards.set(yardId, { tenantId, branchId, active });
  }

  reset(): void {
    this.branches.clear();
    this.yards.clear();
  }

  private hasCode(tenantId: string, code: string): boolean {
    return [...this.branches.values()].some((branch) => branch.tenantId === tenantId && branch.code === code);
  }

  /** Leitura: o registro está no alcance ou pende de uma filial alcançada (setor/unidade). */
  private isInReadScope(branch: Branch, branchIds: readonly string[]): boolean {
    if (branchIds.includes(branch.id)) return true;
    const owning = this.owningFilialId(branch);
    return owning !== undefined && branchIds.includes(owning);
  }

  private owningFilialId(branch: Branch): string | undefined {
    if (branch.kind === "FILIAL") return branch.id;
    if (branch.kind === "SETOR") return branch.parentBranchId;
    const sector = branch.parentBranchId ? this.branches.get(branch.parentBranchId) : undefined;
    return sector?.parentBranchId;
  }

  private sorted(): Branch[] {
    return [...this.branches.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(branch: Branch, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  if ([branch.name, branch.code].some((value) => value.toLowerCase().includes(normalized))) return true;
  // B-LEG-M12-11b — busca por CNPJ compara SÓ dígitos (aceita busca mascarada), mínimo de 2 dígitos
  // para não casar tudo com busca vazia de dígitos.
  const digits = normalized.replace(/\D/g, "");
  return digits.length >= 2 && (branch.cnpj ?? "").includes(digits);
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
