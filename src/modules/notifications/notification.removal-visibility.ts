import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { buildRemovalYardAccessPredicate } from "../authority/authority-removal-queue.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { Notification, NotificationActorContext } from "./notification.types.js";

export const REMOVAL_NOTICE_SOURCE = "authority_removal_request";
export const REMOVAL_OPENING_NOTICE = "authority.removal_requested";

// `principal`: avisos cujo pedido a pessoa enxerga hoje, com a placa do pedido.
export type ReadableRemovalNotices = { readonly content: ReadonlySet<string>; readonly principal: ReadonlyMap<string, string | null> };
export type ReadableRemovalNoticesResolver = (actor: NotificationActorContext, items: readonly Notification[]) => Promise<ReadableRemovalNotices | undefined>;

export async function hideUnreadableRemovalNotices(
  resolve: ReadableRemovalNoticesResolver | undefined,
  actor: NotificationActorContext,
  items: readonly Notification[],
  options: { readonly keepRedactedOpening?: boolean } = {},
): Promise<readonly Notification[]> {
  const targets = items.filter((item) => item.sourceType === REMOVAL_NOTICE_SOURCE);
  if (!resolve || targets.length === 0) return items;
  let readable: ReadableRemovalNotices | undefined;
  try { readable = await resolve(actor, targets); } catch { readable = { content: new Set(), principal: new Map() }; }
  if (!readable) return items;
  return items.flatMap((item): Notification[] => {
    if (item.sourceType !== REMOVAL_NOTICE_SOURCE) return [item];
    if (item.type === REMOVAL_OPENING_NOTICE && !readable!.content.has(item.id) && !options.keepRedactedOpening) return [];
    // Enxerga o pedido, mas não o que chegou de outro órgão: a placa e o link do pedido, nunca o texto gravado, que pode trazer o conteúdo.
    if (!readable!.content.has(item.id) && readable!.principal.has(item.id)) {
      const plate = readable!.principal.get(item.id) ?? "sem placa informada";
      return [{ ...item, title: "Aviso de pedido", message: `Há um aviso no pedido do veículo ${plate}. Abra o pedido para ver.`, actionUrl: "/patios/pedidos", metadata: {} }];
    }
    if (!readable!.content.has(item.id)) return [{ ...item, title: "Aviso de pedido", message: "Os dados deste pedido não estão disponíveis para você.", sourceId: undefined, actionUrl: undefined, metadata: {} }];
    const { removalContentYardId: _yard, ...metadata } = item.metadata;
    return [readable!.principal.has(item.id) ? { ...item, metadata } : { ...item, sourceId: undefined, actionUrl: undefined, metadata }];
  });
}

export function removalNoticeResolver(client: PrismaClient): ReadableRemovalNoticesResolver {
  return (actor, items) => withTenantRls(client, actor.tenantId, async (tx) => {
    const reach = await readEffectiveReachInTx(tx, actor);
    const ids = items.flatMap((item) => item.sourceId ? [item.sourceId] : []);
    const rows = ids.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string; plate: string | null; yard_id: string | null }>>(Prisma.sql`
      SELECT r.id, r.plate, r.yard_id FROM authority_removal_requests r
      LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
      WHERE r.tenant_id = ${actor.tenantId}::uuid AND r.id = ANY(${ids}::uuid[]) AND ${buildRemovalYardAccessPredicate(reach)}`);
    const visible = new Map(rows.filter((row) => reach.organizationWide || (row.yard_id !== null && reach.yardIds.has(row.yard_id)))
      .map((row) => [row.id, row.plate]));
    const principal = new Map(items.flatMap((item) => item.sourceId && visible.has(item.sourceId) ? [[item.id, visible.get(item.sourceId) ?? null] as const] : []));
    const content = new Set(items.filter((item) => {
      const canReadPrincipal = principal.has(item.id);
      if (item.type === REMOVAL_OPENING_NOTICE) return canReadPrincipal;

      const contentYard = item.metadata.removalContentYardId;
      // O emissor pode entregar só o conteúdo juntado, sem vincular o pedido principal.
      if (item.type === "authority.removal_new_info" && !item.sourceId && typeof contentYard === "string") {
        return reach.organizationWide || reach.yardIds.has(contentYard);
      }
      return canReadPrincipal && (reach.organizationWide || contentYard === undefined ||
        (typeof contentYard === "string" && reach.yardIds.has(contentYard)));
    }).map((item) => item.id));
    return { content, principal };
  });
}
