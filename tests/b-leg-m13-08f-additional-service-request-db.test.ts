import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { PrismaAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service-prisma.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";

test("T-08F-02 · PostgreSQL preserva a cotação e resolve a mesma chave em pedidos concorrentes", async () => {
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
      return new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, client as unknown as PrismaClient));
    }

    const action = { code, client_action_id: "db-action" };
    const sameKey = simultaneousService();
    const [first, second] = await Promise.all([sameKey.createRequest(actor, action), sameKey.createRequest(actor, action)]);
    assert.deepEqual([first.kind, second.kind].sort(), ["created", "replayed"]);
    assert.deepEqual(first.request, second.request);
    const created = first.request;
    assert.equal(created.unitPrice, "9876543210.19");

    const differentCode = simultaneousService();
    const competingAction = { code, client_action_id: "db-competing" };
    const competing = await Promise.allSettled([
      differentCode.createRequest(actor, competingAction),
      differentCode.createRequest(actor, { ...competingAction, code: otherCode }),
    ]);
    const [winner] = competing.filter((result) => result.status === "fulfilled");
    const [loser] = competing.filter((result) => result.status === "rejected");
    assert.equal(winner?.value.kind, "created");
    assert.equal(loser?.reason.statusCode, 409);
    assert.equal(loser?.reason.reason, "additional_service_request_conflict");

    await service.update(code, { unitPrice: "0.00", active: false });
    assert.deepEqual(await service.createRequest(actor, action), { kind: "replayed", request: created });
    await assert.rejects(service.createRequest(actor, { ...action, code: otherCode }), { statusCode: 409 });

    const rows = await withTenantRls(prisma, tenantId, (tx) => tx.additionalServiceRequest.findMany({
      where: { tenant_id: tenantId, requested_by: userId },
    }));
    assert.equal(rows.length, 2);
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
