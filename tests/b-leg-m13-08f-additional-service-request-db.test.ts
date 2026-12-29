import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import express from "express";

import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service-prisma.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";
import { createSubscriptionBillingTenantRouter } from "../src/modules/subscription-billing/subscription-billing.tenant.routes.js";

test("T-08F-02 · PostgreSQL preserva a cotação, resolve a corrida e reverte o erro HTTP", { timeout: 30_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "Este teste exige o Postgres migrado do CI.");
  const { prisma } = await import("../src/database/prisma.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const actor = { tenantId, userId };
  const code = "service-" + randomUUID();
  const otherCode = "service-" + randomUUID();
  const service = new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, prisma));

  try {
    await withTenantRls(prisma, tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, slug: tenantId, name: "Organização sintética" } });
      await tx.user.create({ data: {
        id: userId, tenant_id: tenantId, name: "Solicitante", email: userId + "@example.invalid",
      } });
    });
    await service.create({ code, label: "Consulta", description: "Oferta sintética", active: true, unitPrice: "9876543210.19" });
    await service.create({ code: otherCode, label: "Outra consulta", description: "Oferta sintética", active: true, unitPrice: "10.00" });

    // Cada chamada usa sua própria transação. Ambas chegam à escrita com a chave ainda ausente.
    function simultaneousService() {
      let snapshots = 0;
      let bothRead!: () => void;
      const ready = new Promise<void>((resolve) => { bothRead = resolve; });
      const client = prisma.$extends({
        query: {
          async $queryRaw({ args, query }) {
            const rows = await query(args);
            if (Array.isArray(rows) && rows.some((row) => (row.code === code || row.code === otherCode) && !("id" in row))) {
              if (++snapshots === 2) bothRead();
              await ready;
            }
            return rows;
          },
        },
      });
      const racingService = new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, client as unknown as PrismaClient));
      return (body: unknown) => racingService.createRequest(actor, body).finally(bothRead);
    }

    const action = { code, client_action_id: "db-action" };
    const sameKey = simultaneousService();
    const [first, second] = await Promise.all([sameKey(action), sameKey(action)]);
    assert.deepEqual([first.kind, second.kind].sort(), ["created", "replayed"]);
    assert.deepEqual(first.request, second.request);
    const created = first.request;
    assert.equal(created.unitPrice, "9876543210.19");

    const differentCode = simultaneousService();
    const competingAction = { code, client_action_id: "db-competing" };
    const competing = await Promise.allSettled([
      differentCode(competingAction),
      differentCode({ ...competingAction, code: otherCode }),
    ]);
    const [winner] = competing.filter((result) => result.status === "fulfilled");
    const [loser] = competing.filter((result) => result.status === "rejected");
    assert.equal(winner?.value.kind, "created");
    assert.equal(loser?.reason.statusCode, 409);
    assert.equal(loser?.reason.reason, "additional_service_request_conflict");

    const readRequests = () => withTenantRls(prisma, tenantId, (tx) => tx.additionalServiceRequest.findMany({
      where: { tenant_id: tenantId, requested_by: userId }, orderBy: { client_action_id: "asc" },
    }));
    const before = await readRequests();
    const offerBefore = await prisma.additionalServiceCatalogItem.findUniqueOrThrow({ where: { code } });
    let inserted: string | undefined;
    let lockFailure: unknown;
    const failingClient = prisma.$extends({
      query: {
        async $queryRaw({ args, query }) {
          const rows = await query(args);
          if (Array.isArray(rows) && rows[0]?.code === code && typeof rows[0].id === "string") {
            inserted = rows[0].id;
            try {
              await prisma.$queryRaw`SELECT code FROM additional_service_catalog_items WHERE code = ${code} FOR UPDATE NOWAIT`;
            } catch (error) {
              lockFailure = error;
            }
            throw new Error("additional_service_request_write_failed");
          }
          return rows;
        },
      },
    });
    const failingService = new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, failingClient as unknown as PrismaClient));
    const app = express();
    app.use(express.json());
    app.use("/api/v1", createSubscriptionBillingTenantRouter(async () => failingService));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/billing/subscription/additional-service-requests`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenantId,
          "x-user-id": userId,
          "x-role": "tenant_admin",
          "x-permissions": "billing:read,tenant_settings:update",
        },
        body: JSON.stringify({ code, client_action_id: "db-rolled-back" }),
      });
      assert.equal(response.status, 500, await response.text());
      assert.ok(inserted, "a falha foi injetada depois que o INSERT devolveu a tarefa");
      assert.ok(databaseErrorCodes(lockFailure).includes("55P03"), "a oferta continua bloqueada depois da escrita");
      assert.deepEqual(await readRequests(), before);
      assert.deepEqual(await prisma.additionalServiceCatalogItem.findUniqueOrThrow({ where: { code } }), offerBefore);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }

    const lateReplay = { code, client_action_id: "db-replay-after-deactivation" };
    let confirmedBeforeDeactivation: Awaited<ReturnType<AdditionalServiceService["createRequest"]>> | undefined;
    const delayedClient = prisma.$extends({
      query: {
        additionalServiceRequest: {
          async findUnique({ args, query }) {
            const existing = await query(args);
            if (!existing && !confirmedBeforeDeactivation) {
              confirmedBeforeDeactivation = await service.createRequest(actor, lateReplay);
              await service.update(code, { unitPrice: "0.00", active: false });
            }
            return existing;
          },
        },
      },
    });
    const delayedService = new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, delayedClient as unknown as PrismaClient));
    const replayedAfterDeactivation = await delayedService.createRequest(actor, lateReplay);
    assert.equal(confirmedBeforeDeactivation?.kind, "created");
    assert.deepEqual(replayedAfterDeactivation, { kind: "replayed", request: confirmedBeforeDeactivation?.request });
    assert.deepEqual(await service.createRequest(actor, action), { kind: "replayed", request: created });
    await assert.rejects(service.createRequest(actor, { ...action, code: otherCode }), { statusCode: 409 });

    const rows = await readRequests();
    assert.equal(rows.length, 3);
    const unchanged = rows.find((row) => row.client_action_id === action.client_action_id);
    assert.equal(unchanged?.id, created.id);
    assert.equal(unchanged?.unit_price.toFixed(2), "9876543210.19");
    assert.equal(rows.find((row) => row.client_action_id === competingAction.client_action_id)?.id, winner?.value.request.id);
  } finally {
    try {
      await withTenantRls(prisma, tenantId, async (tx) => {
        await tx.additionalServiceRequest.deleteMany({ where: { tenant_id: tenantId, requested_by: userId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId, id: userId } });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
      await prisma.additionalServiceCatalogItem.deleteMany({ where: { code: { in: [code, otherCode] } } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
