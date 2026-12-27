
import type { Prisma } from "@prisma/client";

import { assertRowsBelongToTenant, setTenantRlsContext } from "../../../database/rls.js";
import { readOriginMembershipRows, type GrantGuardInput } from "../../core-saas/services/grant-group-guard.js";
import { grantRemainsOn, readActiveGroupExitAccounts, type GroupExitAccount } from "../../core-saas/services/tenant-admin-guard.js";
import { SubscriptionBillingError } from "../plans/plan-types.js";
import { liveMarks, lockGroupTenants } from "./economic-group-manager-origin.js";
import { MembershipConflictError, type MembershipChanges } from "./economic-groups.repository.js";
import { isMemberOn, membershipBoundaries, overlaps, type MemberRow } from "./membership.rules.js";

type Organization = { readonly id: string; readonly name: string };
type Membership = MemberRow & { readonly id: string };
type MemberRows = ReadonlyMap<string, readonly MemberRow[]>;

export class GroupExitConflict extends SubscriptionBillingError {
  constructor(
    reason: "group_manager_leaving" | "member_without_own_admin",
    readonly organizations: readonly Organization[],
  ) {
    super(409, "CONFLICT", reason, reason === "group_manager_leaving"
      ? "Escolha um gestor cuja organização permaneça no grupo."
      : "As organizações indicadas precisam de um administrador da empresa inteira após a saída.");
  }
}

function memberDependsOnLeaving(organizations: readonly Organization[]) {
  return new GroupExitConflict("member_without_own_admin", organizations);
}

/** O chamador trava o grupo antes de percorrer os tenants da própria plataforma. */
export async function groupExitMemberIds(tx: Prisma.TransactionClient, groupId: string, today: string): Promise<string[]> {
  const tenants = await tx.tenant.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const members: string[] = [];
  for (const { id } of tenants) {
    await setTenantRlsContext(tx, id);
    const member = await tx.economicGroupMember.findFirst({
      where: { tenant_id: id, group_id: groupId, OR: [{ valid_to: null }, { valid_to: { gt: new Date(today) } }] },
      select: { tenant_id: true },
    });
    if (member) members.push(member.tenant_id);
  }
  return members;
}

export async function readGroupExitMemberships(tx: Prisma.TransactionClient, tenantIds: readonly string[]): Promise<Membership[]> {
  const memberships: Membership[] = [];
  for (const tenantId of tenantIds) {
    await setTenantRlsContext(tx, tenantId);
    const rows = await tx.economicGroupMember.findMany({ where: { tenant_id: tenantId }, orderBy: { valid_from: "asc" } });
    const members = rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      groupId: row.group_id,
      validFrom: row.valid_from.toISOString().slice(0, 10),
      validTo: row.valid_to?.toISOString().slice(0, 10) ?? null,
    }));
    assertRowsBelongToTenant(members, tenantId, "economic_group_members");
    memberships.push(...members);
  }
  return memberships;
}

export async function lockGroupExitMemberships(
  tx: Prisma.TransactionClient, groupId: string, today: string, entrants: readonly string[],
) {
  const members = await groupExitMemberIds(tx, groupId, today);
  const ids = [...new Set([...members, ...entrants])];
  const organizations = await lockGroupTenants(tx, ids);
  const currentMembers = await groupExitMemberIds(tx, groupId, today);
  const locked = new Set(organizations.map(({ id }) => id));
  if ([...entrants, ...currentMembers].some((id) => !locked.has(id))) throw new MembershipConflictError(null);

  const before = await readGroupExitMemberships(tx, [...locked]);
  return { groupId, today, organizations, before };
}

type LockedMemberships = Awaited<ReturnType<typeof lockGroupExitMemberships>>;
type Projection = LockedMemberships & { readonly after: readonly MemberRow[] };

export function projectGroupExit(locked: LockedMemberships, changes: Pick<MembershipChanges, "closes" | "opens">): Projection {
  const closes = new Map(changes.closes.map((close) => [close.membershipId, close.validTo]));
  const after = locked.before.map((row) => ({ ...row, validTo: closes.get(row.id) ?? row.validTo }));
  return { ...locked, after: [...after, ...changes.opens.map((row) => ({ ...row, validTo: null }))] };
}

export async function assertGroupManagerOriginRemains(
  tx: Prisma.TransactionClient,
  { groupId, today, after }: Pick<Projection, "groupId" | "today" | "after">,
  proposedOrigin?: string,
): Promise<void> {
  const platform = proposedOrigin === undefined
    ? await tx.tenant.findUnique({ where: { slug: "platform" }, select: { id: true } })
    : null;
  const origins = platform
    ? (await liveMarks(tx, platform.id, groupId)).flatMap((mark) => mark.origin_tenant_id ? [mark.origin_tenant_id] : [])
    : proposedOrigin ? [proposedOrigin] : [];
  if (origins.length === 0) return;

  const groupRows = after.filter((row) => row.groupId === groupId && overlaps(row, today));
  const days = membershipBoundaries(groupRows, today);
  for (const origin of new Set(origins)) {
    const leavesOtherMembers = days.some((day) => {
      const members = groupRows.filter((row) => isMemberOn(row, day));
      return members.length > 0 && !members.some((row) => row.tenantId === origin);
    });
    if (leavesOtherMembers) {
      const organization = await tx.tenant.findUniqueOrThrow({ where: { id: origin }, select: { id: true, name: true } });
      throw new GroupExitConflict("group_manager_leaving", [organization]);
    }
  }
}

function rowsByTenant(rows: readonly MemberRow[]): Map<string, MemberRow[]> {
  const result = new Map<string, MemberRow[]>();
  for (const row of rows) {
    const own = result.get(row.tenantId);
    if (own) own.push(row);
    else result.set(row.tenantId, [row]);
  }
  return result;
}

export async function assertMembershipExitAdminCoverage(
  tx: Prisma.TransactionClient, projection: Projection,
): Promise<GrantGuardInput[]> {
  const before = rowsByTenant(projection.before);
  const after = rowsByTenant(projection.after);
  const dependents: Organization[] = [];
  const ended: GrantGuardInput[] = [];

  for (const { id, name } of projection.organizations) {
    await setTenantRlsContext(tx, id);
    const accounts = await readActiveGroupExitAccounts(tx, id);
    const ownRows = before.get(id) ?? [];
    for (const { grant } of accounts) {
      const originId = grant?.tenantId;
      if (originId && !before.has(originId)) {
        const rows = await readOriginMembershipRows(tx, id, originId, ownRows);
        before.set(originId, rows);
        // Uma organização sem linhas no plano anterior pode estar entrando hoje.
        if (!after.has(originId)) after.set(originId, rows);
      }
    }

    const admins = accounts.filter((account) => account.organizationWideAdmin);
    const sources = new Set([id, ...admins.flatMap(({ grant }) => grant?.tenantId ? [grant.tenantId] : [])]);
    const days = membershipBoundaries(
      [...sources].flatMap((source) => [...(before.get(source) ?? []), ...(after.get(source) ?? [])]), projection.today,
    );
    if (days.some((day) => losesCoverage(admins, id, day, before, after))) dependents.push({ id, name });

    for (const account of accounts) {
      if (account.grant && grantRemainsOn(account, id, projection.today, before) && !grantRemainsOn(account, id, projection.today, after)) {
        ended.push({ tenantId: id, userId: account.userId });
      }
    }
  }
  if (dependents.length > 0) throw memberDependsOnLeaving(dependents);
  return ended;
}

function losesCoverage(
  admins: readonly GroupExitAccount[],
  tenantId: string, day: string, before: MemberRows, after: MemberRows,
): boolean {
  // A recusa identifica perdas introduzidas pela operação. Uma lacuna já existente não é atribuída à troca.
  return admins.some((admin) => grantRemainsOn(admin, tenantId, day, before)) &&
    !admins.some((admin) => grantRemainsOn(admin, tenantId, day, after));
}
