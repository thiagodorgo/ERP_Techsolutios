// B-ASS-09 (F5) — grupo econômico e vínculo de organização a grupo no Prisma (caminho de produção).
//
// `economic_groups` é GLOBAL: sem GUC. `economic_group_members` é DA ORGANIZAÇÃO, sob RLS FORCE: toda leitura e escrita
// passa por `forEachTenantRls` (`src/database/rls.ts`), que troca o GUC `app.current_tenant_id` como 1ª instrução de cada
// volta, numa transação só. Sob o papel de runtime NOSUPERUSER NOBYPASSRLS, sem o GUC a política devolve zero linhas e
// recusa a escrita; a leitura ainda passa pelo canário `assertRowsBelongToTenant`.
//
// Uma troca de vínculos (`applyMembershipChanges`) é uma transação: os fechamentos antes das aberturas, organização por
// organização. A exclusão da M6 é a última palavra sobre "dois grupos no mesmo dia": o SQLSTATE 23P01 vira
// `MembershipConflictError` (a rota responde 409 `membership_conflict`) e a transação inteira volta. O impasse na checagem
// dessa mesma exclusão (40P01) tem o mesmo destino (J-566, C2-1). O dublê em memória (`economic-groups.repository.ts`)
// lança os mesmos erros para as mesmas entradas.

import type { Prisma, PrismaClient } from "@prisma/client";

import { assertRowsBelongToTenant, forEachTenantRls, setTenantRlsContext } from "../../../database/rls.js";
import { endMembershipExitGrants } from "../../core-saas/services/grant-group-guard.js";
import { lockEconomicGroup } from "./economic-group-manager-origin.js";
import { planMembershipReplacement } from "./economic-groups.service.js";
import { assertGroupManagerOriginRemains, assertMembershipExitAdminCoverage, lockGroupExitMemberships, projectGroupExit } from "./group-exit.projection.js";
import { completeInitialManagerAccess, managerAccessPending } from "./economic-group-manager-access.js";
import { createManagerMark, lockGroupTenants, PrismaEconomicGroupManagersRepository, resolvePlatformTenantId } from "./economic-group-managers.prisma.js";
import { readGroupAccounts, requireEligibleFirstAccount } from "./first-group-account.js";
import { membershipAuditBuilder, trailMetadata } from "../overview/overview.trail.js";
import { SubscriptionBillingError } from "../plans/plan-types.js";
import { GroupManagerRepositoryError, PLATFORM_ORGANIZATION_SLUG } from "./economic-group-managers.repository.js";
import {
  assertAuditTenants,
  GroupNameCheckError,
  GroupNameTakenError,
  MembershipAuditTenantError,
  MembershipConflictError,
  MembershipNotFoundError,
  MembershipRangeError,
  type CloseMembershipRecord,
  type CreateGroupRecord,
  type CreateGroupWithManagerRecord,
  type EconomicGroup,
  type EconomicGroupMembership,
  type EconomicGroupsRepository,
  managerSummary,
  tenantInAnotherGroup,
  type MembershipAuditEvent,
  type MembershipChanges,
  type MembershipChangesResult,
  type OpenMembershipRecord,
  type UpdateGroupRecord,
} from "./economic-groups.repository.js";

const MEMBERS_TABLE = "economic_group_members";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Os SQLSTATE da corrida de troca de grupo, que viram `MembershipConflictError` (409 `membership_conflict`):
 * - `23P01`: a EXCLUDE `economic_group_members_no_overlap` recusou o vínculo que cruzaria outro;
 * - `40P01`: impasse NA CHECAGEM dessa mesma EXCLUDE. Dois INSERT conflitantes da mesma organização gravam a tupla no
 *   índice GiST e cada um espera a transação do outro ("ShareLock on transaction … while checking exclusion constraint");
 *   o detector aborta um. Medido na J-566 (C2-1): 5 em 30 no T-GRP-db-1 e 3 em 2000 sem barreira.
 * Nos dois, outra troca da mesma organização chegou antes e a transação inteira voltou: o cliente lê de novo e repete.
 * Nenhum texto do driver sobe.
 */
const MEMBERSHIP_CONFLICT_STATES: ReadonlySet<string> = new Set(["23P01", "40P01"]);
/** SQLSTATE: 5 caracteres de dígito ou maiúscula. O código do Prisma (P1xxx a P6xxx) não é SQLSTATE; o P0xxx do PL/pgSQL é. */
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const PRISMA_CODE_PATTERN = /^P[1-9][0-9]{3}$/;

type GroupRow = {
  readonly id: string;
  readonly name: string;
  readonly notes: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
};

type MembershipRow = {
  readonly id: string;
  readonly tenant_id: string;
  readonly group_id: string;
  readonly valid_from: Date;
  readonly valid_to: Date | null;
  readonly created_by: string | null;
  readonly closed_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export class PrismaEconomicGroupsRepository implements EconomicGroupsRepository {
  constructor(private readonly client: PrismaClient) {}

  async createGroup(input: CreateGroupRecord): Promise<EconomicGroup> {
    try {
      const row = await this.client.economicGroup.create({
        data: { name: input.name, notes: input.notes, created_by: actorColumn(input.createdBy), updated_by: actorColumn(input.createdBy) },
      });
      return mapGroup(row);
    } catch (error) {
      throw mapGroupError(error);
    }
  }

  async createGroupWithManager(input: CreateGroupWithManagerRecord) {
    try {
      const { group, managerId } = await this.client.$transaction(async (tx) => {
        const { group, members } = await createGroupAndMembership(tx, input);
        const origin = requireEligibleFirstAccount(await readGroupAccounts(tx, members));
        for (const { tenant } of members) {
          await setTenantRlsContext(tx, tenant.id);
          await writeAuditInTx(tx, membershipAuditBuilder({
            kind: "joined", tenantId: tenant.id, groupId: group.id, validFrom: input.today,
            validTo: null, actorId: input.createdBy,
          }));
        }
        const platformTenantId = await resolvePlatformTenantId(tx);
        const manager = await createManagerMark(tx, { platformTenantId, groupId: group.id, origin, actorId: actorColumn(input.createdBy) });
        await tx.platformAuditLog.create({
          data: {
            action: "economic_group.created", entity: "economic_group", entity_id: group.id,
            actor_user_id: actorColumn(input.createdBy), tenant_id: null,
            metadata: trailMetadata({ actor_user_id: input.createdBy, group_id: group.id }),
          },
        });
        return { group, managerId: manager.id };
      }, { maxWait: 30_000, timeout: 60_000 });
      return { ...mapGroup(group), managerId };
    } catch (error) {
      throw mapGroupError(mapMembershipError(error, null));
    }
  }

  completeInitialManagerAccess(groupId: string, managerId: string, today: string) {
    return completeInitialManagerAccess(this.client, groupId, managerId, today);
  }

  async getManagerSummary(groupId: string, today: string) {
    try {
      const managers = await new PrismaEconomicGroupManagersRepository(this.client).list(groupId, today);
      return managerSummary(managers);
    } catch (cause) {
      if (cause instanceof GroupManagerRepositoryError && cause.reason === "platform_organization_missing") return null;
      throw cause;
    }
  }

  getManagerAccessPending(groupId: string, today: string) {
    return managerAccessPending(this.client, groupId, today);
  }

  async nominateIfFirst(groupId: string, today: string, pair: { tenantId: string; userId: string }, actorUserId: string) {
    return new PrismaEconomicGroupManagersRepository(this.client).nominateIfFirst({ groupId, today, actorUserId }, pair);
  }

  async getGroup(id: string): Promise<EconomicGroup | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const row = await this.client.economicGroup.findUnique({ where: { id } });
    return row ? mapGroup(row) : null;
  }

  async listGroups(): Promise<EconomicGroup[]> {
    const rows = await this.client.economicGroup.findMany({ where: { deleted_at: null }, orderBy: { name: "asc" } });
    return rows.map(mapGroup);
  }

  async updateGroup(id: string, patch: UpdateGroupRecord): Promise<EconomicGroup | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const existing = await this.client.economicGroup.findUnique({ where: { id } });
    if (!existing) return null;
    try {
      const row = await this.client.economicGroup.update({
        where: { id },
        data: {
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.notes === undefined ? {} : { notes: patch.notes }),
          updated_by: actorColumn(patch.updatedBy),
        },
      });
      return mapGroup(row);
    } catch (error) {
      throw mapGroupError(error);
    }
  }

  async softDeleteGroup(id: string, actorId: string | null, at: Date): Promise<EconomicGroup | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const existing = await this.client.economicGroup.findUnique({ where: { id } });
    if (!existing) return null;
    const row = await this.client.economicGroup.update({
      where: { id },
      data: { deleted_at: existing.deleted_at ?? at, updated_by: actorColumn(actorId) },
    });
    return mapGroup(row);
  }

  async listMembershipsOfTenants(tenantIds: readonly string[]): Promise<EconomicGroupMembership[]> {
    return forEachTenantRls(this.client, uniqueSorted(tenantIds), async (tx, tenantId) => {
      const rows = await tx.economicGroupMember.findMany({ where: { tenant_id: tenantId }, orderBy: { valid_from: "asc" } });
      const memberships = rows.map(mapMembership);
      assertRowsBelongToTenant(memberships, tenantId, MEMBERS_TABLE);
      return memberships;
    });
  }

  async applyMembershipChanges(changes: MembershipChanges): Promise<MembershipChangesResult> {
    assertAuditTenants(changes);
    type Applied = { readonly kind: "closed" | "opened"; readonly index: number; readonly row: EconomicGroupMembership };
    let applied: Applied[];
    try {
      applied = await this.client.$transaction(async (tx) => {
        let planned = changes;
        let endedGrants: Awaited<ReturnType<typeof assertMembershipExitAdminCoverage>> = [];
        const groupIdsToLock = changes.replacement
          ? [changes.replacement.groupId]
          : uniqueSorted(changes.opens.map(({ groupId }) => groupId));
        for (const groupId of groupIdsToLock) {
          try {
            await lockEconomicGroup(tx, groupId);
          } catch (error) {
            if (error instanceof GroupManagerRepositoryError && error.reason === "group_not_found") throw new MembershipConflictError(null);
            throw error;
          }
        }
        if (changes.replacement) {
          const { groupId, today, tenantIds, auditFor } = changes.replacement;
          const locked = await lockGroupExitMemberships(tx, groupId, today, tenantIds);
          const { closes, opens } = planMembershipReplacement(locked.before, changes.replacement);
          planned = { closes, opens, audit: auditFor(closes, opens) };
          assertAuditTenants(planned);
          if (closes.length === 0 && opens.length === 0) return [];
          const projection = projectGroupExit(locked, planned);
          await assertGroupManagerOriginRemains(tx, projection);
          if (closes.length > 0) endedGrants = await assertMembershipExitAdminCoverage(tx, projection);
        }

        const tenants = uniqueSorted([...planned.closes.map((close) => close.tenantId), ...planned.opens.map((open) => open.tenantId)]);
        const out: Applied[] = [];
        for (const tenantId of tenants) {
          await setTenantRlsContext(tx, tenantId);
          const tenantStart = out.length;
          try {
            for (const [index, close] of indexed(planned.closes, tenantId)) {
              const updated = await tx.economicGroupMember.updateMany({
                where: { id: close.membershipId, tenant_id: tenantId },
                data: { valid_to: dateColumn(close.validTo), closed_by: actorColumn(close.closedBy) },
              });
              if (updated.count !== 1) throw new MembershipNotFoundError(close.membershipId);
              const row = await tx.economicGroupMember.findFirst({ where: { id: close.membershipId, tenant_id: tenantId } });
              out.push({ kind: "closed", index, row: mapMembership(row!) });
            }
            for (const [index, open] of indexed(planned.opens, tenantId)) {
              const row = await openMembership(tx, open);
              out.push({ kind: "opened", index, row: mapMembership(row) });
            }
            for (const event of planned.audit ?? []) {
              if (event.tenantId === tenantId) await writeAuditInTx(tx, event);
            }
          } catch (error) {
            throw mapMembershipError(error, tenantId);
          }
          assertRowsBelongToTenant(out.slice(tenantStart).map((item) => item.row), tenantId, MEMBERS_TABLE);
        }
        await endMembershipExitGrants(tx, endedGrants);
        return out;
      }, { maxWait: 30_000, timeout: 60_000 });
    } catch (error) {
      throw mapMembershipError(error, null);
    }
    const pick = (kind: Applied["kind"]): EconomicGroupMembership[] =>
      applied
        .filter((item) => item.kind === kind)
        .sort((a, b) => a.index - b.index)
        .map((item) => item.row);
    return { closed: pick("closed"), opened: pick("opened") };
  }
}

async function createGroupAndMembership(tx: Prisma.TransactionClient, input: CreateGroupWithManagerRecord) {
  const { tenantIds, today, createdBy } = input;
  if (tenantIds.some((id) => !UUID_PATTERN.test(id))) {
    throw new SubscriptionBillingError(404, "NOT_FOUND", "tenant_not_found", "Organização não encontrada.");
  }
  const group = await tx.economicGroup.create({
    data: { name: input.name, notes: input.notes, created_by: actorColumn(createdBy), updated_by: actorColumn(createdBy) },
  });
  const tenants = await lockGroupTenants(tx, tenantIds);
  if (tenants.length !== tenantIds.length) {
    throw new SubscriptionBillingError(404, "NOT_FOUND", "tenant_not_found", "Organização não encontrada.");
  }
  if (tenants.some((tenant) => tenant.slug === PLATFORM_ORGANIZATION_SLUG)) {
    throw new SubscriptionBillingError(422, "SUBSCRIPTION_BILLING_INVALID", "platform_organization", "A organização da plataforma não entra em grupo.");
  }

  const memberSince = dateColumn(today);
  const conflicts: string[] = [];
  for (const tenant of tenants) {
    await setTenantRlsContext(tx, tenant.id);
    const existing = await tx.economicGroupMember.findFirst({
      where: { tenant_id: tenant.id, OR: [{ valid_to: null }, { valid_to: { gt: memberSince } }] },
      select: { id: true },
    });
    if (existing) conflicts.push(tenant.id);
  }
  if (conflicts.length > 0) throw tenantInAnotherGroup(tenantIds.filter((id) => conflicts.includes(id)));

  for (const tenant of tenants) {
    await setTenantRlsContext(tx, tenant.id);
    await openMembership(tx, { tenantId: tenant.id, groupId: group.id, validFrom: today, createdBy });
  }
  return { group, members: tenants.map((tenant) => ({ tenant, memberSince })) };
}

function openMembership(tx: Prisma.TransactionClient, open: OpenMembershipRecord) {
  return tx.economicGroupMember.create({
    data: {
      tenant_id: open.tenantId,
      group_id: open.groupId,
      valid_from: dateColumn(open.validFrom),
      created_by: actorColumn(open.createdBy),
    },
  });
}

/** A linha de `audit_logs` da organização dentro do `tx` da troca (molde `statement.prisma-runtime.ts`, `writeAuditInTx`). */
async function writeAuditInTx(tx: Prisma.TransactionClient, event: MembershipAuditEvent): Promise<void> {
  const [{ EnterpriseAuditLogService }, { AuditLogRepository }] = await Promise.all([
    import("../../core-saas/audit/audit-log.service.js"),
    import("../../core-saas/repositories/audit-log.repository.js"),
  ]);
  await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
    tenantId: event.tenantId,
    actorId: actorColumn(event.actorId),
    actorType: event.actorId === null ? "system" : "user",
    action: event.action,
    resourceType: "economic_group",
    resourceId: event.entityId,
    metadata: event.metadata,
  });
}

/**
 * O SQLSTATE do Postgres por baixo do erro do Prisma 7 com `@prisma/adapter-pg` (forma medida no cluster do bloco) ou do
 * `pg` puro (`code` de topo; molde `tests/helpers/sweep-tenant.ts`). O código do Prisma nunca passa por SQLSTATE.
 */
export function sqlStateOf(error: unknown): string | null {
  const e = error as {
    code?: unknown;
    cause?: { originalCode?: unknown };
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  } | null;
  const fromCause = e?.cause?.originalCode ?? e?.meta?.driverAdapterError?.cause?.originalCode;
  if (typeof fromCause === "string") return fromCause;
  if (e?.code === "P2002") return "23505";
  if (typeof e?.code === "string" && SQLSTATE_PATTERN.test(e.code) && !PRISMA_CODE_PATTERN.test(e.code)) return e.code;
  return null;
}

function errorText(error: unknown): string {
  const e = error as { message?: unknown; meta?: { driverAdapterError?: { cause?: { originalMessage?: unknown } } } } | null;
  return `${String(e?.message ?? "")} ${String(e?.meta?.driverAdapterError?.cause?.originalMessage ?? "")}`;
}

function mapGroupError(error: unknown): unknown {
  const state = sqlStateOf(error);
  if (state === "23505" && errorText(error).includes("economic_groups_name_active_key")) return new GroupNameTakenError();
  if (state === "23505" && (error as { code?: unknown })?.code === "P2002") return new GroupNameTakenError();
  if (state === "23514" && errorText(error).includes("economic_groups_name_check")) return new GroupNameCheckError();
  return error;
}

function mapMembershipError(error: unknown, tenantId: string | null): unknown {
  if (
    error instanceof MembershipAuditTenantError ||
    error instanceof MembershipConflictError ||
    error instanceof MembershipRangeError ||
    error instanceof MembershipNotFoundError
  ) {
    return error;
  }
  const state = sqlStateOf(error);
  if (state !== null && MEMBERSHIP_CONFLICT_STATES.has(state)) return new MembershipConflictError(tenantId);
  if (state === "23514" && errorText(error).includes("economic_group_members_valid_to_check")) return new MembershipRangeError();
  return error;
}

function* indexed<T extends CloseMembershipRecord | OpenMembershipRecord>(
  items: readonly T[],
  tenantId: string,
): Generator<[number, T]> {
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]!.tenantId === tenantId) yield [index, items[index]!];
  }
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** As colunas de ator são `uuid`: ator que não é UUID (o de teste em memória) grava `NULL`, como no demonstrativo. */
function actorColumn(value: string | null): string | null {
  return value !== null && UUID_PATTERN.test(value) ? value : null;
}

/** `AAAA-MM-DD` (data de negócio) → o `Date` que o Prisma grava numa coluna `date` sem deslocar o dia. */
function dateColumn(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function dayOf(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function mapGroup(row: GroupRow): EconomicGroup {
  return {
    id: row.id,
    name: row.name,
    notes: row.notes,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapMembership(row: MembershipRow): EconomicGroupMembership {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    groupId: row.group_id,
    validFrom: dayOf(row.valid_from),
    validTo: row.valid_to === null ? null : dayOf(row.valid_to),
    createdBy: row.created_by,
    closedBy: row.closed_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
