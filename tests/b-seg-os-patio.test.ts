import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { Notification } from "../src/modules/notifications/notification.types.js";
import type { ListWorkOrdersInput, WorkOrder, WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// B-SEG-OS-PATIO (F1) — o que não precisa de banco: o desfecho do serviço quando o alcance falta, falha ou vem vazio, a
// forma do filtro e o aviso de OS que a pessoa deixou de ver. O isolamento em si está em `b-seg-os-patio-db.test.ts`.

const { env } = await import("../src/config/env.js");
const { WorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
const { workOrderYardReadWhere } = await import("../src/modules/work-orders/work-order-yard-scope.js");
const { hideUnreadableWorkOrders } = await import("../src/modules/notifications/notification.work-order-visibility.js");

const tenantId = randomUUID();
const existente = randomUUID();
const inexistente = randomUUID();
const pessoa = (roles: string[], permissions: string[] = ["work_orders:read"]) =>
  ({ tenantId, userId: randomUUID(), roles, permissions }) as unknown as WorkOrderActorContext;
const alcance = (parcial: Partial<EffectiveUserAccessScope> = {}): EffectiveUserAccessScope => ({
  organizationWide: false, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(), ...parcial,
});

// O repositório dublê aplica o recorte como o de banco faz com alcance vazio: nada casa.
function servico(references: Record<string, unknown>) {
  const pedidos: ListWorkOrdersInput[] = [];
  const os = { id: existente, tenantId } as WorkOrder;
  const repositorio = {
    findById: async (_tenant: string, id: string) => (id === existente ? os : undefined),
    list: async (input: ListWorkOrdersInput) => {
      pedidos.push(input);
      const items = input.yardRead ? [] : [os];
      return { items, total: items.length, limit: input.limit, offset: input.offset, nextCursor: null };
    },
  };
  return {
    pedidos,
    service: new WorkOrderService(repositorio as never, { resolveActorOperatorProfileIdStrict: async () => undefined, ...references } as never),
  };
}
async function comPersistencia<T>(modo: "memory" | "prisma", corpo: () => Promise<T>): Promise<T> {
  const antes = env.CORE_SAAS_PERSISTENCE;
  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = modo;
  try {
    return await corpo();
  } finally {
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = antes;
  }
}
const recusa = (reason: string) => (error: unknown) => {
  const e = error as { statusCode?: number; reason?: string };
  assert.deepEqual({ statusCode: e.statusCode, reason: e.reason }, { statusCode: 503, reason });
  return true;
};

test("T-07 sem leitor ou com falha dá 503; sem acesso gravado dá vazio", async () => {
  await comPersistencia("prisma", async () => {
    const falha = { resolveActorReach: async () => { throw new Error("banco fora"); } };
    for (const [references, reason] of [[{}, "scope_resolver_unavailable"], [falha, "scope_resolution_failed"]] as const) {
      const { service, pedidos } = servico(references);
      const operador = pessoa(["operator"]);
      await assert.rejects(service.list(operador, {}), recusa(reason));
      // A existente e a inexistente respondem igual na falha: o alcance resolve antes da leitura.
      await assert.rejects(service.getForRead(operador, existente), recusa(reason));
      await assert.rejects(service.getForRead(operador, inexistente), recusa(reason));
      assert.equal(pedidos.length, 0, "nada foi lido");
    }

    const { service, pedidos } = servico({ resolveActorReach: async () => ({ scope: alcance(), recorded: false }) });
    const operador = pessoa(["operator"]);
    const vazia = await service.list(operador, {});
    assert.deepEqual([vazia.items.length, vazia.total], [0, 0]);
    assert.deepEqual(pedidos[0]?.yardRead, { yardIds: [], assignedToActor: { userId: operador.userId } });
    await assert.rejects(service.getForRead(operador, existente), { statusCode: 404 });
  });
});

test("T-07 empresa inteira, administrador, técnico e chamador interno não ganham recorte por pátio", async () => {
  await comPersistencia("prisma", async () => {
    const patio = randomUUID();
    const antiga = { scope: alcance({ branchIds: new Set([randomUUID()]), yardIds: new Set([patio]) }), recorded: false };
    const casos: ReadonlyArray<readonly [string, WorkOrderActorContext, EffectiveUserAccessScope | typeof antiga, boolean]> = [
      ["administrador só com a filial antiga do cadastro", pessoa(["tenant_admin"]), antiga, false],
      ["operador só com a filial antiga do cadastro", pessoa(["operator"]), antiga, true],
      ["empresa inteira", pessoa(["operator"]), alcance({ organizationWide: true }), false],
      ["administrador com a empresa inteira", pessoa(["tenant_admin"]), alcance({ organizationWide: true }), false],
      ["administrador sem nada gravado", pessoa(["tenant_admin"]), alcance(), false],
      ["administrador com pátio gravado", pessoa(["tenant_admin"]), alcance({ yardIds: new Set([patio]) }), true],
      ["gestor sem nada gravado", pessoa(["manager"]), alcance(), true],
      ["só equipe gravada", pessoa(["operator"]), alcance({ teamIds: new Set([randomUUID()]) }), true],
      ["técnico de campo", pessoa(["field_technician"]), alcance(), false],
      ["chamador interno", pessoa([], []), alcance(), false],
      ["pessoa sem papel, com permissão individual", pessoa([]), alcance(), true],
    ];
    for (const [nome, ator, reach, recortado] of casos) {
      const gravado = "scope" in reach ? reach : { scope: reach, recorded: reach.organizationWide || reach.yardIds.size + reach.teamIds.size > 0 };
      const { service } = servico({ resolveActorReach: async () => gravado });
      assert.equal((await service.yardReadScopeFor(ator)) !== undefined, recortado, nome);
    }
  });
  await comPersistencia("memory", async () => {
    assert.equal(await servico({}).service.yardReadScopeFor(pessoa(["operator"])), undefined, "em memória não há alcance gravado");
  });
});

test("T-08 filtro único preserva busca e ramos críticos", () => {
  const user = randomUUID();
  const perfil = randomUUID();
  const patio = randomUUID();
  const filtro = workOrderYardReadWhere({ yardIds: [patio], assignedToActor: { userId: user, operatorProfileId: perfil } });
  assert.deepEqual(Object.keys(filtro), ["AND"]);
  const somado = { OR: [{ title: "busca" }], ...filtro };
  assert.deepEqual(somado.OR, [{ title: "busca" }], "o OR de quem chama fica");
  assert.deepEqual(somado.AND, [
    { OR: [{ yard_id: { in: [patio] } }, { yard_id: null, authority_unit: { default_yard_id: { in: [patio] } } }, { assigned_operator_id: { in: [user, perfil] } }] },
  ]);
  // Id fora da forma de UUID não chega à coluna uuid.
  const bancada = workOrderYardReadWhere({ yardIds: [], assignedToActor: { userId: "tecnico.demo" } });
  assert.deepEqual(bancada.AND, [{ OR: [{ yard_id: { in: [] } }, { yard_id: null, authority_unit: { default_yard_id: { in: [] } } }, { assigned_operator_id: { in: [] } }] }]);
});

test("T-09 aviso de OS que a pessoa não lê sai sem dado da OS; os demais ficam iguais", async () => {
  const [visivel, oculta] = [randomUUID(), randomUUID()];
  const aviso = (id: string, extra: Partial<Notification>): Notification => ({
    id, tenantId, recipientUserId: "p", type: "t", title: "Título", message: `Texto da OS ${id}`, severity: "info", status: "unread",
    metadata: {}, createdAt: new Date(0), updatedAt: new Date(0), ...extra,
  });
  const avisos = [
    aviso("visivel", { sourceType: "work_order", sourceId: visivel, actionUrl: `/work-orders/${visivel}`, metadata: { workOrderId: visivel } }),
    aviso("oculta", { sourceType: "work_order", sourceId: oculta, actionUrl: `/work-orders/${oculta}`, metadata: { workOrderId: oculta, reason: "x" } }),
    aviso("despacho", { sourceType: "field_dispatch", sourceId: randomUUID(), actionUrl: "/operations/dispatches/1", metadata: { workOrderId: oculta } }),
    aviso("despacho-sem-os", { sourceType: "field_dispatch", sourceId: randomUUID() }),
    aviso("aprovacao", { sourceType: "service_completion", sourceId: randomUUID(), actionUrl: `/work-orders/${oculta}` }),
    aviso("estoque", { sourceType: "inventory_item", sourceId: randomUUID() }),
  ];
  const ator = pessoa(["operator"]) as never;
  const ocultos = (lista: readonly Notification[]) =>
    lista.filter((item) => !item.message.startsWith("Texto") && !item.sourceId && !item.actionUrl && Object.keys(item.metadata).length === 0).map((item) => item.id);

  const recortado = await hideUnreadableWorkOrders(async () => new Set([visivel]), ator, avisos);
  assert.deepEqual(ocultos(recortado), ["oculta", "despacho", "despacho-sem-os", "aprovacao"]);
  assert.doesNotMatch(JSON.stringify(recortado), new RegExp(oculta));
  assert.deepEqual([recortado[0], recortado[5]], [avisos[0], avisos[5]]);
  assert.deepEqual(await hideUnreadableWorkOrders(async () => undefined, ator, avisos), avisos, "empresa inteira");
  const naFalha = await hideUnreadableWorkOrders(async () => { throw new Error("banco fora"); }, ator, avisos);
  assert.deepEqual(ocultos(naFalha), ["visivel", "oculta", "despacho", "despacho-sem-os", "aprovacao"], "na falha, esconde");
});
