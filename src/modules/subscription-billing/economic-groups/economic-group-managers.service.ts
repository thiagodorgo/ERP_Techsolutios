import { SubscriptionBillingError } from "../plans/plan-types.js";
import { GroupManagerRepositoryError, type EconomicGroupManagersRepository, type GroupManager, type GroupManagerSelection } from "./economic-group-managers.repository.js";
import { todayBusinessDate } from "./membership.rules.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class EconomicGroupManagersService {
  constructor(private readonly repository: EconomicGroupManagersRepository, private readonly clock: () => Date = () => new Date()) {}

  async list(groupId: string): Promise<GroupManager[]> {
    const rows = await this.run(() => this.repository.list(groupId, todayBusinessDate(this.clock())));
    if (rows === null) throw error(404, "group_not_found");
    return rows;
  }

  async grant(input: { groupId: string; actorUserId: string | null; selection?: GroupManagerSelection }): Promise<GroupManager> {
    return this.run(() => this.repository.grant({ ...input, today: todayBusinessDate(this.clock()) }));
  }

  async resumeInitialManagerAccess(groupId: string) {
    return this.run(() => this.repository.resumeInitialManagerAccess(groupId, todayBusinessDate(this.clock())));
  }

  async revoke(groupId: string, managerId: string, actorUserId: string | null): Promise<void> {
    const revoked = await this.run(() => this.repository.revoke(groupId, managerId, actorUserId));
    if (!revoked) throw error(404, "manager_not_found");
  }

  private async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (cause) {
      throw translateManagerError(cause);
    }
  }
}

type ManagerCommand = GroupManagerSelection | { readonly resumePendingAccess: true };

export function parseGroupManagerBody(body: unknown): ManagerCommand | undefined {
  if (body === undefined) return undefined;
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw error(422, "invalid_group_manager_body");
  const fields = Object.keys(body);
  if (fields.length === 0) return undefined;
  if (fields.length === 1 && fields[0] === "resumePendingAccess" && (body as Record<string, unknown>).resumePendingAccess === true) {
    return { resumePendingAccess: true };
  }
  if (fields.length !== 3 || !fields.every((key) => key === "organizationId" || key === "userId" || key === "reason")) {
    throw error(422, "invalid_group_manager_body");
  }
  const { organizationId, userId, reason: rawReason } = body as Record<string, unknown>;
  if (typeof organizationId !== "string" || !UUID.test(organizationId) || typeof userId !== "string" || !UUID.test(userId)) {
    throw error(422, "invalid_group_manager_body");
  }
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (!reason) throw error(422, "invalid_group_manager_body");
  return { organizationId: organizationId.toLowerCase(), userId: userId.toLowerCase(), reason };
}

const MANAGER_ERROR_STATUS = {
  platform_organization_missing: 503,
  group_not_found: 404,
  already_group_manager: 409,
  group_manager_required: 409,
  group_manager_origin_invalid: 409,
  group_manager_origin_ambiguous: 409,
  group_manager_access_incomplete: 409,
  group_without_account: 422,
  first_account_inactive: 422,
  first_account_not_admin: 422,
} satisfies Record<GroupManagerRepositoryError["reason"], number>;

export function translateManagerError(cause: unknown): unknown {
  if (!(cause instanceof GroupManagerRepositoryError)) return cause;
  return error(MANAGER_ERROR_STATUS[cause.reason], cause.reason);
}

function error(status: number, reason: string): SubscriptionBillingError {
  return new SubscriptionBillingError(status, "SUBSCRIPTION_BILLING_GROUP_MANAGER", reason, reason);
}
