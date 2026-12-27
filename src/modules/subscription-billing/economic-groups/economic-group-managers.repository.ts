import { randomUUID } from "node:crypto";

import { firstGroupAccount, requireEligibleFirstAccount, type GroupAccount } from "./first-group-account.js";

export const PLATFORM_ORGANIZATION_SLUG = "platform";

export type GroupManagerAccount = {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly userId: string;
  readonly userName: string;
};

export type ManagerAccess = {
  readonly organizationName: string;
  readonly status: "done" | "manual_review" | "email_conflict" | "failed";
};

export type GroupManager = {
  readonly id: string;
  readonly tenantId: string;
  readonly groupId: string;
  readonly identityId: string;
  readonly originTenantId: string | null;
  readonly originUserId: string | null;
  readonly grantedBy: string | null;
  readonly grantedAt: Date;
  readonly revokedBy: string | null;
  readonly revokedAt: Date | null;
  readonly accounts: readonly GroupManagerAccount[];
  readonly access?: readonly ManagerAccess[];
};

export type GroupManagerSelection = {
  readonly organizationId: string;
  readonly userId: string;
  readonly reason: string;
};

export type GrantGroupManagerInput = {
  readonly groupId: string;
  readonly selection?: GroupManagerSelection;
  readonly actorUserId: string | null;
  readonly today: string;
};

export interface EconomicGroupManagersRepository {
  list(groupId: string, today: string): Promise<GroupManager[] | null>;
  grant(input: GrantGroupManagerInput): Promise<GroupManager>;
  nominateIfFirst(input: GrantGroupManagerInput, firstPair: { tenantId: string; userId: string }): Promise<readonly ManagerAccess[] | void>;
  resumeInitialManagerAccess(groupId: string, today: string): Promise<{ access: readonly ManagerAccess[] }>;
  revoke(groupId: string, managerId: string, actorUserId: string | null): Promise<boolean>;
}

type MemoryManagerAudit = {
  readonly action: "economic_group.manager_granted" | "economic_group.manager_revoked";
  readonly groupId: string;
  readonly managerId: string;
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly trail: "organization" | "platform";
  readonly reason?: string;
  readonly previousManagerId?: string | null;
};

export class InMemoryEconomicGroupManagersRepository implements EconomicGroupManagersRepository {
  private readonly managers: GroupManager[] = [];
  private readonly audit: MemoryManagerAudit[] = [];
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly groupExists: (groupId: string) => boolean,
    private readonly accountsForGroup: (groupId: string, today: string) => Promise<GroupAccount[]>,
  ) {}

  async list(groupId: string, today: string): Promise<GroupManager[] | null> {
    if (!this.groupExists(groupId)) return null;
    const marks = this.liveMarks(groupId);
    if (marks.length === 0) return [];
    const accounts = await this.accountsForGroup(groupId, today);
    return marks.map((row) => this.withAccounts(row, accounts));
  }

  listMarks(groupId: string): readonly GroupManager[] {
    return this.managers.filter((row) => row.groupId === groupId);
  }

  listAuditEvents(): readonly MemoryManagerAudit[] {
    return this.audit;
  }

  recordInitial(groupId: string, origin: GroupAccount, actorId: string | null): GroupManager {
    return this.recordGrant(groupId, origin, actorId);
  }

  async grant(input: GrantGroupManagerInput): Promise<GroupManager> {
    return this.write(async () => {
      const { groupId, selection, actorUserId } = input;
      if (!this.groupExists(groupId)) throw new GroupManagerRepositoryError("group_not_found");
      const live = this.liveMarks(groupId);
      const previous = live[0];
      if (!selection && previous) throw new GroupManagerRepositoryError("already_group_manager");
      if (selection && live.length > 1) throw new GroupManagerRepositoryError("group_manager_origin_ambiguous");
      const accounts = await this.accountsForGroup(groupId, input.today);
      if (!selection) {
        const manager = this.withAccounts(this.recordInitial(groupId, requireEligibleFirstAccount(accounts), actorUserId), accounts);
        return { ...manager, access: this.accessOf(manager, accounts) };
      }

      const origin = accounts.find((row) => row.tenantId === selection.organizationId && row.userId === selection.userId);
      if (!origin || origin.status !== "active" || !origin.organizationWideAdmin) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      if (previous?.identityId === origin.identityId) throw new GroupManagerRepositoryError("already_group_manager");
      if (previous) this.recordRevocation(previous, actorUserId);
      const current = this.recordGrant(groupId, origin, actorUserId, { reason: selection.reason, previousManagerId: previous?.id ?? null });
      return { ...this.withAccounts(current, accounts), access: this.accessOf(current, accounts) };
    });
  }

  async nominateIfFirst(input: GrantGroupManagerInput, pair: { tenantId: string; userId: string }): Promise<readonly ManagerAccess[] | void> {
    return this.write(async () => {
      if (!this.groupExists(input.groupId)) throw new GroupManagerRepositoryError("group_not_found");
      if (this.liveMarks(input.groupId).length > 0) return;
      const accounts = await this.accountsForGroup(input.groupId, input.today);
      const first = firstGroupAccount(accounts);
      if (first?.tenantId !== pair.tenantId || first.userId !== pair.userId) return;
      const mark = this.recordInitial(input.groupId, requireEligibleFirstAccount(accounts), input.actorUserId);
      return this.accessOf(mark, accounts);
    });
  }

  async resumeInitialManagerAccess(groupId: string, today: string, managerId?: string) {
    return this.write(async () => {
      if (!this.groupExists(groupId)) throw new GroupManagerRepositoryError("group_not_found");
      const liveManagers = this.liveMarks(groupId);
      if (liveManagers.length > 1) throw new GroupManagerRepositoryError("group_manager_origin_ambiguous");
      const [manager] = liveManagers;
      if (!manager) throw new GroupManagerRepositoryError("group_manager_required");
      if (managerId && manager.id !== managerId) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      const accounts = await this.accountsForGroup(groupId, today);
      const origin = accounts.find((account) => account.tenantId === manager.originTenantId && account.userId === manager.originUserId);
      if (!origin || origin.identityId !== manager.identityId || origin.status !== "active" || !origin.organizationWideAdmin) {
        throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      }
      return { access: this.accessOf(manager, accounts) };
    });
  }

  private accessOf(manager: GroupManager, accounts: readonly GroupAccount[]): ManagerAccess[] {
    const organizations = new Map(accounts.map((account) => [account.tenantId, account.organizationName]));
    return [...organizations].map(([tenantId, organizationName]) => {
      const account = accounts.find((item) => item.tenantId === tenantId && item.identityId === manager.identityId);
      const status = account ? account.status === "active" && account.organizationWideAdmin ? "done" : "manual_review" : "failed";
      return { organizationName, status };
    });
  }

  async revoke(groupId: string, managerId: string, actorUserId: string | null): Promise<boolean> {
    return this.write(async () => {
      const marks = this.liveMarks(groupId);
      const manager = marks.find((row) => row.id === managerId);
      if (!manager) return false;
      if (marks.length <= 1) throw new GroupManagerRepositoryError("group_manager_required");
      this.recordRevocation(manager, actorUserId);
      return true;
    });
  }

  private write<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.then(work);
    this.writes = result.catch(() => undefined);
    return result;
  }

  private liveMarks(groupId: string): GroupManager[] {
    return this.managers.filter((row) => row.groupId === groupId && row.revokedAt === null);
  }

  private recordGrant(
    groupId: string, origin: GroupAccount, actorId: string | null, succession?: { reason: string; previousManagerId: string | null },
  ): GroupManager {
    const manager: GroupManager = {
      id: randomUUID(), tenantId: PLATFORM_ORGANIZATION_SLUG, groupId, identityId: origin.identityId,
      originTenantId: origin.tenantId, originUserId: origin.userId,
      grantedBy: actorId, grantedAt: new Date(), revokedBy: null, revokedAt: null, accounts: [],
    };
    this.recordAudit(manager, origin.tenantId, actorId, "economic_group.manager_granted", succession);
    this.managers.push(manager);
    return manager;
  }

  private recordRevocation(manager: GroupManager, actorId: string | null): void {
    if (!manager.originTenantId) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
    const index = this.managers.findIndex((row) => row.id === manager.id);
    this.managers[index] = { ...manager, revokedBy: actorId, revokedAt: new Date() };
    this.recordAudit(manager, manager.originTenantId, actorId, "economic_group.manager_revoked");
  }

  private recordAudit(manager: GroupManager, tenantId: string, actorId: string | null, action: MemoryManagerAudit["action"],
    succession?: { reason: string; previousManagerId: string | null }): void {
    const fields = { action, groupId: manager.groupId, managerId: manager.id, tenantId, actorId };
    this.audit.push({ ...fields, trail: "organization" }, { ...fields, trail: "platform", ...succession });
  }

  private withAccounts(manager: GroupManager, accounts: readonly GroupAccount[]): GroupManager {
    const active = accounts.filter((row) => row.identityId === manager.identityId && row.status === "active");
    active.sort((a, b) => Number(b.tenantId === manager.originTenantId) - Number(a.tenantId === manager.originTenantId));
    return {
      ...manager,
      accounts: active.map((row) => ({
        organizationId: row.tenantId, organizationName: row.organizationName, userId: row.userId, userName: row.name,
      })),
    };
  }
}

export class GroupManagerRepositoryError extends Error {
  constructor(readonly reason:
    | "platform_organization_missing" | "group_not_found" | "already_group_manager" | "group_manager_required"
    | "group_manager_origin_invalid" | "group_manager_origin_ambiguous" | "group_manager_access_incomplete" | "group_without_account"
    | "first_account_inactive" | "first_account_not_admin") {
    super(reason);
    this.name = "GroupManagerRepositoryError";
  }
}
