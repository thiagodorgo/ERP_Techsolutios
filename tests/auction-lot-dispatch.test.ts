// B-LEG-M06-09 (F1) — T-09: sem `auction:send_lot`, POST lot-dispatches responde 403;
// GET com (tela + impound:read) alcança o SERVIÇO e devolve 404 event_not_found (memória).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE ??= "memory";
process.env.LOG_LEVEL = "silent";

const AUCTION_SCREEN = "screen:patios.auctions";

test("B-LEG-M06-09 T-09 · sem auction:send_lot a rota lot-dispatches responde 403 e GET alcança o serviço", async () => {
  await withApp(async (baseUrl) => {
    const eventId = randomUUID();

    // POST guarda por (tela + auction:send_lot). Sem a permissão nova, a negação vem ANTES da verificação de tela.
    const post = await call(
      baseUrl,
      `/api/v1/auction-events/${eventId}/lot-dispatches`,
      "POST",
      ["auction:manage", AUCTION_SCREEN],
      { auctioneer_id: randomUUID() },
      "/patios/leiloes",
    );
    assert.deepEqual(
      { status: post.status, reason: post.reason },
      { status: 403, reason: "permission_required" },
      "POST sem auction:send_lot deve responder 403 permission_required",
    );

    // GET guarda por (tela + impound:read). Sem tela registrada para esta rota nova, a checagem de
    // tela é saltada e a request chega ao serviço, que devolve 404 event_not_found (evento inexistente).
    const get = await call(
      baseUrl,
      `/api/v1/auction-events/${eventId}/lot-dispatches`,
      "GET",
      ["impound:read", AUCTION_SCREEN],
      undefined,
      "/patios/leiloes",
    );
    assert.deepEqual(
      { status: get.status, reason: get.reason },
      { status: 404, reason: "event_not_found" },
      "GET com impound:read deve alcançar o serviço e responder 404 event_not_found (memória)",
    );
  });
});

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function call(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  permissions: readonly string[],
  body?: Record<string, unknown>,
  screenPath?: string,
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": randomUUID(),
      "x-user-id": randomUUID(),
      "x-role": "legacy_yard_operator",
      "x-permissions": permissions.join(","),
      ...(screenPath ? { "x-screen-path": screenPath } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const payload = (await response.json()) as { error?: { reason?: string } };
  return { status: response.status, reason: payload.error?.reason };
}