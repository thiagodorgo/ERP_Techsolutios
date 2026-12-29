import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa } from "./helpers/work-order-yard.js";

test("T-78 PostgreSQL: a rota recusa placa ausente e grava a declaração com a placa normalizada", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "backend-postgres fornece o banco migrado");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const h = await montarSessaoReal(databaseUrl);
  try {
    const { tenantId } = await novaOrganizacao(h, "os-placa");
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const { yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const person = await novaPessoa(h, tenantId, "operator", { patios: [yardId] });
    const catalog = await h.admin.serviceCatalog.create({ data: {
      tenant_id: tenantId, name: "Serviço de veículo", category: "other", service_type: "other",
      pricing_mode: "on_estimate", is_vehicle_service: true,
    } });
    const create = (details: Record<string, unknown>, serviceCatalogId?: string) => requestJson(h.baseUrl, "/api/v1/work-orders", {
      method: "POST", headers: person.headers, body: {
        title: "OS sintética", yard_id: yardId, service_catalog_id: serviceCatalogId, service_details: details,
      },
    });

    const before = await h.admin.workOrder.count({ where: { tenant_id: tenantId } });
    const missing = await create({ is_vehicle: false }, catalog.id);
    assert.equal(missing.status, 422);
    assert.equal(missing.body.error?.reason, "plate_required");
    const undeclared = await create({});
    assert.equal(undeclared.status, 422);
    assert.equal(undeclared.body.error?.reason, "work_order_vehicle_flag_required");
    assert.equal(await h.admin.workOrder.count({ where: { tenant_id: tenantId } }), before);

    const accepted = await create({ plate: "abc-1d23" }, catalog.id);
    assert.equal(accepted.status, 201);
    const createdId = (accepted.body.data as { id?: string } | undefined)?.id;
    assert.ok(createdId);
    const order = await h.admin.workOrder.findUniqueOrThrow({ where: { id: createdId } });
    assert.deepEqual(order.service_details, { plate: "ABC1D23", is_vehicle: true });

    const { withTenantRls } = await import("../src/database/rls.js");
    const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
    const { originateSystemRemovalWorkOrder } = await import("../src/modules/work-orders/work-order.repository.js");
    const authorityOrder = await withTenantRls(h.client, tenantId, (tx) => originateSystemRemovalWorkOrder(
      new PrismaWorkOrderRepository(tx), { tenantId, serviceCatalogId: catalog.id, yardId, plate: "" },
    ));
    assert.equal(authorityOrder.status, "open");
    assert.equal(authorityOrder.serviceDetails?.is_vehicle, undefined);
  } finally {
    await desmontarSessaoReal(h);
  }
});
