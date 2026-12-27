import assert from "node:assert/strict";
import test from "node:test";
import { NotificationService } from "../src/modules/notifications/notification.service.js";

test("leitura de aviso de remoção oculta dados quando o alcance mudou", async () => {
  const date = new Date();
  const notification = { id: "aviso", tenantId: "org", recipientUserId: "operador", type: "authority.removal_new_info", title: "Informação nova", message: "Placa ABC1D23", severity: "critical", status: "unread", sourceType: "authority_removal_request", sourceId: "pedido", actionUrl: "/patios/pedidos", metadata: {}, createdAt: date, updatedAt: date };
  const repository = { listByRecipient: async () => [notification] };
  const resolver = async () => ({ content: new Set<string>(), principal: new Map<string, string | null>() });
  const service = new (NotificationService as any)(repository, undefined, undefined, resolver);
  const [result] = await service.listMyNotifications({ tenantId: "org", userId: "operador", roles: [], permissions: [] });
  assert.doesNotMatch(result.message, /ABC1D23/);
  assert.equal(result.sourceId, undefined);
  assert.equal(result.actionUrl, undefined);
});
