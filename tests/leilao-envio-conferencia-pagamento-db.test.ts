import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { PrismaAuctionSettledWithdrawal } from "../src/modules/auction/auction-settled-withdrawal-prisma.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";

const liveStatuses = ["pending", "cancel_requested", "funds_held", "disputed"] as const;
const paymentPending = { statusCode: 409, code: "AUCTION_GUARD_FAILED", reason: "lot_payment_pending" };
const packageOutdated = { statusCode: 409, code: "LOT_DISPATCH_PACKAGE_OUTDATED", reason: "lot_dispatch_package_outdated" };
type AuctionPackageFixture = Parameters<Parameters<typeof withAuctionPackageFixture>[0]>[0];

async function seedIntent(
  client: PrismaClient,
  tenantId: string,
  processId: string,
  status: typeof liveStatuses[number] | "expired",
) {
  const connection = await client.paymentConnection.create({
    data: { tenant_id: tenantId, provider: "stripe", scope: "organization", methods: ["pix"] },
  });
  await client.providerConnection.create({ data: {
    id: connection.id, tenant_id: tenantId, provider: "stripe", kind: "payment", environment: "sandbox",
    label: "Stripe teste", status: "active", created_by: randomUUID(),
  } });
  const fundsHeld = status === "funds_held" || status === "disputed";
  await client.impoundPaymentIntent.create({
    data: {
      tenant_id: tenantId,
      process_id: processId,
      status,
      cancel_reason: status === "cancel_requested" ? "cancel" : null,
      amount: 100,
      paid_amount: fundsHeld ? 100 : 0,
      held_amount: fundsHeld ? 100 : 0,
      held_reason: fundsHeld ? "chargeback_disputed" : null,
      methods: ["pix"],
      payer_name: "Pagador",
      payer_document: "00000000000",
      provider: "stripe",
      payment_connection_id: connection.id,
      expires_at: new Date(Date.now() + (status === "expired" ? -60_000 : 60_000)),
      settled_charge_ids: [],
    },
  });
}

async function withReadyDispatch(
  work: (fixture: Awaited<ReturnType<typeof prepareDispatch>>) => Promise<void>,
): Promise<void> {
  await withAuctionPackageFixture(async (fixture) => {
    const { client, org } = fixture;
    const where = { tenant_id: org.tenantId };
    try {
      await work(await prepareDispatch(fixture));
    } finally {
      await client.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.impoundPaymentIntent.deleteMany({ where });
        await tx.providerConnection.deleteMany({ where });
        await tx.paymentConnection.deleteMany({ where });
        await tx.processCharge.deleteMany({ where });
        await tx.custodyEvent.deleteMany({ where });
      });
    }
  });
}

async function prepareDispatch({ client, org, eventId, repository, addLot, addAuctioneer }: AuctionPackageFixture) {
  const { tenantId, userId } = org;
  const actor = { tenantId, userId };
  const service = new AuctionLotDispatchService(
    repository,
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    { providerAvailable: true },
  );
  await client.auctionEvent.update({
    where: { id: eventId },
    data: { auction_on: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
  });
  await addLot("001");
  const lot = await addLot("002");
  const dispatch = await service.create(actor, eventId, { auctioneer_id: await addAuctioneer() });
  await client.auctionLotDispatch.update({
    where: { id: dispatch.id },
    data: { status: "READY", artifact_ref: "pacote.zip", ...lotArtifactMetadata },
  });
  const where = { tenant_id: tenantId, dispatch_id: dispatch.id };
  const mailer = new FakeAuctionLotMailer();
  const handleSend = createAuctionLotDispatchSendJobHandler({ client, mailer, store: lotArtifactStore });
  return {
    client, actor, lot, mailer,
    send: (resend = false) => service.send(actor, eventId, dispatch.id, {}, resend),
    snapshot: async () => ({
      dispatch: await client.auctionLotDispatch.findUniqueOrThrow({ where: { id: dispatch.id } }),
      attempts: await client.auctionLotDispatchAttempt.findMany({ where, orderBy: { attempt_no: "asc" } }),
      tokens: await client.auctionLotDispatchToken.findMany({ where, orderBy: { id: "asc" } }),
      outbox: await client.auctionLotDispatchOutbox.findMany({ where, orderBy: { id: "asc" } }),
    }),
    deliver: async (attemptId: string) => {
      const now = new Date().toISOString();
      const payload = { attempt_id: attemptId };
      await handleSend(payload, {
        id: randomUUID(), name: "auction.lot-dispatch.send", payload, status: "processing",
        attempts: 0, maxAttempts: 3, backoffMs: 1000, tenantId, correlationId: randomUUID(),
        runAfter: now, createdAt: now, updatedAt: now,
      });
    },
    applyWithdrawal: async (partial: boolean) => {
      const data = {
        tenant_id: tenantId, process_id: lot.process_id, kind: "ADDITIONAL", quantity: 1,
        unit_amount: 100, total_amount: 100, currency: "BRL",
      };
      const occurredAt = new Date();
      await client.processCharge.create({ data: { ...data, settled_at: occurredAt } });
      if (partial) await client.processCharge.create({ data });
      const result = await withTenantRls(client, tenantId, (tx) =>
        new PrismaAuctionSettledWithdrawal(tx).withdrawAfterFullSettlementAtomic({
          tenantId, actorId: userId, processId: lot.process_id, occurredAt,
        }));
      assert.deepEqual(result.lotIds, partial ? [] : [lot.id]);
    },
  };
}

for (const scenario of ["válido", "quitação parcial", "intenção expirada"] as const) {
  test(`T-E13/pedido: ${scenario} enfileira o envio`, async () => {
    await withReadyDispatch(async ({ client, actor, lot, applyWithdrawal, send, snapshot, mailer, deliver }) => {
      if (scenario === "quitação parcial") await applyWithdrawal(true);
      if (scenario === "intenção expirada") await seedIntent(client, actor.tenantId, lot.process_id, "expired");
      const before = await snapshot();
      const attempt = await send();
      const after = await snapshot();

      assert.equal(attempt.attemptNo, 1);
      assert.equal(after.dispatch.status, "SENDING");
      assert.deepEqual(after.attempts.map(({ id, status }) => ({ id, status })), [{ id: attempt.attemptId, status: "PENDING" }]);
      assert.deepEqual(after.tokens.map(({ kind }) => kind).sort(), ["CONFIRM", "DOWNLOAD"]);
      assert.ok(after.tokens.every((token) => token.attempt_id === attempt.attemptId && token.revoked_at === null));
      assert.equal(after.outbox.length, before.outbox.length + 1);
      assert.deepEqual(after.outbox.filter((row) => row.event_type === "auction.lot_dispatch.send_requested").map(({ payload }) => payload),
        [{ attempt_id: attempt.attemptId }]);
      assert.equal(mailer.messages.length, 0);
      await deliver(attempt.attemptId);
      assert.equal(mailer.messages.length, 1);
    });
  });
}

for (const status of liveStatuses) {
  test(`T-E13/pedido: intenção viva (${status}) preserva tentativa, tokens, fila e despacho`, async () => {
    await withReadyDispatch(async ({ client, actor, lot, send, snapshot }) => {
      await seedIntent(client, actor.tenantId, lot.process_id, status);
      const before = await snapshot();
      await assert.rejects(() => send(), paymentPending);
      assert.deepEqual(await snapshot(), before);
    });
  });
}

test("T-E13/pedido: retirada por quitação preserva tentativa, tokens, fila e despacho", async () => {
  await withReadyDispatch(async ({ applyWithdrawal, send, snapshot }) => {
    await applyWithdrawal(false);
    const before = await snapshot();
    await assert.rejects(() => send(), packageOutdated);
    assert.deepEqual(await snapshot(), before);
  });
});

test("T-E13/reenvio: intenção viva preserva os links da tentativa anterior", async () => {
  await withReadyDispatch(async ({ client, actor, lot, send, snapshot, deliver }) => {
    const first = await send();
    await deliver(first.attemptId);
    await seedIntent(client, actor.tenantId, lot.process_id, "pending");
    const before = await snapshot();
    assert.equal(before.dispatch.status, "SENT");
    assert.equal(before.tokens.filter(({ revoked_at }) => revoked_at === null).length, 2);
    await assert.rejects(() => send(true), paymentPending);
    assert.deepEqual(await snapshot(), before);
  });
});
