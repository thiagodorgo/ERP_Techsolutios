import { env } from "../../config/env.js";
import {
  InMemoryBranchRepository,
  type BranchRepository,
} from "./branch.repository.js";
import type {
  Branch,
  BranchActorContext,
  ListBranchInput,
  ListBranchResult,
  UpdateBranchInput,
} from "./branch.types.js";
import { BranchError } from "./branch.types.js";
import {
  parseBranchCompanyInput,
  parseCode,
  parseLimit,
  parseName,
  parseOffset,
  parseNullableUuid,
  parseOptionalKind,
  parseOptionalSearch,
  parseOptionalStatus,
  parseOptionalUuid,
  parseRequiredUuid,
} from "./branch.validators.js";

type RawRecord = Record<string, unknown>;

export class BranchService {
  constructor(private readonly repository: BranchRepository) {}

  async list(actor: BranchActorContext, query: RawRecord): Promise<ListBranchResult> {
    const input: ListBranchInput = {
      tenantId: actor.tenantId,
      status: parseOptionalStatus(query.status),
      search: parseOptionalSearch(query.search),
      kind: parseOptionalKind(query.kind),
      parentBranchId: parseOptionalUuid(query.parent_branch_id ?? query.parentBranchId, "parentBranchId"),
      yardId: parseOptionalUuid(query.yard_id ?? query.yardId, "yardId"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: BranchActorContext, body: RawRecord): Promise<Branch> {
    const kind = parseOptionalKind(body.kind) ?? "FILIAL";
    const parentBranchId = parseOptionalUuid(body.parent_branch_id ?? body.parentBranchId, "parentBranchId");
    const yardId = parseOptionalUuid(body.yard_id ?? body.yardId, "yardId");
    await this.validateRelationships(actor.tenantId, kind, parentBranchId, yardId);
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const company = parseBranchCompanyInput(body);
    return this.repository.create({
      tenantId: actor.tenantId,
      parentBranchId,
      yardId,
      name: parseName(body.name),
      code: parseCode(body.code),
      kind,
      status: parseOptionalStatus(body.status) ?? "active",
      tradeName: company.tradeName ?? null,
      stateRegistration: company.stateRegistration ?? null,
      phone: company.phone ?? null,
      postalCode: company.postalCode ?? null,
      street: company.street ?? null,
      number: company.number ?? null,
      complement: company.complement ?? null,
      district: company.district ?? null,
      city: company.city ?? null,
      cityIbge: company.cityIbge ?? null,
      state: company.state ?? null,
      contactName: company.contactName ?? null,
      contactEmail: company.contactEmail ?? null,
      contactPhone: company.contactPhone ?? null,
      accountantName: company.accountantName ?? null,
      accountantEmail: company.accountantEmail ?? null,
      accountantPhone: company.accountantPhone ?? null,
    });
  }

  async get(actor: BranchActorContext, branchId: string): Promise<Branch> {
    const branch = await this.repository.findById(actor.tenantId, parseRequiredUuid(branchId, "branchId"));
    if (!branch) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    return branch;
  }

  async update(actor: BranchActorContext, branchId: string, body: RawRecord): Promise<Branch> {
    const parsedBranchId = parseRequiredUuid(branchId, "branchId");
    const current = await this.repository.findById(actor.tenantId, parsedBranchId);
    if (!current) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    const kind = parseOptionalKind(body.kind) ?? current.kind;
    let parentBranchId = parseNullableUuid(body.parent_branch_id ?? body.parentBranchId, "parentBranchId");
    let yardId = parseNullableUuid(body.yard_id ?? body.yardId, "yardId");
    if (kind !== "UOP" && current.kind === "UOP" && body.kind !== undefined) {
      parentBranchId = null;
      yardId = null;
    }
    await this.validateRelationships(
      actor.tenantId,
      kind,
      parentBranchId === undefined ? current.parentBranchId : parentBranchId ?? undefined,
      yardId === undefined ? current.yardId : yardId ?? undefined,
    );
    const input: UpdateBranchInput = {
      tenantId: actor.tenantId,
      branchId: parsedBranchId,
      name: body.name === undefined ? undefined : parseName(body.name),
      code: body.code === undefined ? undefined : parseCode(body.code),
      kind: body.kind === undefined ? undefined : kind,
      parentBranchId,
      yardId,
      // Soft-delete = status "inactive" (o model Branch não tem is_active).
      status: parseOptionalStatus(body.status),
      ...parseBranchCompanyInput(body),
    };
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    return updated;
  }

  private async validateRelationships(
    tenantId: string,
    kind: Branch["kind"],
    parentBranchId: string | undefined,
    yardId: string | undefined,
  ): Promise<void> {
    if (kind !== "UOP") {
      if (yardId !== undefined) {
        throw new BranchError(422, "BRANCH_RELATION_INVALID", "yard_only_for_uop", "Only UOP branches can reference a yard.");
      }
      if (kind === "SETOR" && parentBranchId === undefined) {
        throw new BranchError(422, "BRANCH_RELATION_INVALID", "sector_parent_required", "SETOR requires a parent branch of kind FILIAL.");
      }
      if (parentBranchId !== undefined) {
        const parent = await this.repository.findById(tenantId, parentBranchId);
        if (kind !== "SETOR" || parent?.kind !== "FILIAL") {
          throw new BranchError(422, "BRANCH_RELATION_INVALID", "invalid_parent", "A sector parent must be a branch of kind FILIAL.");
        }
      }
      return;
    }

    if (!parentBranchId || !yardId) {
      throw new BranchError(422, "BRANCH_RELATION_INVALID", "uop_scope_required", "UOP requires a sector and a yard.");
    }
    const parent = await this.repository.findById(tenantId, parentBranchId);
    const yardBranchId = await this.repository.findYardBranchId(tenantId, yardId);
    if (parent?.kind !== "SETOR" || yardBranchId === undefined || yardBranchId !== parent.parentBranchId) {
      throw new BranchError(422, "BRANCH_RELATION_INVALID", "uop_scope_mismatch", "UOP sector and yard must belong to the same organization scope.");
    }
  }
}

const memoryRepository = new InMemoryBranchRepository();
let defaultServicePromise: Promise<BranchService> | undefined;

export function createMemoryBranchService(): BranchService {
  return new BranchService(memoryRepository);
}

export function getMemoryBranchRepositoryForTests(): InMemoryBranchRepository {
  return memoryRepository;
}

export async function createDefaultBranchService(): Promise<BranchService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryBranchService();
  }
  defaultServicePromise ??= createPrismaBranchService();
  return defaultServicePromise;
}

export function resetBranchRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaBranchService(): Promise<BranchService> {
  const { createPrismaBranchRepository } = await import("./branch-prisma.repository.js");
  const repository = await createPrismaBranchRepository();
  return new BranchService(repository);
}
