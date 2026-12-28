import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import express from "express";

import { getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";

const noticeEvent = "auction.lot_dispatch.restriction_notice_requested";
const closedAction = "impound.legal_restriction.closed";
const validFrom = new Date("2026-12-01T00:00:00.000Z");
const validTo = new Date("2026-12-02T00:00:00.000Z");
const closureReason = "Motivo sintético privado da baixa";
const expectedContent = {
  title: "Veículo de volta ao lote",
  message: "O veículo de placa ABC1D23 voltou ao leilão do lote 007. Avise o leiloeiro.",
};

test("T-E10 sem banco: baixa aceita enfileira o aviso de volta", async () => {
  const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const tenantId = "organização";
  const processId = "processo";
  const restrictionId = "restrição";
  const dispatchId = "despacho";
  const lotId = "lote";
  const writes: Prisma.AuctionLotDispatchOutboxCreateManyInput[] = [];
  const tx = {
    processLegalRestriction: {
      findFirst: async () => ({ valid_from: validFrom, valid_to: null }),
      updateMany: async () => ({ count: 1 }),
      findFirstOrThrow: async () => ({ id: restrictionId, type: "BLOCK", origin: "MANUAL", valid_to: validTo }),
    },
    auditLog: { create: async () => ({}) },
    auctionLotDispatchItem: {
      findMany: async () => [{
        dispatch_id: dispatchId, lot_id: lotId, dispatch: { auctioneer_id: "leiloeiro" },
        lot: { lot_number: "007", process: { vehicle_plate: "ABC1D23" } },
      }],
    },
    auctionLotDispatchOutbox: {
      async createMany({ data }: Prisma.AuctionLotDispatchOutboxCreateManyArgs) {
        writes.push(...(Array.isArray(data) ? data : [data]));
        return { count: writes.length };
      },
    },
  } as unknown as Prisma.TransactionClient;

  const restriction = await new PrismaImpoundRepository(tx).updateLegalRestriction({
    tenantId, processId, restrictionId, validTo, closureReason, updatedBy: "operador",
  });

  assert.equal(restriction?.validTo, validTo);
  assert.deepEqual(writes, [{
    tenant_id: tenantId,
    dispatch_id: dispatchId,
    idempotency_key: `${dispatchId}:restriction-ended:${restrictionId}`,
    event_type: noticeEvent,
    status: "PENDING",
    payload: { lot_id: lotId, ...expectedContent },
  }]);
});

test("T-E10 HTTP: baixa judicial avisa a versão entregue e falha da outbox reverte baixa e auditoria", async () => {
  const { env } = await import("../src/config/env.js");
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "memory";
  try {
    await withAuctionPackageFixture(async ({ client, org, eventId, addLot, addAuctioneer }) => {
      const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
      const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const { ImpoundService } = await import("../src/modules/impound/impound.service.js");

      const tenant = { tenant_id: org.tenantId };
      const lot = await addLot("007");
      const auctioneerId = await addAuctioneer();
      async function addDispatch(status: "SENT" | "PREPARING", createdAt: string) {
        const dispatch = await client.auctionLotDispatch.create({ data: {
          ...tenant, event_id: eventId, auctioneer_id: auctioneerId,
          recipient_email: "leiloeiro@test.invalid", status, created_at: new Date(createdAt),
          created_by: org.userId, updated_by: org.userId,
        } });
        await client.auctionLotDispatchItem.create({ data: {
          ...tenant, dispatch_id: dispatch.id, lot_id: lot.id,
        } });
        return dispatch;
      }

      const original = await addDispatch("SENT", "2026-12-01T10:00:00.000Z");
      await client.auctionLotDispatchAttempt.create({ data: {
        ...tenant, dispatch_id: original.id, status: "SENT",
      } });

      let rejectNotice = false;
      let writeError: unknown;
      const missingDispatchId = randomUUID();
      const testClient = client.$extends({
        query: {
          auctionLotDispatchOutbox: {
            async createMany({ args, query }) {
              if (!rejectNotice) return query(args);
              const rows = Array.isArray(args.data) ? args.data : [args.data];
              try {
                return await query({
                  ...args,
                  data: rows.map((row) => ({ ...row, dispatch_id: missingDispatchId })),
                });
              } catch (error) {
                writeError = error;
                throw error;
              }
            },
          },
        },
      });
      const service = new ImpoundService(new RlsPrismaImpoundRepository(testClient as unknown as typeof client));
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = jwtFixtureActor(org.tenantId, org.userId);
        next();
      });
      app.use("/api/v1", createImpoundRouter(async () => service));
      const server = app.listen(0, "127.0.0.1");

      try {
        const baseUrl = await getBaseUrl(server);
        const path = `/api/v1/impound-processes/${lot.process_id}/legal-restrictions`;
        const request = (method: string, suffix: string, body: object) => fetch(new URL(path + suffix, baseUrl), {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const create = async (type: "BLOCK" | "JUDICIAL_CASE") => {
          const response = await request("POST", "", {
            type, origin: "MANUAL", valid_from: validFrom.toISOString(),
            reason: "Motivo inicial privado", case_number: "PROCESSO-SINTETICO-035",
          });
          const body = await response.json() as { data?: { id: string } };
          assert.equal(response.status, 201, JSON.stringify(body));
          assert.ok(body.data?.id);
          return body.data.id;
        };
        const patch = async (id: string, body: object, expectedStatus: number, expectedReason?: string) => {
          const response = await request("PATCH", `/${id}`, body);
          const result = await response.json() as { error?: { reason: string } };
          assert.equal(response.status, expectedStatus, JSON.stringify(result));
          if (expectedReason) assert.equal(result.error?.reason, expectedReason);
        };
        const end = { valid_to: validTo.toISOString(), closure_reason: closureReason };
        const restriction = (id: string) => client.processLegalRestriction.findFirstOrThrow({
          where: { ...tenant, id },
        });
        const outbox = () => client.auctionLotDispatchOutbox.findMany({
          where: { ...tenant, event_type: noticeEvent },
          orderBy: { idempotency_key: "asc" },
          select: { idempotency_key: true, dispatch_id: true, status: true, payload: true },
        });
        const audit = (id: string) => client.auditLog.findMany({
          where: { ...tenant, entity_id: id }, orderBy: { id: "asc" },
        });
        const expectedNotice = (dispatchId: string, restrictionId: string) => ({
          idempotency_key: `${dispatchId}:restriction-ended:${restrictionId}`,
          dispatch_id: dispatchId,
          status: "PENDING",
          payload: { lot_id: lot.id, ...expectedContent },
        });

        const blockId = await create("BLOCK");
        const initialNotices = await outbox();
        assert.deepEqual(initialNotices.map((notice) => notice.idempotency_key), [
          `${original.id}:restriction-created:${blockId}`,
        ]);

        await patch(blockId, { reason: "Correção de texto" }, 200);
        const corrected = await restriction(blockId);
        assert.equal(corrected.reason, "Correção de texto");
        assert.equal(corrected.valid_to, null);
        assert.deepEqual(await outbox(), initialNotices);

        await client.auctionLotDispatch.update({ where: { id: original.id }, data: { status: "SUPERSEDED" } });
        const replacement = await addDispatch("PREPARING", "2026-12-02T10:00:00.000Z");
        await patch(blockId, end, 200);
        const closed = await restriction(blockId);
        assert.deepEqual(closed.valid_to, validTo);
        assert.equal(closed.closure_reason, closureReason);
        assert.equal((await audit(blockId)).filter(({ action }) => action === closedAction).length, 1);
        const afterClosure = await outbox();
        assert.deepEqual(afterClosure, [...initialNotices, expectedNotice(original.id, blockId)]);

        await patch(blockId, end, 409, "restriction_closed");
        assert.deepEqual(await restriction(blockId), closed);
        assert.equal((await audit(blockId)).filter(({ action }) => action === closedAction).length, 1);
        assert.deepEqual(await outbox(), afterClosure);

        await client.auctionLotDispatch.update({ where: { id: replacement.id }, data: { status: "SENT" } });
        const anotherTypeId = await create("JUDICIAL_CASE");
        const beforeOtherType = await outbox();
        await patch(anotherTypeId, end, 200);
        assert.deepEqual((await restriction(anotherTypeId)).valid_to, validTo);
        assert.deepEqual(await outbox(), beforeOtherType);

        const anotherBlockId = await create("BLOCK");
        const snapshot = async () => ({
          restriction: await restriction(anotherBlockId),
          audit: await audit(anotherBlockId),
          outbox: await outbox(),
        });
        const beforeFailure = await snapshot();
        await patch(anotherBlockId, { ...end, valid_to: "2026-11-30T00:00:00.000Z" }, 400, "invalid_validity");
        assert.deepEqual(await snapshot(), beforeFailure);

        rejectNotice = true;
        await patch(anotherBlockId, end, 400, "invalid_request");
        assert.ok(writeError instanceof Prisma.PrismaClientKnownRequestError);
        assert.equal(writeError.code, "P2003");
        assert.deepEqual(await snapshot(), beforeFailure);

        rejectNotice = false;
        await patch(anotherBlockId, end, 200);
        assert.deepEqual((await restriction(anotherBlockId)).valid_to, validTo);
        const endNotices = (await outbox()).filter(({ idempotency_key }) => idempotency_key.includes(":restriction-ended:"));
        assert.deepEqual(endNotices.find(({ dispatch_id }) => dispatch_id === replacement.id), expectedNotice(replacement.id, anotherBlockId));
        assert.equal(endNotices.length, 2);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await client.processLegalRestriction.deleteMany({ where: tenant });
      }
    });
  } finally {
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
  }
});
