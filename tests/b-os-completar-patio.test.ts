import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// F3 — o que não precisa de banco: a ordem das recusas da troca de pátio e quem filtra as OS antigas sem pátio. Alcance por
// pátio, trava e transação estão em `b-os-completar-patio-db.test.ts`.

const { InMemoryWorkOrderRepository } = await import("../src/modules/work-orders/work-order.repository.js");
const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");

const tenantId = randomUUID();
const ator = (roles: string[]) => ({ tenantId, userId: randomUUID(), roles, permissions: ["work_orders:update"] }) as unknown as WorkOrderActorContext;
const gestor = ator(["manager"]);
const [norte, sul] = [randomUUID(), randomUUID()];
const alcance = (organizationWide: boolean, yardIds: string[] = []): EffectiveUserAccessScope => ({
  organizationWide, branchIds: new Set(), yardIds: new Set(yardIds), teamIds: new Set(), authorityIds: new Set(),
});
const recusa = (statusCode: number, reason: string) => (error: unknown) => {
  const e = error as { statusCode?: number; reason?: string };
  assert.deepEqual([e.statusCode, e.reason], [statusCode, reason]);
  return true;
};

async function mundo(reach: EffectiveUserAccessScope, over: { yardId?: string | null; status?: string; assignedOperatorId?: string } = {}) {
  const repositorio = new InMemoryWorkOrderRepository();
  const service = new WorkOrderService(repositorio, { resolveCreationReach: async () => reach, resolveActorOperatorProfileIdStrict: async () => undefined } as never);
  const criada = await repositorio.create({ tenantId, code: "OS-000001", title: "OS sintética", priority: "medium", yardId: over.yardId ?? null } as never);
  const guardada = (repositorio as unknown as { workOrders: Map<string, any> }).workOrders;
  if (over.assignedOperatorId) guardada.set(criada.id, { ...guardada.get(criada.id), assignedOperatorId: over.assignedOperatorId });
  if (over.status) guardada.set(criada.id, { ...guardada.get(criada.id), status: over.status });
  return { repositorio, service, id: criada.id, patio: () => guardada.get(criada.id).yardId as string | null };
}

test("F3 recusas: campo, esperado ausente, motivo e OS encerrada; nada é gravado", async () => {
  const aberta = await mundo(alcance(true), { yardId: norte });
  const tecnico = ator(["field_technician"]);
  const pedido = { yard_id: sul, expected_yard_id: norte, reason: "x" };
  await assert.rejects(aberta.service.changeYard(tecnico, aberta.id, pedido), recusa(403, "not_assigned_to_actor"));
  const doTecnico = await mundo(alcance(true), { yardId: norte, assignedOperatorId: tecnico.userId });
  await assert.rejects(doTecnico.service.changeYard(tecnico, doTecnico.id, pedido), recusa(403, "work_order_yard_office_only"));
  assert.equal(doTecnico.patio(), norte);
  await assert.rejects(aberta.service.changeYard(gestor, aberta.id, { yard_id: sul, reason: "x" }), recusa(400, "expected_yard_id_required"));
  await assert.rejects(aberta.service.changeYard(gestor, aberta.id, { yard_id: sul, expected_yard_id: norte, reason: "  " }), recusa(422, "yard_change_reason_required"));
  assert.equal(aberta.patio(), norte);
  for (const status of ["completed", "cancelled"]) {
    const encerrada = await mundo(alcance(true), { yardId: norte, status });
    await assert.rejects(encerrada.service.changeYard(gestor, encerrada.id, { yard_id: sul, expected_yard_id: norte, reason: "x" }), recusa(409, "yard_change_closed_work_order"));
    assert.equal(encerrada.patio(), norte, status);
  }
});

test("F3 mesmo pátio não grava evento; esperado diferente devolve o atual sem gravar", async () => {
  const m = await mundo(alcance(true), { yardId: norte });
  const eventos = async () => (await m.repositorio.listTimeline(tenantId, m.id)).filter((e) => e.eventType === "work_order_yard_changed").length;
  const mesmo = await m.service.changeYard(gestor, m.id, { yard_id: norte, expected_yard_id: norte });
  assert.deepEqual([mesmo.kind, mesmo.kind === "ok" && mesmo.changed], ["ok", false]);
  const atrasado = await m.service.changeYard(gestor, m.id, { yard_id: sul, expected_yard_id: null });
  assert.deepEqual([atrasado.kind, atrasado.kind === "yard_changed" && atrasado.currentYard?.id], ["yard_changed", norte]);
  assert.deepEqual([m.patio(), await eventos()], [norte, 0]);
});

test("F3 OS antiga sem pátio: só a empresa inteira completa e filtra", async () => {
  const restrito = await mundo(alcance(false, [norte]));
  await assert.rejects(restrito.service.changeYard(gestor, restrito.id, { yard_id: norte, expected_yard_id: null }), recusa(404, "not_found"));
  await assert.rejects(restrito.service.list(gestor, { yard: "none" }), recusa(403, "yard_filter_requires_whole_company"));
  assert.equal(restrito.patio(), null);

  const inteiro = await mundo(alcance(true));
  assert.equal((await inteiro.service.list(gestor, { yard: "none" })).total, 1);
  await assert.rejects(inteiro.service.list(gestor, { yard: "todos" }), recusa(400, "invalid_yard_filter"));
  const feito = await inteiro.service.changeYard(gestor, inteiro.id, { yard_id: norte, expected_yard_id: null });
  assert.deepEqual([feito.kind, inteiro.patio()], ["ok", norte]);
  assert.equal((await inteiro.service.list(gestor, { yard: "none" })).total, 0);
});

test("F3 papel de campo com alcance da empresa não filtra; campo com gestão pode", async () => {
  const inteiro = await mundo(alcance(true));
  await assert.rejects(inteiro.service.list(ator(["field_technician"]), { yard: "none" }), recusa(403, "yard_filter_requires_whole_company"));
  assert.equal((await inteiro.service.list(ator(["field_technician", "manager"]), { yard: "none" })).total, 1);
});

test("F3 chamado recebido acompanha a OS e registra os próprios pátios", async () => {
  const { getMemoryAuthorityRemovalRepository } = await import("../src/modules/authority/authority-removal.repository.js");
  const { repositorio, service } = await mundo(alcance(true));
  const removals = getMemoryAuthorityRemovalRepository(repositorio);
  const { requestId } = await removals.createRemoval({
    tenantId,
    credentialId: randomUUID(),
    plate: "ABC1D23",
    removalServiceCatalogId: randomUUID(),
    requestedAt: new Date(),
  });
  const workOrderId = await removals.acceptForTests(tenantId, requestId);
  const result = await service.changeYard(gestor, workOrderId, { yard_id: sul, expected_yard_id: null });

  assert.equal(result.kind, "ok");
  assert.equal(removals.readForTests().find((row) => row.id === requestId)?.yardId, sul);
  const event = (await repositorio.listTimeline(tenantId, workOrderId)).find((row) => row.eventType === "work_order_yard_changed");
  assert.deepEqual(event?.metadata.removalCallYardChanges, [{ id: requestId, fromYardId: null, toYardId: sul }]);
});
