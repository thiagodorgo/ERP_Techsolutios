import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma } from "@prisma/client";
import express from "express";

import { getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";

const noticeEvent = "auction.lot_dispatch.restriction_notice_requested";
const auditAction = "impound.legal_restriction.created";
const privateReason = "Motivo sintético privado";
const privatePerson = "Pessoa Sintética Privada";
const privateDocument = "PROCESSO-SINTETICO-9352";

test("T-E10: restrição depois do envio grava aviso allowlisted e falha da outbox reverte o ato", async () => {
  const { env } = await import("../src/config/env.js");
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  // A rota recebe um ator de teste. O serviço e a transação usam o repositório Prisma real.
  env.CORE_SAAS_PERSISTENCE = "memory";
  try {
    await withAuctionPackageFixture(async ({ client, org, eventId, addLot, addAuctioneer }) => {
      const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
      const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const { ImpoundService } = await import("../src/modules/impound/impound.service.js");

      const tenant = { tenant_id: org.tenantId };
      const lot = await addLot("007");
      const otherLot = await addLot("008");
      await client.impoundProcess.update({
        where: { id: lot.process_id },
        data: { owner_name: privatePerson },
      });
      const dispatch = await client.auctionLotDispatch.create({ data: {
        ...tenant, event_id: eventId, auctioneer_id: await addAuctioneer(),
        recipient_email: "leiloeiro@test.invalid", status: "READY",
        created_by: org.userId, updated_by: org.userId,
      } });
      await client.auctionLotDispatchItem.create({ data: {
        ...tenant, dispatch_id: dispatch.id, lot_id: lot.id,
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
      const db = testClient as unknown as typeof client;
      const service = new ImpoundService(new RlsPrismaImpoundRepository(db));
      const app = express();
      app.use(express.json());
      app.use((request, _response, next) => {
        request.actor = jwtFixtureActor(org.tenantId, org.userId, ["tenant_admin"]);
        next();
      });
      app.use("/api/v1", createImpoundRouter(async () => service));
      const server = app.listen(0, "127.0.0.1");

      try {
        const baseUrl = await getBaseUrl(server);
        const post = async (type: string, processId = lot.process_id) => {
          const response = await fetch(new URL(`/api/v1/impound-processes/${processId}/legal-restrictions`, baseUrl), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              type, origin: "MANUAL", valid_from: "2026-12-01T00:00:00.000Z",
              reason: privateReason, case_number: privateDocument,
            }),
          });
          const body = await response.json() as { data?: { id: string } };
          return { status: response.status, ok: response.ok, body };
        };
        const create = async (type: string, processId?: string) => {
          const { status, body } = await post(type, processId);
          assert.equal(status, 201, JSON.stringify(body));
          assert.ok(body.data?.id);
          return body.data.id;
        };
        const outbox = () => client.auctionLotDispatchOutbox.findMany({
          where: { ...tenant, event_type: noticeEvent },
          orderBy: { idempotency_key: "asc" },
        });
        const snapshot = async () => ({
          restrictions: await client.processLegalRestriction.findMany({ where: tenant, orderBy: { id: "asc" } }),
          audit: await client.auditLog.findMany({ where: { ...tenant, action: auditAction }, orderBy: { id: "asc" } }),
          outbox: await outbox(),
        });

        await create("THEFT");
        assert.deepEqual(await outbox(), [], "READY ainda não foi enviado");
        await client.auctionLotDispatch.update({ where: { id: dispatch.id }, data: { status: "SENT" } });
        await create("BLOCK", otherLot.process_id);
        await create("FINANCING");
        assert.deepEqual(await outbox(), [], "financiamento e processo fora do despacho não geram aviso");

        const expectedKeys: string[] = [];
        for (const [type, status] of [
          ["THEFT", "SENT"], ["BLOCK", "CONFIRMED"], ["JUDICIAL_CASE", "SENDING"],
        ] as const) {
          if (status === "SENDING") {
            await client.auctionLotDispatchAttempt.create({ data: {
              ...tenant, dispatch_id: dispatch.id, status: "SENT",
            } });
          }
          await client.auctionLotDispatch.update({ where: { id: dispatch.id }, data: { status } });
          const restrictionId = await create(type);
          const key = `${dispatch.id}:restriction-created:${restrictionId}`;
          expectedKeys.push(key);
          const notices = await outbox();
          assert.deepEqual(notices.map((notice) => notice.idempotency_key), [...expectedKeys].sort(), type);
          const notice = notices.find((row) => row.idempotency_key === key);
          assert.ok(notice);
          assert.equal(notice.dispatch_id, dispatch.id);
          assert.equal(notice.status, "PENDING");
          assert.deepEqual(notice.payload, {
            lot_id: lot.id,
            title: "Veículo suspenso do lote",
            message: "O veículo de placa ABC1D23 deve ser suspenso do lote 007. Avise o leiloeiro.",
          });
          const serialized = JSON.stringify(notice);
          for (const privateValue of [privateReason, privatePerson, privateDocument, org.userId]) {
            assert.equal(serialized.includes(privateValue), false);
          }
        }

        const before = await snapshot();
        assert.equal(before.restrictions.length, 6);
        for (const restriction of before.restrictions) {
          assert.ok(before.audit.some((entry) => entry.entity_id === restriction.id));
        }
        rejectNotice = true;
        const rejected = await post("BLOCK");
        assert.equal(rejected.ok, false, JSON.stringify(rejected.body));
        assert.ok(writeError instanceof Prisma.PrismaClientKnownRequestError, "a falha precisa vir da gravação do aviso");
        assert.equal(writeError.code, "P2003", "o despacho inexistente deve violar a FK da outbox");
        assert.deepEqual(await snapshot(), before);
      } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        await client.processLegalRestriction.deleteMany({ where: tenant });
      }
    });
  } finally {
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
  }
});
