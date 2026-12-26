import type { Prisma } from "@prisma/client";

import { env } from "../../config/env.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { YardError, type YardActorContext } from "./yard.types.js";

export type YardGroup = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly active: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CreateYardGroupInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateYardGroupInput = {
  readonly tenantId: string;
  readonly groupId: string;
  readonly name?: string;
  readonly active?: boolean;
  readonly updatedBy?: string;
};

/** Alcance de quem não vê a empresa inteira: só os grupos ATIVOS dos pátios destas filiais/pátios. */
export type YardGroupReach = { readonly branchIds: readonly string[]; readonly yardIds: readonly string[] };

export type DeactivateOutcome =
  | { readonly status: "deactivated"; readonly group: YardGroup }
  | { readonly status: "in_use" }
  | { readonly status: "not_found" };

/** Primitivas do repositório. A versão Prisma faz o FOR UPDATE + contagem em SEGUNDO comando (TOCTOU). */
export type YardGroupRepository = {
  readonly list: (tenantId: string, reach?: YardGroupReach) => Promise<readonly YardGroup[]>;
  readonly findById: (tenantId: string, groupId: string) => Promise<YardGroup | undefined>;
  readonly findActiveByName: (tenantId: string, name: string) => Promise<YardGroup | undefined>;
  readonly create: (input: CreateYardGroupInput) => Promise<YardGroup>;
  readonly rename: (tenantId: string, groupId: string, name: string, updatedBy?: string) => Promise<YardGroup | undefined>;
  readonly deactivateIfNoActiveYards: (tenantId: string, groupId: string, updatedBy?: string) => Promise<DeactivateOutcome>;
};

// B-CADASTROS-COMPLETOS (F3) — disponibilidade do grupo para o PÁTIO (POST /yards): mesmo tenant, existente e ativo.
// A versão Prisma lê com FOR SHARE (trava o desativar FOR UPDATE até a criação terminar).
// Com `reach`, o grupo também precisa estar entre os dos pátios que a pessoa alcança.
export type YardGroupResolver = (tenantId: string, groupId: string, reach?: YardGroupReach) => Promise<boolean>;

type RawRecord = Record<string, unknown>;

export class YardGroupService {
  constructor(
    private readonly repository: YardGroupRepository,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  // Quem é restrito lê só os grupos dos pátios que alcança, para conseguir criar pátio; criar e editar grupo não.
  async list(actor: YardActorContext): Promise<readonly YardGroup[]> {
    const scope = await this.resolveScope(actor);
    if (scope.organizationWide) return this.repository.list(actor.tenantId);
    return this.repository.list(actor.tenantId, yardGroupReachOf(scope));
  }

  async create(actor: YardActorContext, body: RawRecord): Promise<YardGroup> {
    await this.requireOrganizationWide(actor);
    const name = parseYardGroupName(body.name);
    const clash = await this.repository.findActiveByName(actor.tenantId, name);
    if (clash) throw yardGroupDuplicateName();
    try {
      return await this.repository.create({ tenantId: actor.tenantId, name, createdBy: actor.userId, updatedBy: actor.userId });
    } catch (error) {
      if (isUniqueNameViolation(error)) throw yardGroupDuplicateName();
      throw error;
    }
  }

  async update(actor: YardActorContext, groupId: string, body: RawRecord): Promise<YardGroup> {
    await this.requireOrganizationWide(actor);
    const existing = await this.repository.findById(actor.tenantId, groupId);
    if (!existing) throw yardGroupNotFound();

    // Tudo o que pode recusar vem antes da primeira escrita: pedido que não dá para aplicar inteiro é erro, não 200.
    const name = hasOwn(body, "name") ? parseYardGroupName(body.name) : existing.name;
    const active = hasOwn(body, "active") ? body.active : undefined;
    if (active !== undefined && typeof active !== "boolean") throw yardGroupActiveInvalid();
    if (active === true && !existing.active) throw yardGroupReactivationUnsupported();
    if (name !== existing.name) {
      const clash = await this.repository.findActiveByName(actor.tenantId, name);
      if (clash && clash.id !== groupId) throw yardGroupDuplicateName();
    }

    let result = existing;
    if (active === false) {
      const outcome = await this.repository.deactivateIfNoActiveYards(actor.tenantId, groupId, actor.userId);
      if (outcome.status === "not_found") throw yardGroupNotFound();
      if (outcome.status === "in_use") throw yardGroupInUse();
      result = outcome.group;
    }
    if (name !== existing.name) {
      const renamed = await this.repository.rename(actor.tenantId, groupId, name, actor.userId).catch((error: unknown) => {
        if (isUniqueNameViolation(error)) throw yardGroupDuplicateName();
        throw error;
      });
      if (!renamed) throw yardGroupNotFound();
      result = renamed;
    }
    return result;
  }

  private async requireOrganizationWide(actor: YardActorContext): Promise<void> {
    const scope = await this.resolveScope(actor);
    if (!scope.organizationWide) throw new YardError(403, "YARD_GROUP_SCOPE_FORBIDDEN", "org_wide_required", "Criar ou editar grupos de pátios exige alcance de empresa inteira.");
  }

  private async resolveScope(actor: YardActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return resolveUserAccessScopeForLegacyRuntime();
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

export function yardGroupReachOf(scope: EffectiveUserAccessScope): YardGroupReach {
  return { branchIds: [...scope.branchIds], yardIds: [...scope.yardIds] };
}

function hasOwn(body: RawRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function parseYardGroupName(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new YardError(400, "YARD_GROUP_INVALID", "name_required", "The yard group name is required.");
  }
  if (normalized.length > 160) {
    throw new YardError(400, "YARD_GROUP_INVALID", "field_too_long", "name must be at most 160 characters.");
  }
  return normalized;
}

function yardGroupNotFound(): YardError {
  return new YardError(404, "YARD_GROUP_NOT_FOUND", "not_found", "Yard group was not found.");
}

function isUniqueNameViolation(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error) || error.code !== "P2002") return false;
  const meta = "meta" in error && error.meta && typeof error.meta === "object" ? error.meta : undefined;
  if (!meta) return false;
  const target = "target" in meta ? meta.target : undefined;
  if (Array.isArray(target)) return target.includes("name");
  // Com o adaptador do driver, `target` não vem: a restrição está em `meta.driverAdapterError.cause.constraint`.
  const constraint = (meta as { driverAdapterError?: { cause?: { constraint?: unknown } } }).driverAdapterError?.cause?.constraint;
  const text = typeof target === "string" ? target : JSON.stringify(constraint ?? "");
  return text.includes("yard_groups_tenant_id_name_active_key") || /"fields":\[[^\]]*\bname\b/.test(text);
}

function yardGroupDuplicateName(): YardError {
  return new YardError(409, "YARD_GROUP_CONFLICT", "duplicate_name", "A yard group with this name already exists.");
}

function yardGroupActiveInvalid(): YardError {
  return new YardError(400, "YARD_GROUP_INVALID", "invalid_active", "active must be true or false.");
}

function yardGroupReactivationUnsupported(): YardError {
  return new YardError(422, "YARD_GROUP_UNPROCESSABLE", "yard_group_reactivation_unsupported", "An inactive yard group cannot be reactivated.");
}

// M-06 — âncora de mutação (1 ocorrência no arquivo).
function yardGroupInUse(): YardError {
  return new YardError(409, "YARD_GROUP_IN_USE", "yard_group_in_use", "The yard group cannot be deactivated while it has active yards.");
}

function resolveUserAccessScopeForLegacyRuntime(): EffectiveUserAccessScope {
  return {
    organizationWide: true,
    branchIds: new Set(),
    yardIds: new Set(),
    teamIds: new Set(),
    authorityIds: new Set(),
  };
}

let defaultYardGroupServicePromise: Promise<YardGroupService> | undefined;

export function createDefaultYardGroupService(): Promise<YardGroupService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return Promise.resolve(new YardGroupService(new InMemoryYardGroupRepository()));
  }
  defaultYardGroupServicePromise ??= createPrismaYardGroupService();
  return defaultYardGroupServicePromise;
}

export function resetYardGroupRuntimeForTests(): void {
  defaultYardGroupServicePromise = undefined;
}

async function createPrismaYardGroupService(): Promise<YardGroupService> {
  const { createPrismaYardGroupRepository } = await import("./yard-group-prisma.repository.js");
  const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new YardGroupService(await createPrismaYardGroupRepository(), new RlsUserAccessScopeRepository(prisma));
}

// Repositório em memória (paridade de serviço; os testes ROTA/banco usam a versão Prisma). O desativar imita a
// contagem de pátios sem lock (a TOCTOU real é provada pelo repositório Prisma e pelo índice no banco).
export class InMemoryYardGroupRepository implements YardGroupRepository {
  private readonly groups = new Map<string, { readonly tenantId: string; readonly group: YardGroup }>();

  constructor(private readonly countActiveYards: (tenantId: string, groupId: string) => Promise<number> = async () => 0) {}

  async list(tenantId: string, reach?: YardGroupReach): Promise<readonly YardGroup[]> {
    // Em memória não há pátio ligado ao grupo: quem é restrito não vê nenhum (fail-closed).
    if (reach) return [];
    return [...this.groups.values()].filter((entry) => entry.tenantId === tenantId).map((entry) => entry.group);
  }

  async findById(tenantId: string, groupId: string): Promise<YardGroup | undefined> {
    const entry = this.groups.get(groupId);
    return entry && entry.tenantId === tenantId ? entry.group : undefined;
  }

  async findActiveByName(tenantId: string, name: string): Promise<YardGroup | undefined> {
    return [...this.groups.values()].find(
      (entry) => entry.tenantId === tenantId && entry.group.active && entry.group.name === name,
    )?.group;
  }

  async create(input: CreateYardGroupInput): Promise<YardGroup> {
    const now = new Date();
    const group: YardGroup = {
      id: randomUuid(),
      tenantId: input.tenantId,
      name: input.name,
      active: true,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.groups.set(group.id, { tenantId: input.tenantId, group });
    return group;
  }

  async rename(tenantId: string, groupId: string, name: string, updatedBy?: string): Promise<YardGroup | undefined> {
    const entry = this.groups.get(groupId);
    if (!entry || entry.tenantId !== tenantId) return undefined;
    const renamed: YardGroup = { ...entry.group, name, updatedBy, updatedAt: new Date() };
    this.groups.set(groupId, { tenantId, group: renamed });
    return renamed;
  }

  async deactivateIfNoActiveYards(tenantId: string, groupId: string, updatedBy?: string): Promise<DeactivateOutcome> {
    const entry = this.groups.get(groupId);
    if (!entry || entry.tenantId !== tenantId) return { status: "not_found" };
    if ((await this.countActiveYards(tenantId, groupId)) > 0) return { status: "in_use" };
    const deactivated: YardGroup = { ...entry.group, active: false, updatedBy, updatedAt: new Date() };
    this.groups.set(groupId, { tenantId, group: deactivated });
    return { status: "deactivated", group: deactivated };
  }

  reset(): void {
    this.groups.clear();
  }
}

function randomUuid(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  // Fallback determinístico de teste (nunca em produção): uuid v4 sintético.
  return "00000000-0000-4000-8000-" + Math.random().toString(16).slice(2, 14).padStart(12, "0");
}