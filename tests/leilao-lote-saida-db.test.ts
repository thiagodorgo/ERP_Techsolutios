import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { createAuctionLotOutboxConsumer, PrismaAuctionLotOutboxRepository } from "../src/modules/auction/auction-lot-outbox.job.js";
import { FakeAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import express from "express";
import { getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";
import { buildAuctionLotWithdrawalNotice, type AuctionLotNoticeEvent } from "../src/modules/auction/auction-lot-withdrawal-notice.js";

test("saída: conteúdo mínimo para retirada e quitação", () => {
  for (const event of ["withdrawal", "owner_settled"] as const) {
    assert.deepEqual(buildAuctionLotWithdrawalNotice({ event, plate: "ABC1D23", lotNumber: "42" }), {
      title: "Veículo retirado do lote",
      message: "O veículo de placa ABC1D23 foi retirado do lote 42. Avise o leiloeiro.",
    });
  }
});

test("saída: restrições pedem suspensão sem divulgar o motivo", () => {
  for (const event of ["judicial_block", "theft", "block", "judicial_process"] as const) {
    assert.deepEqual(buildAuctionLotWithdrawalNotice({ event, plate: "ABC1D23", lotNumber: "42" }), {
      title: "Veículo suspenso do lote",
      message: "O veículo de placa ABC1D23 deve ser suspenso do lote 42. Avise o leiloeiro.",
    });
  }
});

test("saída: fim do bloqueio judicial comunica a volta", () => {
  assert.deepEqual(buildAuctionLotWithdrawalNotice({ event: "judicial_block_ended", plate: "ABC1D23", lotNumber: "42" }), {
    title: "Veículo de volta ao lote",
    message: "O veículo de placa ABC1D23 voltou ao leilão do lote 42. Avise o leiloeiro.",
  });
});

test("saída: campos adicionais não entram no aviso e identificadores ausentes são explícitos", () => {
  const input = { event: "withdrawal" as AuctionLotNoticeEvent, plate: null, lotNumber: null, reason: "segredo", name: "segredo", document: "segredo", billing: "segredo", freeText: "segredo" };
  assert.deepEqual(buildAuctionLotWithdrawalNotice(input), {
    title: "Veículo retirado do lote",
    message: "O veículo sem placa identificada foi retirado do lote sem número cadastrado. Avise o leiloeiro.",
  });
});

const manualNoticeEvent = "auction.lot_dispatch.manual_withdrawal_notice_requested";
const manualReason = "Motivo privado · Pessoa Sintética · DOC-TESTE-42";
const manualNoticeContent = {
  title: "Veículo retirado do lote",
  message: "O veículo de placa ABC1D23 foi retirado do lote 42. Avise o leiloeiro.",
};

test("saída: retirada manual de lote entregue grava o aviso antes de retornar", async () => {
  const { PrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const lot = { id: "lote", tenant_id: "org", event_id: "rodada", process_id: "veículo", withdrawn_at: null };
  const writes: unknown[] = [];
  const tx = {
    $queryRaw: async () => [{ status: "ACTIVE_CUSTODY" }],
    userAccessScope: { findMany: async () => [{ id: "alcance", scope_type: "ORGANIZATION" }] },
    auctionLot: {
      findFirst: async () => lot,
      update: async ({ data }: { data: { withdrawn_at: Date } }) => ({ ...lot, ...data }),
    },
    auctionLotDispatchItem: {
      findMany: async () => [{
        dispatch_id: "envio",
        lot_id: lot.id,
        dispatch: { auctioneer_id: "leiloeiro" },
        lot: { lot_number: "42", process: { vehicle_plate: "ABC1D23" } },
      }],
    },
    auctionLotDispatchOutbox: {
      createMany: async ({ data }: { data: unknown[] }) => { writes.push(...data); },
    },
  };
  const occurredAt = new Date("2026-12-01T12:00:00Z");
  const repo = new PrismaAuctionRepository(tx as unknown as Prisma.TransactionClient);
  const result = await repo.withdrawLotAtomic({
    tenantId: lot.tenant_id, eventId: lot.event_id, lotId: lot.id, processId: lot.process_id,
    expectedProcessStatus: "ACTIVE_CUSTODY", actorId: "operador", reason: manualReason, occurredAt,
  });
  assert.equal(result.withdrawnAt, occurredAt);
  assert.deepEqual(writes, [{
    tenant_id: lot.tenant_id, dispatch_id: "envio",
    idempotency_key: "envio:manual-withdrawal:lote", event_type: manualNoticeEvent, status: "PENDING",
    payload: { lot_id: lot.id, ...manualNoticeContent },
  }]);
});

test("T-L6 DB: retirada manual avisa só o lote do ato, por versão entregue, e reverte se a outbox falhar", async (t) => {
  const { env } = await import("../src/config/env.js");
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "memory";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = previousPersistence; });

  await withAuctionPackageFixture(async ({ client, org, eventId, addLot, addAuctioneer }) => {
    const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
    const { AuctionService } = await import("../src/modules/auction/auction.service.js");
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");

    const tenant = { tenant_id: org.tenantId };
    const authored = { ...tenant, created_by: org.userId, updated_by: org.userId };
    const lot = await addLot("42");
    const preparedLot = await addLot("43");
    const pastRound = await client.auctionEvent.create({ data: {
      ...authored, name: "Rodada anterior", auction_on: new Date("2026-11-01"), client_action_id: randomUUID(),
    } });
    const pastLot = await client.auctionLot.create({ data: {
      ...authored, event_id: pastRound.id, process_id: lot.process_id, lot_number: "12",
      withdrawn_at: new Date("2026-11-02T12:00:00Z"), withdrawn_by: org.userId, withdraw_reason: "Retirada anterior",
    } });
    const firstAuctioneer = await addAuctioneer();
    const secondAuctioneer = await addAuctioneer();

    async function addDispatch(
      auctioneerId: string, lotIds: string[], roundId: string, version: number,
      status: string, createdAt: string, confirmedAt?: Date,
    ) {
      const dispatch = await client.auctionLotDispatch.create({ data: {
        ...authored, event_id: roundId, auctioneer_id: auctioneerId, status, version,
        recipient_email: "leiloeiro@test.invalid", created_at: new Date(createdAt), confirmed_at: confirmedAt,
      } });
      await client.auctionLotDispatchItem.createMany({
        data: lotIds.map((lot_id) => ({ ...tenant, dispatch_id: dispatch.id, lot_id })),
      });
      return dispatch.id;
    }

    await addDispatch(firstAuctioneer, [pastLot.id], pastRound.id, 1, "SENT", "2026-11-01T12:00:00Z");
    const oldDelivery = await addDispatch(firstAuctioneer, [lot.id], eventId, 1, "SUPERSEDED", "2026-12-01T12:00:00Z");
    const latestDelivery = await addDispatch(firstAuctioneer, [lot.id], eventId, 2, "SUPERSEDED", "2026-12-02T12:00:00Z",
      new Date("2026-12-02T13:00:00Z"));
    const secondDelivery = await addDispatch(secondAuctioneer, [lot.id], eventId, 3, "SUPERSEDED", "2026-12-03T12:00:00Z");
    for (const dispatch_id of [oldDelivery, secondDelivery]) {
      await client.auctionLotDispatchAttempt.create({ data: { ...tenant, dispatch_id, status: "SENT", sender_email: "sender@test.invalid" } });
    }
    await addDispatch(firstAuctioneer, [lot.id, preparedLot.id], eventId, 4, "READY", "2026-12-04T12:00:00Z");

    let rejectNotice = false;
    let writeError: unknown;
    const missingDispatchId = randomUUID();
    const failingClient = client.$extends({ query: { auctionLotDispatchOutbox: {
      async createMany({ args, query }) {
        if (!rejectNotice) return query(args);
        const rows = Array.isArray(args.data) ? args.data : [args.data];
        try {
          return await query({ ...args, data: rows.map((row) => ({ ...row, dispatch_id: missingDispatchId })) });
        } catch (error) {
          writeError = error;
          throw error;
        }
      },
    } } });
    const unused = async (): Promise<never> => { throw new Error("unused auction port"); };
    const service = new AuctionService(
      new RlsPrismaAuctionRepository(failingClient as unknown as typeof client),
      new RlsPrismaImpoundRepository(client),
      unused, unused, unused, unused, unused, unused, unused, unused, undefined,
      new RlsUserAccessScopeRepository(client),
    );
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      request.actor = jwtFixtureActor(org.tenantId, org.userId);
      next();
    });
    app.use("/api/v1", createAuctionRouter(async () => service));
    const server = app.listen(0, "127.0.0.1");

    try {
      const baseUrl = await getBaseUrl(server);
      async function withdraw(lotId: string) {
        const response = await fetch(new URL(`/api/v1/auction-events/${eventId}/lots/${lotId}/withdraw`, baseUrl), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: manualReason, name: "Pessoa Sintética", document: "DOC-TESTE-42" }),
        });
        return { status: response.status, ok: response.ok, body: await response.json() as { error?: { reason: string } } };
      }

      const outbox = () => client.auctionLotDispatchOutbox.findMany({ where: tenant, orderBy: { dispatch_id: "asc" } });
      const lotState = (id: string) => client.auctionLot.findFirstOrThrow({ where: { ...tenant, id } });
      const prepared = await withdraw(preparedLot.id);
      assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
      assert.ok((await lotState(preparedLot.id)).withdrawn_at);
      assert.deepEqual(await outbox(), [], "lote somente preparado não dispara aviso");

      const before = await lotState(lot.id);
      assert.equal(before.withdrawn_at, null);
      rejectNotice = true;
      const failed = await withdraw(lot.id);
      assert.equal(failed.ok, false, JSON.stringify(failed.body));
      assert.ok(writeError instanceof Prisma.PrismaClientKnownRequestError, "a falha precisa vir da outbox");
      assert.equal(writeError.code, "P2003");
      assert.deepEqual(await lotState(lot.id), before);
      assert.deepEqual(await outbox(), []);

      rejectNotice = false;
      const withdrawn = await withdraw(lot.id);
      assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
      const after = await lotState(lot.id);
      assert.ok(after.withdrawn_at);
      assert.equal(after.withdraw_reason, manualReason);
      assert.deepEqual(await lotState(pastLot.id), pastLot);

      const notices = await outbox();
      assert.deepEqual(notices.map((notice) => notice.dispatch_id), [latestDelivery, secondDelivery].sort());
      for (const notice of notices) {
        assert.equal(notice.event_type, manualNoticeEvent);
        assert.equal(notice.idempotency_key, `${notice.dispatch_id}:manual-withdrawal:${lot.id}`);
        assert.equal(notice.status, "PENDING");
        assert.deepEqual(notice.payload, { lot_id: lot.id, ...manualNoticeContent });
      }

      const repeat = await withdraw(lot.id);
      assert.equal(repeat.status, 409, JSON.stringify(repeat.body));
      assert.equal(repeat.body.error?.reason, "lot_already_withdrawn");
      assert.deepEqual(await outbox(), notices);
      assert.deepEqual(await lotState(lot.id), after);

      // A confirmação sem tentativa já provou a seleção acima. Complete o remetente para o transporte.
      await client.auctionLotDispatchAttempt.create({ data: {
        ...tenant, dispatch_id: latestDelivery, status: "SENT", sender_email: "sender@test.invalid",
      } });
      const mailer = new FakeAuctionLotMailer();
      const consume = createAuctionLotOutboxConsumer({
        repository: new PrismaAuctionLotOutboxRepository(client),
        prepare: async () => assert.fail("preparação inesperada"),
        noticeMailer: mailer,
      });
      await consume(randomUUID());
      assert.deepEqual(await outbox(), notices);
      assert.deepEqual(mailer.messages, []);
      await consume(org.tenantId);
      await consume(org.tenantId);
      assert.deepEqual(mailer.messages, notices.map(() => ({
        from: "sender@test.invalid", to: "leiloeiro@test.invalid", cc: [], attachments: [],
        subject: manualNoticeContent.title, text: manualNoticeContent.message,
      })));
      assert.deepEqual((await outbox()).map((item) => item.status), ["COMPLETED", "COMPLETED"]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
