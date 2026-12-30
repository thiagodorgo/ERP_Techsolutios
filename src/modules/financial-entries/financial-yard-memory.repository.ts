import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "./financial-entry.service.js";
import { LEGACY_WITHOUT_YARD, accountNotFoundError, yardNotFoundError, type FinancialYardAccess } from "./financial-entry.repository.js";
import { accountReachFromYards } from "./financial-yard-scope.js";

const FULL_SCAN_LIMIT = Number.MAX_SAFE_INTEGER;

async function linkedYardsByAccount(tenantId: string, accountIds: readonly string[]) {
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  const [links, yards] = await Promise.all([
    accounts.linkedYardsByAccount(tenantId, accountIds),
    getMemoryYardRepositoryForTests().listYards({ tenantId, limit: FULL_SCAN_LIMIT, offset: 0 }),
  ]);
  const result = new Map([...links].map(([accountId, ids]) => [accountId, new Set(ids)]));
  for (const yard of yards.items) {
    if (yard.financialAccountId) result.get(yard.financialAccountId)?.add(yard.id);
  }
  return result;
}

function activeEntriesForTenant(tenantId: string) {
  return getMemoryFinancialEntryRepositoryForTests().snapshotTenantForUow(tenantId).filter((entry) => entry.deletedAt == null);
}

export const memoryFinancialYardAccess: FinancialYardAccess = {
  resolveScope: ({ tenantId, userId }) => resolveActorReach({ tenantId, actorUserId: userId }),

  async postingYards(actor, accountId) {
    const { tenantId } = actor;
    const account = await getMemoryFinancialAccountRepositoryForTests().findById(tenantId, accountId);
    if (!account?.isActive) throw accountNotFoundError();
    const scope = await this.resolveScope(actor);
    const visible = (await this.linkedYardIds(tenantId, accountId)).filter((id) => canAccessRequiredYard(scope, id));
    if (!scope.organizationWide && visible.length === 0) throw accountNotFoundError();
    return visible.flatMap((id) => {
      const yard = getMemoryYardRepositoryForTests().findYard(tenantId, id);
      return yard?.active ? [{ id: yard.id, name: yard.name }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  },

  async assertUsable(actor, yardId) {
    const scope = await this.resolveScope(actor);
    if (!canAccessRequiredYard(scope, yardId) || !getMemoryYardRepositoryForTests().findYard(actor.tenantId, yardId)) {
      throw yardNotFoundError();
    }
  },

  async linkedYardIds(tenantId, accountId) {
    const links = await linkedYardsByAccount(tenantId, [accountId]);
    return [...(links.get(accountId) ?? [])];
  },

  async involvedYardIds(tenantId, accountId) {
    const linked = await this.linkedYardIds(tenantId, accountId);
    const stamped = activeEntriesForTenant(tenantId)
      .filter((entry) => entry.accountId === accountId)
      .map((entry) => entry.yardId ?? LEGACY_WITHOUT_YARD);
    return [...new Set([...linked, ...stamped])];
  },

  async accountReach(actor) {
    const { tenantId } = actor;
    const scope = await this.resolveScope(actor);
    const { items } = await getMemoryFinancialAccountRepositoryForTests().list({
      tenantId, includeInactive: true, limit: FULL_SCAN_LIMIT, offset: 0,
    });
    const ids = items.map(({ id }) => id);
    if (scope.organizationWide) {
      return { organizationWide: true, reachable: new Set(ids), consolidated: new Set(ids) };
    }
    const links = await linkedYardsByAccount(tenantId, ids);
    const linked = Array.from(links).flatMap(([accountId, yards]) =>
      Array.from(yards, (yardId) => ({ account_id: accountId, yard_id: yardId })),
    );
    const stamped = activeEntriesForTenant(tenantId).map((entry) => ({ account_id: entry.accountId, yard_id: entry.yardId ?? null }));
    return accountReachFromYards(linked, stamped, scope.yardIds);
  },
};
