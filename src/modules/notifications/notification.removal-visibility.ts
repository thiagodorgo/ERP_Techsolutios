import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { Notification, NotificationActorContext } from "./notification.types.js";

// `principal`: avisos cujo pedido a pessoa enxerga hoje, com a placa do pedido.
export type ReadableRemovalNotices = { readonly content: ReadonlySet<string>; readonly principal: ReadonlyMap<string, string | null> };
export type ReadableRemovalNoticesResolver = (actor: NotificationActorContext, items: readonly Notification[]) => Promise<ReadableRemovalNotices | undefined>;

export async function hideUnreadableRemovalNotices(resolve: ReadableRemovalNoticesResolver | undefined, actor: NotificationActorContext, items: readonly Notification[]): Promise<readonly Notification[]> {
  const targets = items.filter((item) => item.sourceType === "authority_removal_request");
  if (!resolve || targets.length === 0) return items;
  let readable: ReadableRemovalNotices | undefined;
  try { readable = await resolve(actor, targets); } catch { readable = { content: new Set(), principal: new Map() }; }
  if (!readable) return items;
  return items.map((item) => {
    if (item.sourceType !== "authority_removal_request") return item;
    // Enxerga o pedido, mas não o que chegou de outro órgão: a placa e o link do pedido, nunca o texto gravado, que pode trazer o conteúdo.
    if (!readable!.content.has(item.id) && readable!.principal.has(item.id)) {
      const plate = readable!.principal.get(item.id) ?? "sem placa informada";
      return { ...item, title: "Aviso de pedido", message: `Há um aviso no pedido do veículo ${plate}. Abra o pedido para ver.`, actionUrl: "/patios/pedidos", metadata: {} };
    }
    if (!readable!.content.has(item.id)) return { ...item, title: "Aviso de pedido", message: "Os dados deste pedido não estão disponíveis para você.", sourceId: undefined, actionUrl: undefined, metadata: {} };
    const { removalContentYardId: _yard, ...metadata } = item.metadata;
    return readable!.principal.has(item.id) ? { ...item, metadata } : { ...item, sourceId: undefined, actionUrl: undefined, metadata };
  });
}

export function removalNoticeResolver(client: PrismaClient): ReadableRemovalNoticesResolver {
  return (actor, items) => withTenantRls(client, actor.tenantId, async (tx) => {
    const reach = await readEffectiveReachInTx(tx, actor);
    const ids = items.flatMap((item) => item.sourceId ? [item.sourceId] : []);
    const yards = [...reach.yardIds];
    const predicate = reach.organizationWide ? Prisma.sql`TRUE` : yards.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`(r.yard_id = ANY(${yards}::uuid[]) OR ip.yard_id = ANY(${yards}::uuid[]))`;
    const rows = ids.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string; plate: string | null }>>(Prisma.sql`
      SELECT r.id, r.plate FROM authority_removal_requests r
      LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
      WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ANY(${ids}::uuid[]) AND ${predicate}`);
    const visible = new Map(rows.map((row) => [row.id, row.plate]));
    const principal = new Map(items.flatMap((item) => item.sourceId && visible.has(item.sourceId) ? [[item.id, visible.get(item.sourceId) ?? null] as const] : []));
    const content = new Set(items.filter((item) => {
      const contentYard = item.metadata.removalContentYardId;
      return reach.organizationWide || (typeof contentYard === "string" ? reach.yardIds.has(contentYard) : contentYard === undefined && !!item.sourceId && visible.has(item.sourceId));
    }).map((item) => item.id));
    return { content, principal };
  });
}
