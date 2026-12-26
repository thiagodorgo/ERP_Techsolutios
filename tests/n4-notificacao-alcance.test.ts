import assert from "node:assert/strict";
import test from "node:test";
import { hideUnreadableRemovalNotices } from "../src/modules/notifications/notification.removal-visibility.js";
import type { Notification, NotificationActorContext } from "../src/modules/notifications/notification.types.js";
test("aviso sem alcance oculta título e identificadores", async () => {
  const item = { id: "n", sourceType: "authority_removal_request", title: "ABC1234", message: "rua", sourceId: "pedido", actionUrl: "/pedido", metadata: { yard: "p" } } as Notification;
  const [result] = await hideUnreadableRemovalNotices(async () => ({ content: new Set(), principal: new Set() }), {} as NotificationActorContext, [item]);
  assert.ok(!JSON.stringify(result).includes("ABC1234"));
  assert.equal(result.sourceId, undefined);
  assert.equal(result.actionUrl, undefined);
});
