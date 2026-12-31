import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { withTenantRls } from "../src/database/rls.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { createAuctionLotOutboxConsumer, PrismaAuctionLotOutboxRepository } from "../src/modules/auction/auction-lot-outbox.job.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { PrismaAuctionRepository } from "../src/modules/auction/auction-prisma.repository.js";
import { PrismaAuctionSettledWithdrawal } from "../src/modules/auction/auction-settled-withdrawal-prisma.js";
import { PrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

type Fixture = Parameters<Parameters<typeof withAuctionPackageFixture>[0]>[0];

async function withPassageFixture(work: (fixture: Fixture) => Promise<void>) {
  await withAuctionPackageFixture(async (fixture) => {
    const where = { tenant_id: fixture.org.tenantId };
    try {
      await work(fixture);
    } finally {
      await fixture.client.impoundPaymentIntent.deleteMany({ where });
      await fixture.client.providerConnection.deleteMany({ where });
      await fixture.client.paymentConnection.deleteMany({ where });
      await fixture.client.processLegalRestriction.deleteMany({ where });
      await fixture.client.auctionAttempt.deleteMany({ where });
      await fixture.client.auctionEdict.deleteMany({ where });
      // Mesmo procedimento de limpeza das linhas imutáveis da fixture de pagamento do lote.
      await fixture.client.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.processCharge.deleteMany({ where });
        await tx.custodyEvent.deleteMany({ where });
      });
      await fixture.client.notification.deleteMany({ where });
      await fixture.client.impoundProcess.updateMany({ where, data: { yard_id: null } });
      await fixture.client.yard.deleteMany({ where });
      await fixture.client.branch.deleteMany({ where });
    }
  });
}

async function makePackage({ client, org, eventId, repository, addAuctioneer, addLot }: Fixture, size: number) {
  const { tenantId, userId } = org;
  const tenant = { tenant_id: tenantId };
  const outbox = new PrismaAuctionLotOutboxRepository(client);
  const service = new AuctionLotDispatchService(
    repository,
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    { providerAvailable: true },
  );
  const fixtureBranchId = await insertFilialSql(client, tenantId);
  const [yard] = await client.$queryRaw<Array<{ id: string }>>`
    INSERT INTO yards (tenant_id, name, address, timezone, branch_id)
    VALUES (${tenantId}::uuid, 'Pátio da passagem', 'Rua de teste', 'UTC', ${fixtureBranchId}::uuid) RETURNING id
  `;
  const lots = [];
  for (let index = 0; index < size; index++) {
    const lot = await addLot(String(index + 1).padStart(3, "0"));
    await client.impoundProcess.update({
      where: { id: lot.process_id },
      data: { yard_id: yard.id },
    });
    await client.processCharge.create({ data: {
      ...tenant, process_id: lot.process_id, kind: "REMOVAL", unit_amount: 100, total_amount: 100,
    } });
    lots.push(lot);
  }

  // O dia comercial futuro mantém os lotes ativos no ato de retirada por quitação.
  await client.auctionEvent.update({ where: { id: eventId }, data: { auction_on: new Date(Date.now() + 86_400_000) } });
  const auctioneerId = await addAuctioneer();
  const dispatch = await service.create(org, eventId, { auctioneer_id: auctioneerId });
  await client.auctionLotDispatch.update({ where: { id: dispatch.id }, data: {
    status: "READY", artifact_ref: "pacote.zip", ...lotArtifactMetadata,
  } });
  const items = await client.auctionLotDispatchItem.findMany({
    where: { ...tenant, dispatch_id: dispatch.id },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
    select: { id: true, lot_id: true, lot: { select: { process_id: true } } },
  });
  let now = new Date();
  const findRequest = (attemptId: string) => client.auctionLotDispatchOutbox.findFirstOrThrow({
    where: { ...tenant, dispatch_id: dispatch.id, event_type: "auction.lot_dispatch.send_requested",
      payload: { path: ["attempt_id"], equals: attemptId } },
  });
  const send = async (resend = false) => {
    const { attemptId } = await service.send(org, eventId, dispatch.id, {}, resend);
    const request = await findRequest(attemptId);
    now = new Date(Math.max(now.getTime(), request.created_at.getTime() + 1));
    return attemptId;
  };
  const scan = (provider?: () => Promise<{ messageId: string }>, noticeMailer?: FakeAuctionLotMailer) => {
    const sendHandler = provider && createAuctionLotDispatchSendJobHandler({
      client, mailer: { send: provider }, store: lotArtifactStore, handOver: outbox.resumePassage,
      reserveDelivery: outbox.reserveDelivery.bind(outbox),
    });
    return createAuctionLotOutboxConsumer({ repository: outbox, prepare: async () => {}, send: sendHandler, noticeMailer, now: () => now })(tenantId);
  };
  const state = async (processId: string) => ({
    process: await client.impoundProcess.findUniqueOrThrow({ where: { id: processId },
      select: { status: true, custody_seq_head: true, custody_hash_head: true } }),
    rounds: await client.auctionEdict.findMany({
      where: { ...tenant, process_id: processId }, orderBy: { round_number: "asc" },
      select: { round_number: true, conduct: true, status: true, event_id: true },
    }),
    events: await client.custodyEvent.findMany({
      where: { ...tenant, process_id: processId, type: "AUCTION_LOTTED" },
      select: { id: true, payload: true, seq: true, hash: true },
    }),
  });
  return {
    tenantId, userId, dispatchId: dispatch.id, auctioneerId, service, lots, items, send, scan, state, findRequest,
    setClock: (value: Date) => { now = value; },
    receipt: (id: string) => client.auctionLotDispatchAttempt.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: tenantId, id } }, select: { status: true, message_id: true, error_code: true },
    }),
  };
}

test("T-L5-X1-DB · falha no segundo veículo reverte o ato dele e retoma sem novo envio", async (t) => {
  await withPassageFixture(async (fixture) => {
    const { client, eventId } = fixture;
    const pkg = await makePackage(fixture, 6);
    const { tenantId, userId } = pkg;
    const [first, second, withdrawn, settled, live, restricted] = pkg.items.map(
      ({ lot, ...item }) => ({ ...item, processId: lot.process_id }),
    );
    await client.auctionEdict.create({ data: {
      tenant_id: tenantId, process_id: first.processId, round_number: 4, status: "DESIGNATED",
    } });
    // Histórico de numeração, sem acionar a importação de retorno.
    await client.auctionAttempt.create({ data: {
      tenant_id: tenantId, process_id: first.processId, round_number: 6, outcome: "DESERTED", recorded_by: userId,
    } });

    const attemptId = await pkg.send();
    const secondBefore = await pkg.state(second.processId);
    const original = PrismaAuctionRepository.prototype.handOverToAuctioneerAtomic;
    const interrupted = t.mock.method(PrismaAuctionRepository.prototype, "handOverToAuctioneerAtomic",
      async function (this: PrismaAuctionRepository, input: Parameters<typeof original>[0]) {
        const result = await original.call(this, input);
        if (input.processId === second.processId) {
          assert.equal(result, "lotted");
          throw Object.assign(new Error("queda após as escritas do segundo veículo"), { code: "TEST_HANDOVER_CRASH" });
        }
        return result;
      });

    const provider = t.mock.fn(async () => {
      const timestamp = new Date();
      await client.processCharge.updateMany({
        where: { tenant_id: tenantId, process_id: { in: [withdrawn.processId, settled.processId] } },
        data: { settled_at: timestamp },
      });
      const left = await withTenantRls(client, tenantId, (tx) =>
        new PrismaAuctionSettledWithdrawal(tx).withdrawAfterFullSettlementAtomic({
          tenantId, processId: withdrawn.processId, actorId: userId, occurredAt: timestamp,
        }));
      assert.deepEqual(left.lotIds, [withdrawn.lot_id]);
      const connection = await client.paymentConnection.create({
        data: { tenant_id: tenantId, provider: "stripe", scope: "organization", methods: ["pix"] },
      });
      await client.providerConnection.create({ data: {
        id: connection.id, tenant_id: tenantId, provider: "stripe", kind: "payment", environment: "sandbox",
        label: "Stripe teste", status: "active", created_by: randomUUID(),
      } });
      await client.impoundPaymentIntent.create({ data: {
        tenant_id: tenantId, process_id: live.processId, status: "pending", amount: 100, methods: ["pix"],
        payer_name: "Pagador", payer_document: "00000000000", provider: "stripe", payment_connection_id: connection.id,
        expires_at: new Date(timestamp.getTime() + 60_000), settled_charge_ids: [],
      } });
      await withTenantRls(client, tenantId, (tx) => new PrismaImpoundRepository(tx).createLegalRestriction({
        tenantId, processId: restricted.processId, type: "THEFT", origin: "MANUAL",
        reason: "Impedimento ativo durante o envio", validFrom: timestamp, createdBy: userId,
      }));
      return { messageId: "receipt-durable" };
    });

    try {
      await pkg.scan(provider);
      assert.deepEqual(await pkg.receipt(attemptId), { status: "SENT", message_id: "receipt-durable", error_code: null });
      const pending = await pkg.findRequest(attemptId);
      assert.equal(pending.status, "PENDING");
      assert.equal(pending.processed_at, null);
      assert.equal(pending.last_error_code, "lot_handover_pending");
      const call = interrupted.mock.calls.find(({ arguments: [input] }) => input.processId === second.processId);
      assert.ok(call);
      await assert.rejects(call.result, { code: "TEST_HANDOVER_CRASH", message: "queda após as escritas do segundo veículo" });
      const committed = await pkg.state(first.processId);
      assert.deepEqual(committed.rounds.at(-1), { round_number: 7, conduct: "AUCTIONEER", status: "LOTTED", event_id: eventId });
      assert.equal(committed.process.status, "LOTTED");
      assert.equal(committed.events.length, 1);
      assert.equal(committed.events[0].seq, committed.process.custody_seq_head);
      assert.equal(committed.events[0].hash, committed.process.custody_hash_head);
      assert.equal(await client.auditLog.count({ where: {
        tenant_id: tenantId, action: "impound.custody_event.appended", entity_id: committed.events[0].id,
      } }), 1);
      assert.deepEqual(await pkg.state(second.processId), secondBefore);
      assert.deepEqual((pending.payload as { passage_items: Record<string, string> }).passage_items, { [first.id]: "lotted" });

      interrupted.mock.restore();
      assert.ok(pending.next_attempt_at);
      pkg.setClock(pending.next_attempt_at);
      await pkg.scan(); // retomada com a porta do provedor ausente
      assert.equal(provider.mock.callCount(), 1);
      const done = await pkg.findRequest(attemptId);
      assert.equal(done.status, "COMPLETED");
      assert.ok(done.processed_at);
      assert.deepEqual(await pkg.state(first.processId), committed);
      assert.equal((await pkg.state(second.processId)).events.length, 1);
      assert.deepEqual((done.payload as { passage_items: Record<string, string> }).passage_items, {
        [first.id]: "lotted", [second.id]: "lotted", [withdrawn.id]: "lot_withdrawn_settled",
        [settled.id]: "auction_debts_settled", [live.id]: "lot_payment_pending", [restricted.id]: "theft_restriction",
      });
      for (const member of [withdrawn, settled, live, restricted]) {
        const state = await pkg.state(member.processId);
        assert.equal(state.process.status, "ACTIVE_CUSTODY");
        assert.deepEqual(state.rounds, []);
        assert.deepEqual(state.events, []);
      }
      await assert.rejects(() => client.custodyEvent.update({
        where: { id: committed.events[0].id }, data: { payload: { bogus: true } },
      }), /immutable|append.only|custody_events/i);
    } finally {
      interrupted.mock.restore();
    }
  });
});

test("T-L5-X1-DB · CONFIRMED e reenvio preservam uma única rodada, sob as restrições do banco", async () => {
  await withPassageFixture(async (fixture) => {
    const { client, eventId } = fixture;
    const pkg = await makePackage(fixture, 1);
    const processId = pkg.lots[0].process_id;
    const first = await pkg.send();
    const confirmDuringSend = async () => {
      await client.auctionLotDispatch.update({ where: { id: pkg.dispatchId }, data: { status: "CONFIRMED", confirmed_at: new Date() } });
      return { messageId: "confirmed" };
    };
    await pkg.scan(confirmDuringSend);
    assert.equal((await pkg.findRequest(first)).status, "COMPLETED");
    const before = await pkg.state(processId);
    assert.deepEqual(before.rounds, [{ round_number: 1, conduct: "AUCTIONEER", status: "LOTTED", event_id: eventId }]);
    await assert.rejects(pkg.service.create(fixture.org, eventId, { auctioneer_id: pkg.auctioneerId }), { statusCode: 409 });
    assert.equal(await client.auctionLotDispatch.count({ where: { tenant_id: pkg.tenantId, event_id: eventId } }), 1);
    const resend = await pkg.send(true);
    await pkg.scan(async () => ({ messageId: "resend" }));
    assert.equal((await pkg.findRequest(resend)).status, "COMPLETED");
    assert.deepEqual(await pkg.state(processId), before);

    const round = { tenant_id: pkg.tenantId, process_id: processId, round_number: 2, status: "DESIGNATED" };
    await assert.rejects(() => client.auctionEdict.create({ data: { ...round, conduct: "INVALID" } }), /auction_edicts_conduct_check/);
    await assert.rejects(() => client.auctionEdict.create({ data: { ...round, event_id: randomUUID() } }), /foreign key/i);
    const request = await pkg.findRequest(resend);
    await assert.rejects(() => client.auctionLotDispatchOutbox.create({ data: {
      tenant_id: pkg.tenantId, dispatch_id: randomUUID(), idempotency_key: randomUUID(),
      event_type: request.event_type, payload: { attempt_id: resend },
    } }), /foreign key/i);
    assert.deepEqual(await pkg.state(processId), before);
  });
});

test("T-L6-ENVIO-AVISO · saída avisa uma vez e o novo envio contém só o lote restante", async () => {
  await withPassageFixture(async (fixture) => {
    const { client, eventId, org } = fixture;
    const pkg = await makePackage(fixture, 2);
    const [withdrawn, remaining] = pkg.lots;
    const first = await pkg.send();
    await pkg.scan(async () => ({ messageId: "first-delivery" }));
    assert.equal((await pkg.receipt(first)).status, "SENT");
    const before = await pkg.state(withdrawn.process_id);
    assert.equal(before.process.status, "LOTTED");

    const reason = "Motivo interno de retirada";
    await withTenantRls(client, org.tenantId, (tx) => new PrismaAuctionRepository(tx).withdrawLotAtomic({
      tenantId: org.tenantId, eventId, lotId: withdrawn.id, processId: withdrawn.process_id,
      expectedProcessStatus: "LOTTED", reclaimExpectedCustodySeq: before.process.custody_seq_head,
      actorId: org.userId, occurredAt: new Date(), reason,
    }));
    assert.equal((await pkg.state(withdrawn.process_id)).process.status, "ACTIVE_CUSTODY");
    const noticeKey = { tenant_id: org.tenantId, dispatch_id: pkg.dispatchId,
      event_type: "auction.lot_dispatch.manual_withdrawal_notice_requested" };
    const record = await client.auctionLotDispatchOutbox.findFirstOrThrow({ where: noticeKey });
    assert.equal(record.status, "PENDING");
    pkg.setClock(new Date(record.created_at.getTime() + 1));
    const notices = new FakeAuctionLotMailer();
    await pkg.scan(undefined, notices);
    await pkg.scan(undefined, notices);
    assert.equal(notices.messages.length, 1);
    assert.match(notices.messages[0]!.text, /ABC1D23.*lote 001/);
    assert.ok(!notices.messages[0]!.text.includes(reason));
    assert.equal(await client.auctionLotDispatchOutbox.count({ where: { ...noticeKey, status: "COMPLETED" } }), 1);

    const replacement = await pkg.service.create(org, eventId, { auctioneer_id: pkg.auctioneerId });
    const activeItems = await client.auctionLotDispatchItem.findMany({
      where: { tenant_id: org.tenantId, dispatch_id: replacement.id }, select: { lot_id: true },
    });
    assert.deepEqual(activeItems, [{ lot_id: remaining.id }]);
    assert.equal((await client.auctionLotDispatch.findUniqueOrThrow({ where: { id: pkg.dispatchId } })).status, "SUPERSEDED");

    await client.auctionLotDispatch.update({ where: { id: replacement.id }, data: {
      status: "READY", artifact_ref: "pacote-substituto.zip", ...lotArtifactMetadata,
    } });
    const { attemptId } = await pkg.service.send(org, eventId, replacement.id, {});
    const queued = await client.auctionLotDispatchOutbox.findFirstOrThrow({ where: {
      tenant_id: org.tenantId, dispatch_id: replacement.id, event_type: "auction.lot_dispatch.send_requested",
    } });
    pkg.setClock(new Date(queued.created_at.getTime() + 1));
    await pkg.scan(async () => ({ messageId: "replacement-delivery" }), notices);
    assert.equal((await pkg.receipt(attemptId)).status, "SENT");
    assert.equal((await pkg.state(withdrawn.process_id)).process.status, "ACTIVE_CUSTODY");
    assert.equal(notices.messages.length, 1);
  });
});

test("T-L5-X1-DB · resposta inconclusiva preserva L4 e não abre passagem", async () => {
  await withPassageFixture(async (fixture) => {
    const pkg = await makePackage(fixture, 1);
    const attempt = await pkg.send();
    const provider = async () => ({ messageId: "" });
    await pkg.scan(provider);
    assert.deepEqual(await pkg.receipt(attempt), { status: "PENDING", message_id: null, error_code: "lot_send_requires_review" });
    const request = await pkg.findRequest(attempt);
    assert.equal(request.status, "FAILED");
    assert.equal(request.last_error_code, "lot_send_requires_review");
    assert.deepEqual((await pkg.state(pkg.lots[0].process_id)).rounds, []);
  });
});

test("T-L5-X1-DB · despacho substituído conserva recibo sem promover veículo", async () => {
  await withPassageFixture(async (fixture) => {
    const { client } = fixture;
    const pkg = await makePackage(fixture, 1);
    const attempt = await pkg.send();
    await pkg.scan(async () => {
      await client.auctionLotDispatch.update({ where: { id: pkg.dispatchId }, data: { status: "SUPERSEDED" } });
      return { messageId: "superseded-receipt" };
    });
    assert.deepEqual(await pkg.receipt(attempt), { status: "SENT", message_id: "superseded-receipt", error_code: null });
    assert.equal((await pkg.findRequest(attempt)).last_error_code, "lot_dispatch_superseded");
    assert.deepEqual((await pkg.state(pkg.lots[0].process_id)).rounds, []);
  });
});

test("T-L5-X1-DB · passagem que leva mais de 5 segundos termina na mesma rodada", async (t) => {
  await withPassageFixture(async (fixture) => {
    const pkg = await makePackage(fixture, 1);
    const attemptId = await pkg.send();
    // As diárias em atraso são lançadas uma a uma nesta transação; aqui só a demora é simulada.
    const original = PrismaAuctionRepository.prototype.handOverToAuctioneerAtomic;
    t.mock.method(PrismaAuctionRepository.prototype, "handOverToAuctioneerAtomic",
      async function (this: PrismaAuctionRepository, input: Parameters<typeof original>[0]) {
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        return original.call(this, input);
      });
    await pkg.scan(async () => ({ messageId: "demorado" }));
    const request = await pkg.findRequest(attemptId);
    assert.deepEqual([request.status, request.last_error_code], ["COMPLETED", null]);
    const { process, events } = await pkg.state(pkg.lots[0].process_id);
    assert.deepEqual([process.status, events.length], ["LOTTED", 1]);
  });
});
