import type { NotificationService } from "../notifications/notification.service.js";
import type { Notification } from "../notifications/notification.types.js";
import type { InventoryRepository } from "./inventory.repository.js";

const MAX_ITEMS_PER_RUN = 100;

/**
 * R7.5 — idempotent "reorder point reached" notification job. Lists the ACTIVE
 * items whose derived saldo is at/below their reorder point (`needsReorder`,
 * itself derived from lead time + safety stock + 90-day usage) and creates ONE
 * `Notification` per (item, recipient) via the existing NotificationService with a
 * STABLE idempotencyKey `reorder_point:<itemId>:<yyyy-mm-dd>`.
 *
 * The date window makes the key stable within the SAME day: because the
 * notification repository de-duplicates on `(tenant_id, recipient_user_id,
 * idempotency_key)`, running this twice on the same day yields exactly one
 * notification per (item, recipient). The message suggests reposição and links to the
 * item detail screen (`/inventory/<itemId>`) — it NEVER creates a purchase order (R7.5:
 * no auto-purchase). B-SAN3-06a (D-TELAS-SAN3-06a): the purchase-orders screen left the
 * menu and the routes, so the link no longer points there.
 *
 * Reuses existing storage only (Notification) — no new persistence.
 */
export type RunReorderPointNotificationsContext = {
  readonly tenantId: string;
  readonly repository: InventoryRepository;
  readonly notificationService: NotificationService;
  readonly recipientUserIds: readonly string[];
  readonly now?: Date;
};

export async function runReorderPointNotifications(
  context: RunReorderPointNotificationsContext,
): Promise<readonly Notification[]> {
  const now = context.now ?? new Date();
  const day = now.toISOString().slice(0, 10); // yyyy-mm-dd — stable window per item per day.

  const created: Notification[] = [];

  // P-VARREDURA-ESTOQUE-100 — antes `limit:100, offset:0` SEM laço deixava o 101.º item abaixo do ponto de
  // pedido sem alerta para sempre. Agora percorre todas as páginas (offset) até esgotar o `total` do filtro
  // derivado `needsReorder`; a chave idempotente por (item, dia) continua: reler uma página já avisada não duplica.
  let offset = 0;
  let remaining = Number.POSITIVE_INFINITY;
  while (offset < remaining) {
    const page = await context.repository.listItems({
      tenantId: context.tenantId,
      isActive: true,
      needsReorder: true,
      limit: MAX_ITEMS_PER_RUN,
      offset,
    });
    remaining = page.total;
    if (page.items.length === 0) break;

    for (const item of page.items) {
      for (const recipientUserId of context.recipientUserIds) {
        const notification = await context.notificationService.createNotification({
          tenantId: context.tenantId,
          recipientUserId,
          type: "inventory.reorder_point",
          title: "Ponto de pedido atingido",
          message:
            `O item ${item.sku} (${item.name}) atingiu o ponto de pedido ` +
            `(saldo ${item.saldo}, ponto ${item.reorderPoint ?? "-"}). ` +
            "Considere repor o estoque.",
          severity: "warning",
          sourceType: "inventory_item",
          sourceId: item.id,
          actionUrl: `/inventory/${item.id}`,
          idempotencyKey: `reorder_point:${item.id}:${day}`,
          metadata: {
            itemId: item.id,
            sku: item.sku,
            saldo: item.saldo,
            reorderPoint: item.reorderPoint,
          },
        });

        created.push(notification);
      }
    }

    offset += page.items.length;
  }

  return created;
}
