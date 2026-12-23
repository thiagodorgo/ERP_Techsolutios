import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// B-SEG-OS-PATIO (F3) — sem banco: com o alcance ausente ou com falha, a escrita responde 503 antes de ler a OS ou o despacho,
// igual para o que existe e o que não existe. O papel de campo não depende do alcance.

const { env } = await import("../src/config/env.js");
const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
const { FieldDispatchService } = await import("../src/modules/field-dispatch/field-dispatch.service.js");

const ator = (roles: string[]) =>
  ({ tenantId: randomUUID(), userId: randomUUID(), roles, permissions: ["work_orders:read"] }) as unknown as WorkOrderActorContext;

test("E-05 sem o alcance ou com falha, a escrita responde 503 sem ler nem gravar", async () => {
  const alvo = env as { CORE_SAAS_PERSISTENCE: string };
  const antes = alvo.CORE_SAAS_PERSISTENCE;
  alvo.CORE_SAAS_PERSISTENCE = "prisma";
  try {
    let leituras = 0;
    const repositorio = new Proxy({}, { get: () => async () => { leituras += 1; } }) as never;
    for (const [references, reason] of [
      [{}, "scope_resolver_unavailable"],
      [{ resolveActorReach: async () => { throw new Error("banco fora"); } }, "scope_resolution_failed"],
    ] as const) {
      const os = new WorkOrderService(repositorio, references as never);
      const despacho = new FieldDispatchService(repositorio, os, {} as never, undefined, undefined, undefined, {} as never, (async () => false) as never, (async () => true) as never);
      const gestor = ator(["manager"]);
      const id = randomUUID();
      const escritas: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
        ["porta", () => os.getForMutation(gestor, id)],
        ["editar", () => os.update(gestor, id, { title: "x" })],
        ["situação", () => os.changeStatus(gestor, id, { status: "assigned" })],
        ["vistorias", () => os.adjustChecklists(gestor, id, {})],
        ["atribuir", () => os.assign(gestor, id, { operatorId: id })],
        ["cancelar", () => os.cancel(gestor, id, { reason: "x", financial_decision: "keep" })],
        ["duplicar", () => os.duplicate(gestor, id, {})],
        ["criar despacho", () => despacho.create(gestor, { workOrderId: id, operatorUserId: id })],
        ["situação do despacho", () => despacho.changeStatus(gestor, id, { status: "accepted" })],
        ["reatribuir despacho", () => despacho.reassign(gestor, id, { operatorUserId: id })],
      ];
      for (const [nome, escrever] of escritas) {
        await assert.rejects(escrever(), (error: { statusCode?: number; reason?: string }) => {
          assert.deepEqual([error.statusCode, error.reason], [503, reason], nome);
          return true;
        });
      }
      assert.equal(leituras, 0);
      await assert.rejects(os.update(ator(["field_technician"]), id, { title: "x" }), { statusCode: 404 });
      assert.equal(leituras, 1, "o papel de campo segue direto para a OS");
      leituras = 0;
    }
  } finally {
    alvo.CORE_SAAS_PERSISTENCE = antes;
  }
});

test("E-08 papel de campo com chave a mais só cancela, atribui, ajusta e despacha a OS dele", async () => {
  const alvo = env as { CORE_SAAS_PERSISTENCE: string };
  const antes = alvo.CORE_SAAS_PERSISTENCE;
  alvo.CORE_SAAS_PERSISTENCE = "prisma";
  try {
    const tecnico = ator(["field_technician"]);
    const visao = ator(["field_technician", "organization_view"]);
    const id = randomUUID();
    const alheia = { id, status: "open", assignedOperatorId: randomUUID(), assignedUserId: randomUUID() };
    const despacho = { id, workOrderId: id, operatorUserId: randomUUID(), status: "assigned" };
    const escritas: string[] = [];
    const leitura = (respostas: Record<string, unknown>) =>
      new Proxy({}, {
        get: (_alvo, metodo: string) => async () => {
          if (metodo in respostas) return respostas[metodo];
          escritas.push(metodo);
          return undefined;
        },
      }) as never;
    const os = new WorkOrderService(leitura({ findById: alheia, hasActorBeenAssigned: false, list: { items: [], total: 0 }, listChecklists: [] }), {
      resolveActorOperatorProfileId: async () => undefined,
      resolveActorOperatorProfileIdStrict: async () => undefined,
      resolveActorReach: async () => ({ scope: { organizationWide: false, branchIds: new Set(), yardIds: new Set([randomUUID()]), teamIds: new Set(), authorityIds: new Set() }, recorded: true }),
    } as never);
    // O alvo existe e é técnico: a recusa só pode vir da OS ou do despacho.
    const nucleo = { getUserForTenant: async (alvoId: string, tenantId: string) => ({ id: alvoId, tenantId, roles: ["field_technician"] }) };
    const despachos = new FieldDispatchService(leitura({ findById: despacho }), os, nucleo as never, undefined, undefined, undefined, {} as never, (async () => false) as never, (async () => true) as never);
    for (const quem of [tecnico, visao]) {
      const naOs: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
        ["cancelar", () => os.cancel(quem, id, { reason: "x", financial_decision: "keep" })],
        ["atribuir", () => os.assign(quem, id, { operatorId: id })],
        ["ajustar vistorias", () => os.adjustChecklists(quem, id, { add: [{ checklist_id: id, role: "collection" }] })],
        ["editar", () => os.update(quem, id, { title: "x" })],
      ];
      for (const [nome, escrever] of naOs) await assert.rejects(escrever(), { statusCode: 403, reason: "not_assigned_to_actor" }, nome);
      await assert.rejects(os.duplicate(quem, id, {}), { statusCode: 404, code: "WORK_ORDER_NOT_FOUND" }, "duplicar");
      await assert.rejects(despachos.create(quem, { workOrderId: id, operatorUserId: id }), { statusCode: 404, code: "WORK_ORDER_NOT_FOUND" }, "criar despacho");
      await assert.rejects(despachos.reassign(quem, id, { operatorUserId: id }), { statusCode: 404, code: "FIELD_DISPATCH_NOT_FOUND" }, "reatribuir");
      await assert.rejects(despachos.changeStatus(quem, id, { status: "accepted" }), { statusCode: 403 }, "situação do despacho");
    }
    assert.deepEqual(escritas, []);
  } finally {
    alvo.CORE_SAAS_PERSISTENCE = antes;
  }
});
