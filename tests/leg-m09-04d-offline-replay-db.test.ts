import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { RlsPrismaFieldDispatchRepository } from "../src/modules/field-dispatch/field-dispatch-prisma.repository.js";

test("recibo e etapa são atômicos no Postgres, inclusive replay concorrente e após nova conexão", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL de banco descartável migrado é obrigatório");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const second = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const suffix = randomUUID();
  let tenantId: string | undefined;
  try {
    const tenant = await client.tenant.create({ data: { name: "Teste etapa", slug: `etapa-${suffix}` } });
    tenantId = tenant.id;
    const actor = await client.user.create({ data: { tenant_id: tenantId, name: "Operador teste", email: `a-${suffix}@example.test` } });
    const other = await client.user.create({ data: { tenant_id: tenantId, name: "Outro teste", email: `b-${suffix}@example.test` } });
    const os = await client.workOrder.create({ data: { tenant_id: tenantId, code: `OS-${suffix}`, title: "Teste etapa" } });
    const dispatch = await client.fieldDispatch.create({ data: { tenant_id: tenantId, work_order_id: os.id, operator_user_id: actor.id, status: "accepted", metadata: {} } });
    const receipt = { tenantId, actorUserId: actor.id, clientActionId: `action-${suffix}`, fingerprint: "pedido", dispatchId: dispatch.id };
    const input = {
      tenantId, dispatchId: dispatch.id,
      expected: { status: "accepted", operatorUserId: actor.id },
      patch: { kind: "status", status: "arrived", actorUserId: actor.id },
      event: { eventType: "field_dispatch_status_changed", fromStatus: "accepted", toStatus: "arrived", actorUserId: actor.id, message: "Chegou" },
    } as const;
    const repo = new RlsPrismaFieldDispatchRepository(client);
    // O CHECK real do tipo de evento falha depois de gravar a etapa e reservar o recibo.
    await assert.rejects(repo.transitionMobileStage({ ...input, event: { ...input.event, eventType: "invalid_test_event" } } as never, receipt, os.id));
    assert.equal((await client.fieldDispatch.findUniqueOrThrow({ where: { id: dispatch.id } })).status, "accepted");
    assert.equal(await client.mobileActionReceipt.count({ where: { tenant_id: tenantId, client_action_id: receipt.clientActionId } }), 0);
    assert.equal(await client.fieldDispatchEvent.count({ where: { tenant_id: tenantId, dispatch_id: dispatch.id } }), 0);

    const concurrent = await Promise.all([
      repo.transitionMobileStage(input, receipt, os.id),
      new RlsPrismaFieldDispatchRepository(second).transitionMobileStage(input, receipt, os.id),
    ]);
    assert.deepEqual(concurrent.map((r) => r.kind).sort(), ["accepted", "already_applied"]);
    const saved = await client.fieldDispatch.findUniqueOrThrow({ where: { id: dispatch.id } });
    assert.equal(saved.status, "arrived");
    assert.ok(saved.arrived_at);
    assert.equal(saved.updated_by, actor.id);
    assert.equal(await client.fieldDispatchEvent.count({ where: { tenant_id: tenantId, dispatch_id: dispatch.id } }), 1);
    assert.equal(await client.mobileActionReceipt.count({ where: { tenant_id: tenantId, client_action_id: receipt.clientActionId, status: "processed" } }), 1);
    const restarted = new RlsPrismaFieldDispatchRepository(second);
    assert.equal((await restarted.transitionMobileStage(input, receipt, os.id)).kind, "already_applied");
    await assert.rejects(restarted.transitionMobileStage(input, { ...receipt, actorUserId: other.id }, os.id), (e: unknown) => (e as { reason?: string }).reason === "idempotency_payload_mismatch");
    await assert.rejects(restarted.transitionMobileStage(input, { ...receipt, fingerprint: "outro" }, os.id), (e: unknown) => (e as { reason?: string }).reason === "idempotency_payload_mismatch");
    assert.equal(await client.fieldDispatchEvent.count({ where: { tenant_id: tenantId, dispatch_id: dispatch.id } }), 1);
  } finally {
    if (tenantId) {
      await client.mobileActionReceipt.deleteMany({ where: { tenant_id: tenantId } });
      await client.fieldDispatchEvent.deleteMany({ where: { tenant_id: tenantId } });
      await client.fieldDispatch.deleteMany({ where: { tenant_id: tenantId } });
      await client.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await client.user.deleteMany({ where: { tenant_id: tenantId } });
      await client.tenant.delete({ where: { id: tenantId } });
    }
    await second.$disconnect();
    await client.$disconnect();
  }
});
