import { env } from "../../config/env.js";
import {
  InMemorySupplierRepository,
  type SupplierRepository,
} from "./supplier.repository.js";
import type { Prisma } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import {
  accessScopeRequiredError,
  accessScopeTargetNotFoundError,
  buildSupplierVisibilityWhere,
  isManageableSupplierScope,
  supplierForbiddenError,
  supplierNotFoundError,
  type SupplierAccessScopeItem,
  type SupplierAccessScopeRecord,
  type SupplierActorAccess,
} from "./supplier-access-scope.js";
import {
  reconcileSupplierAccessScopes,
  type SupplierAccessUnit,
  type SupplierCommonUpdate,
  type SupplierUnitActor,
  type SupplierWriteProbes,
} from "./supplier-access-scope.repository.js";
import type {
  CreateSupplierInput,
  Supplier,
  SupplierActorContext,
  ListSupplierInput,
  ListSupplierResult,
} from "./supplier.types.js";
import {
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalAddress,
  parseOptionalCategory,
  parseOptionalDocument,
  parseOptionalEmail,
  parseOptionalNotes,
  parseOptionalPhone,
  parseOptionalSearch,
  parseOptionalStatus,
  parseRequiredUuid,
  parseWorkshopFlag,
  parseWorkshopSpecialties,
  readAccessScopesField,
  readOptionalBoolean,
} from "./supplier.validators.js";
import { SupplierError } from "./supplier.types.js";

// B-FROTA-COMPRAS fatia (a) — marcar/desmarcar oficina e editar especialidades exige a chave NOVA
// `suppliers:workshop`, que nasce BLOQUEADA (nenhum papel a recebe; concessão explícita por pessoa).
export const SUPPLIER_WORKSHOP_PERMISSION = "suppliers:workshop";

type RawRecord = Record<string, unknown>;

export class SupplierService {
  constructor(
    private readonly repository: SupplierRepository,
    private readonly probes: SupplierWriteProbes = {},
  ) {}

  // B-LEG-M09-03a-v — lista e total com o MESMO where de visibilidade (AND com os filtros).
  async list(actor: SupplierActorContext, query: RawRecord): Promise<ListSupplierResult> {
    const input: ListSupplierInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.withAccessUnit(actor, async (unit) => {
      const access = await unit.resolveAccess();
      const where: Prisma.SupplierWhereInput = {
        AND: [buildSupplierVisibilityWhere(actor, access), buildListFilters(input, actor.permissions.includes("suppliers:read"))],
      };
      const total = await unit.count(where);
      const items = await unit.findMany(where, { take: input.limit, skip: input.offset });
      return { items, total, limit: input.limit, offset: input.offset };
    });
  }

  async create(actor: SupplierActorContext, body: RawRecord): Promise<Supplier> {
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const { desired } = readAccessScopesField(body);
    const workshop = readWorkshopFields(actor, body);
    const isWorkshop = workshop.isWorkshop ?? false;
    const workshopSpecialties = workshop.specialties ?? [];
    assertWorkshopConsistency(isWorkshop, workshopSpecialties);
    const input: CreateSupplierInput = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      document: parseOptionalDocument(body.document),
      email: parseOptionalEmail(body.email),
      phone: parseOptionalPhone(body.phone),
      address: parseOptionalAddress(body.address),
      category: parseOptionalCategory(body.category),
      isWorkshop,
      workshopSpecialties,
      notes: parseOptionalNotes(body.notes),
      status: parseOptionalStatus(body.status) ?? "active",
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    return this.repository.withAccessUnit(actor, async (unit) => {
      // CA-F12-4 (linha 18 da tabela do dono): documento + um contato + escopo, para QUALQUER autor.
      const access = await unit.resolveAccess();
      if (!access.isLinkedDriver) {
        supplierScopeAlwaysRequired(desired);
        assertSupplierDocumentAndContact(input);
      }
      return createSupplierInUnit(unit, actor, input, desired, this.probes);
    });
  }

  async get(actor: SupplierActorContext, supplierId: string): Promise<Supplier> {
    const id = parseRequiredUuid(supplierId, "supplierId");
    return this.repository.withAccessUnit(actor, async (unit) => {
      const access = await unit.resolveAccess();
      const supplier = await findVisibleSupplierById(unit, actor, id, access);
      if (!supplier) throw supplierNotFoundError();
      const scope = await unit.resolveWriteScope();
      return { ...supplier, accessScopes: projectAccessScopes(access, scope, await unit.listLinks(id)) };
    });
  }

  // B-LEG-M09-03a-v — PATCH com OU sem accessScopes: trava do Supplier, visibilidade pelo builder
  // único DEPOIS da trava e ANTES de qualquer escrita (G1), alçada do array só por concessão explícita.
  async update(actor: SupplierActorContext, supplierId: string, body: RawRecord): Promise<Supplier> {
    const id = parseRequiredUuid(supplierId, "supplierId");
    const { hasAccessScopes, desired } = readAccessScopesField(body);
    const workshop = readWorkshopFields(actor, body);
    const common: SupplierCommonUpdate = compact({
      name: body.name === undefined ? undefined : parseName(body.name),
      document: parseOptionalDocument(body.document),
      email: parseOptionalEmail(body.email),
      phone: parseOptionalPhone(body.phone),
      address: parseOptionalAddress(body.address),
      category: parseOptionalCategory(body.category),
      notes: parseOptionalNotes(body.notes),
      status: parseOptionalStatus(body.status),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
    });
    return this.repository.withAccessUnit(actor, async (unit) => {
      await this.probes.beforeLock?.(id);
      const locked = await unit.lockSupplier(id);
      if (!locked) throw supplierNotFoundError();
      const access = await unit.resolveAccess();
      const visibleCurrent =
        (await unit.findFirst({ AND: [{ tenant_id: actor.tenantId, id }, buildSupplierVisibilityWhere(actor, access)] })) ?? null;
      const canWriteSupplier = visibleCurrent !== null;
      if (!canWriteSupplier) throw supplierNotFoundError();
      const isLinkedDriver = access.isLinkedDriver;
      if (isLinkedDriver && hasAccessScopes) throw supplierForbiddenError();
      const scope = await unit.resolveWriteScope();
      if (hasAccessScopes) await assertDesiredScopes(unit, scope, desired);
      if (hasAccessScopes) assertKeepsYardOrBranch(await unit.listLinks(id), scope, desired);
      const workshopChange = resolveWorkshopUpdate(visibleCurrent, workshop);
      Object.assign(common, workshopChange);
      let current: Supplier = visibleCurrent;
      if (Object.keys(common).length > 0) {
        current = await unit.updateSupplier(id, common, actor.userId);
        await this.probes.afterSupplierWrite?.();
      }
      const existing = await unit.listLinks(id);
      if (!hasAccessScopes) return { ...current, accessScopes: projectAccessScopes(access, scope, existing) };
      const result = await reconcileSupplierAccessScopes(unit, actor, id, scope, desired, existing, this.probes);
      if (result.activated + result.deactivated > 0) {
        await unit.recordScopeAudit(id, actor.userId, { activated: result.activated, deactivated: result.deactivated });
      }
      return { ...current, accessScopes: projectAccessScopes(access, scope, await unit.listLinks(id)) };
    });
  }
}

// ── Regras compartilhadas com os consumidores (abastecimento e ponte financeira) ─────────────────
// Sempre dentro de uma unidade (a mesma transação do chamador); nunca consulta só por tenant.

export async function findVisibleSupplierById(
  unit: SupplierAccessUnit,
  actor: SupplierUnitActor,
  supplierId: string,
  access?: SupplierActorAccess,
): Promise<Supplier | undefined> {
  const resolved = access ?? (await unit.resolveAccess());
  return unit.findFirst({ AND: [{ tenant_id: actor.tenantId, id: supplierId }, buildSupplierVisibilityWhere(actor, resolved)] });
}

export async function findVisibleSuppliersByDocument(
  unit: SupplierAccessUnit,
  actor: SupplierUnitActor,
  document: string,
): Promise<Supplier[]> {
  const access = await unit.resolveAccess();
  return unit.findMany({ AND: [{ tenant_id: actor.tenantId, document }, buildSupplierVisibilityWhere(actor, access)] });
}

// Regra ÚNICA de criação (rota /suppliers e cadastro rápido do financeiro, no tx do chamador).
export async function createSupplierInUnit(
  unit: SupplierAccessUnit,
  actor: SupplierUnitActor,
  input: CreateSupplierInput,
  desired: readonly SupplierAccessScopeItem[],
  probes: SupplierWriteProbes = {},
): Promise<Supplier> {
  const access = await unit.resolveAccess();
  // Q-VOLTA-03 = A: motorista (com ou sem prestador) nunca cria Supplier, com ou sem array.
  if (access.isLinkedDriver) throw supplierForbiddenError();
  const isLinkedDriver = access.isLinkedDriver;
  const explicitScope = await unit.resolveWriteScope();
  // ESCRITA-B-01 = A: interno restrito precisa de ≥1 vínculo gerenciável (omitido/[] → 422, nada criado).
  if (!isLinkedDriver && !explicitScope.organizationWide && desired.length === 0) throw accessScopeRequiredError();
  await assertDesiredScopes(unit, explicitScope, desired);
  const created = await unit.createSupplier(input);
  await probes.afterSupplierWrite?.();
  if (desired.length > 0) {
    const result = await reconcileSupplierAccessScopes(unit, actor, created.id, explicitScope, desired, [], probes);
    await unit.recordScopeAudit(created.id, actor.userId, { activated: result.activated, deactivated: 0 });
  }
  return { ...created, accessScopes: projectAccessScopes(access, explicitScope, await unit.listLinks(created.id)) };
}

// CA-F12-4: o escopo é OBRIGATÓRIO para QUALQUER autor (inclusive organização-inteira). Motorista nunca chega
// aqui (é barrado antes, com 403). Migração de teste M-32 neutraliza chamando `void supplierScopeAlwaysRequired(...)`.
// #1182: vínculo só de órgão (AUTHORITY) não basta — o prestador precisa de ao menos UM pátio ou filial.
export function supplierScopeAlwaysRequired(desired: readonly SupplierAccessScopeItem[]): void {
  if (desired.length === 0) throw accessScopeRequiredError();
  if (!desired.some((item) => item.type === "YARD" || item.type === "BRANCH")) throw yardOrBranchRequiredError();
}

// Prestador criado por outro caminho (cadastro rápido do título) nasce completo, pela mesma regra da rota.
export function assertNewSupplierComplete(
  input: Parameters<typeof assertSupplierDocumentAndContact>[0],
  desired: readonly SupplierAccessScopeItem[],
): void {
  if (desired.length === 0) {
    throw new SupplierError(422, "SUPPLIER_INVALID", "access_scope_required", "Fornecedor novo precisa de pelo menos um vínculo de pátio ou filial.");
  }
  supplierScopeAlwaysRequired(desired);
  assertSupplierDocumentAndContact(input);
}

// Edição: só conta o que muda. Quem TINHA pátio ou filial não pode ficar sem nenhum (o antigo que nunca teve segue
// editável). Os vínculos que o autor não gerencia permanecem e contam.
function assertKeepsYardOrBranch(
  existing: readonly SupplierAccessScopeRecord[],
  scope: EffectiveUserAccessScope,
  desired: readonly SupplierAccessScopeItem[],
): void {
  const active = existing.filter((link) => link.isActive);
  const isYardOrBranch = (item: SupplierAccessScopeItem) => item.type === "YARD" || item.type === "BRANCH";
  if (!active.some(isYardOrBranch)) return;
  const kept = active.filter((link) => !isManageableSupplierScope(scope, link));
  if (![...kept, ...desired].some(isYardOrBranch)) throw yardOrBranchRequiredError();
}

function yardOrBranchRequiredError(): SupplierError {
  return new SupplierError(
    422,
    "SUPPLIER_INVALID",
    "access_scope_requires_yard_or_branch",
    "O fornecedor precisa de pelo menos um vínculo de pátio ou filial.",
  );
}

// CA-F12-4 (linha 18 da tabela): documento + ao menos um contato (telefone ou e-mail) no cadastro do prestador.
export function assertSupplierDocumentAndContact(input: CreateSupplierInput): void {
  const missing: string[] = [];
  if (!input.document) missing.push("documento");
  if (!input.email && !input.phone) missing.push("contato (telefone ou e-mail)");
  if (missing.length > 0) {
    throw new SupplierError(
      422,
      "SUPPLIER_INVALID",
      "supplier_incomplete",
      `Fornecedor incompleto. Informe: ${missing.join(", ")}.`,
    );
  }
}

// Validação integral ANTES de mutar: alçada (403, sem revelar existência) e depois existência no tenant (404).
async function assertDesiredScopes(
  unit: SupplierAccessUnit,
  scope: EffectiveUserAccessScope,
  desired: readonly SupplierAccessScopeItem[],
): Promise<void> {
  if (!desired.every(item => isManageableSupplierScope(scope, item))) throw supplierForbiddenError();
  if (desired.length > 0 && !(await unit.targetsExist(desired))) throw accessScopeTargetNotFoundError();
}

// DTO por alcance: só vínculos ATIVOS; restrito vê só os gerenciáveis; motorista recebe [].
function projectAccessScopes(
  access: SupplierActorAccess,
  scope: EffectiveUserAccessScope,
  links: readonly SupplierAccessScopeRecord[],
): SupplierAccessScopeItem[] {
  if (access.isLinkedDriver) return [];
  const activeScopes = links.filter((link) => link.isActive).map((link) => ({ type: link.type, resourceId: link.resourceId }));
  return activeScopes.filter(item => isManageableSupplierScope(scope, item));
}

// ── Oficina (B-FROTA-COMPRAS fatia (a)) ─────────────────────────────────────────────────────────

type WorkshopFields = { readonly isWorkshop?: boolean; readonly specialties?: string[] };

// Campo presente (em camelCase ou snake_case) = intenção de mexer na oficina → exige a chave nova (403
// antes de qualquer leitura ou escrita). Ausente = omissão.
function readWorkshopFields(actor: SupplierActorContext, body: RawRecord): WorkshopFields {
  const flagKey = Object.hasOwn(body, "isWorkshop") ? "isWorkshop" : Object.hasOwn(body, "is_workshop") ? "is_workshop" : null;
  const specialtiesKey = Object.hasOwn(body, "workshopSpecialties")
    ? "workshopSpecialties"
    : Object.hasOwn(body, "workshop_specialties")
      ? "workshop_specialties"
      : null;
  if (flagKey === null && specialtiesKey === null) return {};
  if (!(actor.permissions as readonly string[]).includes(SUPPLIER_WORKSHOP_PERMISSION)) {
    throw new SupplierError(403, "SUPPLIER_FORBIDDEN", "workshop_permission_required", "Permission to manage workshops is required.");
  }
  return {
    ...(flagKey !== null ? { isWorkshop: parseWorkshopFlag(body[flagKey]) } : {}),
    ...(specialtiesKey !== null ? { specialties: parseWorkshopSpecialties(body[specialtiesKey]) } : {}),
  };
}

// Especialidade só existe em oficina (estado FINAL). Desmarcar a oficina sem lista limpa as especialidades.
function resolveWorkshopUpdate(current: Supplier, change: WorkshopFields): Partial<SupplierCommonUpdate> {
  if (change.isWorkshop === undefined && change.specialties === undefined) return {};
  const isWorkshop = change.isWorkshop ?? current.isWorkshop;
  const specialties = change.specialties ?? (isWorkshop ? [...current.workshopSpecialties] : []);
  assertWorkshopConsistency(isWorkshop, specialties);
  return { isWorkshop, workshopSpecialties: specialties };
}

function assertWorkshopConsistency(isWorkshop: boolean, specialties: readonly string[]): void {
  if (!isWorkshop && specialties.length > 0) {
    throw new SupplierError(
      422,
      "SUPPLIER_INVALID",
      "workshop_specialties_require_workshop",
      "Workshop specialties require the supplier to be marked as a workshop.",
    );
  }
}

// Quem só escolhe o fornecedor recebe id, nome e situação: a busca dele olha só o nome, senão o total revelaria o CPF/CNPJ.
function buildListFilters(input: ListSupplierInput, readsRecord: boolean): Prisma.SupplierWhereInput {
  return {
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            ...(readsRecord
              ? [
                  { document: { contains: input.search, mode: "insensitive" as const } },
                  { category: { contains: input.search, mode: "insensitive" as const } },
                ]
              : []),
          ],
        }
      : {}),
  };
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

const memoryRepository = new InMemorySupplierRepository();
let defaultServicePromise: Promise<SupplierService> | undefined;

export function createMemorySupplierService(probes: SupplierWriteProbes = {}): SupplierService {
  return new SupplierService(memoryRepository, probes);
}

export function getMemorySupplierRepositoryForTests(): InMemorySupplierRepository {
  return memoryRepository;
}

export async function createDefaultSupplierService(): Promise<SupplierService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemorySupplierService();
  }
  defaultServicePromise ??= createPrismaSupplierService();
  return defaultServicePromise;
}

export function resetSupplierRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaSupplierService(): Promise<SupplierService> {
  const { createPrismaSupplierRepository } = await import("./supplier-prisma.repository.js");
  const repository = await createPrismaSupplierRepository();
  return new SupplierService(repository);
}
