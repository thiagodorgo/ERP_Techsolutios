import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-APP-ACEITE-DESPACHO — o técnico aceita ou recusa, pelo app, a OS que a central lhe enviou (o despacho), com a
// decisão gravada offline e enviada pela fila. Este arquivo roda o app REAL em memória (sem banco); o que só o
// PostgreSQL prova (atomicidade, corrida, papel sem bypass de RLS) está em `b-app-aceite-despacho-db.test.ts`.
//
// Casos: T-01 (leitura existente e escopada), T-03 (idempotência por organização + ator + client_action_id), T-04
// (reatribuição → conflito sem escrita), T-05 (recusa com motivo, aceite só `accepted`), T-06 (sem permissão,
// outro técnico, outra organização) e T-10 (o recibo interno não sai em resposta pública).

const LOTE = "/api/v1/mobile/sync/dispatch-actions";
const DESPACHOS = "/api/v1/operations/dispatches";
const INTERNOS = ["sync_client_action_id", "sync_actor_user_id", "sync_payload_fingerprint"] as const;

test("P01-T15 · ponte que perde o CAS pede reenvio passageiro no sync da OS", async () => {
  const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  const { WorkOrderError } = await import("../src/modules/work-orders/work-order.types.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["field_technician"], permissions: ["work_orders:status"] };
  await assert.rejects(() => syncMobileWorkOrderActions(actor as never, {
    actions: [{ client_action_id: randomUUID(), type: "work_order.status_change", payload: { work_order_id: randomUUID(), status: "on_route" } }],
  }, async () => ({ changeStatusWithOutcome: async () => {
    throw new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "dispatch_changed_concurrently", "Changed");
  } }) as never), (e: any) => e.statusCode === 503 && e.reason === "sync_busy");
});

test("P01-T12 · perda da atribuição dentro do aceite é conflito, falha de infraestrutura continua retryable", async () => {
  const { syncMobileDispatchActions } = await import("../src/modules/mobile/mobile-dispatch-sync.js");
  const { WorkOrderError } = await import("../src/modules/work-orders/work-order.types.js");
  for (const error of [new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "assignment_changed_pending_review", "Changed"), new WorkOrderError(409, "WORK_ORDER_STATUS_INVALID", "invalid_status_transition", "Terminal"), new Error("offline")]) {
    const result = await syncMobileDispatchActions({ tenantId: randomUUID(), userId: randomUUID(), roles: ["field_technician"], permissions: ["field_dispatch:update"] } as never, {
      actions: [{ client_action_id: randomUUID(), type: "field_dispatch_decision", payload: { dispatch_id: randomUUID(), expected_status: "assigned", decision: "accept" } }],
    }, { findTechnicianDecisionReceipt: async () => undefined, decideAsTechnician: async () => { throw error; } } as never);
    assert.equal(result.results[0].status, error instanceof WorkOrderError ? "conflict" : "retryable");
    assert.equal(result.results[0].error?.reason, error instanceof WorkOrderError ? "assignment_changed_pending_review" : "temporarily_unavailable");
  }
});

test("P01-T11 · aceite offline de despacho antigo retorna conflito definitivo quando a OS mudou de técnico", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const antigo = await ctx.despachar(os, ctx.seed.tecnicoA);
    await ctx.despachar(os, ctx.seed.tecnicoA2);
    const before = await ctx.detalhe(antigo);
    const result = await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: antigo, decision: "accept" });
    assert.equal(result.item.status, "conflict", JSON.stringify(result));
    assert.equal(result.item.error.reason, "assignment_changed_pending_review");
    assert.deepEqual(await ctx.detalhe(antigo), before);
  });
});

test("P01-T10 · ponte de status e pré-entrada preservam KEY SHARE da FK do evento de despacho", async () => {
  const { PrismaWorkOrderRepository } = await import("../src/modules/work-orders/work-order-prisma.repository.js");
  const queries: string[] = [];
  const stop = new Error("receipt-read");
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => { queries.push(sql.join("?")); return []; },
    workOrder: { updateManyAndReturn: async () => [] },
    towIntakeActionReceipt: { findUnique: async () => { throw stop; } },
  };
  const repository = new PrismaWorkOrderRepository({ ...tx, $transaction: async (fn: any) => fn(tx) } as never);
  assert.equal(await repository.changeStatus({ tenantId: "tenant", workOrderId: "order", status: "accepted", expectedStatus: "assigned" }), undefined);
  await assert.rejects(() => repository.runTowIntakeCompletionUnit({ tenantId: "tenant", workOrderId: "order" } as never), (e: unknown) => e === stop);
  assert.equal(queries.length, 2);
  for (const sql of queries) assert.match(sql, /FROM work_orders .*FOR NO KEY UPDATE$/);
});

test("P01-T9 · despacho só tenta a trava da OS depois do evento, sem esperar pela ponte inversa", async () => {
  const { PrismaFieldDispatchRepository } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
  for (const patch of [{ kind: "reassign", operatorUserId: "next" }, { kind: "status", status: "accepted" }] as const) {
    for (const busy of [false, true]) {
      const steps: string[] = [];
      const client = {
        fieldDispatch: {
          findFirst: async () => ({ work_order_id: "order" }),
          updateManyAndReturn: async () => {
            steps.push("dispatch");
            return [{ id: "dispatch", tenant_id: "tenant", work_order_id: "order", operator_user_id: "next", status: "accepted" }];
          },
        },
        fieldDispatchEvent: { create: async ({ data }: any) => { steps.push("event"); return { ...data, id: "event" }; } },
        authorityRemovalRequest: { findFirst: async () => null },
        $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
          steps.push("order");
          assert.match(sql.join("?"), /FOR NO KEY UPDATE NOWAIT/);
          assert.deepEqual(values, ["tenant", "order"]);
          if (busy) throw { code: "P2010", meta: { code: "55P03" } };
          return [{ id: "order" }];
        },
      };
      const request = () => new PrismaFieldDispatchRepository(client as never).transitionWithEvent({
        tenantId: "tenant", dispatchId: "dispatch", expected: { status: "assigned", operatorUserId: "next" },
        patch: { ...patch, actorUserId: "next" }, event: { eventType: "field_dispatch_status_changed", message: "Aceite" },
      }, { beforeCommit: async () => { steps.push("hook"); } });
      if (busy) await assert.rejects(request, (e: any) => e.statusCode === 503 && e.code === "SERVICE_UNAVAILABLE" && e.reason === "sync_busy");
      else assert.equal((await request()).kind, "ok");
      assert.deepEqual(steps, busy ? ["dispatch", "event", "order"] : ["dispatch", "event", "order", "hook"]);
    }
  }
});

test("P01-T13 · trava ocupada é passageira no REST e no sync; mesmo id aplica após liberação", async () => {
  await comApi(async ctx => {
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    const { FieldDispatchError } = await import("../src/modules/field-dispatch/field-dispatch.types.js");
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const before = await ctx.detalhe(d);
    const id = randomUUID();
    const repo = getMemoryFieldDispatchRepositoryForTests();
    const original = repo.transitionWithEvent;
    repo.transitionWithEvent = async () => { throw new FieldDispatchError(503, "SERVICE_UNAVAILABLE", "sync_busy", "Busy"); };
    try {
      const rest = await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
        method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
      });
      assert.equal(rest.status, 503, JSON.stringify(rest));
      assert.equal(rest.body.error.reason, "sync_busy");
      const result = await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" });
      assert.equal(result.item.status, "retryable", JSON.stringify(result));
      assert.equal(result.item.error.reason, "temporarily_unavailable");
      assert.equal(result.item.conflict, undefined);
      assert.deepEqual(await ctx.detalhe(d), before);
    } finally { repo.transitionWithEvent = original; }
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "applied");
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "already_applied");
    assert.equal((await ctx.detalhe(d)).timeline.filter((e: any) => e.toStatus === "accepted").length, 1);
  });
});

test("P01-T14 · redespacho ao mesmo técnico aceita sem regredir OS on_route, on_site, in_progress ou paused", async (t) => {
  for (const stage of ["on_route", "on_site", "in_progress", "paused"]) {
    for (const entry of ["sync", "rest"]) await t.test(`${entry}/${stage}`, async () => comApi(async ctx => {
      const os = await ctx.novaOs();
      const old = await ctx.despachar(os, ctx.seed.tecnicoA);
      assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: old, decision: "accept" })).item.status, "applied");
      for (const next of ["on_route", "on_site", "in_progress", "paused"]) {
        assert.equal((await mobileStatus(ctx, os, next)).body.data.summary.accepted, 1);
        if (next === stage) break;
      }
      const cancelled = await req(ctx.baseUrl, `${DESPACHOS}/${old}/status`, {
        method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.gestorA, "manager"), body: { status: "cancelled", reason: "Redespacho" },
      });
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
      const d = await ctx.despachar(os, ctx.seed.tecnicoA);
      const read = () => req(ctx.baseUrl, `/api/v1/work-orders/${os}`, { headers: h(ctx.seed.tenantA, ctx.seed.gestorA, "manager") });
      const before = (await read()).body.data;
      assert.equal(before.status, stage);
      if (entry === "sync") {
        const id = randomUUID();
        assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "applied", `${entry}/${stage}`);
        assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "already_applied");
      } else {
        const rest = await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
          method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
        });
        assert.equal(rest.status, 200, JSON.stringify(rest));
      }
      const after = await ctx.detalhe(d);
      assert.equal(after.status, "accepted");
      assert.ok(after.acceptedAt);
      assert.equal(after.timeline.filter((e: any) => e.toStatus === "accepted").length, 1);
      assert.deepEqual((await read()).body.data, before, `${entry}/${stage}: OS preservada`);
    }));
  }
});

test("P01-T16 · cada status de OS tem decisão explícita no sync e no REST", async (t) => {
  const { WORK_ORDER_STATUSES } = await import("../src/modules/work-orders/work-order.types.js");
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  for (const stage of WORK_ORDER_STATUSES) for (const entry of ["sync", "rest"]) {
    await t.test(`${entry}/${stage}`, async () => comApi(async ctx => {
      const os = await ctx.novaOs();
      const d = await ctx.despachar(os, ctx.seed.tecnicoA);
      // Fixture de cada estado persistido; não exercita as portas de criação/transição.
      const order = await getMemoryWorkOrderRepositoryForTests().findById(ctx.seed.tenantA.id, os);
      (order as { status: typeof stage }).status = stage;
      const before = structuredClone(order);
      const dispatchBefore = await ctx.detalhe(d);
      const refused = ["open", "completed", "cancelled", "rejected"].includes(stage);
      if (entry === "sync") {
        const id = randomUUID();
        const result = await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" });
        assert.equal(result.item.status, refused ? "conflict" : "applied", JSON.stringify(result));
        if (!refused) assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "already_applied");
      } else {
        const result = await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
          method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
        });
        assert.equal(result.status, refused ? 409 : 200, JSON.stringify(result));
      }
      const after = await getMemoryWorkOrderRepositoryForTests().findById(ctx.seed.tenantA.id, os);
      const dispatchAfter = await ctx.detalhe(d);
      if (refused) assert.deepEqual(dispatchAfter, dispatchBefore, "recusa não grava despacho/evento/aceite");
      else { assert.equal(dispatchAfter.status, "accepted"); assert.ok(dispatchAfter.acceptedAt); }
      if (stage === "assigned") assert.equal(after?.status, "accepted");
      else assert.deepEqual(after, before, "OS preservada integralmente");
    }));
  }
});

test("P01-T17 · etapa móvel ocupada pede reenvio e o mesmo id aplica após liberar", async () => {
  const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  const { FieldDispatchError } = await import("../src/modules/field-dispatch/field-dispatch.types.js");
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["field_technician"], permissions: ["field_dispatch:update"] };
  const action = { client_action_id: randomUUID(), type: "field_dispatch.status_change", payload: { dispatch_id: randomUUID(), status: "arrived" } };
  let busy = true;
  const run = () => syncMobileWorkOrderActions(actor as never, { actions: [action] }, async () => ({}) as never, {
    dispatches: async () => ({ changeStageFromMobile: async () => {
      if (busy) throw new FieldDispatchError(503, "SERVICE_UNAVAILABLE", "sync_busy", "Busy");
      return { kind: "accepted", workOrderId: "order" };
    } }) as never,
  });
  await assert.rejects(run, (e: any) => e.statusCode === 503 && e.reason === "sync_busy");
  busy = false;
  assert.equal((await run()).summary.accepted, 1);
});

type Seed = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly gestorA: User;
  readonly gestorB: User;
  readonly tecnicoA: User;
  readonly tecnicoA2: User;
  readonly tecnicoA3: User;
  readonly tecnicoB: User;
  readonly leitorA: User;
};

type Ctx = {
  readonly baseUrl: string;
  readonly seed: Seed;
  novaOs(): Promise<string>;
  despachar(workOrderId: string, tecnico: User): Promise<string>;
  decidir(
    tecnico: User,
    acao: { id?: string; dispatchId: string; decision: string; reasonText?: string; reasonCode?: string; expected?: string; extra?: Record<string, unknown> },
    opts?: { tenant?: Tenant; role?: string },
  ): Promise<{ status: number; body: any; item: any }>;
  detalhe(dispatchId: string): Promise<any>;
};

function acaoDe(a: { id?: string; dispatchId: string; decision: string; reasonText?: string; reasonCode?: string; expected?: string; extra?: Record<string, unknown> }) {
  return {
    client_action_id: a.id ?? randomUUID(),
    type: "field_dispatch_decision",
    local_created_at: "2026-12-18T14:12:00.000Z",
    payload: {
      dispatch_id: a.dispatchId,
      decision: a.decision,
      expected_status: a.expected ?? "assigned",
      ...(a.reasonCode !== undefined ? { reason_code: a.reasonCode } : {}),
      ...(a.reasonText !== undefined ? { reason_text: a.reasonText } : {}),
      ...(a.extra ?? {}),
    },
  };
}

test("P01-T1 · aceite seguido da sequência instalada percorre OS e despacho até completed", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const decision = await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" });
    assert.equal(decision.item.status, "applied", JSON.stringify(decision));
    for (const [status, dispatchStatus] of [["on_route", "on_route"], ["on_site", "arrived"], ["in_progress", "in_service"], ["completed", "completed"]]) {
      if (status === "on_site") {
        const wrong = await req(ctx.baseUrl, "/api/v1/mobile/sync/work-order-actions", {
          method: "POST", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"),
          body: { actions: [{ client_action_id: randomUUID(), type: "work_order.status_change", payload: {
            work_order_id: os, status, checkin_confirmation: { last_digits: "99" },
          } }] },
        });
        assert.equal(wrong.body.data.summary.accepted, 0, JSON.stringify(wrong.body));
        assert.equal((await ctx.detalhe(d)).status, "on_route");
      }
      const response = await req(ctx.baseUrl, "/api/v1/mobile/sync/work-order-actions", {
        method: "POST", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"),
        body: { actions: [{ client_action_id: randomUUID(), type: "work_order.status_change", payload: {
          work_order_id: os, status, ...(status === "on_site" ? { checkin_confirmation: { last_digits: "23" } } : {}),
        } }] },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.data.summary.accepted, 1, JSON.stringify(response.body));
      assert.equal((await ctx.detalhe(d)).status, dispatchStatus);
    }
  });
});

test("T-01 · técnico lista apenas despachos próprios pelo endpoint existente, sem filtro do cliente valer", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const os1 = await ctx.novaOs();
    const os2 = await ctx.novaOs();
    const meu = await ctx.despachar(os1, seed.tecnicoA);
    const alheio = await ctx.despachar(os2, seed.tecnicoA2);

    const lista = await req(ctx.baseUrl, `${DESPACHOS}?limit=100&offset=0`, { headers: h(seed.tenantA, seed.tecnicoA, "field_technician") });
    assert.equal(lista.status, 200);
    assert.deepEqual(
      lista.body.items.map((d: { id: string }) => d.id),
      [meu],
      "o técnico vê só o despacho dele",
    );
    assert.equal(lista.body.items[0].workOrderId, os1);
    const pedindoOutro = await req(ctx.baseUrl, `${DESPACHOS}?operatorUserId=${seed.tecnicoA2.id}`, {
      headers: h(seed.tenantA, seed.tecnicoA, "field_technician"),
    });
    assert.equal(pedindoOutro.status, 200);
    assert.deepEqual(pedindoOutro.body.items, [], "pedir o despacho de outro técnico é a interseção vazia");
    assert.ok(alheio);

    // Despacho antigo de OUTRO operador numa OS que hoje é do técnico: o alvo do despacho continua valendo, não só
    // a atribuição da OS (as duas guardas da lista, cada uma provada sozinha — mutação M-01).
    const os3 = await ctx.novaOs();
    const antigo = await ctx.despachar(os3, seed.tecnicoA2);
    const cancelado = await req(ctx.baseUrl, `${DESPACHOS}/${antigo}/status`, {
      method: "PATCH",
      headers: h(seed.tenantA, seed.gestorA, "manager"),
      body: { status: "cancelled", reason: "Troca de técnico." },
    });
    assert.equal(cancelado.status, 200, JSON.stringify(cancelado.body));
    const novo = await ctx.despachar(os3, seed.tecnicoA);
    const depois = await req(ctx.baseUrl, `${DESPACHOS}?limit=100&offset=0`, { headers: h(seed.tenantA, seed.tecnicoA, "field_technician") });
    assert.equal(depois.status, 200);
    assert.deepEqual(
      depois.body.items.map((d: { id: string }) => d.id).sort(),
      [meu, novo].sort(),
      "o despacho cancelado do colega, na OS que agora é do técnico, não aparece para ele",
    );
  });
});

test("P01-T2 · aceite repete sem duplicar a linha do tempo da OS", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const id = randomUUID();
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "applied");
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { id, dispatchId: d, decision: "accept" })).item.status, "already_applied");
    const { createMemoryWorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
    const service = createMemoryWorkOrderService();
    const actor = { tenantId: ctx.seed.tenantA.id, userId: ctx.seed.gestorA.id, roles: ["manager"], permissions: [] } as never;
    assert.equal((await service.get(actor, os)).status, "accepted");
    assert.equal((await service.timeline(actor, os)).filter(e => e.toStatus === "accepted").length, 1);
  });
});

test("P01-T3 · registro antigo assigned/accepted recupera no próximo on_route, sem migração", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    await getMemoryFieldDispatchRepositoryForTests().transitionWithEvent({
      tenantId: ctx.seed.tenantA.id, dispatchId: d,
      expected: { status: "assigned", operatorUserId: ctx.seed.tecnicoA.id },
      patch: { kind: "status", status: "accepted", actorUserId: ctx.seed.tecnicoA.id },
      event: { eventType: "field_dispatch_status_changed", fromStatus: "assigned", toStatus: "accepted", message: "Registro antigo" },
    });
    const response = await mobileStatus(ctx, os, "on_route");
    assert.equal(response.body.data.summary.accepted, 1, JSON.stringify(response.body));
    assert.equal((await ctx.detalhe(d)).status, "on_route");
  });
});

test("P01-T4 · reatribuir exige aceite do novo técnico e não aproveita o aceite anterior", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" });
    assert.equal((await mobileStatus(ctx, os, "on_route")).body.data.summary.accepted, 1);
    const changed = await req(ctx.baseUrl, `${DESPACHOS}/${d}/reassign`, {
      method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.gestorA, "manager"),
      body: { operatorUserId: ctx.seed.tecnicoA2.id, reason: "Troca antes do atendimento." },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await mobileStatus(ctx, os, "on_route", ctx.seed.tecnicoA2)).body.data.summary.accepted, 0);
    const ex = await mobileStatus(ctx, os, "on_route");
    assert.equal(ex.body.data.summary.accepted, 0);
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA2, { dispatchId: d, decision: "accept", expected: "reassigned" })).item.status, "applied");
    assert.equal((await mobileStatus(ctx, os, "on_route", ctx.seed.tecnicoA2)).body.data.summary.accepted, 1);
  });
});

for (const entry of ["rest", "sync"]) test(`P01-A8 · ${entry}: troca preserva histórico e aceite tardio pertence a B`, async () => {
  await comApi(async ctx => {
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
    const dr = getMemoryFieldDispatchRepositoryForTests();
    const wr = getMemoryWorkOrderRepositoryForTests();
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" });
    // Relógio do aceite anterior fixado, sem depender de espera entre requisições.
    const original = (await dr.findById(ctx.seed.tenantA.id, d))!;
    const oldTime = new Date(original.acceptedAt!.getTime() - 60_000);
    Object.assign(original, { acceptedAt: oldTime });
    const changed = await req(ctx.baseUrl, `${DESPACHOS}/${d}/reassign`, {
      method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.gestorA, "manager"),
      body: { operatorUserId: ctx.seed.tecnicoA2.id, reason: "Troca antes do atendimento." },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await dr.findById(ctx.seed.tenantA.id, d))?.acceptedAt?.getTime(), oldTime.getTime());
    const advancedOrder = await wr.changeStatus({ tenantId: ctx.seed.tenantA.id, workOrderId: os, expectedStatus: "assigned", status: "on_route", actorUserId: ctx.seed.gestorA.id,
      statusEvent: { tenantId: ctx.seed.tenantA.id, workOrderId: os, eventType: "work_order_status_changed", toStatus: "on_route", actorUserId: ctx.seed.gestorA.id, message: "Avanço pelo escritório" } });
    assert.equal(advancedOrder?.status, "on_route");
    const before = await wr.findById(ctx.seed.tenantA.id, os);
    const events = (await dr.listTimeline(ctx.seed.tenantA.id, d)).length;
    const run = async () => entry === "sync"
      ? (await ctx.decidir(ctx.seed.tecnicoA2, { dispatchId: d, decision: "accept", expected: "reassigned" })).item.status
      : (await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, { method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA2, "field_technician"), body: { status: "accepted" } })).status;
    assert.equal(await run(), entry === "sync" ? "applied" : 200);
    const accepted = (await dr.findById(ctx.seed.tenantA.id, d))!;
    assert.equal(accepted.status, "on_route");
    assert.ok(accepted.acceptedAt && accepted.acceptedAt > oldTime);
    assert.deepEqual(await wr.findById(ctx.seed.tenantA.id, os), before);
    assert.equal((await dr.listTimeline(ctx.seed.tenantA.id, d)).length, events + 1);
    assert.equal(await run(), entry === "sync" ? "applied" : 200);
    assert.deepEqual(await dr.findById(ctx.seed.tenantA.id, d), accepted);
    assert.equal((await dr.listTimeline(ctx.seed.tenantA.id, d)).length, events + 1);
  });
});

test("P01-T5 · sem aceite, recusado ou cancelado não autoriza on_route", async () => {
  await comApi(async (ctx) => {
    for (const decision of ["nenhuma", "decline", "cancelled"]) {
      const os = await ctx.novaOs();
      const d = await ctx.despachar(os, ctx.seed.tecnicoA);
      if (decision === "decline") await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision, reasonCode: "dispatch_declined_by_technician", reasonText: "Indisponível." });
      if (decision === "cancelled") assert.equal((await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
        method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.gestorA, "manager"), body: { status: decision, reason: "Cancelado pela base." },
      })).status, 200);
      const r = await mobileStatus(ctx, os, "on_route");
      assert.equal(r.body.data.summary.accepted, 0, JSON.stringify(r.body));
      assert.equal(r.body.data.conflicts[0].error.reason, "invalid_status_transition");
    }
  });
});

test("P01-T6 · OS aceita por outra porta não duplica aceite e porta de status do despacho também acopla", async () => {
  await comApi(async (ctx) => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const office = await req(ctx.baseUrl, `/api/v1/work-orders/${os}/status`, {
      method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
    });
    assert.equal(office.status, 200, JSON.stringify(office.body));
    assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" })).item.status, "applied");
    assert.equal((await mobileStatus(ctx, os, "on_route")).body.data.summary.accepted, 1);
    const os2 = await ctx.novaOs();
    const d2 = await ctx.despachar(os2, ctx.seed.tecnicoA);
    const web = await req(ctx.baseUrl, `${DESPACHOS}/${d2}/status`, {
      method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
    });
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal((await mobileStatus(ctx, os2, "on_route")).body.data.summary.accepted, 1);
  });
});

async function mobileStatus(ctx: Ctx, os: string, status: string, technician = ctx.seed.tecnicoA) {
  return req(ctx.baseUrl, "/api/v1/mobile/sync/work-order-actions", {
    method: "POST", headers: h(ctx.seed.tenantA, technician, "field_technician"),
    body: { actions: [{ client_action_id: randomUUID(), type: "work_order.status_change", payload: {
      work_order_id: os, status, ...(status === "on_site" ? { checkin_confirmation: { last_digits: "23" } } : {}),
    } }] },
  });
}

test("P01-T8 · aceite revalida o técnico na escrita mesmo com status assigned preservado", async () => {
  await comApi(async ctx => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const { createMemoryWorkOrderService, getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
    const repository = getMemoryWorkOrderRepositoryForTests();
    const service = createMemoryWorkOrderService();
    const actor = { tenantId: ctx.seed.tenantA.id, userId: ctx.seed.tecnicoA.id, roles: ["field_technician"], permissions: [] } as never;
    await assert.rejects(service.acceptFromDispatch(actor, os, d, {
      findById: repository.findById.bind(repository), createEvent: repository.createEvent.bind(repository),
      changeStatus: async input => {
        await repository.assignFromDispatch({
          tenantId: ctx.seed.tenantA.id, workOrderId: os, operatorId: ctx.seed.tecnicoA2.id,
          userId: ctx.seed.tecnicoA2.id, dispatchId: d, source: "field_dispatch_reassign", assignedBy: ctx.seed.gestorA.id,
          event: { fromStatus: "assigned", actorUserId: ctx.seed.gestorA.id, message: "Nova atribuição", metadata: {} },
        });
        return repository.changeStatus(input);
      },
    }), (error: any) => error.reason === "assignment_changed_pending_review");
    const current = await repository.findById(ctx.seed.tenantA.id, os);
    assert.equal(current?.assignedUserId, ctx.seed.tecnicoA2.id);
    assert.equal(current?.status, "assigned");
    assert.equal((await repository.listTimeline(ctx.seed.tenantA.id, os)).filter(e => e.toStatus === "accepted").length, 0);
  });
});

test("P01-T7 · pré-entrada conclui o despacho na unidade da OS e replay não duplica", async () => {
  await comApi(async ctx => {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" });
    for (const status of ["on_route", "on_site", "in_progress"]) {
      assert.equal((await mobileStatus(ctx, os, status)).body.data.summary.accepted, 1);
    }
    const { createMemoryWorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    const actor = { tenantId: ctx.seed.tenantA.id, userId: ctx.seed.tecnicoA.id, roles: ["field_technician"],
      permissions: [...resolvePermissionsForRoles(["field_technician"]), "mobile:tow:access", "mobile:tow:intake"] } as never;
    const body = { actions: [{ client_action_id: randomUUID(), type: "work_order.tow_complete_with_intake", payload: {
      work_order_id: os, version: "tow_intake_v1", drv_number: "DRV-123",
      vehicle: { plate: "ABC1D23", brand: "Marca", model: "Modelo", color: "branco" },
      driver: { name: "Condutor sintético" }, owner: { name: "Proprietário sintético" },
    } }] };
    const service = createMemoryWorkOrderService();
    const result = await syncMobileWorkOrderActions(actor, body, async () => service);
    assert.equal(result.summary.accepted, 1, JSON.stringify(result));
    const before = await ctx.detalhe(d);
    assert.equal(before.status, "completed");
    assert.equal((await syncMobileWorkOrderActions(actor, body, async () => service)).summary.already_applied, 1);
    assert.deepEqual(await ctx.detalhe(d), before);
  });
});

test("T-05 · aceite grava só accepted; recusa exige motivo de 1 a 500 caracteres e grava failed com o código canônico", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const aceito = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const r1 = await ctx.decidir(seed.tecnicoA, { dispatchId: aceito, decision: "accept" });
    assert.equal(r1.status, 200);
    assert.equal(r1.item.status, "applied", JSON.stringify(r1.item));
    assert.equal(r1.item.dispatch.status, "accepted");
    const d1 = await ctx.detalhe(aceito);
    assert.equal(d1.status, "accepted");
    assert.equal(d1.onRouteAt, null, "aceitar não inicia o deslocamento");
    assert.deepEqual(
      d1.timeline.map((e: { toStatus?: string }) => e.toStatus),
      ["assigned", "accepted"],
      "nenhum evento on_route nasce no aceite",
    );

    const recusado = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const semMotivo = await ctx.decidir(seed.tecnicoA, { dispatchId: recusado, decision: "decline", reasonCode: "dispatch_declined_by_technician" });
    const branco = await ctx.decidir(seed.tecnicoA, { dispatchId: recusado, decision: "decline", reasonCode: "dispatch_declined_by_technician", reasonText: "   " });
    const longo = await ctx.decidir(seed.tecnicoA, { dispatchId: recusado, decision: "decline", reasonCode: "dispatch_declined_by_technician", reasonText: "x".repeat(501) });
    const codigoErrado = await ctx.decidir(seed.tecnicoA, { dispatchId: recusado, decision: "decline", reasonCode: "dispatch_declined", reasonText: "Sem guincho." });
    for (const [nome, r] of [["sem motivo", semMotivo], ["branco", branco], ["501", longo], ["código errado", codigoErrado]] as const) {
      assert.equal(r.item.status, "rejected", `${nome}: ${JSON.stringify(r.item)}`);
    }
    assert.equal(semMotivo.item.error.reason, "reason_text_required");
    assert.equal(longo.item.error.reason, "reason_text_too_long");
    const intacto = await ctx.detalhe(recusado);
    assert.equal(intacto.status, "assigned", "recusa inválida não escreve");
    assert.equal(intacto.timeline.length, 1);

    const quinhentos = "m".repeat(500);
    const ok = await ctx.decidir(seed.tecnicoA, {
      dispatchId: recusado,
      decision: "decline",
      reasonCode: "dispatch_declined_by_technician",
      reasonText: `  ${quinhentos}  `,
    });
    assert.equal(ok.item.status, "applied", JSON.stringify(ok.item));
    const d2 = await ctx.detalhe(recusado);
    assert.equal(d2.status, "failed");
    assert.equal(d2.reason, quinhentos, "o motivo normalizado (trim) fica no despacho");
    const evento = d2.timeline.at(-1);
    assert.equal(evento.toStatus, "failed");
    assert.equal(evento.metadata.reason_code, "dispatch_declined_by_technician");
    assert.equal(evento.metadata.reason_text, quinhentos);
  });
});

test("T-03 · replay idêntico devolve already_applied sem novo evento; o mesmo id com outro payload é conflito sem escrita", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const despacho = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const id = randomUUID();
    const primeira = await ctx.decidir(seed.tecnicoA, { id, dispatchId: despacho, decision: "accept" });
    const segunda = await ctx.decidir(seed.tecnicoA, { id, dispatchId: despacho, decision: "accept" });
    const divergente = await ctx.decidir(seed.tecnicoA, {
      id,
      dispatchId: despacho,
      decision: "decline",
      reasonCode: "dispatch_declined_by_technician",
      reasonText: "Mudei de ideia.",
    });
    assert.equal(primeira.item.status, "applied");
    assert.equal(segunda.item.status, "already_applied", JSON.stringify(segunda.item));
    assert.equal(segunda.item.dispatch.status, "accepted");
    assert.equal(divergente.item.status, "conflict");
    assert.equal(divergente.item.conflict.conflict_type, "idempotency_payload_mismatch");
    assert.equal(divergente.item.conflict.retriable, false);
    const d = await ctx.detalhe(despacho);
    assert.equal(d.status, "accepted");
    assert.equal(d.timeline.length, 2, "um evento de criação e UM de aceite");
  });
});

test("T-04 · reatribuído entre a decisão e o envio: o ex-técnico recebe conflito e nada é gravado; quem nunca foi, rejected", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const despacho = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const reatribuido = await req(ctx.baseUrl, `${DESPACHOS}/${despacho}/reassign`, {
      method: "PATCH",
      headers: h(seed.tenantA, seed.gestorA, "manager"),
      body: { operatorUserId: seed.tecnicoA2.id, reason: "Troca de turno." },
    });
    assert.equal(reatribuido.status, 200);
    const antes = await ctx.detalhe(despacho);

    const ex = await ctx.decidir(seed.tecnicoA, { dispatchId: despacho, decision: "accept" });
    assert.equal(ex.item.status, "conflict", JSON.stringify(ex.item));
    assert.equal(ex.item.conflict.conflict_type, "assignment_changed_pending_review");
    assert.equal(ex.item.conflict.retriable, false);
    assert.equal(ex.item.dispatch, undefined, "o conflito não revela o despacho de outra pessoa");

    const nunca = await ctx.decidir(seed.tecnicoA3, { dispatchId: despacho, decision: "accept" });
    assert.equal(nunca.item.status, "rejected");
    assert.equal(nunca.item.error.reason, "not_assigned_to_actor");

    // O status esperado mudou (o novo técnico já aceitou): o ex-técnico continua em conflito, nada escrito.
    const depois = await ctx.detalhe(despacho);
    assert.deepEqual(depois, antes, "nenhuma escrita no conflito");
  });
});

test("T-06 · sem field_dispatch:update a rota recusa; outra organização não acha o despacho", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const despacho = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const leitor = await req(ctx.baseUrl, LOTE, {
      method: "POST",
      headers: h(seed.tenantA, seed.leitorA, "viewer"),
      body: { actions: [acaoDe({ dispatchId: despacho, decision: "accept" })] },
    });
    assert.equal(leitor.status, 403, JSON.stringify(leitor.body));

    const outraOrg = await ctx.decidir(seed.tecnicoB, { dispatchId: despacho, decision: "accept" });
    assert.equal(outraOrg.item.status, "rejected");
    assert.equal(outraOrg.item.error.reason, "dispatch_not_found");
    assert.equal(JSON.stringify(outraOrg.body).includes(seed.tecnicoA.id), false, "não revela o dono");

    const intruso = await ctx.decidir(seed.tecnicoA, {
      dispatchId: despacho,
      decision: "accept",
      extra: { tenant_id: seed.tenantB.id },
    });
    assert.equal(intruso.item.status, "rejected", "campo fora da allowlist do payload é recusado");
    assert.equal(intruso.item.error.reason, "invalid_payload");
    assert.equal((await ctx.detalhe(despacho)).status, "assigned");
  });
});

test("T-10 · o recibo interno da decisão não sai na linha do tempo, no detalhe, na lista nem na resposta do lote", async () => {
  await comApi(async (ctx) => {
    const { seed } = ctx;
    const despacho = await ctx.despachar(await ctx.novaOs(), seed.tecnicoA);
    const r = await ctx.decidir(seed.tecnicoA, { dispatchId: despacho, decision: "accept" });
    assert.equal(r.item.status, "applied");
    const detalhe = await req(ctx.baseUrl, `${DESPACHOS}/${despacho}`, { headers: h(seed.tenantA, seed.gestorA, "manager") });
    const lista = await req(ctx.baseUrl, DESPACHOS, { headers: h(seed.tenantA, seed.gestorA, "manager") });
    const linhaDoTempo = await req(ctx.baseUrl, `${DESPACHOS}/${despacho}/timeline`, { headers: h(seed.tenantA, seed.gestorA, "manager") });
    for (const [nome, corpo] of [["detalhe", detalhe.body], ["lista", lista.body], ["linha do tempo", linhaDoTempo.body], ["lote", r.body]] as const) {
      const texto = JSON.stringify(corpo);
      for (const chave of INTERNOS) assert.equal(texto.includes(chave), false, `${nome} vaza ${chave}`);
      assert.equal(texto.includes("tenant_id"), false, `${nome} vaza tenant_id`);
    }
    assert.deepEqual(Object.keys(detalhe.body.data.timeline.at(-1).metadata).sort(), [], "o aceite não tem metadado público");
  });
});

for (const stage of ["on_route", "arrived", "in_service"] as const) for (const entry of ["rest", "sync"]) {
  test(`P01-A1 · ${entry}/${stage}: aceite tardio preserva etapas e repetição`, async () => comApi(async ctx => {
    const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
    const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    const dr = getMemoryFieldDispatchRepositoryForTests();
    const wr = getMemoryWorkOrderRepositoryForTests();
    const orders = (wr as any).workOrders as Map<string, any>;
    const dispatches = (dr as any).dispatches as Map<string, any>;
    const osStage = { on_route: "on_route", arrived: "on_site", in_service: "in_progress" }[stage];
    orders.set(os, { ...orders.get(os), status: osStage });
    dispatches.set(d, { ...dispatches.get(d), status: stage });
    const beforeOrder = await wr.findById(ctx.seed.tenantA.id, os);
    const events = (await dr.listTimeline(ctx.seed.tenantA.id, d)).length;
    const id = randomUUID();
    const accept = async (actionId: string) => {
      if (entry === "sync") return (await ctx.decidir(ctx.seed.tecnicoA, { id: actionId, dispatchId: d, decision: "accept" })).item.status;
      const r = await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
        method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
      });
      return r.status;
    };
    const sentAt = Date.now();
    assert.equal(await accept(id), entry === "sync" ? "applied" : 200);
    const accepted = await dr.findById(ctx.seed.tenantA.id, d);
    assert.equal(accepted?.status, stage);
    assert.ok(accepted?.acceptedAt && accepted.acceptedAt.getTime() >= sentAt);
    assert.deepEqual(await wr.findById(ctx.seed.tenantA.id, os), beforeOrder);
    assert.equal(await accept(id), entry === "sync" ? "already_applied" : 200);
    assert.equal(await accept(randomUUID()), entry === "sync" ? "applied" : 200);
    assert.deepEqual(await dr.findById(ctx.seed.tenantA.id, d), accepted);
    assert.equal((await dr.listTimeline(ctx.seed.tenantA.id, d)).length, events + 1);
  }));
}

test("P01-A2 · técnico não identificado ou mesmo perfil preserva todas as etapas", async () => comApi(async ctx => {
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const wr = getMemoryWorkOrderRepositoryForTests();
  const orders = (wr as any).workOrders as Map<string, any>;
  for (const status of ["accepted", "on_route", "on_site", "in_progress", "paused"]) for (const operatorId of [undefined, ctx.seed.tecnicoA.id]) {
    const os = await ctx.novaOs();
    orders.set(os, { ...orders.get(os), status, assignedUserId: undefined, assignedOperatorId: operatorId });
    await ctx.despachar(os, ctx.seed.tecnicoA);
    const after = await wr.findById(ctx.seed.tenantA.id, os);
    assert.equal(after?.status, status);
    assert.equal(after?.assignedUserId, ctx.seed.tecnicoA.id);
  }
}));

test("P01-A2-outro · operador diferente identificado sem usuário exige novo aceite", async () => comApi(async ctx => {
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const wr = getMemoryWorkOrderRepositoryForTests();
  const orders = (wr as any).workOrders as Map<string, any>;
  for (const status of ["accepted", "on_route"]) {
    const os = await ctx.novaOs();
    orders.set(os, { ...orders.get(os), status, assignedUserId: undefined, assignedOperatorId: ctx.seed.tecnicoA2.id });
    await ctx.despachar(os, ctx.seed.tecnicoA);
    assert.equal((await wr.findById(ctx.seed.tenantA.id, os))?.status, "assigned");
  }
}));

for (const entry of ["rest", "sync"]) test(`P01-A3 · ${entry}: atribuição só por operador aceita e ponte acompanha`, async () => comApi(async ctx => {
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const os = await ctx.novaOs();
  const d = await ctx.despachar(os, ctx.seed.tecnicoA);
  const wr = getMemoryWorkOrderRepositoryForTests();
  const orders = (wr as any).workOrders as Map<string, any>;
  orders.set(os, { ...orders.get(os), assignedUserId: undefined });
  if (entry === "sync") assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" })).item.status, "applied");
  else assert.equal((await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
    method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
  })).status, 200);
  assert.equal((await mobileStatus(ctx, os, "on_route")).body.data.summary.accepted, 1);
  assert.equal((await getMemoryFieldDispatchRepositoryForTests().findById(ctx.seed.tenantA.id, d))?.status, "on_route");
}));

for (const entry of ["rest", "sync"]) test(`P01-A1-recusa · ${entry}: estados finais, rascunho e atribuição inválida não escrevem`, async () => comApi(async ctx => {
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  const wr = getMemoryWorkOrderRepositoryForTests();
  const dr = getMemoryFieldDispatchRepositoryForTests();
  const orders = (wr as any).workOrders as Map<string, any>;
  const dispatches = (dr as any).dispatches as Map<string, any>;
  for (const scenario of ["draft", "completed", "cancelled", "failed", "order-open", "order-completed", "order-cancelled", "order-rejected", "other-technician", "reassigned", "other-organization", "other-profile"]) {
    const os = await ctx.novaOs();
    const d = await ctx.despachar(os, ctx.seed.tecnicoA);
    dispatches.set(d, { ...dispatches.get(d), status: ["draft", "completed", "cancelled", "failed"].includes(scenario) ? scenario : "on_route" });
    if (scenario.startsWith("order-")) orders.set(os, { ...orders.get(os), status: scenario.slice(6) });
    if (scenario === "reassigned") dispatches.set(d, { ...dispatches.get(d), operatorUserId: ctx.seed.tecnicoA2.id });
    if (scenario === "other-profile") {
      const { getMemoryOperatorProfileRepositoryForTests } = await import("../src/modules/operator-profiles/operator-profile.service.js");
      const profiles = getMemoryOperatorProfileRepositoryForTests();
      const profile = await profiles.findByUserId(ctx.seed.tenantA.id, ctx.seed.tecnicoA2.id)
        ?? await profiles.create({ tenantId: ctx.seed.tenantA.id, userId: ctx.seed.tecnicoA2.id } as never);
      orders.set(os, { ...orders.get(os), assignedUserId: undefined, assignedOperatorId: profile.id });
    }
    const actor = scenario === "other-technician" ? ctx.seed.tecnicoA2 : scenario === "other-organization" ? ctx.seed.tecnicoB : ctx.seed.tecnicoA;
    const before = structuredClone({ order: await wr.findById(ctx.seed.tenantA.id, os), dispatch: await dr.findById(ctx.seed.tenantA.id, d),
      woEvents: await wr.listTimeline(ctx.seed.tenantA.id, os), fdEvents: await dr.listTimeline(ctx.seed.tenantA.id, d) });
    if (entry === "sync") assert.ok(["conflict", "rejected"].includes((await ctx.decidir(actor, { dispatchId: d, decision: "accept" })).item.status), scenario);
    else assert.ok([403, 404, 409].includes((await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
      method: "PATCH", headers: h(actor.tenantId === ctx.seed.tenantB.id ? ctx.seed.tenantB : ctx.seed.tenantA, actor, "field_technician"), body: { status: "accepted" },
    })).status), scenario);
    assert.deepEqual({ order: await wr.findById(ctx.seed.tenantA.id, os), dispatch: await dr.findById(ctx.seed.tenantA.id, d),
      woEvents: await wr.listTimeline(ctx.seed.tenantA.id, os), fdEvents: await dr.listTimeline(ctx.seed.tenantA.id, d) }, before, scenario);
  }
}));

for (const entry of ["rest", "sync"]) test(`P01-A3-perfil · ${entry}: perfil real do próprio técnico`, async () => comApi(async ctx => {
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const { getMemoryOperatorProfileRepositoryForTests } = await import("../src/modules/operator-profiles/operator-profile.service.js");
  const { getMemoryFieldDispatchRepositoryForTests } = await import("../src/modules/field-dispatch/field-dispatch.service.js");
  getMemoryOperatorProfileRepositoryForTests().reset();
  const os = await ctx.novaOs();
  const d = await ctx.despachar(os, ctx.seed.tecnicoA);
  const profile = await getMemoryOperatorProfileRepositoryForTests().create({ tenantId: ctx.seed.tenantA.id, userId: ctx.seed.tecnicoA.id } as never);
  const orders = (getMemoryWorkOrderRepositoryForTests() as any).workOrders as Map<string, any>;
  orders.set(os, { ...orders.get(os), assignedUserId: undefined, assignedOperatorId: profile.id });
  if (entry === "sync") assert.equal((await ctx.decidir(ctx.seed.tecnicoA, { dispatchId: d, decision: "accept" })).item.status, "applied");
  else assert.equal((await req(ctx.baseUrl, `${DESPACHOS}/${d}/status`, {
    method: "PATCH", headers: h(ctx.seed.tenantA, ctx.seed.tecnicoA, "field_technician"), body: { status: "accepted" },
  })).status, 200);
  const wr = getMemoryWorkOrderRepositoryForTests();
  assert.ok(await wr.changeStatus({ tenantId: ctx.seed.tenantA.id, workOrderId: os, expectedStatus: "accepted", status: "on_route", actorUserId: ctx.seed.tecnicoA.id, message: "Ponte por perfil", statusEvent: { tenantId: ctx.seed.tenantA.id, workOrderId: os, eventType: "work_order_status_changed", fromStatus: "accepted", toStatus: "on_route", actorUserId: ctx.seed.tecnicoA.id, message: "Ponte por perfil" } }));
  assert.equal((await getMemoryFieldDispatchRepositoryForTests().findById(ctx.seed.tenantA.id, d))?.status, "on_route");
}));

test("P01-A2-perfil · trava reconhece o mesmo perfil e mantém recusa de outro técnico", async () => comApi(async ctx => {
  const { WorkOrderService, getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const wr = getMemoryWorkOrderRepositoryForTests();
  const profileId = randomUUID();
  const service = new WorkOrderService(wr, {
    resolveActorOperatorProfileId: async actor => actor.userId === ctx.seed.tecnicoA.id ? profileId : undefined,
    hasActiveDispatchAtSite: async () => true,
  });
  const os = await ctx.novaOs();
  const base = (await wr.findById(ctx.seed.tenantA.id, os))!;
  for (const status of ["on_site", "in_progress", "paused"] as const) {
    const order = { ...base, status, assignedUserId: undefined, assignedOperatorId: profileId };
    const actor = { tenantId: ctx.seed.tenantA.id, userId: ctx.seed.gestorA.id, roles: ["manager"], permissions: [] } as never;
    await service.assertTechnicianChangeAllowed(actor, order, { userId: ctx.seed.tecnicoA.id, operatorId: ctx.seed.tecnicoA.id });
    await assert.rejects(service.assertTechnicianChangeAllowed(actor, order, { userId: ctx.seed.tecnicoA2.id, operatorId: ctx.seed.tecnicoA2.id }),
      (e: any) => e.reason === "technician_change_requires_authorization");
  }
}));

// ── arnês ────────────────────────────────────────────────────────────────────────────────────────────────────

async function comApi(callback: (ctx: Ctx) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { resetFieldDispatchRuntimeForTests }, { resetWorkOrderRuntimeForTests }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/field-dispatch/index.js"),
      import("../src/modules/work-orders/index.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
  resetFieldDispatchRuntimeForTests();
  resetWorkOrderRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = semear(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await enderecoDe(server);
  const ctx: Ctx = {
    baseUrl,
    seed,
    async novaOs() {
      const r = await req(baseUrl, "/api/v1/work-orders", { method: "POST", headers: h(seed.tenantA, seed.gestorA, "manager"), body: { service_details: { is_vehicle: false, plate: "ABC1D23" }, title: "OS do aceite" } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data.id;
    },
    async despachar(workOrderId, tecnico) {
      const r = await req(baseUrl, DESPACHOS, {
        method: "POST",
        headers: h(seed.tenantA, seed.gestorA, "manager"),
        body: { workOrderId, operatorUserId: tecnico.id, observation: "Garagem do subsolo." },
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.data.id;
    },
    async decidir(tecnico, acao, opts = {}) {
      const tenant = opts.tenant ?? (tecnico.tenantId === seed.tenantB.id ? seed.tenantB : seed.tenantA);
      const corpo = acaoDe(acao);
      const r = await req(baseUrl, LOTE, {
        method: "POST",
        headers: h(tenant, tecnico, opts.role ?? "field_technician"),
        body: { client_batch_id: randomUUID(), actions: [corpo] },
      });
      const item = r.body?.data?.results?.find((x: { client_action_id: string }) => x.client_action_id === corpo.client_action_id);
      return { status: r.status, body: r.body, item };
    },
    async detalhe(dispatchId) {
      const r = await req(baseUrl, `${DESPACHOS}/${dispatchId}`, { headers: h(seed.tenantA, seed.gestorA, "manager") });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.data;
    },
  };
  try {
    await callback(ctx);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    resetFieldDispatchRuntimeForTests();
    resetWorkOrderRuntimeForTests();
  }
}

function semear(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): Seed {
  const modulos = ["dashboard", "work_orders", "field_operations"];
  const tenantA = service.createTenant({ name: "Organização Aceite A", modules: modulos });
  const tenantB = service.createTenant({ name: "Organização Aceite B", modules: modulos });
  const u = (tenant: Tenant, nome: string, role: string) =>
    service.createUser({ tenantId: tenant.id, name: nome, email: `aceite-${nome.toLowerCase().replace(/\s+/g, "-")}@example.com`, roles: [role] });
  return {
    tenantA,
    tenantB,
    gestorA: u(tenantA, "Gestor A", "manager"),
    gestorB: u(tenantB, "Gestor B", "manager"),
    tecnicoA: u(tenantA, "Tecnico A", "field_technician"),
    tecnicoA2: u(tenantA, "Tecnico A2", "field_technician"),
    tecnicoA3: u(tenantA, "Tecnico A3", "field_technician"),
    tecnicoB: u(tenantB, "Tecnico B", "field_technician"),
    leitorA: u(tenantA, "Leitor A", "viewer"),
  };
}

function h(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function req(baseUrl: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function enderecoDe(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}
