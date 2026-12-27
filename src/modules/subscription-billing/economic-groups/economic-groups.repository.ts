// B-ASS-09 (F5) — grupo econômico e vínculo de organização a grupo: tipos, porta do repositório e dublê em memória.
//
// `economic_groups` é GLOBAL (o grupo não pertence a organização nenhuma); `economic_group_members` é DA ORGANIZAÇÃO, sob
// RLS FORCE. O caminho Prisma está em `economic-groups.prisma.ts`. As regras de vigência (quem pode entrar, sair, quando)
// são do serviço e de `membership.rules.ts`; este arquivo só guarda e devolve, e o DUBLÊ ESPELHA AS RESTRIÇÕES DO BANCO
// (M6), lançando o mesmo erro de domínio que o caminho Prisma lança para o SQLSTATE correspondente:
//   - `MembershipConflictError`  ⇐ 23P01, `EXCLUDE USING gist (tenant_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&)`;
//   - `MembershipRangeError`     ⇐ 23514, `CHECK (valid_to IS NULL OR valid_to > valid_from)`;
//   - `GroupNameTakenError`      ⇐ 23505, índice único `lower(btrim(name)) WHERE deleted_at IS NULL`;
//   - `GroupNameCheckError`      ⇐ 23514, `CHECK (char_length(btrim(name)) BETWEEN 1 AND 120)`.
// Uma troca de vínculos (`applyMembershipChanges`) é tudo ou nada, nos dois caminhos.
//
// Datas de vigência são datas de negócio (São Paulo) no formato `AAAA-MM-DD`; o intervalo é `[validFrom, validTo)` e
// `validTo` nulo é aberto (infinito).

import { randomUUID } from "node:crypto";

import { parseBusinessDate } from "../../../config/business-time.js";
import { CoreSaasError, type Tenant, type User } from "../../core-saas/types/core-saas.types.js";
import { membershipAuditBuilder, trailMetadata } from "../overview/overview.trail.js";
import type { PlatformAuditEntry } from "../plans/platform-audit.js";
import { SubscriptionBillingError } from "../plans/plan-types.js";
import { GroupManagerRepositoryError, InMemoryEconomicGroupManagersRepository, type GroupManager, type ManagerAccess } from "./economic-group-managers.repository.js";
import { requireEligibleFirstAccount, type GroupAccount } from "./first-group-account.js";
import { isMemberOn } from "./membership.rules.js";

export type EconomicGroup = {
  readonly id: string;
  readonly name: string;
  readonly notes: string | null;
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt: Date | null;
};

export type EconomicGroupMembership = {
  readonly id: string;
  readonly tenantId: string;
  readonly groupId: string;
  /** `AAAA-MM-DD`, inclusivo. */
  readonly validFrom: string;
  /** `AAAA-MM-DD`, exclusivo; `null` = aberto. */
  readonly validTo: string | null;
  readonly createdBy: string | null;
  readonly closedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CreateGroupRecord = {
  readonly name: string;
  readonly notes: string | null;
  readonly createdBy: string | null;
};

export type CreateGroupWithManagerRecord = CreateGroupRecord & {
  readonly tenantIds: readonly string[];
  readonly today: string;
};

export type GroupManagerSummary = { readonly name: string; readonly organizationName: string };

export type UpdateGroupRecord = {
  readonly name?: string;
  readonly notes?: string | null;
  readonly updatedBy: string | null;
};

export type OpenMembershipRecord = {
  readonly tenantId: string;
  readonly groupId: string;
  readonly validFrom: string;
  readonly createdBy: string | null;
};

export type CloseMembershipRecord = {
  readonly tenantId: string;
  readonly membershipId: string;
  readonly validTo: string;
  readonly closedBy: string | null;
};

/**
 * Um evento da trilha da organização (`audit_logs`) para entrar ou sair de grupo (plano v2 §4.3, Emenda 2 §2.4). Chega
 * PRONTO e já filtrado pela allowlist (quem monta o conteúdo é a rota, F6); o repositório só o grava DENTRO da transação da
 * troca, na volta da organização dele — se a troca cair, a trilha cai junto, e vice-versa.
 */
export type MembershipAuditEvent = {
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly entityId: string;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
};

export type MembershipReplacement = {
  readonly groupId: string;
  readonly tenantIds: readonly string[];
  readonly validFrom: string;
  readonly today: string;
  readonly actorId: string | null;
  readonly auditFor: (closes: readonly CloseMembershipRecord[], opens: readonly OpenMembershipRecord[]) => readonly MembershipAuditEvent[] | undefined;
};

export type MembershipChanges = {
  readonly replacement?: MembershipReplacement;
  /** Aplicados ANTES das aberturas: fechar o vínculo antigo e abrir o novo no mesmo dia é uma troca válida. */
  readonly closes: readonly CloseMembershipRecord[];
  readonly opens: readonly OpenMembershipRecord[];
  /** A trilha da troca. Todo evento é de uma organização da troca; outro qualquer recusa a troca inteira (falha fechada). */
  readonly audit?: readonly MembershipAuditEvent[];
};

export type MembershipChangesResult = {
  readonly closed: readonly EconomicGroupMembership[];
  readonly opened: readonly EconomicGroupMembership[];
};

export interface EconomicGroupsRepository {
  createGroup(input: CreateGroupRecord): Promise<EconomicGroup>;
  createGroupWithManager(input: CreateGroupWithManagerRecord): Promise<EconomicGroup & { readonly managerId?: string }>;
  completeInitialManagerAccess?(groupId: string, managerId: string, today: string): Promise<{ access: readonly ManagerAccess[] }>;
  getManagerSummary(groupId: string, today: string): Promise<GroupManagerSummary | null>;
  getManagerAccessPending?(groupId: string, today: string): Promise<boolean>;
  nominateIfFirst(groupId: string, today: string, pair: { tenantId: string; userId: string }, actorUserId: string): Promise<readonly ManagerAccess[] | void>;
  /** O grupo pelo id, inclusive o excluído (o serviço decide o que fazer com `deletedAt`). */
  getGroup(id: string): Promise<EconomicGroup | null>;
  /** Os grupos não excluídos, por nome. */
  listGroups(): Promise<EconomicGroup[]>;
  updateGroup(id: string, patch: UpdateGroupRecord): Promise<EconomicGroup | null>;
  softDeleteGroup(id: string, actorId: string | null, at: Date): Promise<EconomicGroup | null>;
  /** Todos os vínculos (abertos, fechados e agendados) das organizações pedidas, por organização e início. */
  listMembershipsOfTenants(tenantIds: readonly string[]): Promise<EconomicGroupMembership[]>;
  /** Fecha e abre vínculos numa unidade só: ou tudo vale, ou nada muda. */
  applyMembershipChanges(changes: MembershipChanges): Promise<MembershipChangesResult>;
}

/** 23P01 — a organização ficaria com dois vínculos no mesmo dia. A rota responde 409 `membership_conflict`. */
export class MembershipConflictError extends Error {
  readonly code = "membership_conflict";

  constructor(readonly tenantId: string | null) {
    super("membership_conflict: a organização já tem um vínculo de grupo que cruza esse período.");
    this.name = "MembershipConflictError";
  }
}

/** 23514 — vínculo com fim igual ou anterior ao início. */
export class MembershipRangeError extends Error {
  readonly code = "membership_range_invalid";

  constructor() {
    super("membership_range_invalid: o fim do vínculo tem de ser depois do início.");
    this.name = "MembershipRangeError";
  }
}

/** Evento de trilha de uma organização que não está na troca: nada é gravado. */
export class MembershipAuditTenantError extends Error {
  readonly code = "audit_event_for_another_organization";

  constructor() {
    super("audit_event_for_another_organization: evento de trilha de organização fora da troca.");
    this.name = "MembershipAuditTenantError";
  }
}

/** Organizações tocadas pela troca: as dos fechamentos e as das aberturas. */
export function tenantsOfChanges(changes: MembershipChanges): Set<string> {
  return new Set([...changes.closes.map((c) => c.tenantId), ...changes.opens.map((o) => o.tenantId)]);
}

/** Todo evento da trilha tem de ser de uma organização da troca. */
export function assertAuditTenants(changes: MembershipChanges): void {
  const tenants = tenantsOfChanges(changes);
  if ((changes.audit ?? []).some((event) => !tenants.has(event.tenantId))) throw new MembershipAuditTenantError();
}

/** O vínculo a fechar não existe para aquela organização. */
export class MembershipNotFoundError extends Error {
  readonly code = "membership_not_found";

  constructor(readonly membershipId: string) {
    super("membership_not_found: vínculo de grupo não encontrado para a organização.");
    this.name = "MembershipNotFoundError";
  }
}

/** 23505 no índice único do nome entre os grupos não excluídos. A rota responde 409 `group_name_exists`. */
export class GroupNameTakenError extends Error {
  readonly code = "group_name_exists";

  constructor() {
    super("group_name_exists: já existe um grupo com esse nome.");
    this.name = "GroupNameTakenError";
  }
}

/** 23514 no CHECK do nome (1 a 120 caracteres depois do `btrim`). */
export class GroupNameCheckError extends Error {
  readonly code = "name_invalid";

  constructor() {
    super("name_invalid: o nome do grupo tem de ter de 1 a 120 caracteres.");
    this.name = "GroupNameCheckError";
  }
}

/** Espelho do `btrim(name)` do Postgres: tira só ESPAÇOS das pontas (não tabulação nem quebra de linha). */
export function btrimSpaces(name: string): string {
  return name.replace(/^ +/, "").replace(/ +$/, "");
}

/** Espelho do `lower(btrim(name))` do índice único da M6 (nomes ASCII; `lower` fora do ASCII depende do locale do banco). */
export function groupNameKey(name: string): string {
  return btrimSpaces(name).toLowerCase();
}

/** Espelho do `CHECK (char_length(btrim(name)) BETWEEN 1 AND 120)` da M6 (conta caracteres, não bytes). */
export function groupNameFitsCheck(name: string): boolean {
  const length = [...btrimSpaces(name)].length;
  return length >= 1 && length <= 120;
}

/** Espelho do `daterange(a.from, a.to, '[)') && daterange(b.from, b.to, '[)')`: limite superior nulo é infinito. */
export function rangesOverlap(
  a: { readonly validFrom: string; readonly validTo: string | null },
  b: { readonly validFrom: string; readonly validTo: string | null },
): boolean {
  return (b.validTo === null || a.validFrom < b.validTo) && (a.validTo === null || b.validFrom < a.validTo);
}

export class InMemoryEconomicGroupsRepository implements EconomicGroupsRepository {
  private readonly groups = new Map<string, EconomicGroup>();
  private memberships: EconomicGroupMembership[] = [];
  private auditEvents: MembershipAuditEvent[] = [];
  private readonly groupCreationTrails: PlatformAuditEntry[] = [];
  private readonly accountReaders = new Map<string, MemoryAccountReader>();
  private readonly seededAccounts = new Map<string, Omit<GroupAccount, "memberSince">[]>();

  readonly managers = new InMemoryEconomicGroupManagersRepository(
    (id) => this.groups.get(id)?.deletedAt === null,
    async (id, today) => {
      const members = this.memberships.filter((row) => row.groupId === id && isMemberOn(row, today));
      return (await Promise.all(members.map((member) => this.accountsForTenant(member.tenantId, member.validFrom)))).flat();
    },
  );

  constructor(private readonly accountSource = memoryLinkedAccounts) {}

  listAuditEvents(): readonly MembershipAuditEvent[] {
    return this.auditEvents;
  }

  listCreationTrails(): readonly PlatformAuditEntry[] {
    return this.groupCreationTrails;
  }

  addAccount(account: Omit<GroupAccount, "memberSince">): void {
    const accounts = this.seededAccounts.get(account.tenantId) ?? [];
    this.seededAccounts.set(account.tenantId, [...accounts.filter((row) => row.userId !== account.userId), account]);
  }

  registerAccountReader(tenantId: string, reader: MemoryAccountReader): void {
    this.accountReaders.set(tenantId, reader);
  }

  private async accountsForTenant(tenantId: string, validFrom: string): Promise<GroupAccount[]> {
    const reader = this.accountReaders.get(tenantId) ?? this.accountSource;
    const accounts = this.seededAccounts.get(tenantId) ?? await reader(tenantId);
    return accounts.map((account) => ({ ...account, memberSince: parseBusinessDate(validFrom) }));
  }

  async createGroupWithManager(input: CreateGroupWithManagerRecord) {
    const accounts = (await Promise.all(input.tenantIds.map((id) => this.accountsForTenant(id, input.today)))).flat();
    const group = this.groupRecord(input);
    const conflicts = input.tenantIds.filter((id) => this.memberships.some(
      (row) => row.tenantId === id && (row.validTo === null || row.validTo > input.today),
    ));
    if (conflicts.length > 0) throw tenantInAnotherGroup(conflicts);
    const origin = requireEligibleFirstAccount(accounts);
    const opens = input.tenantIds.map((tenantId) => ({
      tenantId, groupId: group.id, validFrom: input.today, createdBy: input.createdBy,
    }));
    const audit = opens.map((open) => membershipAuditBuilder({
      kind: "joined", ...open, validTo: null, actorId: input.createdBy,
    }));
    const { memberships } = this.prepareMembershipChanges({ opens, closes: [], audit });
    const creationTrail = {
      action: "economic_group.created", entity: "economic_group", entityId: group.id,
      metadata: trailMetadata({ actor_user_id: input.createdBy, group_id: group.id }),
    };

    const manager = this.managers.recordInitial(group.id, origin, input.createdBy);
    this.groups.set(group.id, group);
    this.memberships = memberships;
    this.auditEvents = [...this.auditEvents, ...audit];
    this.groupCreationTrails.push(creationTrail);
    return { ...group, managerId: manager.id };
  }

  completeInitialManagerAccess(groupId: string, managerId: string, today: string) {
    return this.managers.resumeInitialManagerAccess(groupId, today, managerId);
  }

  async getManagerSummary(groupId: string, today: string): Promise<GroupManagerSummary | null> {
    return managerSummary(await this.managers.list(groupId, today));
  }

  async getManagerAccessPending(groupId: string, today: string): Promise<boolean> {
    if (this.managers.listMarks(groupId).every(({ revokedAt }) => revokedAt !== null)) return false;
    try {
      const { access } = await this.managers.resumeInitialManagerAccess(groupId, today);
      const memberCount = this.memberships.filter((member) => member.groupId === groupId && isMemberOn(member, today)).length;
      return access.length !== memberCount || access.some(({ status }) => status !== "done");
    } catch (cause) {
      if (cause instanceof GroupManagerRepositoryError) return true;
      throw cause;
    }
  }

  async nominateIfFirst(groupId: string, today: string, pair: { tenantId: string; userId: string }, actorUserId: string) {
    return this.managers.nominateIfFirst({ groupId, today, actorUserId }, pair);
  }

  async createGroup(input: CreateGroupRecord): Promise<EconomicGroup> {
    const group = this.groupRecord(input);
    this.groups.set(group.id, group);
    return group;
  }

  private groupRecord(input: CreateGroupRecord): EconomicGroup {
    this.assertNameFitsCheck(input.name);
    this.assertNameUnique(input.name, null);
    const now = new Date();
    const group: EconomicGroup = {
      id: randomUUID(),
      name: input.name,
      notes: input.notes,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    return group;
  }

  async getGroup(id: string): Promise<EconomicGroup | null> {
    return this.groups.get(id) ?? null;
  }

  async listGroups(): Promise<EconomicGroup[]> {
    return [...this.groups.values()]
      .filter((group) => group.deletedAt === null)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async updateGroup(id: string, patch: UpdateGroupRecord): Promise<EconomicGroup | null> {
    const existing = this.groups.get(id);
    if (!existing) return null;
    if (patch.name !== undefined) {
      this.assertNameFitsCheck(patch.name);
      if (existing.deletedAt === null) this.assertNameUnique(patch.name, id);
    }
    const updated: EconomicGroup = {
      ...existing,
      name: patch.name ?? existing.name,
      notes: patch.notes === undefined ? existing.notes : patch.notes,
      updatedBy: patch.updatedBy,
      updatedAt: new Date(),
    };
    this.groups.set(id, updated);
    return updated;
  }

  async softDeleteGroup(id: string, actorId: string | null, at: Date): Promise<EconomicGroup | null> {
    const existing = this.groups.get(id);
    if (!existing) return null;
    const deleted: EconomicGroup = { ...existing, deletedAt: existing.deletedAt ?? at, updatedBy: actorId, updatedAt: at };
    this.groups.set(id, deleted);
    return deleted;
  }

  async listMembershipsOfTenants(tenantIds: readonly string[]): Promise<EconomicGroupMembership[]> {
    const wanted = new Set(tenantIds);
    return this.memberships
      .filter((row) => wanted.has(row.tenantId))
      .sort((a, b) => (a.tenantId !== b.tenantId ? (a.tenantId < b.tenantId ? -1 : 1) : a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0));
  }

  async applyMembershipChanges(changes: MembershipChanges): Promise<MembershipChangesResult> {
    const { memberships, ...result } = this.prepareMembershipChanges(changes);
    this.memberships = memberships;
    this.auditEvents = [...this.auditEvents, ...(changes.audit ?? [])];
    return result;
  }

  private prepareMembershipChanges(changes: MembershipChanges): MembershipChangesResult & { memberships: EconomicGroupMembership[] } {
    // Tudo ou nada: aplica numa cópia e só troca o estado no fim, como a transação do caminho Prisma.
    assertAuditTenants(changes);
    const staged = [...this.memberships];
    const now = new Date();
    const closed: EconomicGroupMembership[] = [];
    for (const close of changes.closes) {
      const index = staged.findIndex((row) => row.id === close.membershipId && row.tenantId === close.tenantId);
      if (index < 0) throw new MembershipNotFoundError(close.membershipId);
      const updated: EconomicGroupMembership = { ...staged[index]!, validTo: close.validTo, closedBy: close.closedBy, updatedAt: now };
      this.assertRowConstraints(updated, staged.filter((_, i) => i !== index));
      staged[index] = updated;
      closed.push(updated);
    }
    const opened: EconomicGroupMembership[] = [];
    for (const open of changes.opens) {
      const row: EconomicGroupMembership = {
        id: randomUUID(),
        tenantId: open.tenantId,
        groupId: open.groupId,
        validFrom: open.validFrom,
        validTo: null,
        createdBy: open.createdBy,
        closedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      this.assertRowConstraints(row, staged);
      staged.push(row);
      opened.push(row);
    }
    return { closed, opened, memberships: staged };
  }

  /** O CHECK e a exclusão da M6, contra as demais linhas. */
  private assertRowConstraints(row: EconomicGroupMembership, others: readonly EconomicGroupMembership[]): void {
    if (row.validTo !== null && !(row.validTo > row.validFrom)) {
      throw new MembershipRangeError();
    }
    if (others.some((other) => other.tenantId === row.tenantId && rangesOverlap(other, row))) {
      throw new MembershipConflictError(row.tenantId);
    }
  }

  private assertNameFitsCheck(name: string): void {
    if (!groupNameFitsCheck(name)) {
      throw new GroupNameCheckError();
    }
  }

  private assertNameUnique(name: string, exceptId: string | null): void {
    const key = groupNameKey(name);
    for (const group of this.groups.values()) {
      if (group.id !== exceptId && group.deletedAt === null && groupNameKey(group.name) === key) {
        throw new GroupNameTakenError();
      }
    }
  }
}

export function managerSummary(managers: readonly GroupManager[] | null): GroupManagerSummary | null {
  for (const manager of managers ?? []) {
    const account = manager.originTenantId === null
      ? manager.accounts[0]
      : manager.accounts.find((row) => row.organizationId === manager.originTenantId && row.userId === manager.originUserId);
    if (account) return { name: account.userName, organizationName: account.organizationName };
  }
  return null;
}

export function tenantInAnotherGroup(tenantIds: readonly string[]): SubscriptionBillingError {
  return Object.assign(new SubscriptionBillingError(
    422, "SUBSCRIPTION_BILLING_INVALID", "tenant_in_another_group",
    "Uma ou mais organizações já estão em outro grupo nesse período.",
  ), { tenantIds: [...tenantIds] });
}

type MemoryAccountReader = (tenantId: string) => Promise<Omit<GroupAccount, "memberSince">[]>;

type MemoryIdentityDirectory = {
  getTenantForActor(tenantId: string, actorTenantId: string): Tenant | Promise<Tenant>;
  listUsersForTenant(tenantId: string): User[] | Promise<User[]>;
  findLinkedIdentityForUser(pair: { tenantId: string; userId: string }): string | null;
};

async function memoryLinkedAccounts(tenantId: string): Promise<Omit<GroupAccount, "memberSince">[]> {
  const { coreSaasService } = await import("../../core-saas/core-saas-singleton.js");
  return readMemoryLinkedAccounts(coreSaasService, tenantId);
}

export async function readMemoryLinkedAccounts(
  directory: MemoryIdentityDirectory,
  tenantId: string,
): Promise<Omit<GroupAccount, "memberSince">[]> {
  const { createDefaultUserAccessScopeStore } = await import("../../core-saas/services/user-access-scope.service.js");
  let tenant;
  try {
    tenant = await directory.getTenantForActor(tenantId, tenantId);
  } catch (cause) {
    if (cause instanceof CoreSaasError && cause.statusCode === 404) return [];
    throw cause;
  }
  const scopes = await createDefaultUserAccessScopeStore();
  const accounts = [];
  for (const user of await directory.listUsersForTenant(tenantId)) {
    const identityId = directory.findLinkedIdentityForUser({ tenantId, userId: user.id });
    if (!identityId) continue;
    const access = await scopes.listByUserForTenant(user.id, tenantId);
    accounts.push({
      tenantId, userId: user.id, identityId, name: user.name, organizationName: tenant.name,
      status: tenant.status === "active" ? user.status : "inactive",
      organizationWideAdmin: user.roles.includes("tenant_admin") && (access.length === 0 || access.some((row) => row.scope_type === "ORGANIZATION")),
      createdAt: user.createdAt,
    });
  }
  return accounts;
}
