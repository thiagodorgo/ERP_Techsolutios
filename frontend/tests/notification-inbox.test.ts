import assert from "node:assert/strict";
import test from "node:test";

import { listInboxNotifications, listNotifications, getUnreadNotificationCount } from "../src/modules/notifications/notification.service";
import { listMockNotifications } from "../src/modules/notifications/notification.mock";

process.env.VITE_API_BASE_URL = "/api/v1";
process.env.VITE_USE_MOCKS = "false";

test("T-F6-AVISOS-CAIXA: lista pessoal inclui silenciadas e permite filtrá-las sem alterar o sino", async (t) => {
  const pedidos: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input), "https://example.invalid");
    pedidos.push(url.pathname + url.search);
    return Response.json({ data: url.pathname.endsWith("/unread-count") ? { count: 0 } : [] });
  });

  const contexto = { tenantId: "org-de-teste" };
  await listInboxNotifications(contexto);
  await listInboxNotifications(contexto, { status: "unread", muted: "only" });
  await listNotifications(contexto);
  assert.deepEqual(await getUnreadNotificationCount(contexto), { count: 0 });
  assert.deepEqual(pedidos, [
    "/api/v1/notifications?muted=include&limit=100&offset=0",
    "/api/v1/notifications?status=unread&muted=only&limit=100&offset=0",
    "/api/v1/notifications?limit=100&offset=0",
    "/api/v1/notifications/unread-count",
  ]);
});

test("T-F6-AVISOS-CAIXA-MOCK: a caixa de demonstração não inventa itens silenciados", async (t) => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: globalThis.setTimeout },
  });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  assert.ok((await listMockNotifications({ muted: "include" })).length > 0);
  assert.deepEqual(await listMockNotifications({ muted: "only" }), []);
});
