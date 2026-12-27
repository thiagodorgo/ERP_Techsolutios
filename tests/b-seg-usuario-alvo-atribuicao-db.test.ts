import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

test("T-USR-70/71/72 pátio da pessoa e da OS são recortes independentes", async () => {
  assert.ok(process.env.DATABASE_URL);
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    assert.equal((globalThis as { prisma?: unknown }).prisma, h.client);
    const { tenantId, userId } = await novaOrganizacao(h, "alvo-os", { roleKey: "manager" });
    const actor = {
      tenantId, userId, roles: ["manager"],
      permissions: ["work_orders:read", "work_orders:assign", "field_dispatch:create", "field_dispatch:reassign"],
      explicitPermissions: true,
    } as const;
    const branch = await h.admin.branch.create({
      data: { tenant_id: tenantId, name: "Unidade", code: "U", kind: "FILIAL" },
    });
    const yard = async (name: string) => (await h.admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name, address: name },
    })).id;
    const a = await yard("A");
    const b = await yard("B");
    const scope = (id: string, yardId: string | null) => h.admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: id, scope_type: yardId ? "YARD" : "ORGANIZATION",
        yard_id: yardId, created_by: userId, updated_by: userId },
    });
    await h.admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: userId } });
    await scope(userId, a);
    const local = (await novoUsuario(h, tenantId, "local", "technician")).userId;
    const remote = (await novoUsuario(h, tenantId, "externo", "technician")).userId;
    await scope(local, a);
    await scope(remote, b);
    const order = (yardId: string, target?: string) => h.admin.workOrder.create({
      data: { tenant_id: tenantId, code: randomUUID(), title: "OS", yard_id: yardId, assigned_user_id: target },
    });
    const { createDefaultWorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
    const { createDefaultFieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
    const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    const { createDefaultTechnicianPerformanceService } = await import("../src/modules/technician-performance/technician-performance.service.js");
    const orders = await createDefaultWorkOrderService();
    const dispatch = await createDefaultFieldDispatchService(await createCoreSaasService());
    const stats = await createDefaultTechnicianPerformanceService();
    const os = await order(a);
    const send = (operatorUserId: string) => dispatch.create(actor, { workOrderId: os.id, operatorUserId });
    const missing = { statusCode: 404, reason: "not_found" };
    for (const id of [randomUUID(), remote]) {
      await assert.rejects(send(id), { ...missing, code: "FIELD_OPERATOR_NOT_FOUND" });
      await assert.rejects(orders.assign(actor, os.id, { userId: id }), missing);
      const result = await syncMobileWorkOrderActions(actor, { actions: [{
        client_action_id: randomUUID(), type: "work_order.assign", local_created_at: new Date().toISOString(),
        payload: { work_order_id: os.id, operator_id: id, user_id: id },
      }] }, async () => orders);
      assert.equal(result.summary.rejected, 1);
      assert.deepEqual(await h.admin.workOrder.findUniqueOrThrow({
        where: { id: os.id }, select: { assigned_user_id: true, assigned_operator_id: true, status: true },
      }), { assigned_user_id: null, assigned_operator_id: null, status: "open" });
    }
    await order(a, remote);
    await order(b, local);
    assert.equal((await orders.assign(actor, os.id, { userId: local })).assignedUserId, local);
    const current = await send(local);
    await assert.rejects(dispatch.reassign(actor, current.id, { operatorUserId: remote }), missing);
    assert.equal((await orders.get(actor, os.id)).assignedUserId, local);
    const get = (operatorUserId?: string) => stats.getPerformance(actor, { operatorUserId });
    const zero = (await get(randomUUID())).items[0];
    assert.equal(zero.assignedCount, 0);
    assert.deepEqual((await get(remote)).items, [{ ...zero, operatorUserId: remote }]);
    assert.deepEqual((await get()).items.map(row => [row.operatorUserId, row.assignedCount]), [[local, 1]]);
    await h.admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: userId } });
    await scope(userId, null);
    assert.equal((await get(remote)).items[0].assignedCount, 1);
    assert.equal((await orders.assign(actor, (await order(a)).id, { userId: remote })).assignedUserId, remote);
  } finally {
    await desmontarSessaoReal(h);
  }
});
