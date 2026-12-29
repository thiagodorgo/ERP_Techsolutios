import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ImpoundController } from "../src/modules/impound/impound.controller.js";
import {
  ImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { getMemoryWorkOrderRepositoryForTests, resetWorkOrderRuntimeForTests } from "../src/modules/work-orders/work-order.service.js";

// FP-7 — a ficha só oferece "Registrar pendência" a quem o ato aceita: mesma permissão, só em recepção e nunca a quem
// concluiu a entrega. A resposta é um sim ou não; o identificador de quem entregou não desce.

test("FP-7 ficha: canRegisterReceptionPending segue o mesmo recorte do ato", async () => {
  resetImpoundRuntimeForTests();
  resetWorkOrderRuntimeForTests();
  const impounds = getMemoryImpoundRepositoryForTests();
  const orders = getMemoryWorkOrderRepositoryForTests();
  const tenantId = randomUUID();
  const driver = randomUUID();
  const yardId = randomUUID();
  const profileId = randomUUID();
  const authorityReader = randomUUID();
  const yardOperator = randomUUID();
  const service = new ImpoundService(impounds, undefined, {
    listByUserForTenant: async (userId) => {
      if (userId === authorityReader) return [{ scope_type: "AUTHORITY", jurisdiction_profile_id: profileId }];
      if (userId === yardOperator) return [{ scope_type: "YARD", yard_id: yardId }];
      return [{ scope_type: "ORGANIZATION" }];
    },
  });
  const order = await orders.create({
    tenantId, code: `OS-${randomUUID()}`, title: "Remoção", priority: "medium", status: "in_progress", yardId: null,
  } as Parameters<typeof orders.create>[0]);
  await orders.changeStatus({ tenantId, workOrderId: order.id, status: "completed", expectedStatus: "in_progress", message: "Concluída", actorUserId: driver });
  const seed = (status: ImpoundStatus): string => {
    const now = new Date();
    const row: ImpoundProcess = {
      id: randomUUID(), tenantId, vehicleUnidentified: false, vehiclePlate: "REC0001", profileId, yardId, status,
      serviceOrderId: order.id, originAuthority: "Órgão de teste", custodySeqHead: 0, createdAt: now, updatedAt: now,
    };
    impounds.seedProcessForTests(row);
    return row.id;
  };
  const inReception = seed("RECEPTION");
  const received = seed("ACTIVE_CUSTODY");
  const controller = new ImpoundController(async () => service, async () => null);
  const actor = (userId: string, permissions: ImpoundActorContext["permissions"]): ImpoundActorContext => ({ tenantId, userId, roles: ["manager"], permissions });
  const detail = async (who: ImpoundActorContext, processId: string) =>
    (await controller.get({ params: { processId }, tenantContext: who, method: "GET", path: "/api/v1/impound-processes/x" } as unknown as Request)).data as Record<string, unknown>;

  const reader = actor(authorityReader, ["impound:read", "impound:transition", "impound:receive"]);
  const operator = actor(yardOperator, ["impound:read", "impound:transition", "impound:receive"]);
  await assert.rejects(service.recordReceptionPending(reader, inReception, { reason: "Lacre divergente" }), { statusCode: 404 });
  assert.equal((await detail(reader, inReception)).canRegisterReceptionPending, false, "leitura pelo órgão não concede a ação no pátio");
  assert.equal((await detail(operator, inReception)).canRegisterReceptionPending, true);
  await service.recordReceptionPending(operator, inReception, { reason: "Lacre divergente" });
  assert.equal((await detail(actor(driver, ["impound:read", "impound:receive"]), inReception)).canRegisterReceptionPending, false, "quem entregou não vê a ação");
  assert.equal((await detail(actor(randomUUID(), ["impound:read"]), inReception)).canRegisterReceptionPending, false);
  assert.equal("canRegisterReceptionPending" in (await detail(actor(randomUUID(), ["impound:read", "impound:transition"]), received)), false);
  assert.doesNotMatch(JSON.stringify(await detail(actor(randomUUID(), ["impound:read", "impound:transition"]), inReception)), new RegExp(driver));
});
