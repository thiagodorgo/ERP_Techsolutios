import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { gzipSync } from "node:zlib";
import express from "express";
import { createProviderWebhookRouter, PROVIDER_WEBHOOK_MOUNT_PATH } from "../src/modules/provider-connections/provider-webhook.routes.js";
import { verifyStripeConnectionWebhook } from "../src/modules/provider-connections/provider-webhook.verifier.js";

test("T-F4C-03 assinatura inválida é recusada; modo e referência vêm do evento verificado", () => {
  const secret = randomBytes(32).toString("hex");
  const now = new Date("2026-12-29T10:00:00Z");
  const timestamp = Math.floor(now.getTime() / 1000);
  const reference = "patio:3ed792fd-2316-4878-8154-3eb60b44cf8a";
  const raw = Buffer.from(JSON.stringify({
    id: "evt_fixture",
    livemode: false,
    data: { object: { id: "cs_fixture", metadata: { external_reference: reference } } },
  }));
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest("hex");
  const signature = `t=${timestamp},v1=${digest}`;
  assert.deepEqual(verifyStripeConnectionWebhook(raw, signature, secret, "sandbox", now), {
    eventId: "evt_fixture", chargeId: "cs_fixture", externalReference: reference,
  });
  assert.equal(verifyStripeConnectionWebhook(raw, signature, secret, "production", now), null);
  assert.equal(verifyStripeConnectionWebhook(raw, signature, secret, "sandbox", new Date(now.getTime() + 301_000)), null);
  assert.equal(verifyStripeConnectionWebhook(Buffer.concat([raw, Buffer.from(" ")]), signature, secret, "sandbox", now), null);
});

test("T-F4C-02/16 tratador local encerra chave ausente, corpo excessivo e falha interna", async (t) => {
  const app = express();
  const known = randomBytes(32).toString("hex");
  const route = { tenant_id: "tenant", connection_id: "connection" };
  let calls = 0;
  let downstream = 0;
  app.use(PROVIDER_WEBHOOK_MOUNT_PATH, createProviderWebhookRouter(async () => ({
    async findRoute(key) { return key === known ? route : null; },
    async record(_route, routeKey, raw, signature) {
      assert.equal(routeKey === known, true);
      calls++;
      if (raw.toString() === "failure") throw new Error("private storage detail");
      return signature ? 200 : 401;
    },
  })));
  app.use((_req, res) => { downstream++; res.status(404).end(); });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}${PROVIDER_WEBHOOK_MOUNT_PATH}`;
  async function request(key: string, body?: string, signature?: string) {
    return fetch(`${base}/${key}`, {
      method: body === undefined ? "GET" : "POST",
      body,
      headers: signature ? { "stripe-signature": signature } : undefined,
    });
  }

  const wrongMethod = await request(known);
  assert.equal(wrongMethod.status, 404);
  const missing = await request(randomBytes(32).toString("hex"), "x".repeat(256 * 1024 + 1));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), await wrongMethod.json());
  await t.test("T-F4C-11 corpo excessivo responde 413 sem corpo, assinatura ou chave no log e na resposta", async (t) => {
    const bodyMarker = "F4C11_BODY_SENTINEL";
    const signatureMarker = "F4C11_SIGNATURE_SENTINEL";
    const output: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream);
      t.mock.method(stream, "write", (...args: Parameters<typeof write>) => {
        output.push(String(args[0]));
        return write(...args);
      });
    }
    const response = await request(known, bodyMarker + "x".repeat(256 * 1024), signatureMarker);
    const body = await response.text();
    const headers = JSON.stringify(Array.from(response.headers.entries()));
    const log = output.join("");
    for (const [field, marker] of [["corpo", bodyMarker], ["assinatura", signatureMarker], ["chave", known]]) {
      assert.equal(log.includes(marker), false, `T-F4C-11: ${field} no log`);
      assert.equal((headers + body).includes(marker), false, `T-F4C-11: ${field} na resposta`);
    }
    assert.equal(response.status, 413);
    assert.deepEqual(JSON.parse(body), { error: "invalid_webhook_body" });
  });
  assert.equal(calls, 0);
  const invalid = await request(known, "{}");
  assert.equal(invalid.status, 401);
  assert.equal(await invalid.text(), "");
  const unavailable = await request(known, "failure", "synthetic-signature");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "temporarily_unavailable" });
  assert.equal((await request(known, "{}", "synthetic-signature")).status, 200);
  assert.equal(calls, 3);
  assert.equal(downstream, 0);
});

test("T-F4C-15/16 falhas de banco, cofre e leitor ficam na barreira local", async (t) => {
  const app = express();
  const keys = {
    db: randomBytes(32).toString("hex"),
    vault: randomBytes(32).toString("hex"),
    revoked: randomBytes(32).toString("hex"),
  };
  const marker = "F4C16_PRIVATE_DETAIL";
  const signature = "F4C16_SIGNATURE_SENTINEL";
  const observed: Array<{ signature: string | undefined; distinctSignaturePresent: boolean; rawSignaturePresent: boolean }> = [];
  const storedBodies: string[] = [];
  let finalCalls = 0;
  app.use(PROVIDER_WEBHOOK_MOUNT_PATH, (req, _res, next) => {
    const headers = req.headers;
    Object.defineProperty(req, "body", {
      configurable: true,
      set(value: unknown) {
        observed.push({
          signature: headers["stripe-signature"] as string | undefined,
          distinctSignaturePresent: req.headersDistinct["stripe-signature"] !== undefined,
          rawSignaturePresent: req.rawHeaders.some(header => header === signature),
        });
        Object.defineProperty(req, "body", { configurable: true, writable: true, value });
      },
    });
    next();
  }, createProviderWebhookRouter(async () => ({
    async findRoute(key) {
      if (key === keys.db) throw new Error(marker);
      return key === keys.vault ? { tenant_id: "tenant", connection_id: "connection" } : null;
    },
    async record(_route, _key, body) {
      storedBodies.push(body.toString());
      throw new Error(marker);
    },
  })));
  app.use((_req, _res, next) => next(new Error(marker)));
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    finalCalls++;
    res.status(500).json({ error: error.message });
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}${PROVIDER_WEBHOOK_MOUNT_PATH}`;
  async function request(key: string, compress = false) {
    const response = await fetch(`${base}/${key}`, {
      method: "POST",
      body: compress ? gzipSync(marker) : marker,
      headers: { "stripe-signature": signature, ...(compress ? { "content-encoding": "gzip" } : {}) },
    });
    const body = await response.text();
    for (const secret of [...Object.values(keys), signature, marker]) assert.equal(body.includes(secret), false);
    return { status: response.status, body: JSON.parse(body) };
  }
  const unavailable = { status: 503, body: { error: "temporarily_unavailable" } };
  assert.deepEqual(await request(keys.db), unavailable);
  assert.deepEqual(await request(keys.vault), unavailable);
  assert.equal((await request(keys.revoked)).status, 404);
  assert.deepEqual(await request(keys.vault, true), unavailable);
  assert.deepEqual(storedBodies, [marker]);
  assert.ok(observed.length > 0);
  assert.ok(observed.every(header => header.signature === undefined && !header.distinctSignaturePresent && !header.rawSignaturePresent));
  assert.equal(finalCalls, 0);
});
