import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaInsurancePolicyRepository } from "../src/modules/insurance-policies/insurance-policy-prisma.repository.js";
import { InsurancePolicyService } from "../src/modules/insurance-policies/insurance-policy.service.js";

test("T-58 cobertura obrigatória preserva o banco e cobertura válida persiste", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenant = await db.tenant.create({ data: { name: "Teste cobertura", slug: `f17-${randomUUID()}` } });
  try {
    const vehicle = await withTenantRls(db, tenant.id, tx => tx.vehicle.create({ data: { tenant_id: tenant.id, plate: `T${randomUUID().slice(0, 7)}`, model: "Teste", type: "PESADO", year: 2020 } }));
    const service = new InsurancePolicyService(new RlsPrismaInsurancePolicyRepository(db), { resolveVehicle: async () => true });
    const actor = { tenantId: tenant.id, userId: randomUUID(), roles: [], permissions: [] };
    const body = { vehicle_id: vehicle.id, seguradora: "Seguradora", numero_apolice: "123", vigencia_inicio: "2026-01-01", vigencia_fim: "2027-01-01", valor: 100 };
    await assert.rejects(() => service.create(actor, body), { statusCode: 422, reason: "coverage_required" });
    await assert.rejects(() => service.create(actor, { ...body, cobertura: "   " }), { statusCode: 422, reason: "coverage_required" });
    assert.equal(await withTenantRls(db, tenant.id, tx => tx.insurancePolicy.count({ where: { tenant_id: tenant.id } })), 0);
    const policy = await service.create(actor, { ...body, cobertura: "Colisão" });
    assert.ok(policy.id);
    const row = await withTenantRls(db, tenant.id, tx => tx.insurancePolicy.findFirstOrThrow({ where: { id: policy.id, tenant_id: tenant.id } }));
    assert.equal(row.cobertura, "Colisão");
  } finally {
    await withTenantRls(db, tenant.id, async tx => { await tx.insurancePolicy.deleteMany({ where: { tenant_id: tenant.id } }); await tx.vehicle.deleteMany({ where: { tenant_id: tenant.id } }); });
    await db.tenant.delete({ where: { id: tenant.id } });
    await db.$disconnect();
  }
});


test("T-58 HTTP exige cobertura antes de gravar", async () => {
  const express = (await import("express")).default;
  const { createInsurancePolicyRouter } = await import("../src/modules/insurance-policies/insurance-policy.routes.js");
  const { InMemoryInsurancePolicyRepository } = await import("../src/modules/insurance-policies/insurance-policy.repository.js");
  const repository = new InMemoryInsurancePolicyRepository();
  const service = new InsurancePolicyService(repository, { resolveVehicle: async () => true });
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const app = express(); app.use(express.json());
  const router = createInsurancePolicyRouter({} as never, async () => service);
  // Simula a concessão nominal da tela de frota após os middlewares de contexto.
  const grant = express.Router();
  grant.use((request, _response, next) => {
    request.tenantContext = { ...request.tenantContext!, permissions: [...request.tenantContext!.permissions, "screen:fleet.insurance"] };
    next();
  });
  router.stack.splice(2, 0, grant.stack[0]!);
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/insurance-policies`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actor.userId, "x-role": "tenant_admin" };
    const body = { vehicle_id: randomUUID(), seguradora: "Seguradora", numero_apolice: "T58", vigencia_inicio: "2026-01-01", vigencia_fim: "2027-01-01", valor: 100 };
    const send = async (payload: object) => {
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
      return { status: response.status, body: await response.json() as any };
    };
    const missing = await send(body);
    assert.equal(missing.status, 422); assert.equal(missing.body.error.reason, "coverage_required");
    assert.equal((await service.list(actor, {})).total, 0);
    const created = await send({ ...body, cobertura: "Colisão" });
    assert.equal(created.status, 201);
    assert.equal((await service.get(actor, created.body.data.id)).cobertura, "Colisão");
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
