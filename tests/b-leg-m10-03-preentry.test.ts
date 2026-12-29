import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  PERMISSION_CATALOG,
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  createMemoryWorkOrderService,
  getMemoryWorkOrderRepositoryForTests,
  resetWorkOrderRuntimeForTests,
} from "../src/modules/work-orders/work-order.service.js";
import { getMemoryApprovalRepository } from "../src/modules/work-orders/approval.repository.js";
import { verifyCheckin } from "../src/modules/work-orders/work-order.checkin.js";
import { canonicalTowIntakeHash, parseTowIntakeV1 } from "../src/modules/work-orders/work-order.tow-intake.js";
import { WorkOrderError, type WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// B-LEG-M10-03b (R4 ramo A) — a chave de pré-entrada nasce no catálogo, mas BLOQUEADA para todos os
// papéis: zero pares (papel, chave); os três administradores born-blocked não a recuperam por derivação.
test("T-03A-13: catalogo registra mobile tow intake catalog-only zero papeis e tres admins sem a chave", () => {
  assert.equal(PERMISSION_CATALOG.includes("mobile:tow:intake"), true);
  // R3: a chave NÃO é born-blocked de apresentação (essa lista é das 4 chaves de apresentação); ela é
  // catalog-only via DEFAULT_ADMIN_PERMISSIONS — fica FORA de todos os papéis, sem passar pelo born-block.
  assert.equal(PRESENTATION_ADMIN_BORN_BLOCKED.has("mobile:tow:intake"), false);

  const holders = Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>)
    .filter(([, permissions]) => permissions.includes("mobile:tow:intake"))
    .map(([role]) => role);
  assert.deepEqual(holders, [], "nenhum papel recebe mobile:tow:intake por catálogo");

  for (const admin of ["super_admin", "platform_admin", "tenant_admin"] as const) {
    assert.equal(
      (ROLE_PERMISSIONS as Record<string, readonly string[]>)[admin].includes("mobile:tow:intake"),
      false,
      `${admin} nasce bloqueado em mobile:tow:intake`,
    );
  }
});

// B-LEG-M10-03 (G-1/R4.4) — o gira muleta da conclusão com pré-entrada em MEMÓRIA, dublê da unidade do Prisma:
// a MESMA ordem do repositório real (recibo ANTES da situação; a regra de transição; status + serviceDetails +
// completed_at + pedido de aprovação + evento + recibo). As provas de atomicidade/persistência/isolamento são os
// testes `-db`; aqui provamos a semântica da unidade e o fast-path do recibo durável (replay e conflito).
const TOW_INTAKE_PERMISSIONS = ["mobile:tow:access", "mobile:tow:intake"] as const;

type Ctx = {
  readonly tenantId: string;
  readonly actor: WorkOrderActorContext;
  readonly service: ReturnType<typeof createMemoryWorkOrderService>;
  readonly repo: ReturnType<typeof getMemoryWorkOrderRepositoryForTests>;
};

function setup(): Ctx {
  resetWorkOrderRuntimeForTests();
  getMemoryApprovalRepository().reset();
  const tenantId = randomUUID();
  const actor: WorkOrderActorContext = {
    tenantId,
    userId: randomUUID(),
    // `operator` é tenant_wide na mutação/leitura de OS: o guard por objeto do B-O6R-07a não intercepta,
    // então a pré-entrada (a DUAS chaves do guincho) é o que o teste exerce de fato.
    roles: ["operator"],
    permissions: ["work_orders:status", ...TOW_INTAKE_PERMISSIONS],
  } as unknown as WorkOrderActorContext;

  return {
    tenantId,
    actor,
    service: createMemoryWorkOrderService(),
    repo: getMemoryWorkOrderRepositoryForTests(),
  };
}

function intakePayload(workOrderId: string): Record<string, unknown> {
  return {
    work_order_id: workOrderId,
    version: "tow_intake_v1",
    drv_number: "DRV-1024",
    vehicle: { plate: "BRA2E19", brand: "Scania", model: "P360", color: "branco" },
    driver: { name: "Guincheiro Teste", document: "11122233344", phone: "11999998888" },
    owner: { name: "Proprietário Teste", document: "55566677788", phone: "11977776666" },
    call: { origin: "Rodovia A", destination: "Pátio Central" },
  };
}

/** Cria uma OS e avança até `in_progress` (o único antecessor vivo de `completed` na régua). */
async function openWorkOrderInProgress(ctx: Ctx): Promise<string> {
  const workOrder = await ctx.service.create(ctx.actor, { title: "Reboque pré-entrada mobile", serviceDetails: { is_vehicle: false } });
  let from = workOrder.status;
  for (const status of ["assigned", "accepted", "on_route", "on_site", "in_progress"] as const) {
    const current = await ctx.repo.findById(ctx.tenantId, workOrder.id);
    assert.ok(current, `a OS ${workOrder.id} existe no tenant`);
    const done = await ctx.repo.changeStatus({
      tenantId: ctx.tenantId,
      workOrderId: workOrder.id,
      status,
      expectedStatus: from,
      actorUserId: ctx.actor.userId,
      message: "preparo do teste de pré-entrada",
      ...(status === "on_site"
        ? { checkin: verifyCheckin(ctx.actor as never, current, null, {}, "http_status_route") }
        : {}),
    } as never);
    assert.ok(done, `o arnês levou a OS a ${status}`);
    from = status;
  }
  return workOrder.id;
}

test("T-03A-02: conclusao valida forma uma preentrada completa", async () => {
  const ctx = setup();
  const workOrderId = await openWorkOrderInProgress(ctx);
  const clientActionId = randomUUID();
  const payload = intakePayload(workOrderId);

  const outcome = await ctx.service.completeTowWithIntake(ctx.actor, clientActionId, payload);

  assert.equal(outcome.status, "accepted");
  assert.equal(outcome.workOrder.status, "completed");
  assert.ok(outcome.workOrder.completedAt instanceof Date, "completed_at é gravado na conclusão");

  // O recibo durável nasce na MESMA unidade, com o hash canônico do payload normalizado.
  const receipt = await ctx.repo.findTowIntakeReceipt(ctx.tenantId, ctx.actor.userId, clientActionId);
  assert.ok(receipt, "o recibo da pré-entrada é durável");
  assert.equal(receipt.payloadHash, canonicalTowIntakeHash(parseTowIntakeV1(payload)));

  // A pré-entrada COMPLETA: o objeto tow_intake_v1 no serviceDetails (payload normalizado + fonte técnica).
  const saved = await ctx.repo.findById(ctx.tenantId, workOrderId);
  assert.ok(saved);
  assert.equal(saved.status, "completed");
  const stored = saved.serviceDetails?.tow_intake_v1 as
    | undefined
    | { readonly drv_number: string; readonly vehicle: { readonly plate: string }; readonly source: string; readonly client_action_id: string };
  assert.ok(stored, "serviceDetails.tow_intake_v1 existe");
  assert.equal(stored.source, "mobile_sync");
  assert.equal(stored.client_action_id, clientActionId);
  assert.equal(stored.drv_number, "DRV-1024");
  assert.equal(stored.vehicle.plate, "BRA2E19");

  // O evento de conclusão é parte da mesma unidade, com origem e destino corretos.
  const events = await ctx.repo.listTimeline(ctx.tenantId, workOrderId);
  const completedEvent = events.find((event) => event.eventType === "work_order_completed");
  assert.ok(completedEvent, "o evento work_order_completed foi gravado");
  assert.equal(completedEvent.fromStatus, "in_progress");
  assert.equal(completedEvent.toStatus, "completed");

  // O pedido de aprovação da conclusão também nasce na unidade.
  const pending = await getMemoryApprovalRepository().listPending({ tenantId: ctx.tenantId, workOrderId });
  assert.equal(pending.length, 1);
});

test("T-03A-03: replay igual e duravel nao duplica", async () => {
  const ctx = setup();
  const workOrderId = await openWorkOrderInProgress(ctx);
  const clientActionId = randomUUID();
  const payload = intakePayload(workOrderId);

  const first = await ctx.service.completeTowWithIntake(ctx.actor, clientActionId, payload);
  assert.equal(first.status, "accepted");

  // Uma NOVA instância do serviço (mesmo armazém de memória) relê o recibo durável e responde replay.
  const secondService = createMemoryWorkOrderService();
  const second = await secondService.completeTowWithIntake(ctx.actor, clientActionId, payload);
  assert.equal(second.status, "already_applied");
  assert.equal(second.workOrder.id, workOrderId);
  assert.equal(second.workOrder.status, "completed");

  const events = await ctx.repo.listTimeline(ctx.tenantId, workOrderId);
  const completedEvents = events.filter((event) => event.eventType === "work_order_completed");
  assert.equal(completedEvents.length, 1, "o replay não grava um segundo evento de conclusão");

  const pending = await getMemoryApprovalRepository().listPending({ tenantId: ctx.tenantId, workOrderId });
  assert.equal(pending.length, 1, "o replay não cria um segundo pedido de aprovação");
});

test("T-03A-04: replay com corpo diferente conflita sem mutar", async () => {
  const ctx = setup();
  const workOrderId = await openWorkOrderInProgress(ctx);
  const clientActionId = randomUUID();

  const first = await ctx.service.completeTowWithIntake(ctx.actor, clientActionId, intakePayload(workOrderId));
  assert.equal(first.status, "accepted");

  // Mesmo client_action_id, OUTRO corpo → o hash canônico difere → 409, sem tocar em nada.
  const divergente = { ...intakePayload(workOrderId), drv_number: "DRV-9999" };
  await assert.rejects(
    ctx.service.completeTowWithIntake(ctx.actor, clientActionId, divergente),
    (error: unknown) => {
      assert.equal(error instanceof WorkOrderError, true, "conflito de fingerprint é WorkOrderError");
      const conflict = error as WorkOrderError;
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.code, "MOBILE_SYNC_CONFLICT");
      assert.equal(conflict.reason, "tow_intake_payload_mismatch");
      return true;
    },
  );

  // O estado gravado é o da PRIMEIRA pré-entrada — a divergente não sobrescreveu.
  const saved = await ctx.repo.findById(ctx.tenantId, workOrderId);
  assert.ok(saved);
  assert.equal(saved.status, "completed");
  const stored = saved.serviceDetails?.tow_intake_v1 as { readonly drv_number: string } | undefined;
  assert.equal(stored?.drv_number, "DRV-1024", "o conflito não muta o serviceDetails gravado");

  const events = await ctx.repo.listTimeline(ctx.tenantId, workOrderId);
  const completedEvents = events.filter((event) => event.eventType === "work_order_completed");
  assert.equal(completedEvents.length, 1, "o conflito não grava um segundo evento");
});