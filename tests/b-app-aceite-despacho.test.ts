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
      const r = await req(baseUrl, "/api/v1/work-orders", { method: "POST", headers: h(seed.tenantA, seed.gestorA, "manager"), body: { service_details: { is_vehicle: false }, title: "OS do aceite" } });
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
