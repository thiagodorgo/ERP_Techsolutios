import type { ReleaseQueueStatusTotal } from "./impound.types.js";

type QueueGroup = {
  readonly status: string;
  readonly yardId: string | null;
  readonly originAuthority: string;
  readonly count: number;
};

export function releaseQueueTotals(
  groups: readonly QueueGroup[],
  restrictedByStatus: ReadonlyMap<string, number>,
): ReleaseQueueStatusTotal[] {
  const statuses = new Map<string, { total: number; yards: Map<string | null, number>; authorities: Map<string, number> }>();
  for (const group of groups) {
    const status = statuses.get(group.status) ?? { total: 0, yards: new Map(), authorities: new Map() };
    status.total += group.count;
    status.yards.set(group.yardId, (status.yards.get(group.yardId) ?? 0) + group.count);
    status.authorities.set(group.originAuthority, (status.authorities.get(group.originAuthority) ?? 0) + group.count);
    statuses.set(group.status, status);
  }
  return [...statuses.keys()].sort().map((status) => {
    const { total, yards, authorities } = statuses.get(status)!;
    return {
      status,
      total,
      withRestriction: restrictedByStatus.get(status) ?? 0,
      byYard: [...yards].map(([yardId, count]) => ({ yardId, count }))
        .sort((a, b) => b.count - a.count || (a.yardId ?? "").localeCompare(b.yardId ?? "")),
      byAuthority: [...authorities].map(([originAuthority, count]) => ({ originAuthority, count }))
        .sort((a, b) => b.count - a.count || a.originAuthority.localeCompare(b.originAuthority)),
    };
  });
}
