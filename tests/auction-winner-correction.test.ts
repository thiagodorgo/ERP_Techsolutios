import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

async function fixture(sellerIsActor = false) {
  resetImpoundRuntimeForTests(); resetAuctionRuntimeForTests(); resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const tenantId = randomUUID(), processId = randomUUID(), actorId = randomUUID(), otherId = randomUUID(), saleId = randomUUID();
  const now = new Date();
  const impound = getMemoryImpoundRepositoryForTests();
  impound.seedProcessForTests({ id: processId, tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "AUCTION_CLOSED", originAuthority: "Autoridade municipal", enteredAt: new Date(now.getTime() - 90 * 86_400_000), frozenAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now });
  getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: saleId, tenantId, processId, roundNumber: 1, outcome: "SOLD", soldAmount: "5000.00", recordedBy: sellerIsActor ? actorId : randomUUID(), createdAt: now, updatedAt: now });
  for (const userId of [actorId, otherId]) await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const parties = getMemoryPartyRepositoryForTests();
  const makeParty = (displayName: string, documentKey: string) => parties.create({ tenantId, kind: "PERSON", displayName, documentType: "CPF", documentKey, isActive: true, identityConfidence: "CONFIRMED", documents: [], contacts: [], kinds: [] });
  const first = await makeParty("Pessoa arrematante A", "00000000191"), second = await makeParty("Pessoa arrematante B", "00000000272");
  const service = createMemoryAuctionService();
  const app = express(); app.use(express.json()); app.use("/api/v1", createAuctionRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/auction/winner`;
  const call = async (body: unknown, userId = actorId, permissions = "impound:read,impound:transition,auction:record_result") => {
    const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions }, body: JSON.stringify(body) });
    const text = await response.text();
    const parsedBody = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) as unknown : { error: { reason: "route_not_found" } };
    return { status: response.status, body: parsedBody as { data?: { id: string; partyId: string; previousId: string | null; recordedBy: string; reason: string | null }; error?: { reason: string } } };
  };
  return { tenantId, processId, actorId, otherId, saleId, first, second, service, call, close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test("corrigir o arrematante preserva a versão anterior, o motivo e o autor", async () => {
  const ctx = await fixture();
  try {
    const withoutReason = await ctx.call({ winner_party_id: ctx.first.id });
    assert.deepEqual([withoutReason.status, withoutReason.body.error?.reason], [422, "winner_reason_required"]);
    const initial = await ctx.call({ winner_party_id: ctx.first.id, reason: "Conferencia do arrematante informado no retorno" });
    assert.equal(initial.status, 201, JSON.stringify(initial.body));
    const replay = await ctx.call({ winner_party_id: ctx.first.id });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data?.id, initial.body.data?.id);
    const missing = await ctx.call({ winner_party_id: ctx.second.id });
    assert.deepEqual([missing.status, missing.body.error?.reason], [422, "winner_reason_required"]);
    const corrected = await ctx.call({ winner_party_id: ctx.second.id, reason: "Pessoa identificada incorretamente no retorno" }, ctx.otherId);
    assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
    assert.equal(corrected.body.data?.previousId, initial.body.data?.id);
    assert.equal(corrected.body.data?.recordedBy, ctx.otherId);
    assert.equal(corrected.body.data?.reason, "Pessoa identificada incorretamente no retorno");
    const roles = await getMemoryProcessPartyRoleRepositoryForTests().listByProcess(ctx.tenantId, ctx.processId);
    assert.ok(roles.find((role) => role.partyId === ctx.first.id)?.endedAt);
    assert.equal(roles.filter((role) => role.role === "AUCTION_WINNER" && !role.endedAt)[0]?.partyId, ctx.second.id);
    const attempts = (await getMemoryAuctionRepositoryForTests().getState(ctx.tenantId, ctx.processId))!.attempts;
    assert.equal(attempts[0].id, ctx.saleId);
    assert.equal(attempts[0].soldAmount, "5000.00");
    const before = JSON.stringify(roles);
    const denied = await ctx.call({ winner_party_id: ctx.first.id, reason: "Correção" }, ctx.actorId, "impound:read");
    assert.equal(denied.status, 403);
    assert.equal(JSON.stringify(await getMemoryProcessPartyRoleRepositoryForTests().listByProcess(ctx.tenantId, ctx.processId)), before);
  } finally { await ctx.close(); }
});

test("L19 — leitura identifica a própria autorização sem expor o autorizador no DTO", async () => {
  const ctx = await fixture();
  const actor = (userId: string) => ({ tenantId: ctx.tenantId, userId, roles: ["manager"] as const, permissions: ["impound:read", "impound:transition", "auction:record_result", "auction:pickup"] as const });
  try {
    await ctx.service.recordWinner(actor(ctx.actorId), ctx.processId, { winner_party_id: ctx.first.id, reason: "Conferência do retorno" });
    await ctx.service.authorizePickup(actor(ctx.otherId), ctx.processId, { winner_party_id: ctx.first.id, collector_party_id: ctx.first.id });
    const own = await ctx.service.get(actor(ctx.otherId), ctx.processId);
    const another = await ctx.service.get(actor(ctx.actorId), ctx.processId);
    assert.equal(Reflect.get(own, "pickupReplacementBlockedForReader"), true);
    assert.equal(Reflect.get(another, "pickupReplacementBlockedForReader"), false);
    const { toAuctionViewDto } = await import("../src/modules/auction/auction.dto.js");
    const dto = toAuctionViewDto(own);
    assert.equal(Reflect.get(dto.data, "pickupReplacementBlockedForReader"), true);
    assert.equal(JSON.stringify(dto).includes(ctx.otherId), false);
  } finally { await ctx.close(); }
});

test("quem informou o arrematante não autoriza e a autorização anterior não entrega após a correção", async () => {
  const ctx = await fixture();
  const actor = (userId: string) => ({ tenantId: ctx.tenantId, userId, roles: ["manager"] as const, permissions: ["impound:read", "impound:transition", "auction:record_result", "auction:pickup"] as const });
  const body = { winner_party_id: ctx.first.id, collector_party_id: ctx.first.id };
  try {
    await ctx.service.recordWinner(actor(ctx.actorId), ctx.processId, { winner_party_id: ctx.first.id, reason: "Conferencia do retorno" });
    await assert.rejects(ctx.service.authorizePickup(actor(ctx.actorId), ctx.processId, body), { statusCode: 403, reason: "self_pickup_forbidden" });
    const authorization = await ctx.service.authorizePickup(actor(ctx.otherId), ctx.processId, body);
    await ctx.service.recordWinner(actor(ctx.actorId), ctx.processId, { winner_party_id: ctx.second.id, reason: "Correção do retorno" });
    await assert.rejects(ctx.service.recordPickup(actor(ctx.otherId), ctx.processId), { statusCode: 409, reason: "pickup_winner_mismatch" });
    const state = await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId);
    assert.equal(state.authorization?.id, authorization.authorization.id);
    assert.equal(state.authorization?.winnerPartyId, ctx.first.id);
    assert.equal(state.pickup, undefined);
  } finally { await ctx.close(); }
});

test("não corrige depois da saída e falha ao registrar papel restaura a pessoa anterior", async () => {
  const ctx = await fixture();
  try {
    const actor = { tenantId: ctx.tenantId, userId: ctx.actorId, roles: ["manager"] as const, permissions: ["auction:record_result", "impound:transition"] as const };
    await ctx.service.recordWinner(actor, ctx.processId, { winner_party_id: ctx.first.id, reason: "Conferencia do retorno" });
    const roles = getMemoryProcessPartyRoleRepositoryForTests();
    const before = JSON.stringify(await roles.listByProcess(ctx.tenantId, ctx.processId));
    const original = roles.create;
    roles.create = async () => { throw new Error("falha sintética ao gravar pessoa"); };
    try { await assert.rejects(ctx.service.recordWinner(actor, ctx.processId, { winner_party_id: ctx.second.id, reason: "Correção" }), /falha sintética/); }
    finally { roles.create = original; }
    assert.equal(JSON.stringify(await roles.listByProcess(ctx.tenantId, ctx.processId)), before);
    assert.equal((await getMemoryAuctionRepositoryForTests().getSaleWinner(ctx.tenantId, ctx.processId))?.partyId, ctx.first.id);
    const impound = getMemoryImpoundRepositoryForTests();
    impound.seedProcessForTests({ ...(await impound.findProcessById(ctx.tenantId, ctx.processId))!, status: "TRANSFERRED_OUT" });
    await assert.rejects(ctx.service.recordWinner(actor, ctx.processId, { winner_party_id: ctx.second.id, reason: "Correção" }), { reason: "pickup_already_departed" });
    assert.equal(JSON.stringify(await roles.listByProcess(ctx.tenantId, ctx.processId)), before);
  } finally { await ctx.close(); }
});

test("venda legada sem pessoa confirmada nao permite autorizar retirada", async () => {
  const ctx = await fixture();
  try {
    const actor = { tenantId: ctx.tenantId, userId: ctx.otherId, roles: ["manager"] as const, permissions: ["impound:read", "impound:transition", "auction:pickup"] as const };
    await assert.rejects(ctx.service.authorizePickup(actor, ctx.processId, { winner_party_id: ctx.first.id, collector_party_id: ctx.first.id }), { statusCode: 409, reason: "sale_winner_party_missing" });
    assert.equal((await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId)).authorization, undefined);
    assert.equal((await getMemoryProcessPartyRoleRepositoryForTests().listByProcess(ctx.tenantId, ctx.processId)).length, 0);
  } finally { await ctx.close(); }
});

test("duas pessoas bastam: autor da venda confirma a pessoa informada pela outra", async () => {
  const ctx=await fixture(true);
  const actor=(userId:string)=>({tenantId:ctx.tenantId,userId,roles:["manager"] as const,permissions:["impound:read","impound:transition","auction:record_result","auction:pickup"] as const});
  const body={winner_party_id:ctx.first.id,collector_party_id:ctx.first.id};
  try {
    const informed=await ctx.service.recordWinner(actor(ctx.otherId),ctx.processId,{winner_party_id:ctx.first.id,reason:"Conferencia do retorno"});
    await assert.rejects(ctx.service.authorizePickup(actor(ctx.otherId),ctx.processId,body),{reason:"self_pickup_forbidden"});
    const confirmed=await ctx.service.recordWinner(actor(ctx.actorId),ctx.processId,{winner_party_id:ctx.first.id,reason:"Confirmacao da pessoa informada"});
    assert.equal(confirmed.created,true);
    assert.equal(confirmed.winner.previousId,informed.winner.id);
    assert.equal(confirmed.winner.recordedBy,ctx.actorId);
    const authorization=await ctx.service.authorizePickup(actor(ctx.otherId),ctx.processId,body);
    assert.equal(authorization.created,true);
    assert.equal(authorization.authorization.winnerPartyId,ctx.first.id);
  } finally {await ctx.close();}
});

test("administradores tambem nao autorizam trocam ou entregam o arrematante que informaram", async () => {
  const ctx=await fixture();
  const permissions=["impound:read","impound:transition","auction:record_result","auction:pickup","auction:pickup_authorization_revoke"] as const;
  const actor=(userId:string,role:string)=>({tenantId:ctx.tenantId,userId,roles:[role],permissions});
  const body={winner_party_id:ctx.first.id,collector_party_id:ctx.first.id};
  try {
    await ctx.service.recordWinner(actor(ctx.actorId,"manager"),ctx.processId,{winner_party_id:ctx.first.id,reason:"Conferencia inicial do retorno"});
    for(const role of ["manager","tenant_admin","platform_admin","super_admin"]) await assert.rejects(ctx.service.authorizePickup(actor(ctx.actorId,role),ctx.processId,body),{statusCode:403,reason:"self_pickup_forbidden"});
    const authorization=await ctx.service.authorizePickup(actor(ctx.otherId,"manager"),ctx.processId,body);
    for(const role of ["manager","tenant_admin","platform_admin","super_admin"]) {
      const same=actor(ctx.actorId,role);
      await assert.rejects(ctx.service.authorizePickup(same,ctx.processId,{...body,observation:"Novo pedido"}),{reason:"pickup_authorization_conflict"});
      await assert.rejects(ctx.service.replacePickupAuthorization(same,ctx.processId,authorization.authorization.id,{...body,reason:"Conferencia dos dados da retirada"}),{statusCode:403,reason:"self_pickup_forbidden"});
      await assert.rejects(ctx.service.recordPickup(same,ctx.processId),{statusCode:403,reason:"self_pickup_forbidden"});
    }
    assert.equal((await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId,ctx.processId)).versionCount,1);
  } finally {await ctx.close();}
});
