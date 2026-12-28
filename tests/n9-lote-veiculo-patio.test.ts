import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { AuctionLotArtifactStore } from "../src/modules/auction/auction-lot-artifact-store.js";
import { InMemoryAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { createAuctionLotDispatchPrepareJobHandler } from "../src/modules/auction/auction-lot-send.job.js";

const actor = { tenantId: randomUUID(), userId: randomUUID() };
const eventId = randomUUID();
const dispatchId = randomUUID();
const branchId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const accessScopes = {
  async listByUserForTenant() {
    return [{ scope_type: "BRANCH", branch_id: branchId }, { scope_type: "YARD", yard_id: yardA }];
  },
};

const notFound = { statusCode: 404, reason: "lot_dispatch_not_found" };
const dispatch = {
  id: dispatchId, eventId, tenantId: actor.tenantId, branchId, eventBranchId: branchId, auctioneerId: randomUUID(),
  recipientEmail: "auctioneer@example.test", status: "SENT", artifactRef: "archive", version: 1,
  itemCount: 2, createdAt: new Date(), updatedAt: new Date(), vehicleYardIds: [yardA, yardB],
};

test("listagem solicita o recorte do pátio e retorna somente o pacote alcançável", async () => {
  const repository = new InMemoryAuctionLotDispatchRepository();
  const visible = { ...dispatch, id: randomUUID(), vehicleYardIds: [yardA], itemCount: 1 };
  repository.findEvent = async () => ({ id: eventId, branchId });
  repository.listDispatches = async (tenantId, requestedEventId, scope) => {
    assert.deepEqual([tenantId, requestedEventId], [actor.tenantId, eventId]);
    assert.deepEqual(scope?.yardIds, new Set([yardA]));
    return [visible];
  };
  const service = new AuctionLotDispatchService(repository, accessScopes);
  const list = await service.list(actor, eventId);
  assert.deepEqual(list.map(({ id, itemCount }) => ({ id, itemCount })), [{ id: visible.id, itemCount: 1 }]);
});

test("pacote com segundo pátio fora do alcance tem o 404 do envio inexistente no reenvio", async () => {
  const repository = new InMemoryAuctionLotDispatchRepository();
  repository.findDispatch = async () => dispatch;
  const service = new AuctionLotDispatchService(repository, accessScopes, { providerAvailable: true });
  await assert.rejects(service.send(actor, eventId, dispatchId, {}, true), notFound);
});

test("processo sem pátio em envio pronto recebe 404 para alcance restrito", async () => {
  const repository = new InMemoryAuctionLotDispatchRepository();
  repository.findDispatch = async () => ({ ...dispatch, vehicleYardIds: [yardA, null] });
  const service = new AuctionLotDispatchService(repository, accessScopes, { providerAvailable: true });
  await assert.rejects(service.send(actor, eventId, dispatchId, {}, true), notFound);
});

test("direção pode acessar o detalhe e solicitar reenvio de pacote legado sem pátio", async () => {
  const repository = new InMemoryAuctionLotDispatchRepository();
  const legacy = { ...dispatch, vehicleYardIds: [yardA, null] };
  repository.findDispatch = async () => ({ ...legacy, artifactRef: null });
  const service = new AuctionLotDispatchService(repository, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  }, { providerAvailable: true });
  await assert.rejects(service.send(actor, eventId, dispatchId), { statusCode: 409, reason: "lot_dispatch_not_ready" });
  repository.findDispatch = async () => legacy;
  const result = await service.send(actor, eventId, dispatchId, {}, true);
  assert.equal(result.attemptNo, 1);
});

test("preparo interrompe antes de armazenamento quando o segundo veículo muda de pátio", async () => {
  const writes: string[] = [];
  let putCalls = 0;
  const tx = {
    historicalAttachment: { findMany: async () => [] },
    async $queryRaw() {
      return [yardA, yardB].map((yard_id) => ({
        dispatch_id: dispatchId, event_id: eventId, process_id: randomUUID(), profile_id: randomUUID(), lot_number: "001", version: 1, lot_id: randomUUID(),
        actor_id: actor.userId, branch_id: branchId, event_branch_id: branchId, yard_id, photo_refs: [],
      }));
    },
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      if (strings.join("?").includes("UPDATE auction_lot_dispatches SET status='FAILED'")) writes.push("FAILED");
      if (values.includes("lot_prepare_scope_changed")) writes.push("lot_prepare_scope_changed");
      return 1;
    },
  };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
  const store = {
    async put() { putCalls++; throw new Error("unexpected_store_write"); },
  } as unknown as AuctionLotArtifactStore;
  const dependencies = { client, store, accessScopes };
  const prepare = createAuctionLotDispatchPrepareJobHandler(dependencies);
  const job = { tenantId: actor.tenantId, attempts: 0, maxAttempts: 3 } as Parameters<typeof prepare>[1];
  await prepare({ dispatch_id: dispatchId }, job);
  assert.equal(putCalls, 0);
  assert.deepEqual(writes, ["FAILED", "lot_prepare_scope_changed"]);
});

test("só o último erro de armazenamento libera o leilão e registra o motivo", async () => {
  const outcomes: { status: string; reason: unknown }[] = [];
  const tx = {
    historicalAttachment: { findMany: async () => [] },
    async $queryRaw() {
      return [{
        dispatch_id: dispatchId, event_id: eventId, process_id: randomUUID(), profile_id: randomUUID(), lot_number: "001", version: 1, lot_id: randomUUID(),
        actor_id: actor.userId, branch_id: branchId, event_branch_id: branchId, yard_id: yardA, photo_refs: [],
      }];
    },
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const status = strings.join("?").match(/UPDATE auction_lot_dispatches SET status='([^']+)'/)?.[1];
      const reasonIndex = strings.findIndex((fragment) => /\blast_error_code\s*=\s*$/.test(fragment));
      if (status) outcomes.push({ status, reason: values[reasonIndex] });
      return 1;
    },
  };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
  const store = { async put() { throw new Error("store_failed"); } } as unknown as AuctionLotArtifactStore;
  const dependencies = { client, store, accessScopes };
  const prepare = createAuctionLotDispatchPrepareJobHandler(dependencies);
  const job = { tenantId: actor.tenantId, attempts: 0, maxAttempts: 2 } as Parameters<typeof prepare>[1];
  await assert.rejects(prepare({ dispatch_id: dispatchId }, job), /store_failed/);
  assert.deepEqual(outcomes, []);
  await assert.rejects(prepare({ dispatch_id: dispatchId }, { ...job, attempts: 1 }), /store_failed/);
  assert.deepEqual(outcomes, [{ status: "FAILED", reason: "lot_prepare_artifact_failed" }]);
});
