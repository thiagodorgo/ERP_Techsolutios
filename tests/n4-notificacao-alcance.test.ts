import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { hideUnreadableRemovalNotices, removalNoticeResolver } from "../src/modules/notifications/notification.removal-visibility.js";
import { InMemoryNotificationRepository } from "../src/modules/notifications/notification.repository.js";
import { NotificationService } from "../src/modules/notifications/notification.service.js";
import type { Notification, NotificationActorContext } from "../src/modules/notifications/notification.types.js";

test("G-1 caixa e contador seguem o pátio atual, mesmo com o pátio antigo gravado no aviso", async () => {
  const tenantId = "org-sintetica";
  const callId = "chamado-sintetico";
  const origin = { tenantId, userId: "operador-norte", permissions: ["notifications:read"] };
  const destination = { tenantId, userId: "operador-sul", permissions: ["notifications:read"] };
  const repository = new InMemoryNotificationRepository();
  const create = (recipientUserId: string, yardId: string) => repository.create({
    tenantId, recipientUserId, type: "authority.removal_requested", title: "Pedido de remoção",
    message: "Órgão sintético, Rua Sintética.", severity: "critical", sourceType: "authority_removal_request",
    sourceId: callId, actionUrl: "/patios/pedidos", metadata: { removalContentYardId: yardId },
  });
  const original = await create(origin.userId, "norte");
  let currentYard = "norte";
  const prisma = {
    $transaction: (useTx: (tx: unknown) => unknown) => useTx({
      $executeRaw: async () => undefined,
      userAccessScope: {
        findMany: async ({ where }: { where: { user_id: string } }) => [{
          id: where.user_id, scope_type: "YARD", yard_id: where.user_id === origin.userId ? "norte" : "sul",
        }],
      },
      $queryRaw: async ({ values }: { values: unknown[] }) =>
        Array.isArray(values[2]) && values[2].includes(currentYard) ? [{ id: callId, plate: "ABC1D23", yard_id: currentYard }] : [],
    }),
  } as unknown as PrismaClient;
  const service = new NotificationService(repository, undefined, undefined, removalNoticeResolver(prisma));
  const list = async () => Promise.all([origin, destination].map(async (actor) => (await service.listMyNotifications(actor)).length));
  assert.deepEqual(await list(), [1, 0]);

  currentYard = "sul";
  assert.deepEqual(await list(), [0, 0], "a caixa antiga perde o chamado assim que o pátio muda");
  // A emissão pela troca, com a caixa real em Postgres, é coberta em T-6 do bloco.
  const moved = await create(destination.userId, "sul");
  assert.deepEqual(await list(), [0, 1]);
  assert.deepEqual(await Promise.all([origin, destination].map((actor) => service.countUnread(actor))), [0, 1]);
  await assert.rejects(service.markAsRead(origin, original.id), { reason: "notification_not_found" });
  await assert.rejects(service.archiveNotification(origin, original.id), { reason: "notification_not_found" });
  assert.match((await service.markAsRead(destination, moved.id)).message, /Rua Sintética/);

  for (const recipientUserId of [origin.userId, destination.userId]) {
    await repository.create({
      tenantId, recipientUserId, type: "authority.removal_new_info", title: "Órgão de origem",
      message: "Endereço reservado", sourceType: "authority_removal_request", sourceId: callId,
      metadata: { removalContentYardId: "norte" },
    });
  }
  const joined = await Promise.all([origin, destination].map(async (actor) =>
    (await service.listMyNotifications(actor, { type: "authority.removal_new_info" }))[0]));
  assert.equal(joined[0]?.sourceId, undefined);
  assert.match(joined[1]!.message, /ABC1D23/);
  assert.doesNotMatch(JSON.stringify(joined), /Endereço reservado|Órgão de origem|removalContentYardId/);
});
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
