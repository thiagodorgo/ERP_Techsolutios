import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  getMemoryAuthorityUnitRepository,
  PrismaAuthorityUnitRepository,
  type AuthorityUnitListFilter,
  type AuthorityUnitRepository,
  type CreateAuthorityUnitInput,
  type UpdateAuthorityUnitPatch,
} from "./authority-unit.repository.js";
import {
  AuthorityUnitError,
  type AuthorityUnit,
  type AuthorityUnitActorContext,
} from "./authority-unit.types.js";
import { parseCreateUnitBody, parseReplaceUnitYards, parseUnitIdParam, parseUpdateUnitBody } from "./authority-unit.validators.js";

type RawRecord = Record<string, unknown>;

// O alcance efetivo é a conta do resto do sistema: administrador da organização sem acesso gravado vale como empresa inteira.
export type AuthorityUnitScopeReader = UserAccessScopeReader & {
  readEffectiveReachForTenant?(userId: string, tenantId: string): Promise<EffectiveUserAccessScope>;
};

// B-LEG-M09-02 — serviço do CRUD de unidades da autoridade (console /api/v1, RBAC authority_units:*).
// Regras: pai EXISTE no tenant (FK composta tenant-first ⇒ pai de outro tenant é invisível = 404); update
// NÃO aceita self nem descendente como pai (422, ciclo); desativação é LÓGICA (is_active=false — nunca
// DELETE físico); `descendantUnitIds` (self+filhos, teto+dedup) é a resolução de escopo do portal
// (P-M09-05=C) — raiz inexistente/sem unidade ⇒ VAZIO (fail-closed, nunca "todas as unidades").
//
// B-SEG-RECORTE-PATIO F10c — a unidade é cadastro da ORGANIZAÇÃO: quem tem a permissão de leitura lê todas
// (`default_yard_id` é só preferência e nunca vira filtro) e só o alcance de organização inteira cria, altera
// ou desativa. O portão vem antes do parse e da busca, então a recusa é a mesma para id existente ou não. Sem
// leitor de alcance a escrita falha fechada (503); a leitura e o `descendantUnitIds` do portal não o consultam.
export class AuthorityUnitService {
  constructor(
    private readonly repository: AuthorityUnitRepository,
    private readonly scopeReader?: AuthorityUnitScopeReader,
  ) {}

  async create(actor: AuthorityUnitActorContext, body: RawRecord): Promise<AuthorityUnit> {
    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, {})) throw this.orgScopeForbidden(); // segrecorte:F10c:create predicate
    const parsed = parseCreateUnitBody(body);
    // B-ORGAO-NASCE-COM-PATIO — a criação também exige pátio (mesmo erro da edição): o repositório
    // Prisma já prende ativo+tenant na mesma transação com a trava do #1154 (FOR SHARE); aqui só se
    // barra o vazio/nulo. Vale para o órgão de cima também.
    if (parsed.defaultYardId === null) throw this.yardRequired();
    if (parsed.parentUnitId !== null) {
      const parent = await this.repository.findById(actor.tenantId, parsed.parentUnitId);
      if (!parent) throw this.notFound("parent_unit_not_found", "Parent authority unit was not found.");
    }
    const input: CreateAuthorityUnitInput = {
      tenantId: actor.tenantId,
      kind: parsed.kind,
      name: parsed.name,
      parentUnitId: parsed.parentUnitId,
      defaultYardId: parsed.defaultYardId,
      createdBy: actor.userId,
    };
    return this.repository.create(input);
  }

  async list(actor: AuthorityUnitActorContext, filter?: AuthorityUnitListFilter): Promise<readonly AuthorityUnit[]> {
    return await this.repository.list(actor.tenantId, filter); // segrecorte:F10c:read predicate
  }

  async canConfigureYards(actor: AuthorityUnitActorContext): Promise<boolean> {
    return (await this.resolveScope(actor)).organizationWide;
  }

  async listUnitYards(actor: AuthorityUnitActorContext, rawId: string | string[] | undefined) {
    if (!(await this.canConfigureYards(actor))) throw this.orgScopeForbidden();
    const result = await this.repository.listUnitYards(actor.tenantId, parseUnitIdParam(rawId));
    if (!result) throw this.notFound();
    return result;
  }

  listPortalYards(tenantId: string, unitId: string) {
    return this.repository.listPortalYards(tenantId, unitId);
  }

  async replaceUnitYards(actor: AuthorityUnitActorContext, rawId: string | string[] | undefined, body: unknown) {
    if (!(await this.canConfigureYards(actor))) throw this.orgScopeForbidden();
    const id = parseUnitIdParam(rawId);
    const result = await this.repository.replaceUnitYards(actor.tenantId, id, actor.userId, parseReplaceUnitYards(body));
    if (!result) throw this.notFound();
    return result;
  }

  async get(actor: AuthorityUnitActorContext, id: string): Promise<AuthorityUnit> {
    const unit = await this.repository.findById(actor.tenantId, id);
    if (!unit) throw this.notFound();
    return unit;
  }

  async update(actor: AuthorityUnitActorContext, id: string, body: RawRecord): Promise<AuthorityUnit> {
    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, {})) throw this.orgScopeForbidden(); // segrecorte:F10c:update predicate
    const parsed = parseUpdateUnitBody(body);
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
    if (parsed.defaultYardId === null) throw this.yardRequired(); // CHAMADO-PATIO:retirar
    if (parsed.parentUnitId !== undefined && parsed.parentUnitId !== null) {
      if (parsed.parentUnitId === id) {
        throw new AuthorityUnitError(422, "AUTHORITY_UNIT_CYCLE", "self_parent", "A unit cannot be its own parent.");
      }
      const parent = await this.repository.findById(actor.tenantId, parsed.parentUnitId);
      if (!parent) throw this.notFound("parent_unit_not_found", "Parent authority unit was not found.");
      // Guarda de ciclo: o novo pai NÃO pode ser descendente da unidade movida (senão a árvore fecha um ciclo).
      const descendants = await this.repository.descendantUnitIds(actor.tenantId, id);
      if (descendants.includes(parsed.parentUnitId)) {
        throw new AuthorityUnitError(422, "AUTHORITY_UNIT_CYCLE", "parent_is_descendant", "The new parent is a descendant of this unit.");
      }
    }
    const patch: UpdateAuthorityUnitPatch = {
      ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.parentUnitId !== undefined ? { parentUnitId: parsed.parentUnitId } : {}),
      ...(parsed.defaultYardId !== undefined ? { defaultYardId: parsed.defaultYardId } : {}),
      ...(parsed.isActive !== undefined ? { isActive: parsed.isActive } : {}),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(actor.tenantId, id, patch);
    if (!updated) throw this.notFound();
    return updated;
  }

  // Desativação LÓGICA (A-4): a linha permanece com is_active=false — nunca DELETE físico (FK RESTRICT de
  // credenciais/WorkOrders + histórico não se apaga).
  async deactivate(actor: AuthorityUnitActorContext, id: string): Promise<AuthorityUnit> {
    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, {})) throw this.orgScopeForbidden(); // segrecorte:F10c:deactivate predicate
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
    const updated = await this.repository.update(actor.tenantId, id, { isActive: false, updatedBy: actor.userId });
    if (!updated) throw this.notFound();
    return updated;
  }

  // Resolução de escopo do portal (P-M09-05=C): self + descendentes, com teto de profundidade e dedup
  // (guarda de ciclo). Raiz inexistente/de outro tenant ⇒ VAZIO (fail-closed).
  async descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> {
    return this.repository.descendantUnitIds(tenantId, rootId);
  }

  private async resolveScope(actor: AuthorityUnitActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.scopeReader) {
      throw new AuthorityUnitError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    if (this.scopeReader.readEffectiveReachForTenant) return this.scopeReader.readEffectiveReachForTenant(actor.userId, actor.tenantId); // CHAMADO-PATIO:alcance
    return resolveActorAccessScope(this.scopeReader, actor);
  }

  private orgScopeForbidden(): AuthorityUnitError {
    return new AuthorityUnitError(403, "FORBIDDEN", "org_scope_forbidden", "Only an organization-wide actor may change authority units.");
  }

  private yardRequired(): AuthorityUnitError {
    return new AuthorityUnitError(422, "AUTHORITY_UNIT_INVALID", "authority_unit_yard_required", "A unidade precisa de um pátio. Escolha outro em vez de retirar.");
  }

  private notFound(reason = "not_found", message = "Authority unit was not found."): AuthorityUnitError {
    return new AuthorityUnitError(404, "AUTHORITY_UNIT_NOT_FOUND", reason, message);
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate, mesmo padrão authority-credential.service.ts) ─────────────────
let defaultServicePromise: Promise<AuthorityUnitService> | undefined;

export function createMemoryAuthorityUnitService(): AuthorityUnitService {
  // Em memória não há concessão persistida: o leitor devolve ORGANIZATION de forma EXPLÍCITA (nunca por ausência).
  const scopeReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  return new AuthorityUnitService(getMemoryAuthorityUnitRepository(), scopeReader);
}

export async function buildPrismaAuthorityUnitService(client: PrismaClient): Promise<AuthorityUnitService> {
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  const scopeReader: AuthorityUnitScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F10c wire
  return new AuthorityUnitService(new PrismaAuthorityUnitRepository(client), scopeReader);
}

export async function createDefaultAuthorityUnitService(): Promise<AuthorityUnitService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuthorityUnitService();
  }
  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaAuthorityUnitService(prisma));
  return defaultServicePromise;
}

export function resetAuthorityUnitRuntimeForTests(): void {
  getMemoryAuthorityUnitRepository().reset();
  defaultServicePromise = undefined;
}
