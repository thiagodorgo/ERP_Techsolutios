import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ImpoundController } from "../src/modules/impound/impound.controller.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess, type ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { getMemoryWorkOrderRepositoryForTests, resetWorkOrderRuntimeForTests } from "../src/modules/work-orders/work-order.service.js";

// B-APP-PONTA-A-PONTA FP-5a — "Chegou, aguardando recebimento": a entrega é a conclusão da OS vinculada ao processo. O dublê
// de memória responde como o banco (a prova de transação, corrida e isolamento é a suíte -db).

function actor(tenantId: string): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read"] };
}

function setup() {
  resetImpoundRuntimeForTests();
  resetWorkOrderRuntimeForTests();
  return { service: createMemoryImpoundService(), impounds: getMemoryImpoundRepositoryForTests(), orders: getMemoryWorkOrderRepositoryForTests() };
}

function processOf(tenantId: string, plate: string, status: ImpoundStatus, serviceOrderId?: string): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(), tenantId, vehicleUnidentified: false, vehiclePlate: plate, profileId: randomUUID(), status, serviceOrderId,
    originAuthority: "Autoridade Municipal", custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
}

type Orders = ReturnType<typeof getMemoryWorkOrderRepositoryForTests>;

async function newOrder(orders: Orders, tenantId: string): Promise<string> {
  const order = await orders.create({
    tenantId, code: `OS-${randomUUID()}`, title: "Remoção", priority: "medium", status: "in_progress", yardId: null,
  } as Parameters<Orders["create"]>[0]);
  return order.id;
}

async function deliver(orders: Orders, tenantId: string, workOrderId: string, actorUserId: string) {
  return orders.changeStatus({ tenantId, workOrderId, status: "completed", expectedStatus: "in_progress", message: "Concluída", actorUserId });
}

test("fila aguardando recebimento: só o veículo entregue e ainda não recebido", async () => {
  const { service, impounds, orders } = setup();
  const tenantId = randomUUID();
  const driver = randomUUID();
  const delivered = await newOrder(orders, tenantId);
  const onTheWay = await newOrder(orders, tenantId);
  const inReception = await newOrder(orders, tenantId);
  const received = await newOrder(orders, tenantId);
  for (const id of [delivered, inReception, received]) assert.ok(await deliver(orders, tenantId, id, driver));
  impounds.seedProcessForTests(processOf(tenantId, "ENT0001", "IN_REMOVAL", delivered));
  impounds.seedProcessForTests(processOf(tenantId, "ENT0002", "IN_REMOVAL", onTheWay));
  impounds.seedProcessForTests(processOf(tenantId, "ENT0003", "RECEPTION", inReception));
  impounds.seedProcessForTests(processOf(tenantId, "ENT0004", "ACTIVE_CUSTODY", received));
  impounds.seedProcessForTests(processOf(tenantId, "ENT0005", "IN_REMOVAL"));

  const queue = await service.list(actor(tenantId), { queue: "awaiting_receipt" });
  assert.deepEqual(queue.items.map((item) => item.vehiclePlate).sort(), ["ENT0001", "ENT0003"]);
  assert.equal(queue.total, 2);
  const onlyRemoval = await service.list(actor(tenantId), { queue: "awaiting_receipt", status: "IN_REMOVAL" });
  assert.deepEqual(onlyRemoval.items.map((item) => item.vehiclePlate), ["ENT0001"]);
  assert.equal((await service.list(actor(randomUUID()), { queue: "awaiting_receipt" })).total, 0, "outra organização não vê nada");
});

test("lista: a linha diz quando e quem entregou, com o nome, e não vira entrada no pátio", async () => {
  const { service, impounds, orders } = setup();
  const tenantId = randomUUID();
  const driver = randomUUID();
  const orderId = await newOrder(orders, tenantId);
  impounds.seedProcessForTests(processOf(tenantId, "ENT0001", "IN_REMOVAL", orderId));
  const controller = new ImpoundController(async () => service, async (_tenant, id) => (id === driver ? "Guincheiro Teste" : null));
  const request = (query: Record<string, unknown>) =>
    ({ query, tenantContext: actor(tenantId), method: "GET", path: "/api/v1/impound-processes" }) as unknown as Request;

  const before = await controller.list(request({}));
  assert.equal(before.body.items[0].delivery, null, "OS em andamento não é entrega");
  const completed = await deliver(orders, tenantId, orderId, driver);
  assert.equal(completed?.completedBy, driver);
  const again = await orders.changeStatus({
    tenantId, workOrderId: orderId, status: "completed", expectedStatus: "completed", message: "De novo", actorUserId: randomUUID(),
  });
  assert.deepEqual([again?.completedAt, again?.completedBy], [completed!.completedAt, driver], "concluir de novo não remarca");

  const [row] = (await controller.list(request({ queue: "awaiting_receipt" }))).body.items;
  assert.deepEqual(row.delivery, { deliveredAt: completed!.completedAt!.toISOString(), deliveredBy: driver, deliveredByName: "Guincheiro Teste" });
  assert.equal(row.enteredAt, null, "a diária não começa na entrega");
});

test("T-7-2 memória · motivo obrigatório, normalizado e visível só na fila de recebimento", async () => {
  const { service, impounds, orders } = setup();
  const tenantId = randomUUID();
  const operator = { ...actor(tenantId), permissions: ["impound:read", "impound:transition", "impound:receive"] };
  const orderId = await newOrder(orders, tenantId);
  assert.ok(await deliver(orders, tenantId, orderId, randomUUID()));
  const process = processOf(tenantId, "REC0001", "RECEPTION", orderId);
  const removal = processOf(tenantId, "REC0002", "IN_REMOVAL");
  const received = processOf(tenantId, "REC0003", "ACTIVE_CUSTODY");
  for (const row of [process, removal, received]) impounds.seedProcessForTests(row);

  const controller = new ImpoundController(async () => service, async () => "Operador Teste");
  const list = (query: Record<string, unknown>) => controller.list(
    { query, tenantContext: operator, method: "GET", path: "/api/v1/impound-processes" } as unknown as Request,
  );
  const queue = async () => (await list({ queue: "awaiting_receipt" })).body.items.find((row) => row.id === process.id);
  const canOnlyRecordInReception = (error: unknown) =>
    error instanceof ImpoundError && error.statusCode === 409 && error.reason === "reception_required";
  const original = await impounds.findProcessById(tenantId, process.id);

  assert.equal((await queue())?.receptionPending, null);
  await assert.rejects(() => service.recordReceptionPending(operator, process.id, { reason: " \t " }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "required_field");
  assert.deepEqual(await impounds.findProcessById(tenantId, process.id), original);
  assert.equal((await queue())?.receptionPending, null);

  await assert.rejects(() => service.recordReceptionPending(operator, removal.id, { reason: "Ainda em trânsito" }), canOnlyRecordInReception);
  await assert.rejects(() => service.recordReceptionPending(operator, received.id, { reason: "Já recebido" }), canOnlyRecordInReception);
  await service.recordReceptionPending(operator, process.id, { reason: "  Aguardando responsável  " });
  await service.recordReceptionPending(operator, process.id, { reason: "  Aguardando responsável do pátio  " });
  const pending = (await queue())?.receptionPending;
  assert.ok(pending);
  assert.deepEqual(pending, {
    reason: "Aguardando responsável do pátio",
    actorName: "Operador Teste",
    recordedAt: new Date(pending.recordedAt).toISOString(),
  });
  assert.equal((await list({})).body.items.find((row) => row.id === process.id)?.receptionPending, undefined);
  assert.deepEqual(await impounds.findProcessById(tenantId, process.id), original);
});
