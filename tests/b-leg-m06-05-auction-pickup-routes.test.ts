import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests, type AuctionService } from "../src/modules/auction/auction.service.js";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { AuctionError, type AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

// B-LEG-M06-05a — rotas da retirada pelo app real em memória: as duas chaves nas duas camadas (T-A01), o alcance do
// processo nas rotas (T-A23) e a projeção mascarada do GET (T-A22). O RLS e as concessões persistidas ficam no -db.

type HttpResult = { status: number; reason?: string; body: Record<string, unknown> };
type Fixture = { tenantId: string; processId: string; yardId: string; userId: string; winnerId: string };

async function setup(confirmed = true): Promise<Fixture> {
  resetImpoundRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  resetYardRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const yard = getMemoryYardRepositoryForTests();
  const createdYard = await yard.createYard({ tenantId, name: "Pátio Leilão", address: "Rua Y, 2", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: createdYard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  const now = new Date();
  const base: ImpoundProcess = {
    id: randomUUID(), tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal", enteredAt: new Date(now.getTime() - 90 * 86_400_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  impound.seedProcessForTests(base);
  await impound.assignSpotAtomic({ tenantId, processId: base.id, spotId: spot.id, occurredAt: now });
  impound.seedProcessForTests({ ...impound.processes.get(base.id)!, status: "AUCTION_CLOSED", frozenAt: new Date(now.getTime() - 86_400_000) });
  getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: randomUUID(), tenantId, processId: base.id, roundNumber: 1, outcome: "SOLD", winnerRef: "Arrematante 01", soldAmount: "9500.00", recordedBy: randomUUID(), createdAt: now, updatedAt: now });
  const winner = await getMemoryPartyRepositoryForTests().create({ tenantId, kind: "PERSON", displayName: "Pessoa Teste Arrematante", documentType: "CPF", documentKey: "00000000191", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: [] });
  if (confirmed) await seedMemoryConfirmedWinner(tenantId, base.id, winner.id);
  return { tenantId, processId: base.id, yardId: createdYard.id, userId: randomUUID(), winnerId: winner.id };
}

async function grantScope(ctx: Fixture, userId: string, scope: "ORGANIZATION" | { yardId: string }): Promise<void> {
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: ctx.tenantId, userId, actorUserId: userId,
    scopes: scope === "ORGANIZATION" ? [{ scopeType: "ORGANIZATION", resourceId: null }] : [{ scopeType: "YARD", resourceId: scope.yardId }],
  });
}

function headers(ctx: Fixture, userId: string, permissions?: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": userId, "x-role": "manager", ...(permissions === undefined ? {} : { "x-permissions": permissions }) };
}

const authorizationBody = (ctx: Fixture) => ({ winner_party_id: ctx.winnerId, collector_party_id: ctx.winnerId, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" } });
const paths = (processId: string) => ({
  get: `/api/v1/impound-processes/${processId}/auction`,
  authorize: `/api/v1/impound-processes/${processId}/auction/pickup-authorization`,
  pickup: `/api/v1/impound-processes/${processId}/auction/pickup`,
});

async function call(baseUrl: string, path: string, init: { method?: string; headers: Record<string, string>; body?: unknown }): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, { method: init.method ?? "POST", headers: init.headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { body = { raw: text.slice(0, 200) }; }
  return { status: response.status, reason: (body.error as { reason?: string } | undefined)?.reason, body };
}

async function listen(app: express.Express, callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try { await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))); }
}

async function withApp(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  await listen(app as express.Express, callback);
}

// Roteador real com o serviço espionado: conta quantas vezes o middleware deixou a chamada chegar ao serviço.
function spiedRouter(service: AuctionService, calls: string[]): express.Express {
  const spy = new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => { calls.push(String(property)); return (value as (...inner: unknown[]) => unknown).apply(target, args); };
    },
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createAuctionRouter(async () => spy));
  return app;
}

async function snapshot(ctx: Fixture): Promise<string> {
  return JSON.stringify({
    process: getMemoryImpoundRepositoryForTests().processes.get(ctx.processId),
    state: await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId),
    events: await getMemoryImpoundRepositoryForTests().listEvents(ctx.tenantId, ctx.processId),
    roles: await getMemoryProcessPartyRoleRepositoryForTests().listByProcess(ctx.tenantId, ctx.processId),
  });
}

test("T-A01 — autorização exige auction:pickup no middleware e no serviço", async () => {
  const ctx = await setup();
  await grantScope(ctx, ctx.userId, "ORGANIZATION");
  const calls: string[] = [];
  const service = createMemoryAuctionService();
  const app = spiedRouter(service, calls);
  const p = paths(ctx.processId);
  const results: Record<string, unknown> = {};
  await listen(app, async (baseUrl) => {
    for (const [name, path] of [["autorizacao", p.authorize], ["retirada", p.pickup]] as const) {
      const semPickup = await call(baseUrl, path, { headers: headers(ctx, ctx.userId, "impound:read,impound:transition"), body: authorizationBody(ctx) });
      const semTransition = await call(baseUrl, path, { headers: headers(ctx, ctx.userId, "impound:read,auction:pickup"), body: authorizationBody(ctx) });
      results[name] = { semPickup: semPickup.status, semTransition: semTransition.status };
    }
  });
  assert.deepEqual(results, { autorizacao: { semPickup: 403, semTransition: 403 }, retirada: { semPickup: 403, semTransition: 403 } }, "o middleware veta cada chave ausente nas duas escritas");
  assert.deepEqual(calls.filter((name) => name !== "then"), [], "o serviço não é invocado quando o middleware veta");

  // Segunda camada: o serviço real, chamado direto, veta cada chave ausente com o mesmo 403.
  const direct = createMemoryAuctionService();
  const actor = (permissions: string[]): AuctionActorContext => ({ tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: permissions as AuctionActorContext["permissions"] });
  const is403 = (error: unknown) => error instanceof AuctionError && error.statusCode === 403 && error.reason === "permission_required";
  await assert.rejects(() => direct.authorizePickup(actor(["impound:transition"]), ctx.processId, authorizationBody(ctx)), is403);
  await assert.rejects(() => direct.authorizePickup(actor(["auction:pickup"]), ctx.processId, authorizationBody(ctx)), is403);
  await assert.rejects(() => direct.recordPickup(actor(["impound:transition"]), ctx.processId), is403);
  await assert.rejects(() => direct.recordPickup(actor(["auction:pickup"]), ctx.processId), is403);
  await assert.rejects(() => direct.replacePickupAuthorization(actor(["auction:pickup", "impound:transition"]), ctx.processId, randomUUID(), { reason: "x" }), is403);
  assert.equal((await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId)).versionCount, 0, "nenhuma negativa grava");

  // Controle: com as duas chaves e alcance, a rota chega ao caso autorizado.
  await listen(spiedRouter(createMemoryAuctionService(), calls), async (baseUrl) => {
    const ok = await call(baseUrl, p.authorize, { headers: headers(ctx, ctx.userId), body: authorizationBody(ctx) });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const replace = await call(baseUrl, `/api/v1/impound-processes/${ctx.processId}/auction/pickup-authorizations/${randomUUID()}/replace`, { headers: headers(ctx, ctx.userId), body: { reason: "Correção" } });
    assert.equal(replace.status, 403, "manager não recebe a chave individual da correção");
  });
  assert.deepEqual(calls.filter((name) => name === "authorizePickup"), ["authorizePickup"], "o controle positivo chegou ao serviço uma vez");
});

test("T-A22 — GET auction expõe autorização e retirada mascaradas", async () => {
  const ctx = await setup();
  await grantScope(ctx, ctx.userId, "ORGANIZATION");
  const p = paths(ctx.processId);
  await withApp(async (baseUrl) => {
    const before = await call(baseUrl, p.get, { method: "GET", headers: headers(ctx, ctx.userId) });
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.deepEqual({ a: before.body.pickupAuthorization, p: before.body.pickup }, { a: null, p: null });
    assert.equal((await call(baseUrl, p.authorize, { headers: headers(ctx, ctx.userId), body: authorizationBody(ctx) })).status, 201);
    assert.equal((await call(baseUrl, p.pickup, { headers: headers(ctx, ctx.userId), body: {} })).status, 201);
    const after = await call(baseUrl, p.get, { method: "GET", headers: headers(ctx, ctx.userId) });
    const authorization = after.body.pickupAuthorization as Record<string, unknown>;
    const pickup = after.body.pickup as Record<string, unknown>;
    assert.equal((after.body.data as Record<string, unknown>).status, "TRANSFERRED_OUT");
    assert.deepEqual(authorization.transport, { modality: "TOWED", plate: "ABC****", hasCarrier: true }, "placa mascarada, transportador sem nome");
    assert.equal(authorization.collectorIsWinner, true);
    assert.equal(typeof pickup.pickedUpAt, "string");
    assert.equal(pickup.authorizationId, authorization.id, "a saída aponta a versão vigente");
    const text = JSON.stringify(after.body);
    for (const forbidden of ["Pessoa Teste", "00000000191", "ABC1D23", "Transportadora Teste", ctx.winnerId, ctx.tenantId]) {
      assert.equal(text.includes(forbidden), false, `GET não expõe ${forbidden}`);
    }
  });
});

test("T-A23 — escopo do processo nas três rotas de retirada", async () => {
  const ctx = await setup(false);
  const inside = ctx.userId;
  const outside = randomUUID();
  await grantScope(ctx, inside, { yardId: ctx.yardId });
  await grantScope(ctx, outside, { yardId: randomUUID() });
  const p = paths(ctx.processId);
  await withApp(async (baseUrl) => {
    // Negativas antes de qualquer ato: o mesmo 404 público de processo inexistente nas três rotas.
    const missing = await call(baseUrl, paths(randomUUID()).get, { method: "GET", headers: headers(ctx, inside) });
    const stateBefore = await snapshot(ctx);
    const getOut = await call(baseUrl, p.get, { method: "GET", headers: headers(ctx, outside) });
    const authOut = await call(baseUrl, p.authorize, { headers: headers(ctx, outside), body: authorizationBody(ctx) });
    const pickupOut = await call(baseUrl, p.pickup, { headers: headers(ctx, outside), body: {} });
    for (const [name, response] of [["get", getOut], ["autorizacao", authOut], ["retirada", pickupOut]] as const) {
      assert.deepEqual({ status: response.status, error: response.body.error }, { status: missing.status, error: missing.body.error }, `${name}: mesmo 404 do inexistente`);
      assert.equal(JSON.stringify(response.body).includes(ctx.processId), false, `${name}: nada do processo`);
    }
    assert.equal(await snapshot(ctx), stateBefore, "negativas não mudam nada");
    assert.equal((await getMemoryProcessPartyRoleRepositoryForTests().findActiveByRole(ctx.tenantId, ctx.processId, "AUCTION_WINNER")).length, 0, "nenhum papel criado");

    // Controle positivo pelo pátio do processo: GET 200 e cada ato 201.
    assert.equal((await call(baseUrl, p.get, { method: "GET", headers: headers(ctx, inside) })).status, 200);
    await seedMemoryConfirmedWinner(ctx.tenantId, ctx.processId, ctx.winnerId);
    assert.equal((await call(baseUrl, p.authorize, { headers: headers(ctx, inside), body: authorizationBody(ctx) })).status, 201);
    // Reentrega por quem está fora continua 404 (a guarda precede o replay).
    const replayOut = await call(baseUrl, p.authorize, { headers: headers(ctx, outside), body: authorizationBody(ctx) });
    assert.equal(replayOut.status, 404, "reentrega fora do alcance = 404");
    const beforePickup = await snapshot(ctx);
    assert.equal((await call(baseUrl, p.pickup, { headers: headers(ctx, outside), body: {} })).status, 404);
    assert.equal(await snapshot(ctx), beforePickup, "a retirada negada não muda status, vaga nem cadeia");
    assert.equal((await call(baseUrl, p.pickup, { headers: headers(ctx, inside), body: {} })).status, 201);
    assert.equal((await call(baseUrl, p.get, { method: "GET", headers: headers(ctx, outside) })).status, 404, "GET da autorização existente fora do alcance = 404");
  });
});
