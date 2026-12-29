import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express from "express";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import {
  AuctionEventService,
  type AuctionEligibilityCandidateData,
  type AuctionEventBalanceSnapshotPort,
} from "../src/modules/auction/auction.service.js";
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";

type Snapshot = Awaited<ReturnType<AuctionEventBalanceSnapshotPort>>;
const dayMs = 86_400_000;
const read = "impound:read";
const project = "charging:project";
const chargingRead = "charging:read";

function candidate(): AuctionEligibilityCandidateData {
  const enteredAt = new Date(Date.now() - 90 * dayMs);
  return {
    processId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    yardId: null,
    authorityId: randomUUID(),
    branchId: null,
    enteredAt,
    ownerArAt: enteredAt,
    registeredNotice: true,
    auctionEligibleDay: 60,
    plate: null,
    vehicleLabel: null,
    timezone: "America/Sao_Paulo",
    restrictionAlerts: [],
    notificationTrailComplete: true,
    chainOk: true,
    hasActiveRelease: false,
  };
}

async function fixture(t: TestContext) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const auctionOn = new Date(Date.now() + 10 * dayMs).toISOString().slice(0, 10);
  const candidates = [candidate(), candidate(), candidate()];
  const ids = candidates.map(({ processId }) => processId);
  const projection = (projectionBalance: string) => ({
    projectionBalance, asOf: auctionOn, asOfSource: "requested",
  });
  const balances = new Map<string, Snapshot>([
    [ids[0], projection("9999999999.99")],
    [ids[1], projection("100.00")],
    [ids[2], projection("0.02")],
  ]);
  const projected: string[] = [];
  let writes = 0;
  class Repository extends InMemoryAuctionEventRepository {
    override async addLots(...args: Parameters<InMemoryAuctionEventRepository["addLots"]>) {
      writes++;
      return super.addLots(...args);
    }
  }
  const repo = new Repository(async () => true, async () => false, async () => true);
  const { event } = await repo.create(tenantId, userId, randomUUID(), {
    branchId: null, name: "Prévia", auctionOn: new Date(auctionOn),
    edictOn: null, classification: "SCRAP", legacyClassificationLabel: null,
  });
  const svc = new AuctionEventService(
    repo, LEITOR_DA_EMPRESA_INTEIRA, async () => candidates, async (tenant, id, date, actor) => {
      assert.equal(tenant, tenantId);
      assert.equal(date, auctionOn);
      assert.equal(actor.userId, userId);
      projected.push(id);
      return balances.get(id) ?? null;
    },
  );
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createAuctionRouter(undefined, undefined, async () => svc));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-events/${event.id}`;
  async function call(path: string, permissions: string, body?: unknown) {
    const response = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId,
        "x-role": "manager", "x-permissions": permissions,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    assert.match(response.headers.get("content-type") ?? "", /application\/json/, raw);
    return { status: response.status, body: JSON.parse(raw) };
  }
  return {
    ids, candidates, balances, projection, projected, call, writes: () => writes,
    // Todo o estado guardado pelo repositório: evento, lotes, trilha e o que vier a ser acrescentado.
    state: () => structuredClone(Object.fromEntries(
      Object.entries(repo).filter(([, value]) => typeof value !== "function"))) as Record<string, unknown[]>,
    include: (processId: string) => svc.addLots({ tenantId, userId }, event.id, { classification: "CONSERVED", process_ids: [processId] }),
    preview: (permissions: readonly string[], processIds: readonly string[]) =>
      svc.previewLots({ tenantId, userId, permissions }, event.id, { process_ids: processIds }),
    publish: () => repo.publish(tenantId, event.id, userId, new Date()),
    lots: async () => (await svc.listLots({ tenantId, userId }, event.id, {})).total,
  };
}

test("T-Y5-L8A soma só os IDs de páginas distintas, com centavos exatos e sem gravar lote", async (t) => {
  const f = await fixture(t);
  const permissions = `${read},${project},${chargingRead}`;
  const first = await f.call("/eligible?limit=1", permissions);
  const last = await f.call("/eligible?limit=1&offset=2", permissions);
  assert.equal(first.body.items[0].process_id, f.ids[0]);
  assert.equal(last.body.items[0].process_id, f.ids[2]);
  f.projected.length = 0;

  const result = await f.call("/lots/preview", permissions, { process_ids: [f.ids[2], f.ids[0]] });
  assert.deepEqual(result, { status: 200, body: { count: 2, balance: "10000000000.01" } });
  assert.deepEqual(f.projected.sort(), [f.ids[0], f.ids[2]].sort());
  assert.equal(f.writes(), 0);
  assert.equal(await f.lots(), 0);
});

test("T-Y5-L8A M-Y5-L8A-1 nunca fornece subtotal quando falta um saldo autorizado", async (t) => {
  const f = await fixture(t);
  const input = { process_ids: f.ids.slice(0, 2) };
  const permissions = `${read},${project},${chargingRead}`;
  const unavailable = { status: 200, body: { count: 2, balance: null } };
  assert.deepEqual(await f.call("/lots/preview", read, input), unavailable);
  assert.deepEqual(await f.call("/lots/preview", `${read},${project}`, input), unavailable);
  assert.deepEqual(await f.call("/lots/preview", `${read},${chargingRead}`, input), unavailable);

  f.balances.set(f.ids[1], null);
  assert.deepEqual(await f.call("/lots/preview", permissions, input), unavailable);

  f.balances.set(f.ids[1], { ...f.projection("125.50"), blocked: "no_current_tariff" });
  assert.deepEqual(await f.call("/lots/preview", permissions, input), unavailable);
  assert.equal(f.writes(), 0);
});

test("T-Y5-L8A serviço só devolve total com leitura de cobrança e alçada de projeção", async (t) => {
  const f = await fixture(t);
  const ids = [f.ids[1], f.ids[2]];
  assert.deepEqual(await f.preview([read, project], ids), { count: 2, balance: null });
  assert.deepEqual(await f.preview([read, chargingRead], ids), { count: 2, balance: null });
  assert.deepEqual(await f.preview([read, chargingRead, project], ids), { count: 2, balance: "100.02" });
});

test("T-Y5-L8A aplica a guarda de leitura, o limite vigente e a régua de candidatos", async (t) => {
  const f = await fixture(t);
  const permissions = `${read},${project},${chargingRead}`;
  const input = { process_ids: [f.ids[0]] };
  assert.equal((await f.call("/lots/preview", project, input)).status, 403);
  const overLimit = await f.call("/lots/preview", permissions, { process_ids: Array.from({ length: 501 }, () => randomUUID()) });
  assert.equal(overLimit.status, 400);
  assert.equal(overLimit.body.error.reason, "process_ids_limit");

  const duplicate = await f.call("/lots/preview", permissions, { process_ids: [f.ids[0], f.ids[0].toUpperCase()] });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.error.reason, "process_ids_duplicate");

  const missing = await f.call("/lots/preview", permissions, { process_ids: [f.ids[0], randomUUID()] });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.reason, "process_not_found");
  assert.deepEqual(f.projected, []);

  f.candidates[0] = { ...f.candidates[0], hasActiveRelease: true };
  const stale = await f.call("/lots/preview", permissions, input);
  assert.equal(stale.status, 422);
  assert.deepEqual(stale.body.error.items, [{ process_id: f.ids[0], reasons: ["release_in_progress"] }]);

  await f.publish();
  const published = await f.call("/lots/preview", permissions, input);
  assert.equal(published.status, 422);
  assert.equal(published.body.error.reason, "event_not_draft");
  assert.equal(f.writes(), 0);
});

// O censo o6r07c classifica este POST como LEITURA e não o exercita; esta é a prova de que ele não grava.
test("T-Y5-L8A a prévia não muda evento, lotes nem trilha, no sucesso e na recusa", async (t) => {
  const f = await fixture(t);
  const permissions = `${read},${project},${chargingRead}`;
  await f.include(f.ids[1]);
  const before = f.state();
  for (const field of ["events", "lots", "changesRows"]) assert.ok(before[field]?.length > 0, `${field} vazio`);

  assert.equal((await f.call("/lots/preview", permissions, { process_ids: [f.ids[0], f.ids[2]] })).status, 200);
  assert.deepEqual(f.state(), before);
  assert.equal((await f.call("/lots/preview", permissions, { process_ids: [randomUUID()] })).status, 404);
  assert.deepEqual(f.state(), before);
});
