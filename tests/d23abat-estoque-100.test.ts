import assert from "node:assert/strict";
import test from "node:test";

import { runReorderPointNotifications } from "../src/modules/inventory/inventory.notifications.js";
import type { InventoryRepository } from "../src/modules/inventory/inventory.repository.js";
import type { ListInventoryItemsResult } from "../src/modules/inventory/inventory.types.js";
import type { NotificationService } from "../src/modules/notifications/notification.service.js";
import type { Notification } from "../src/modules/notifications/notification.types.js";

// P-VARREDURA-ESTOQUE-100 — `runReorderPointNotifications` listava com `limit: 100, offset: 0` SEM laço:
// com mais de 100 itens abaixo do ponto de pedido, o 101.º em diante NUNCA recebia o alerta de reposição.
// A função agora percorre TODAS as páginas (offset) e o teste exige 150 notificações, não 100.

function pageOfItems(total: number, offset: number, limit: number): ListInventoryItemsResult["items"] {
  const rows = Array.from({ length: total }, (_, i) => ({
    id: `item-${i}`,
    sku: `SKU-${i}`,
    name: `Item ${i}`,
    saldo: 1,
    reorderPoint: 5,
    needsReorder: true,
  })).slice(offset, offset + limit);
  // O produtor só lê id/sku/name/saldo/reorderPoint; os demais campos de InventoryItemView são irrelevantes aqui.
  return rows as unknown as ListInventoryItemsResult["items"];
}

test("P-VARREDURA-ESTOQUE-100: ponto de pedido notifica TODOS os itens (acima de 100)", async () => {
  const total = 150;

  const repository = {
    listItems: async (input: {
      tenantId: string;
      limit: number;
      offset: number;
      isActive?: boolean;
      needsReorder?: boolean;
    }) => ({
      items: pageOfItems(total, input.offset, input.limit),
      total,
      limit: input.limit,
      offset: input.offset,
    }),
  } as unknown as InventoryRepository;

  const created: Notification[] = [];
  const notificationService = {
    createNotification: async (input: {
      tenantId: string;
      recipientUserId: string;
      type: string;
      title: string;
      message: string;
      metadata?: Record<string, unknown>;
      sourceId?: string;
    }) => {
      const n = {
        id: `n-${created.length}`,
        tenantId: input.tenantId,
        recipientUserId: input.recipientUserId,
        type: input.type,
        title: input.title,
        message: input.message,
        severity: "warning",
        status: "pending",
        sourceId: input.sourceId,
        metadata: input.metadata ?? {},
        createdAt: new Date(),
        updatedAt: new Date(),
      } as Notification;
      created.push(n);
      return n;
    },
  } as unknown as NotificationService;

  const result = await runReorderPointNotifications({
    tenantId: "tenant-1",
    repository,
    notificationService,
    recipientUserIds: ["recipient-1"],
    now: new Date("2026-12-29T12:00:00Z"),
  });

  assert.equal(result.length, total, "todas as páginas devem ser percorridas");
  assert.equal(created.length, total);
  assert.deepEqual(
    new Set(result.map((n) => n.sourceId)).size,
    total,
    "uma notificação distinta por item",
  );
});