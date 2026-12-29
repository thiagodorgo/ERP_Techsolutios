import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { withTenantRls } from "../src/database/rls.js";
import { PrismaAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service-prisma.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";

test("08f PostgreSQL: pedido preserva a cotação e conflito de chave não grava outro pedido", async () => {
  assert.ok(process.env.DATABASE_URL, "Este teste exige o Postgres migrado do CI.");
  const { prisma } = await import("../src/database/prisma.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const code = "service-" + randomUUID();
  const service = new AdditionalServiceService(new PrismaAdditionalServiceRepository(prisma, prisma));

  try {
    await withTenantRls(prisma, tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, slug: tenantId, name: "Organização sintética" } });
      await tx.user.create({ data: {
        id: userId, tenant_id: tenantId, name: "Solicitante", email: userId + "@example.invalid",
      } });
    });
    await service.create({ code, label: "Consulta", description: "Oferta sintética", active: true, unitPrice: "9876543210.19" });

    const action = { code, client_action_id: "db-action" };
    const created = await service.submit(tenantId, userId, action);
    assert.equal(created.kind, "created");
    assert.equal(created.request.unitPrice, "9876543210.19");
    await service.update(code, { unitPrice: "0.00", active: false });
    assert.deepEqual(await service.submit(tenantId, userId, action), { ...created, kind: "replayed" });
    await assert.rejects(service.submit(tenantId, userId, { ...action, code: "other" }), { statusCode: 409 });

    const rows = await withTenantRls(prisma, tenantId, (tx) => tx.additionalServiceRequest.findMany({
      where: { tenant_id: tenantId, requested_by: userId },
    }));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, created.request.id);
    assert.equal(rows[0].unit_price.toFixed(2), "9876543210.19");
  } finally {
    try {
      await withTenantRls(prisma, tenantId, async (tx) => {
        await tx.additionalServiceRequest.deleteMany({ where: { tenant_id: tenantId, requested_by: userId } });
        await tx.user.deleteMany({ where: { tenant_id: tenantId, id: userId } });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
      await prisma.additionalServiceCatalogItem.deleteMany({ where: { code } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
