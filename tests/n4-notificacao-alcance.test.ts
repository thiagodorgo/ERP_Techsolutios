import assert from "node:assert/strict";
import test from "node:test";
import { hideUnreadableRemovalNotices } from "../src/modules/notifications/notification.removal-visibility.js";
import type { Notification, NotificationActorContext } from "../src/modules/notifications/notification.types.js";
test("aviso sem alcance oculta título e identificadores", async () => {
  const item = { id: "n", sourceType: "authority_removal_request", title: "ABC1234", message: "rua", sourceId: "pedido", actionUrl: "/pedido", metadata: { yard: "p" } } as Notification;
  const [result] = await hideUnreadableRemovalNotices(async () => ({ content: new Set(), principal: new Map() }), {} as NotificationActorContext, [item]);
  assert.ok(!JSON.stringify(result).includes("ABC1234"));
  assert.equal(result.sourceId, undefined);
  assert.equal(result.actionUrl, undefined);
});
test("quem enxerga o pedido, mas não o conteúdo, lê a placa e o link do pedido e nada do texto gravado", async () => {
  const item = { id: "n", sourceType: "authority_removal_request", title: "Informação nova", message: "ORGAO-DOIS, RUA-B", sourceId: "pedido", actionUrl: undefined, metadata: { removalContentYardId: "b" } } as unknown as Notification;
  const [result] = await hideUnreadableRemovalNotices(async () => ({ content: new Set(), principal: new Map([["n", "ABC1D23"]]) }), {} as NotificationActorContext, [item]);
  assert.match(result!.message, /ABC1D23/);
  assert.equal(result!.sourceId, "pedido");
  assert.equal(result!.actionUrl, "/patios/pedidos");
  assert.doesNotMatch(JSON.stringify(result), /ORGAO-DOIS|RUA-B|removalContentYardId/);
});
