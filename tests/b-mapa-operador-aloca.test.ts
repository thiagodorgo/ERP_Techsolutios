import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-MAPA-OPERADOR-ALOCA (D-DONO-1512-OPERADOR-ALOCA) — o papel `operator` ganha `field_dispatch:create` para alocar
// chamado no Mapa Operacional. Este arquivo roda SEM banco (modo memória) e cobre T-01, T-03, T-07, T-09 e T-12 do
// plano. O ator fala por JWT de verdade (`authorization: Bearer`), nunca por cabeçalho de papel, e a organização tem o
// módulo `field_operations` ligado (o portão do módulo da rota de despacho). O recorte por pátio, filial e equipe
// depende do banco (unidade da autoridade → pátio → filial) e é provado no `-db` deste bloco.

const MODULOS = ["work_orders", "field_operations", "tenant_checklist", "checklists"];
const DELTA = new URL("./fixtures/census-contracts/rbac/changes/b-mapa-operador-aloca-rbac.json", import.meta.url);

type Resp = { status: number; body: any };
type Ctx = {
  readonly tenant: Tenant;
  readonly gestor: User;
  readonly tecnico: User;
  readonly usuario: (nome: string, roles: string[]) => User;
  readonly token: (user: User, roles: string[]) => Promise<string>;
  readonly req: (caminho: string, token: string, opcoes?: { method?: string; body?: unknown }) => Promise<Resp>;
  readonly criarOs: () => Promise<string>;
  readonly organizacaoInteira: (user: User) => Promise<void>;
  readonly contagem: () => Promise<{ despachos: number; eventos: number }>;
  readonly responsavelDaOs: (osId: string) => Promise<string | null>;
};

test("B-MAPA-OPERADOR-ALOCA: catálogo e delta concedem somente field_dispatch:create ao operator", async () => {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const operador = ROLE_PERMISSIONS.operator as readonly string[];
  assert.ok(operador.includes("field_dispatch:create"), "o operator do catálogo não tem field_dispatch:create");
  // A concessão nova fica logo depois de field_dispatch:read (o `after` do delta).
  assert.equal(operador.indexOf("field_dispatch:create"), operador.indexOf("field_dispatch:read") + 1);
  const delta = JSON.parse(readFileSync(DELTA, "utf8"));
  assert.deepEqual(delta.operations, [
    { kind: "grant", role: "operator", permission: "field_dispatch:create", after: "field_dispatch:read" },
  ]);
  assert.equal(delta.decisionRef, "D-DONO-1512-OPERADOR-ALOCA");
});

test("B-MAPA-OPERADOR-ALOCA: operator ORGANIZATION cria assigned 201 e atribui a OS", async () => {
  await withApi(async (ctx) => {
    const operador = ctx.usuario("operador-org", ["operator"]);
    await ctx.organizacaoInteira(operador);
    const tok = await ctx.token(operador, ["operator"]);
    const osId = await ctx.criarOs();
    const antes = await ctx.contagem();
    const r = await ctx.req("/api/v1/operations/dispatches", tok, {
      method: "POST",
      body: { workOrderId: osId, operatorUserId: ctx.tecnico.id, status: "assigned" },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, "assigned");
    assert.equal(await ctx.responsavelDaOs(osId), ctx.tecnico.id, "a OS não ficou atribuída ao técnico");
    const depois = await ctx.contagem();
    assert.equal(depois.despachos, antes.despachos + 1, "nasceu mais de um despacho (ou nenhum)");
  });
});

for (const papel of ["field_technician", "technician", "finance", "inventory", "auditor", "support"] as const) {
  test(`B-MAPA-OPERADOR-ALOCA: papéis sem create recebem 403 e zero escrita [${papel}]`, async () => {
    await withApi(async (ctx) => {
      const ator = ctx.usuario(`sem-chave-${papel}`, [papel]);
      await ctx.organizacaoInteira(ator);
      const tok = await ctx.token(ator, [papel]);
      const osId = await ctx.criarOs();
      const antes = await ctx.contagem();
      for (const status of ["assigned", "draft"]) {
        const r = await ctx.req("/api/v1/operations/dispatches", tok, {
          method: "POST",
          body: { workOrderId: osId, operatorUserId: ctx.tecnico.id, status },
        });
        assert.equal(r.status, 403, JSON.stringify(r.body));
        assert.equal(r.body.error.reason, "permission_required", `${papel}: o 403 não veio do portão da permissão`);
      }
      assert.deepEqual(await ctx.contagem(), antes, `${papel}: houve escrita depois do 403`);
      assert.equal(await ctx.responsavelDaOs(osId), null, `${papel}: a OS foi atribuída`);
    });
  });
}

test("B-MAPA-OPERADOR-ALOCA: replay do operator é 201/200 único e chave divergente é 422 sem escrita", async () => {
  await withApi(async (ctx) => {
    const operador = ctx.usuario("operador-replay", ["operator"]);
    await ctx.organizacaoInteira(operador);
    const tok = await ctx.token(operador, ["operator"]);
    const osId = await ctx.criarOs();
    const outraOs = await ctx.criarOs();
    const outroTecnico = ctx.usuario("tecnico-2", ["field_technician"]);
    const idempotencyKey = `opaloca-${randomUUID()}`;
    const corpo = { workOrderId: osId, operatorUserId: ctx.tecnico.id, status: "assigned", idempotencyKey };

    const primeiro = await ctx.req("/api/v1/operations/dispatches", tok, { method: "POST", body: corpo });
    assert.equal(primeiro.status, 201, JSON.stringify(primeiro.body));
    const depoisDoPrimeiro = await ctx.contagem();
    const repeticao = await ctx.req("/api/v1/operations/dispatches", tok, { method: "POST", body: corpo });
    assert.equal(repeticao.status, 200, JSON.stringify(repeticao.body));
    assert.equal(repeticao.body.data.id, primeiro.body.data.id, "a repetição devolveu outro despacho");
    assert.deepEqual(await ctx.contagem(), depoisDoPrimeiro, "a repetição escreveu");

    // E2.5(d) — os quatro campos comparados pelo replay, um por vez: 422 e nenhuma escrita.
    const divergentes: Array<[string, Record<string, unknown>]> = [
      ["workOrderId", { ...corpo, workOrderId: outraOs }],
      ["operatorUserId", { ...corpo, operatorUserId: outroTecnico.id }],
      ["towVehicleId", { ...corpo, towVehicleId: randomUUID() }],
      ["status", { ...corpo, status: "draft" }],
    ];
    for (const [campo, body] of divergentes) {
      const r = await ctx.req("/api/v1/operations/dispatches", tok, { method: "POST", body });
      assert.equal(r.status, 422, `${campo}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error.code, "FIELD_DISPATCH_IDEMPOTENCY_KEY_REUSED", campo);
      assert.deepEqual(await ctx.contagem(), depoisDoPrimeiro, `${campo}: o corpo divergente escreveu`);
    }
    assert.equal(await ctx.responsavelDaOs(outraOs), null, "a outra OS foi atribuída por corpo divergente");
  });
});

test("B-MAPA-OPERADOR-ALOCA: operator não cancela, não reatribui e não pode ser alvo", async () => {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const operador = ROLE_PERMISSIONS.operator as readonly string[];
  for (const chave of ["field_dispatch:cancel", "field_dispatch:reassign", "work_orders:assign"]) {
    assert.ok(!operador.includes(chave), `o operator ganhou ${chave}`);
  }
  await withApi(async (ctx) => {
    const operador = ctx.usuario("operador-limites", ["operator"]);
    await ctx.organizacaoInteira(operador);
    const tok = await ctx.token(operador, ["operator"]);
    const osId = await ctx.criarOs();
    const criado = await ctx.req("/api/v1/operations/dispatches", tok, {
      method: "POST",
      body: { workOrderId: osId, operatorUserId: ctx.tecnico.id },
    });
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const id = criado.body.data.id as string;
    const antes = await ctx.contagem();
    const outroTecnico = ctx.usuario("tecnico-3", ["field_technician"]);

    const reatribuir = await ctx.req(`/api/v1/operations/dispatches/${id}/reassign`, tok, {
      method: "PATCH",
      body: { operatorUserId: outroTecnico.id },
    });
    assert.equal(reatribuir.status, 403, JSON.stringify(reatribuir.body));
    assert.equal(reatribuir.body.error.reason, "permission_required");
    const cancelar = await ctx.req(`/api/v1/operations/dispatches/${id}/status`, tok, {
      method: "PATCH",
      body: { status: "cancelled", reason: "teste" },
    });
    assert.equal(cancelar.status, 403, JSON.stringify(cancelar.body));
    assert.equal(cancelar.body.error.reason, "permission_required");
    assert.deepEqual(await ctx.contagem(), antes, "reatribuir/cancelar escreveu");
    assert.equal(await ctx.responsavelDaOs(osId), ctx.tecnico.id, "a OS mudou de técnico");

    // O alvo continua restrito a técnico de campo: outro operator como alvo é 422.
    const outroOperador = ctx.usuario("operador-alvo", ["operator"]);
    const outraOs = await ctx.criarOs();
    const alvo = await ctx.req("/api/v1/operations/dispatches", tok, {
      method: "POST",
      body: { workOrderId: outraOs, operatorUserId: outroOperador.id },
    });
    assert.equal(alvo.status, 422, JSON.stringify(alvo.body));
    assert.equal(alvo.body.error.reason, "target_not_field_technician");
    assert.equal(await ctx.responsavelDaOs(outraOs), null);
  });
});

async function withApi(callback: (ctx: Ctx) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [
    { createApp },
    workOrders,
    fieldDispatch,
    checklists,
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { signAccessToken },
    { getMemoryUserAccessScopeStoreForTests },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/work-orders/index.js"),
    import("../src/modules/field-dispatch/index.js"),
    import("../src/modules/checklists/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  workOrders.resetWorkOrderRuntimeForTests();
  fieldDispatch.resetFieldDispatchRuntimeForTests();
  checklists.resetChecklistRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Opaloca A", modules: MODULOS });
  const sufixo = randomUUID().slice(0, 8);
  const usuario = (nome: string, roles: string[]) =>
    core.createUser({ tenantId: tenant.id, name: nome, email: `${nome}-${sufixo}@opaloca.example.com`, roles: roles as never });
  const gestor = usuario("gestor", ["manager"]);
  const tecnico = usuario("tecnico", ["field_technician"]);

  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = (user: User, roles: string[]) =>
    signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: roles as never });
  const req: Ctx["req"] = async (caminho, tok, opcoes = {}) => {
    const response = await fetch(`${baseUrl}${caminho}`, {
      method: opcoes.method ?? "GET",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: opcoes.body === undefined ? undefined : JSON.stringify(opcoes.body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const tokGestor = await token(gestor, ["manager"]);
  const repositorio = fieldDispatch.getMemoryFieldDispatchRepositoryForTests();

  const ctx: Ctx = {
    tenant,
    gestor,
    tecnico,
    usuario,
    token,
    req,
    async criarOs() {
      const criada = await req("/api/v1/work-orders", tokGestor, { method: "POST", body: { service_details: { is_vehicle: false }, title: "OS opaloca" } });
      assert.equal(criada.status, 201, JSON.stringify(criada.body));
      return criada.body.data.id as string;
    },
    async organizacaoInteira(user) {
      await getMemoryUserAccessScopeStoreForTests().replace({
        tenantId: tenant.id,
        userId: user.id,
        actorUserId: gestor.id,
        scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
      });
    },
    async contagem() {
      const { items, total } = await repositorio.list({ tenantId: tenant.id, limit: 100, offset: 0 } as never);
      let eventos = 0;
      for (const item of items) eventos += (await repositorio.listTimeline(tenant.id, item.id)).length;
      return { despachos: total, eventos };
    },
    async responsavelDaOs(osId) {
      const r = await req(`/api/v1/work-orders/${osId}`, tokGestor);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return (r.body.data.assignedUserId as string | null | undefined) ?? null;
    },
  };

  try {
    await callback(ctx);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    workOrders.resetWorkOrderRuntimeForTests();
    fieldDispatch.resetFieldDispatchRuntimeForTests();
    checklists.resetChecklistRuntimeForTests();
  }
}
