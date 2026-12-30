import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import {
  getMemoryUserAccessScopeStoreForTests,
  InMemoryUserAccessScopeStore,
  resetUserAccessScopeRuntimeForTests,
} from "../src/modules/core-saas/services/user-access-scope.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundProcess } from "../src/modules/impound/impound.types.js";

// B-LEG-M09-02 — escopo de acesso do usuário: rota GET/PUT /users/:userId/access-scope sob users.manage
// (T-018) e a garantia de que o console SÓ enxerga o escopo gravado: restrito vê só o seu pátio (T-019) e
// SEM linhas ⇒ Sets VAZIOS, nunca organização inteira (T-020, fail-closed).

function headers(roles: string, tenantId: string, userId: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-roles": roles };
}

async function withServerApp(appInstance: ReturnType<typeof createApp>, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = appInstance.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function seedProcess(tenantId: string, yardId: string, status: ImpoundProcess["status"] = "ACTIVE_CUSTODY"): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(), tenantId, yardId, vehiclePlate: `TST${Math.floor(Math.random() * 9000 + 1000)}`,
    vehicleUnidentified: false, profileId: randomUUID(), status, originAuthority: "Autoridade de teste",
    serviceOrderId: randomUUID(), enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
}

test("T-018 rota de escopo: GET/PUT sob users.manage substitui linha-por-tipo; sem manage → 403; cross-tenant → 404", async () => {
  resetUserAccessScopeRuntimeForTests();
  // App de memória com registry explícito (padrão leg-m11-02): tenant/ator/usuário-alvo REAIS no store —
  // getUserForTenant valida existência e isola cross-tenant (404 uniforme).
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização Sintética" });
  const tenantId = tenant.id;
  const ator = registry.createUser({ tenantId, name: "Admin Sintético", email: "admin@example.invalid", roles: ["tenant_admin"] });
  const usuario = registry.createUser({ tenantId, name: "Usuário Escopo", email: "escopo@example.invalid", roles: ["operator"] });
  // B-GRV-USUARIO-ALVO-ESCOPO (semente): o administrador recebe escopo ORGANIZATION — o predicado ator × alvo
  // exige alcance canônico; sem linha, o ator é restrito vazio e não alcança ninguém (fail-closed).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: ator.id, actorUserId: ator.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const appInstance = createApp(new MemoryCoreSaasAdapter(registry));
  await withServerApp(appInstance, async (baseUrl) => {
    const admin = headers("tenant_admin", tenantId, ator.id);
    const url = `${baseUrl}/api/v1/users/${usuario.id}/access-scope`;

    const people = await fetch(`${baseUrl}/api/v1/users`, { headers: admin });
    assert.equal(people.status, 200);
    const { data: listed } = (await people.json()) as { data: { id: string; canAdjustScope?: boolean }[] };
    assert.equal(listed.find(({ id }) => id === usuario.id)?.canAdjustScope, true, "a lista publica capacidade de editar alcance");

    const consultation = await fetch(`${baseUrl}/api/v1/users`, { headers: headers("manager", tenantId, ator.id) });
    assert.equal(consultation.status, 200);
    const { data: visible } = (await consultation.json()) as { data: { id: string; canAdjustScope?: boolean }[] };
    assert.equal(visible.find(({ id }) => id === usuario.id)?.canAdjustScope, false, "consulta sem permissão de editar alcance");

    // GET inicial: sem linhas gravadas → vazio (fail-closed; a RlsUserAccessScopeRepository de produção
    // aplica o fallback legado, mas a rota nova lê o store de escopo direto).
    const vazio = await fetch(url, { headers: admin });
    assert.equal(vazio.status, 200);
    assert.deepEqual((await vazio.json()) as unknown, { data: { userId: usuario.id, scopes: [] } });

    // PUT substitui o conjunto inteiro (linha-por-tipo).
    const yardId = randomUUID();
    const teamId = randomUUID();
    const put1 = await fetch(url, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ expected_scopes: [], scopes: [{ scope_type: "YARD", resource_id: yardId }, { scope_type: "TEAM", resource_id: teamId }] }),
    });
    assert.equal(put1.status, 200);
    const gravado = ((await put1.json()) as { data: { scopes: Array<{ scopeType: string; resourceId: string }> } }).data.scopes;
    assert.deepEqual(gravado, [
      { scopeType: "TEAM", resourceId: teamId },
      { scopeType: "YARD", resourceId: yardId },
    ]);
    const get1 = await fetch(url, { headers: admin });
    assert.equal(((await get1.json()) as { data: { scopes: unknown[] } }).data.scopes.length, 2);

    // PUT seguinte SUBSTITUI (não acumula).
    const put2 = await fetch(url, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ expected_scopes: gravado, scopes: [{ scope_type: "ORGANIZATION" }] }),
    });
    assert.equal(put2.status, 200);
    const organizacao = ((await put2.json()) as { data: { scopes: Array<{ scopeType: string; resourceId: string | null }> } }).data.scopes;
    assert.deepEqual(organizacao, [{ scopeType: "ORGANIZATION", resourceId: null }]);

    // Payload inválido → 422: ORGANIZATION com recurso; YARD sem recurso; tipo desconhecido; scopes não-array.
    for (const body of [
      { scopes: [{ scope_type: "ORGANIZATION", resource_id: randomUUID() }] },
      { scopes: [{ scope_type: "YARD" }] },
      { scopes: [{ scope_type: "REGIAO", resource_id: randomUUID() }] },
      { scopes: "todas" },
    ]) {
      const invalido = await fetch(url, { method: "PUT", headers: admin, body: JSON.stringify(body) });
      assert.equal(invalido.status, 422, `payload inválido rejeitado: ${JSON.stringify(body)}`);
    }

    // Sem users.manage → 403 (GET e PUT).
    const semPermissao = headers("manager", tenantId, ator.id);
    assert.equal((await fetch(url, { headers: semPermissao })).status, 403);
    assert.equal((await fetch(url, { method: "PUT", headers: semPermissao, body: JSON.stringify({ scopes: [] }) })).status, 403);

    // Usuário de OUTRO tenant → 404 uniforme (nunca oráculo).
    const outroTenant = registry.createTenant({ name: "Outra Organização" });
    const atorOutro = registry.createUser({ tenantId: outroTenant.id, name: "Admin Alheio", email: "alheio@example.invalid", roles: ["tenant_admin"] });
    const adminOutro = headers("tenant_admin", outroTenant.id, atorOutro.id);
    assert.equal((await fetch(url, { headers: adminOutro })).status, 404);

    // PATCH de usuário existente permanece intacto (regressão da rota irmã).
    const patch = await fetch(`${baseUrl}/api/v1/users/${usuario.id}`, {
      method: "PATCH",
      headers: admin,
      body: JSON.stringify({ name: "Usuário Renomeado" }),
    });
    assert.equal(patch.status, 200, "PATCH de usuário existente permanece (regressão)");
  });
});

test("T-019 escopo restrito no console: usuário com YARD=A vê só os processos do pátio A; detalhe fora → 404", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const repository = new InMemoryImpoundRepository();
  const processoA = seedProcess(tenantId, yardA);
  const processoB = seedProcess(tenantId, yardB);
  repository.seedProcessForTests(processoA);
  repository.seedProcessForTests(processoB);

  const store = new InMemoryUserAccessScopeStore();
  await store.replace({
    tenantId,
    userId,
    actorUserId: userId,
    scopes: [{ scopeType: "YARD", resourceId: yardA }],
  });
  const service = new ImpoundService(repository, undefined, store);
  const actor = { tenantId, userId, roles: ["operator"] as const, permissions: ["impound:read"] as const };

  // Lista: o filtro de escopo (allowedYardIds) corta o processo do pátio B (MU-01 remove o spread → vermelho).
  const list = await service.list(actor, {});
  assert.deepEqual(list.items.map((item) => item.id), [processoA.id]);

  // Detalhe dentro do escopo abre; fora do escopo → 404 uniforme (MU-02 canAccess→true → vermelho).
  const dentro = await service.get(actor, processoA.id);
  assert.equal(dentro.id, processoA.id);
  await assert.rejects(
    () => service.get(actor, processoB.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
    "detalhe fora do escopo → 404 (nunca 403 — não confirma existência)",
  );
});

test("T-020 escopo vazio fail-closed: SEM linhas ⇒ Sets vazios (não organizationWide); lista vazia e detalhe 404", async () => {
  // O resolvedor puro: zero linhas nunca vira acesso amplo.
  const vazio = resolveUserAccessScope([]);
  assert.equal(vazio.organizationWide, false, "MU-03 (organizationWide com scopes vazio) → vermelho aqui");
  assert.equal(vazio.yardIds.size, 0);
  assert.equal(vazio.branchIds.size, 0);
  assert.equal(vazio.teamIds.size, 0);
  assert.equal(vazio.authorityIds.size, 0);

  const tenantId = randomUUID();
  const userId = randomUUID();
  const repository = new InMemoryImpoundRepository();
  const processo = seedProcess(tenantId, randomUUID());
  repository.seedProcessForTests(processo);

  // Store SEM linhas para o usuário (outro usuário tem linhas — garante o recorte por usuário).
  const store = new InMemoryUserAccessScopeStore();
  await store.replace({
    tenantId,
    userId: randomUUID(),
    actorUserId: userId,
    scopes: [{ scopeType: "ORGANIZATION" }],
  });
  const service = new ImpoundService(repository, undefined, store);
  const actor = { tenantId, userId, roles: ["operator"] as const, permissions: ["impound:read"] as const };

  const list = await service.list(actor, {});
  assert.deepEqual(list.items, [], "usuário sem linhas de escopo não vê NENHUM processo");
  await assert.rejects(
    () => service.get(actor, processo.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
  );

  // Leitor vazio ⇒ resolveActorAccessScope devolve Sets vazios (mesma garantia pela porta real).
  const linhas = await store.listByUserForTenant(userId, tenantId);
  assert.deepEqual(linhas, []);
});

// ── T-033 — B-FIX-761: PUT de access-scope ENTRE organizações (rota, memória) ─────────────────────────────────
// P-761-TESTES-CROSS-TENANT-PUT-PATCH: o T-018 cobre o cross-tenant SÓ no GET. Sem este caso, apagar o
// `requireUserInTenant` do handler PUT (M5) mantém toda a suíte verde — o PUT devolveria 200 e gravaria
// uma linha de escopo, no tenant do ator, apontando para um usuário de outra organização.
test("B-FIX-761 (T-033): PUT access-scope de outra organizacao da 404 e preserva o escopo gravado do alvo (rota, memoria)", async () => {
  resetUserAccessScopeRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização Alvo" });
  const tenantId = tenant.id;
  const ator = registry.createUser({ tenantId, name: "Admin Alvo", email: "admin-alvo@example.invalid", roles: ["tenant_admin"] });
  const usuario = registry.createUser({ tenantId, name: "Usuário Alvo", email: "usuario-alvo@example.invalid", roles: ["operator"] });
  // B-GRV-USUARIO-ALVO-ESCOPO (semente): o administrador recebe escopo ORGANIZATION — o predicado ator × alvo
  // exige alcance canônico; sem linha, o ator é restrito vazio e não alcança ninguém (fail-closed).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: ator.id, actorUserId: ator.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const outroTenant = registry.createTenant({ name: "Outra Organização" });
  const atorOutro = registry.createUser({ tenantId: outroTenant.id, name: "Admin Alheio", email: "admin-alheio@example.invalid", roles: ["tenant_admin"] });
  const appInstance = createApp(new MemoryCoreSaasAdapter(registry));

  await withServerApp(appInstance, async (baseUrl) => {
    const admin = headers("tenant_admin", tenantId, ator.id);
    const url = `${baseUrl}/api/v1/users/${usuario.id}/access-scope`;
    const yardId = randomUUID();

    // O admin da organização DONA define 1 linha YARD no escopo do próprio usuário.
    const put = await fetch(url, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ expected_scopes: [], scopes: [{ scope_type: "YARD", resource_id: yardId }] }),
    });
    assert.equal(put.status, 200);

    // Admin de OUTRA organização tenta reescrever o mesmo escopo → 404 uniforme (o mesmo status do
    // GET cross-tenant do T-018; nunca oráculo de existência).
    const adminOutro = headers("tenant_admin", outroTenant.id, atorOutro.id);
    const putAlheio = await fetch(url, {
      method: "PUT",
      headers: adminOutro,
      body: JSON.stringify({ scopes: [{ scope_type: "ORGANIZATION" }] }),
    });
    assert.equal(putAlheio.status, 404, "PUT de outra organização → 404 uniforme");

    // Estado gravado ÍNTEGRO (régua de perda de dado, dono 04/12): exatamente 1 linha, a YARD original,
    // em camelCase como o DTO HTTP (E-5). A tentativa alheia não substituiu nem acrescentou nada.
    const get = await fetch(url, { headers: admin });
    assert.equal(get.status, 200);
    assert.deepStrictEqual(((await get.json()) as { data: unknown }).data, {
      userId: usuario.id,
      scopes: [{ scopeType: "YARD", resourceId: yardId }],
    });
  });
});
test("J1-1 alcance desatualizado preserva os vínculos de pátio, filial e órgão", async () => {
  await withConcurrentUserEditor(async ({ url, admin }) => {
    const scopeUrl = url + "/access-scope";
    const read = async () => (await (await fetch(scopeUrl, { headers: admin })).json()).data.scopes;
    const snapshot = await read();
    const additions = ["YARD", "BRANCH", "AUTHORITY"].map((scopeType) => ({ scopeType, resourceId: randomUUID() }));
    const put = (body: object) => fetch(scopeUrl, { method: "PUT", headers: admin, body: JSON.stringify(body) });

    assert.equal((await put({ expected_scopes: snapshot, scopes: additions })).status, 200);
    const stale = await put({ expected_scopes: snapshot, scopes: [] });
    assert.equal(stale.status, 409, `depois do segundo PUT, os vínculos são ${JSON.stringify(await read())}`);
    assert.equal((await stale.json()).error.reason, "user_access_scope_stale");
    assert.equal((await put({ scopes: [] })).status, 428);
    assert.deepEqual(await read(), additions.slice().sort((a, b) => a.scopeType.localeCompare(b.scopeType)));
  });
});

test("J1-1 perfis desatualizados preservam a alteração anterior e rejeitam todo o PATCH", async () => {
  await withConcurrentUserEditor(async ({ url, admin }) => {
    const read = async () => (await (await fetch(url, { headers: admin })).json()).data;
    const snapshot = await read();
    const patch = (body: object) => fetch(url, { method: "PATCH", headers: admin, body: JSON.stringify(body) });

    assert.equal((await patch({ expected_roles: snapshot.roles, roles: ["operator", "field_technician"] })).status, 200);
    const stale = await patch({ expected_roles: snapshot.roles, roles: ["operator"], name: "Nome do rascunho" });
    assert.equal(stale.status, 409, `depois do segundo PATCH, os perfis são ${JSON.stringify((await read()).roles)}`);
    assert.equal((await stale.json()).error.reason, "user_roles_stale");
    assert.equal((await patch({ roles: ["operator"] })).status, 428);
    const confirmed = await read();
    assert.deepEqual(confirmed.roles.slice().sort(), ["field_technician", "operator"]);
    assert.equal(confirmed.name, snapshot.name);
  });
});

async function withConcurrentUserEditor(run: (context: { url: string; admin: Record<string, string> }) => Promise<void>) {
  resetUserAccessScopeRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registry.createTenant({ name: "Organização de teste" });
  const admin = registry.createUser({ tenantId, name: "Administrador", email: "editor@example.invalid", roles: ["tenant_admin"] });
  const target = registry.createUser({ tenantId, name: "Pessoa editada", email: "pessoa@example.invalid", roles: ["operator"] });
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: admin.id, actorUserId: admin.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  await withServerApp(createApp(new MemoryCoreSaasAdapter(registry)), (base) => run({
    url: `${base}/api/v1/users/${target.id}`,
    admin: headers("tenant_admin", tenantId, admin.id),
  }));
}
