import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { Notification, NotificationActorContext } from "./notification.types.js";

export type ReadableRemovalNoticesResolver = (actor: NotificationActorContext, items: readonly Notification[]) => Promise<ReadonlySet<string> | undefined>;

export async function hideUnreadableRemovalNotices(resolve: ReadableRemovalNoticesResolver | undefined, actor: NotificationActorContext, items: readonly Notification[]): Promise<readonly Notification[]> {
  const targets = items.filter((item) => item.sourceType === "authority_removal_request");
  if (!resolve || targets.length === 0) return items;
  let readable: ReadonlySet<string> | undefined;
  try { readable = await resolve(actor, targets); } catch { readable = new Set(); }
  if (!readable) return items;
  return items.map((item) => item.sourceType !== "authority_removal_request" || readable!.has(item.id)
    ? item
    : { ...item, message: "Os dados deste pedido não estão disponíveis para você.", sourceId: undefined, actionUrl: undefined, metadata: {} });
}

export function removalNoticeResolver(client: PrismaClient): ReadableRemovalNoticesResolver {
  return (actor, items) => withTenantRls(client, actor.tenantId, async (tx) => {
    const reach = await readEffectiveReachInTx(tx, actor);
    const ids = items.flatMap((item) => item.sourceId ? [item.sourceId] : []);
    const yards = [...reach.yardIds];
    const predicate = reach.organizationWide ? Prisma.sql`TRUE` : yards.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`(r.yard_id = ANY(${yards}::uuid[]) OR ip.yard_id = ANY(${yards}::uuid[]))`;
    const rows = ids.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT r.id FROM authority_removal_requests r
      LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
      WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ANY(${ids}::uuid[]) AND ${predicate}`);
    const visible = new Set(rows.map((row) => row.id));
    return new Set(items.filter((item) => {
      const contentYard = item.metadata.removalContentYardId;
      return !!item.sourceId && visible.has(item.sourceId) && (reach.organizationWide || (typeof contentYard === "string" && reach.yardIds.has(contentYard)));
    }).map((item) => item.id));
  });
}
