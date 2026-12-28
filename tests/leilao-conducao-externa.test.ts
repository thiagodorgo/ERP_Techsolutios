import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const processId = randomUUID();
const eventId = randomUUID();
const processRoot = `/impound-processes/${processId}/auction`;
const actions = ["eligibility", "attempts", "edicts", "appraisal", "prep", "lot", "relot"];

test("conducao interna desligada recusa todas as rotas e preserva consultas", async () => {
  const { env } = await import("../src/config/env.js");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const { createMemoryAuctionService } = await import("../src/modules/auction/auction.service.js");
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  let reached = 0;
  const marker = () => { reached++; throw { statusCode: 418, code: "REACHED", reason: "reached", message: "Reached service" }; };
  const real = createMemoryAuctionService();
  const auction = new Proxy(real, { get(target, name, receiver) {
    if (name === "then") return undefined;
    if (name === "reclassifyScrap" || name === "reclassifyUnrecoverable") return Reflect.get(target, name, receiver).bind(target);
    return marker;
  } });
  const event = new Proxy({}, { get: (_target, name) => name === "then" ? undefined : marker });
  const app = express();
  app.use(express.json());
  app.use(createAuctionRouter(async () => auction, undefined, async () => event as never));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const edictPath = `${processRoot}/edicts`;
  const edict = { edict_reference: "EDITAL-1", classification: "CONSERVED", published_at: "2026-01-01", business_days: 15 };
  const request = async (path: string, method = "POST", body = path === edictPath ? edict : {}) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": "tenant_admin" }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as { error?: { reason?: string } } };
  };
  try {
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = false;
    const blocked = [...actions.map((action) => `${processRoot}/${action}`), `/auction-events/${eventId}/publish`];
    for (const path of blocked) {
      const response = await request(path);
      assert.equal(response.status, 409, path);
      assert.equal(response.body.error?.reason, "auction_conduct_external", path);
      assert.equal(reached, 0, path);
    }
    const incompleteEdict = await request(edictPath, "POST", { ...edict, classification: "" });
    assert.equal(incompleteEdict.status, 422);
    assert.equal(incompleteEdict.body.error?.reason, "edict_incomplete");
    assert.equal(reached, 0);
    for (const action of ["reclassify-scrap", "reclassify-unrecoverable"]) {
      const response = await request(`${processRoot}/${action}`);
      assert.equal(response.status, 409, action);
      assert.equal(response.body.error?.reason, "direct_recycling_disabled", action);
      assert.equal(reached, 0, action);
    }
    for (const path of [processRoot, `/auction-events/${eventId}/eligible`, `/auction-events/${eventId}/lots`]) {
      const before = reached;
      assert.equal((await request(path, "GET")).status, 418, path);
      assert.equal(reached, before + 1, path);
    }
    for (const path of [`/auction-events/${eventId}/lots`, `${processRoot}/sale`, `${processRoot}/pickup`, `${processRoot}/deserted`]) {
      const before = reached;
      assert.equal((await request(path)).status, 418, path);
      assert.equal(reached, before + 1, path);
    }
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
    for (const path of blocked) {
      const before = reached;
      assert.equal((await request(path)).status, 418, path);
      assert.equal(reached, before + 1, path);
    }
  } finally {
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = original;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
