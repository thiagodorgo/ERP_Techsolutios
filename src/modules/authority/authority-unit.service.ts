import { env } from "../../config/env.js";
import {
  createPrismaAuthorityUnitRepository,
  getMemoryAuthorityUnitRepository,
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
import { parseCreateUnitBody, parseUpdateUnitBody } from "./authority-unit.validators.js";

type RawRecord = Record<string, unknown>;

// B-LEG-M09-02 — serviço do CRUD de unidades da autoridade (console /api/v1, RBAC authority_units:*).
// Regras: pai EXISTE no tenant (FK composta tenant-first ⇒ pai de outro tenant é invisível = 404); update
// NÃO aceita self nem descendente como pai (422, ciclo); desativação é LÓGICA (is_active=false — nunca
// DELETE físico); `descendantUnitIds` (self+filhos, teto+dedup) é a resolução de escopo do portal
// (P-M09-05=C) — raiz inexistente/sem unidade ⇒ VAZIO (fail-closed, nunca "todas as unidades").
export class AuthorityUnitService {
  constructor(private readonly repository: AuthorityUnitRepository) {}

  async create(actor: AuthorityUnitActorContext, body: RawRecord): Promise<AuthorityUnit> {
    const parsed = parseCreateUnitBody(body);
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
    return this.repository.list(actor.tenantId, filter);
  }

  async get(actor: AuthorityUnitActorContext, id: string): Promise<AuthorityUnit> {
    const unit = await this.repository.findById(actor.tenantId, id);
    if (!unit) throw this.notFound();
    return unit;
  }

  async update(actor: AuthorityUnitActorContext, id: string, body: RawRecord): Promise<AuthorityUnit> {
    const parsed = parseUpdateUnitBody(body);
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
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

  private notFound(reason = "not_found", message = "Authority unit was not found."): AuthorityUnitError {
    return new AuthorityUnitError(404, "AUTHORITY_UNIT_NOT_FOUND", reason, message);
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate, mesmo padrão authority-credential.service.ts) ─────────────────
let defaultServicePromise: Promise<AuthorityUnitService> | undefined;

export function createMemoryAuthorityUnitService(): AuthorityUnitService {
  return new AuthorityUnitService(getMemoryAuthorityUnitRepository());
}

export async function createDefaultAuthorityUnitService(): Promise<AuthorityUnitService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuthorityUnitService();
  }
  defaultServicePromise ??= (async () => new AuthorityUnitService(await createPrismaAuthorityUnitRepository()))();
  return defaultServicePromise;
}

export function resetAuthorityUnitRuntimeForTests(): void {
  getMemoryAuthorityUnitRepository().reset();
  defaultServicePromise = undefined;
}
