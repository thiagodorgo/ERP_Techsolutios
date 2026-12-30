import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import type { AuthenticatedActor } from "../../auth/types/auth.types.js";
import { env } from "../../../config/env.js";
import { withTenantRls } from "../../../database/rls.js";
import {
  USER_ACCESS_SCOPE_TYPES,
  isSamePerson,
  isSameScopeSet,
  scopesNotHeld,
  toPersistedScopeRow,
  type PersistedUserAccessScope,
  type UserAccessScopeEntry,
  type UserAccessScopeReader,
  type UserAccessScopeType,
} from "../access-scope/user-access-scope.js";
import {
  assertWriterCoversTarget,
  assertWriterMayGrant,
  assertWriterMayTouchTarget,
  assertWriterSeesTarget,
  readWriterAndTargetReach,
  writerManagesTarget,
} from "../access-scope/effective-reach.js";
import { assertNotLiveGroupManager } from "./group-manager-guard.js";
import { CoreSaasError } from "../types/core-saas.types.js";
import { assertScheduledExitAdminCoverage, assertTargetBelowActor, countOtherActiveOrgWideAdmins, lastOrgWideAdminError, permissionKeysByRole } from "./tenant-admin-guard.js";

// B-LEG-M09-02 — escrita/leitura do escopo de acesso do usuário (tabela user_access_scopes, linha-por-tipo,
// já existente). A LEITURA efetiva (resolveActorAccessScope/resolveUserAccessScope) já existe em
// access-scope/user-access-scope.ts; este serviço entrega a SUPERFÍCIE de configuração (GET/PUT
// /users/:userId/access-scope sob users.manage) e o store memory×prisma pelo env-gate da casa.
// PUT SUBSTITUI o conjunto inteiro (deleteMany+createMany numa tx — linha-por-tipo). Sem linhas ⇒ o
// resolvedor devolve Sets VAZIOS (fail-closed — nunca organizationWide; T-020).

export { toPersistedScopeRow };
export type { UserAccessScopeEntry };

type ScopeEditors = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly actorRoles: readonly string[];
  readonly targetIds: readonly string[];
};

export interface UserAccessScopeStore extends UserAccessScopeReader {
  scopeEditors(input: ScopeEditors): Promise<ReadonlySet<string>>;
  replace(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly actor?: AuthenticatedActor;
    readonly actorUserId: string;
    // Os perfis da sessão de quem age. Ausentes é fluxo interno, sem régua de cargo. A memória não os usa.
    readonly actorRoles?: readonly string[];
    readonly scopes: readonly UserAccessScopeEntry[];
    readonly expectedScopes?: readonly UserAccessScopeEntry[] | null;
  }): Promise<readonly PersistedUserAccessScope[]>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Payload do PUT: `{ scopes: [{ scope_type, resource_id? }] }` (aceita também camelCase). ORGANIZATION não
// leva recurso; os demais tipos EXIGEM resource_id UUID. Inválido ⇒ 422 (CoreSaasError).
export function parseUserAccessScopesPayload(body: Record<string, unknown>): readonly UserAccessScopeEntry[] {
  const raw = body.scopes;
  if (!Array.isArray(raw)) {
    throw new CoreSaasError(422, "USER_ACCESS_SCOPE_INVALID", "scopes_required", "scopes must be an array.");
  }
  const entries: UserAccessScopeEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      throw new CoreSaasError(422, "USER_ACCESS_SCOPE_INVALID", "scope_invalid", "Each scope must be an object.");
    }
    const record = item as Record<string, unknown>;
    const scopeType = record.scope_type ?? record.scopeType;
    if (typeof scopeType !== "string" || !(USER_ACCESS_SCOPE_TYPES as readonly string[]).includes(scopeType)) {
      throw new CoreSaasError(
        422,
        "USER_ACCESS_SCOPE_INVALID",
        "scope_type_invalid",
        `scope_type must be one of ${USER_ACCESS_SCOPE_TYPES.join(", ")}.`,
      );
    }
    const resourceId = record.resource_id ?? record.resourceId ?? null;
    if (scopeType === "ORGANIZATION") {
      if (resourceId !== null && resourceId !== undefined) {
        throw new CoreSaasError(
          422,
          "USER_ACCESS_SCOPE_INVALID",
          "organization_scope_resource_forbidden",
          "ORGANIZATION scope must not carry a resource id.",
        );
      }
      entries.push({ scopeType: "ORGANIZATION", resourceId: null });
      continue;
    }
    if (typeof resourceId !== "string" || !UUID_RE.test(resourceId.trim())) {
      throw new CoreSaasError(
        422,
        "USER_ACCESS_SCOPE_INVALID",
        "resource_id_required",
        `${scopeType} scope requires a resource_id UUID.`,
      );
    }
    entries.push({ scopeType: scopeType as UserAccessScopeType, resourceId: resourceId.trim() });
  }
  return entries;
}

export function toUserAccessScopeEntry(row: PersistedUserAccessScope): UserAccessScopeEntry {
  if (row.scope_type === "ORGANIZATION") return { scopeType: "ORGANIZATION", resourceId: null };
  if (row.scope_type === "BRANCH") return { scopeType: "BRANCH", resourceId: row.branch_id ?? null };
  if (row.scope_type === "YARD") return { scopeType: "YARD", resourceId: row.yard_id ?? null };
  if (row.scope_type === "TEAM") return { scopeType: "TEAM", resourceId: row.team_id ?? null };
  if (row.scope_type === "AUTHORITY") return { scopeType: "AUTHORITY", resourceId: row.jurisdiction_profile_id ?? null };
  if (row.scope_type === "YARD_GROUP") return { scopeType: "YARD_GROUP", resourceId: row.yard_group_id ?? null };
  throw new CoreSaasError(422, "USER_ACCESS_SCOPE_INVALID", "scope_type_invalid", "Unsupported scope type.");
}

// undefined is reserved for internal operations that do not replace an editor's draft.
function assertScopeSnapshot(
  expected: readonly UserAccessScopeEntry[] | null | undefined,
  held: readonly UserAccessScopeEntry[],
): void {
  if (expected === null) {
    throw new CoreSaasError(428, "PRECONDITION_REQUIRED", "user_access_scope_snapshot_required", "Read the access scope before replacing it.");
  }
  if (expected !== undefined && !isSameScopeSet(expected, held)) {
    throw new CoreSaasError(409, "CONFLICT", "user_access_scope_stale", "The access scope changed after it was read.");
  }
}

// ── InMemory (dev/test) ────────────────────────────────────────────────────────────────────────────────────────
type MemoryRow = PersistedUserAccessScope & {
  readonly id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly created_by: string;
  readonly updated_by: string;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export class InMemoryUserAccessScopeStore implements UserAccessScopeStore {
  private readonly rows: MemoryRow[] = [];

  async listByUserForTenant(userId: string, tenantId: string): Promise<readonly PersistedUserAccessScope[]> {
    // MESMA ordenação do store Prisma (orderBy scope_type asc, created_at asc) — paridade memory×prisma.
    return this.rows
      .filter((row) => row.tenant_id === tenantId && row.user_id === userId)
      .slice()
      .sort((left, right) => left.scope_type.localeCompare(right.scope_type) || left.created_at.getTime() - right.created_at.getTime());
  }

  async scopeEditors(input: ScopeEditors): Promise<ReadonlySet<string>> {
    return new Set(input.targetIds);
  }

  async replace(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly actor?: AuthenticatedActor;
    readonly actorUserId: string;
    readonly scopes: readonly UserAccessScopeEntry[];
    readonly expectedScopes?: readonly UserAccessScopeEntry[] | null;
  }): Promise<readonly PersistedUserAccessScope[]> {
    if (input.expectedScopes !== undefined) {
      // Compare and replace synchronously, without yielding between them.
      const held = this.rows.filter((row) => row.tenant_id === input.tenantId && row.user_id === input.userId);
      assertScopeSnapshot(input.expectedScopes, held.map(toUserAccessScopeEntry));
    }
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      const row = this.rows[index];
      if (row && row.tenant_id === input.tenantId && row.user_id === input.userId) this.rows.splice(index, 1);
    }
    const now = new Date();
    for (const scope of input.scopes) {
      this.rows.push({
        id: randomUUID(),
        tenant_id: input.tenantId,
        user_id: input.userId,
        ...toPersistedScopeRow(scope),
        created_by: input.actorUserId,
        updated_by: input.actorUserId,
        created_at: now,
        updated_at: now,
      });
    }
    return this.listByUserForTenant(input.userId, input.tenantId);
  }

  reset(): void {
    this.rows.length = 0;
  }
}

const scopeRoleAssignments = {
  select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } },
} satisfies Prisma.User$role_assignmentsArgs;

const scopeGrants = {
  where: { revoked_at: null },
  select: { effect: true, permission: { select: { key: true } } },
} satisfies Prisma.User$permission_grantsArgs;

type ScopeHierarchyUser = Prisma.UserGetPayload<{
  select: { role_assignments: typeof scopeRoleAssignments; permission_grants: typeof scopeGrants };
}>;

function scopeHierarchy(
  input: { readonly actorUserId: string; readonly actorRoles?: readonly string[]; readonly userId: string },
  target: ScopeHierarchyUser | null,
  actor: ScopeHierarchyUser | undefined,
  changesReach: boolean,
  targetWithinActorReach: boolean,
): Parameters<typeof assertTargetBelowActor>[0] {
  return {
    actorRoles: input.actorRoles,
    isSelf: isSamePerson(input.actorUserId, input.userId),
    currentRoles: target?.role_assignments.map(({ role }) => role.key) ?? [],
    heldPermissionKeys: [
      ...(target?.role_assignments ?? []).flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key)),
      ...(target?.permission_grants ?? []).filter(({ effect }) => effect === "allow").map(({ permission }) => permission.key),
    ],
    changesName: false,
    changesStatus: false,
    nextRoles: undefined,
    changesReach,
    actorHeldPermissionKeys: actor ? permissionKeysByRole([{
      ...actor,
      permission_grants: actor.permission_grants.filter(({ effect }) => effect === "deny"),
    }]) : [],
    targetWithinActorReach,
  };
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
// SUBSTITUIÇÃO numa tx sob RLS (deleteMany+createMany). created_by/updated_by são NOT NULL FK → o ator.
export class PrismaUserAccessScopeStore implements UserAccessScopeStore {
  constructor(private readonly prismaClient: PrismaClient) {}

  async scopeEditors(input: ScopeEditors): Promise<ReadonlySet<string>> {
    if (input.targetIds.length === 0) return new Set();
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const targets = new Set(input.targetIds);
      const people = await tx.user.findMany({
        where: {
          tenant_id: input.tenantId,
          id: { in: [...new Set([...targets, input.actorUserId].filter((id) => UUID_RE.test(id)))] },
        },
        select: { id: true, role_assignments: scopeRoleAssignments, permission_grants: scopeGrants },
      });
      const actor = people.find(({ id }) => isSamePerson(id, input.actorUserId));
      const allowed = new Set<string>();
      for (const target of people) {
        if (!targets.has(target.id)) continue;
        try {
          assertTargetBelowActor(scopeHierarchy({ ...input, userId: target.id }, target, actor, true, true));
          allowed.add(target.id);
        } catch (error) {
          if (!(error instanceof CoreSaasError && error.reason === "target_not_manageable")) throw error;
        }
      }
      return allowed;
    });
  }

  async listByUserForTenant(userId: string, tenantId: string): Promise<readonly PersistedUserAccessScope[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      tx.userAccessScope.findMany({
        where: { tenant_id: tenantId, user_id: userId },
        orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
      }),
    );
  }

  async replace(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly actor?: AuthenticatedActor;
    readonly actorUserId: string;
    readonly actorRoles?: readonly string[];
    readonly scopes: readonly UserAccessScopeEntry[];
    readonly expectedScopes?: readonly UserAccessScopeEntry[] | null;
  }): Promise<readonly PersistedUserAccessScope[]> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      // B-DEVADMUNICO-2412 (item 1-2) — a mesma trava da organização do updateUser, ANTES da linha da pessoa: duas
      // reduções de dois administradores diferentes ao mesmo tempo ficam em fila, e o segundo já relê o que o primeiro
      // gravou. Sem ela, cada um veria o outro como ainda org-wide e os dois se reduziriam juntos.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${input.tenantId}::uuid FOR NO KEY UPDATE`;
      // B-LEG-M03-03r — serializa a troca com os atos de cobrança, que leem as concessões com o usuário FOR SHARE:
      // ou a troca confirma antes e o ato já a vê, ou ela espera o ato terminar. FOR NO KEY UPDATE não conflita com
      // o FOR KEY SHARE das FKs (created_by/updated_by), então duas trocas cruzadas não se travam.
      await tx.$queryRaw`
        SELECT id FROM users WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.userId}::uuid FOR NO KEY UPDATE /* recorte-patio-03r scope-replace */
      `;
      // B-DEPLOY-ACESSOS-INICIAIS (F6) — a rota já recusou; aqui a conta é refeita sob a trava, para a troca que chegou antes.
      const writerAndTarget = { tenantId: input.tenantId, actorUserId: input.actorUserId, targetUserId: input.userId };
      const reach = await readWriterAndTargetReach(tx, writerAndTarget);
      // B-DEVADMUNICO-2412 (item 4) — a recusa do próprio alcance vale DENTRO da transação, com o alcance lido DEPOIS
      // da trava. A conferência da rota lê o alcance ANTES da trava; numa corrida, um administrador recém-restringido
      // a um pátio apagaria o próprio pátio (scopes: []) e voltaria a valer como empresa inteira (o fallback de
      // administrador sem linha gravada). Aqui a comparação é com o alcance gravado sob a trava.
      if (reach !== undefined && isSamePerson(input.actorUserId, input.userId) && !reach.writer.organizationWide) {
        throw new CoreSaasError(403, "FORBIDDEN", "own_scope_forbidden", "A restricted user cannot change their own access scope.");
      }
      assertWriterMayTouchTarget(reach, input.userId);
      assertWriterSeesTarget(reach, input.userId);
      // B-USUARIOS-POR-PATIO — o que a pessoa tem AGORA, lido depois da trava: o que saiu enquanto o pedido esperava volta a
      // contar como dado novo.
      const held = await tx.userAccessScope.findMany({ // USR-PATIO:gravado-sob-a-trava
        where: { tenant_id: input.tenantId, user_id: input.userId },
        orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
      });
      const heldEntries = held.map(toUserAccessScopeEntry);
      const sameSet = isSameScopeSet(input.scopes, heldEntries);
      // Mudar o alcance segue a régua do cargo da edição, com a mesma exceção do gestor de unidade.
      const people = await tx.user.findFirst({
        where: { id: input.userId, tenant_id: input.tenantId },
        select: {
          status: true,
          role_assignments: scopeRoleAssignments,
          permission_grants: scopeGrants,
          tenant: {
            select: {
              users: {
                where: { id: { in: UUID_RE.test(input.actorUserId) ? [input.actorUserId] : [] } },
                select: {
                  role_assignments: scopeRoleAssignments,
                  permission_grants: scopeGrants,
                },
              },
            },
          },
        },
      });
      const cargo = scopeHierarchy(input, people, people?.tenant.users[0], !sameSet, writerManagesTarget(reach)); // USR-PATIO:mesmo-conjunto
      assertTargetBelowActor(cargo); // USR-PATIO:cargo-no-alcance
      // Manter não é dar: só se confere o que a pessoa ainda não tem.
      assertWriterMayGrant(reach, scopesNotHeld(input.scopes, heldEntries)); // USR-PATIO:manter-nao-e-dar
      // B-FECHA-CADASTROS-USUARIO — departamento (equipe administrativa) não é escopo de acesso. O tipo NÃO entra no
      // WHERE: filtrada no SQL, a equipe que um PATCH em voo está mudando ainda apareceria como operacional e passaria
      // sem trava; sem o filtro, o FOR SHARE espera o PATCH e devolve o tipo confirmado. Equipe de outra organização
      // não aparece e segue o caminho do UUID inexistente. Antes do deleteMany: a recusa não apaga o escopo vigente.
      const teamIds = input.scopes.flatMap((scope) => (scope.scopeType === "TEAM" && scope.resourceId ? [scope.resourceId] : []));
      if (teamIds.length > 0) {
        const teams = await tx.$queryRaw<Array<{ id: string; type: string }>>`
          SELECT id, type FROM teams WHERE tenant_id = ${input.tenantId}::uuid AND id = ANY(${teamIds}::uuid[]) ORDER BY id FOR SHARE /* fecha-cadusu team-type */
        `;
        const administrativeTeamIds = teams.filter((team) => team.type === "administrative").map((team) => team.id);
        if (administrativeTeamIds.length > 0) {
          throw new CoreSaasError(422, "USER_ACCESS_SCOPE_INVALID", "team_scope_administrative", "TEAM scope requires an operational team.");
        }
      }
      // F8 — grupo inexistente, de outra organização ou desativado: a MESMA recusa, sem gravar (falha fechada). Vale
      // sobre os grupos NOVOS (que a pessoa ainda não tem): manter um grupo já gravado continua não sendo dar.
      const newYardGroupIds = scopesNotHeld(input.scopes, heldEntries)
        .flatMap((scope) => (scope.scopeType === "YARD_GROUP" && scope.resourceId ? [scope.resourceId] : []));
      if (newYardGroupIds.length > 0) {
        const found = await tx.yardGroup.count({ where: { tenant_id: input.tenantId, id: { in: newYardGroupIds }, active: true } });
        if (found < newYardGroupIds.length) {
          throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "scope_not_available", "O grupo de pátios indicado não está disponível nesta organização.");
        }
      }
      assertScopeSnapshot(input.expectedScopes, heldEntries);
      if (sameSet) return held;
      const isActiveAdmin = people?.status === "active" && cargo.currentRoles.includes("tenant_admin");
      // O reenvio de uma conta antiga sem linhas já retornou acima.
      if (isActiveAdmin && input.scopes.length === 0) {
        throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "access_scope_required", "An active administrator must retain an explicit access scope.");
      }
      // B-DEVADMUNICO-2412 (item 1-2) — a troca que tira do alvo o cargo de administrador ATIVO com a empresa inteira
      // só passa se sobrar OUTRO administrador ativo com a empresa inteira. Acontece antes do deleteMany: a recusa não
      // apaga o alcance vigente.
      const nextOrgWide = input.scopes.length === 0 || input.scopes.some((scope) => scope.scopeType === "ORGANIZATION");
      const removesOrgWideAdmin =
        isActiveAdmin &&
        reach !== undefined &&
        reach.target.organizationWide &&
        !nextOrgWide;
      if (removesOrgWideAdmin && (await countOtherActiveOrgWideAdmins(tx, input.tenantId, input.userId)) === 0) {
        throw lastOrgWideAdminError();
      }
      const writer = { ...writerAndTarget, actor: input.actor, actorRoles: input.actorRoles };
      await assertNotLiveGroupManager(tx, writer);
      if (removesOrgWideAdmin) {
        await assertScheduledExitAdminCoverage(tx, input.tenantId, [input.userId]);
      }
      await tx.userAccessScope.deleteMany({ where: { tenant_id: input.tenantId, user_id: input.userId } });
      if (input.scopes.length > 0) {
        await tx.userAccessScope.createMany({
          data: input.scopes.map((scope) => ({
            tenant_id: input.tenantId,
            user_id: input.userId,
            ...toPersistedScopeRow(scope),
            created_by: input.actorUserId,
            updated_by: input.actorUserId,
          })),
        });
      }
      // B-DEPLOY-ACESSOS-INICIAIS (F6) — conferir o alcance efetivo que sobrou, inclusive o da filial do cadastro.
      await assertWriterCoversTarget(tx, writerAndTarget);
      return tx.userAccessScope.findMany({
        where: { tenant_id: input.tenantId, user_id: input.userId },
        orderBy: [{ scope_type: "asc" }, { created_at: "asc" }],
      });
    });
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate) ────────────────────────────────────────────────────────────────
const memoryStore = new InMemoryUserAccessScopeStore();
let prismaStorePromise: Promise<PrismaUserAccessScopeStore> | undefined;

export function getMemoryUserAccessScopeStoreForTests(): InMemoryUserAccessScopeStore {
  return memoryStore;
}

export async function createDefaultUserAccessScopeStore(): Promise<UserAccessScopeStore> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return memoryStore;
  prismaStorePromise ??= (async () => {
    const { prisma } = await import("../../../database/prisma.js");
    return new PrismaUserAccessScopeStore(prisma);
  })();
  return prismaStorePromise;
}

export function resetUserAccessScopeRuntimeForTests(): void {
  memoryStore.reset();
  prismaStorePromise = undefined;
}
