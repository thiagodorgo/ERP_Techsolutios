import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";
import { InMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AuthorityUnitService, resetAuthorityUnitRuntimeForTests } from "../src/modules/authority/authority-unit.service.js";
import { AUTHORITY_UNIT_MAX_DEPTH, type AuthorityUnitActorContext } from "../src/modules/authority/authority-unit.types.js";

// B-LEG-M09-02 — unidades da autoridade: CRUD + desativação LÓGICA (T-001), resolução recursiva de
// descendentes com teto/guarda de ciclo e isolamento por tenant (T-002) e a matriz 403 do RBAC (T-017).

// B-SEG-RECORTE-PATIO F10c — a escrita exige o leitor de alcance; estes casos supõem a organização inteira.
const ORGANIZATION_READER = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

function actor(): AuthorityUnitActorContext {
  return { tenantId: randomUUID(), userId: randomUUID() };
}

test("T-001 CRUD de unidade: cria órgão/filha/neta, lista com filtros e desativa sem apagar a linha", async () => {
  const repository = new InMemoryAuthorityUnitRepository();
  const service = new AuthorityUnitService(repository, ORGANIZATION_READER);
  const a = actor();

  const orgao = await service.create(a, { kind: "ORGAO", name: "Órgão Central", default_yard_id: randomUUID() });
  const delegacia = await service.create(a, { kind: "DELEGACIA", name: "1ª Delegacia", parent_unit_id: orgao.id, default_yard_id: randomUUID() });
  const uop = await service.create(a, { kind: "uop", name: "UOP Norte", parent_unit_id: delegacia.id, default_yard_id: randomUUID() });
  assert.equal(orgao.parentUnitId, null);
  assert.equal(delegacia.parentUnitId, orgao.id);
  assert.equal(uop.kind, "UOP", "kind normalizado (maiúsculas)");
  assert.equal(uop.isActive, true);

  // Pai inexistente (ou de outro tenant — invisível) → 404 fail-closed.
  await assert.rejects(
    () => service.create(a, { kind: "SETOR", name: "Setor X", parent_unit_id: randomUUID(), default_yard_id: randomUUID() }),
    (error: { statusCode?: number }) => error.statusCode === 404,
  );
  const other = actor();
  await assert.rejects(
    () => service.create(other, { kind: "SETOR", name: "Setor Y", parent_unit_id: orgao.id, default_yard_id: randomUUID() }),
    (error: { statusCode?: number }) => error.statusCode === 404,
    "pai de outro tenant é invisível (FK composta tenant-first)",
  );

  // Filtros da lista.
  const delegacias = await service.list(a, { kind: "DELEGACIA" });
  assert.deepEqual(delegacias.map((unit) => unit.id), [delegacia.id]);
  const filhasDoOrgao = await service.list(a, { parentUnitId: orgao.id });
  assert.deepEqual(filhasDoOrgao.map((unit) => unit.id), [delegacia.id]);

  // Desativação LÓGICA: a linha permanece (nunca DELETE físico), is_active=false; filtro is_active enxerga.
  const desativada = await service.update(a, delegacia.id, { is_active: false });
  assert.equal(desativada.isActive, false);
  const todas = await service.list(a);
  assert.equal(todas.length, 3, "a linha desativada permanece na lista sem filtro");
  const ativas = await service.list(a, { isActive: true });
  assert.deepEqual(ativas.map((unit) => unit.id).sort(), [orgao.id, uop.id].sort());
  assert.ok(await service.get(a, delegacia.id), "get ainda encontra a unidade desativada (histórico não some)");

  // Ciclo na edição → 422 (self e descendente).
  await assert.rejects(
    () => service.update(a, orgao.id, { parent_unit_id: orgao.id }),
    (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "self_parent",
  );
  await assert.rejects(
    () => service.update(a, orgao.id, { parent_unit_id: uop.id }),
    (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "parent_is_descendant",
  );
});

test("B-ORGAO-NASCE-COM-PATIO: create sem pátio → 422 authority_unit_yard_required (mesmo erro da edição)", async () => {
  const repository = new InMemoryAuthorityUnitRepository();
  const service = new AuthorityUnitService(repository, ORGANIZATION_READER);
  const a = actor();

  // Vazio/nulo → recusado com o MESMO texto/reason da edição (update).
  await assert.rejects(
    () => service.create(a, { kind: "ORGAO", name: "Órgão sem pátio" }),
    (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "authority_unit_yard_required",
  );
  // Órgão de cima (raiz, sem pai) também exige pátio.
  await assert.rejects(
    () => service.create(a, { kind: "ORGAO", name: "Órgão raiz sem pátio", parent_unit_id: null }),
    (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "authority_unit_yard_required",
  );

  // Com pátio, a criação passa (em memória só o null é barrado; ativo/tenant ficam no repositório Prisma).
  const yardId = randomUUID();
  const criada = await service.create(a, { kind: "ORGAO", name: "Órgão com pátio", default_yard_id: yardId });
  assert.ok(criada.id);
  assert.equal(criada.defaultYardId, yardId);
});

test("T-002 descendantUnitIds: self+filhos+neta, EXCLUI ancestrais e outro tenant, com teto e guarda de ciclo", async () => {
  const repository = new InMemoryAuthorityUnitRepository();
  const service = new AuthorityUnitService(repository, ORGANIZATION_READER);
  const a = actor();
  const orgao = await service.create(a, { kind: "ORGAO", name: "Órgão Raiz", default_yard_id: randomUUID() });
  const delegacia = await service.create(a, { kind: "DELEGACIA", name: "Delegacia A", parent_unit_id: orgao.id, default_yard_id: randomUUID() });
  const uop = await service.create(a, { kind: "UOP", name: "UOP A1", parent_unit_id: delegacia.id, default_yard_id: randomUUID() });

  // Raiz vê a árvore inteira (self + filhos + neta).
  const daRaiz = await service.descendantUnitIds(a.tenantId, orgao.id);
  assert.deepEqual([...daRaiz].sort(), [orgao.id, delegacia.id, uop.id].sort());

  // FILHA não vê a RAIZ (ancestrais excluídos — a recursão é pai→filhos, P-M09-05=C).
  const daFilha = await service.descendantUnitIds(a.tenantId, delegacia.id);
  assert.deepEqual([...daFilha].sort(), [delegacia.id, uop.id].sort());
  assert.equal(daFilha.includes(orgao.id), false, "ancestrais NÃO entram no escopo");

  // Outro tenant: unidades homônimas não vazam; raiz alheia → VAZIO (fail-closed).
  const b = actor();
  const orgaoB = await service.create(b, { kind: "ORGAO", name: "Órgão Raiz", default_yard_id: randomUUID() });
  await service.create(b, { kind: "DELEGACIA", name: "Delegacia B", parent_unit_id: orgaoB.id, default_yard_id: randomUUID() });
  const doOutroTenant = await service.descendantUnitIds(b.tenantId, orgao.id);
  assert.deepEqual(doOutroTenant, [], "raiz de outro tenant → conjunto VAZIO");
  const raizB = await service.descendantUnitIds(b.tenantId, orgaoB.id);
  assert.equal(raizB.includes(orgao.id), false);
  assert.equal(raizB.includes(delegacia.id), false);

  // TETO de profundidade: cadeia maior que o teto devolve no máximo 1 (raiz) + MAX_DEPTH níveis.
  const cadeia = new InMemoryAuthorityUnitRepository();
  const servicoCadeia = new AuthorityUnitService(cadeia, ORGANIZATION_READER);
  let pai: string | null = null;
  let raizCadeia = "";
  for (let level = 0; level < AUTHORITY_UNIT_MAX_DEPTH + 8; level += 1) {
    const unidade = await servicoCadeia.create(a, { kind: "SETOR", name: `Nível ${level}`, default_yard_id: randomUUID(), ...(pai ? { parent_unit_id: pai } : {}) });
    if (level === 0) raizCadeia = unidade.id;
    pai = unidade.id;
  }
  const profundos = await servicoCadeia.descendantUnitIds(a.tenantId, raizCadeia);
  assert.equal(profundos.length, AUTHORITY_UNIT_MAX_DEPTH + 1, "teto de profundidade respeitado (raiz + teto)");

  // Guarda de CICLO: um ciclo forçado no repositório (a→b→a) não gera recursão infinita nem id duplicado.
  const cicloRepo = new InMemoryAuthorityUnitRepository();
  const c1 = await cicloRepo.create({ tenantId: a.tenantId, kind: "ORGAO", name: "Ciclo 1", parentUnitId: null, defaultYardId: null, createdBy: null });
  const c2 = await cicloRepo.create({ tenantId: a.tenantId, kind: "DELEGACIA", name: "Ciclo 2", parentUnitId: c1.id, defaultYardId: null, createdBy: null });
  await cicloRepo.update(a.tenantId, c1.id, { parentUnitId: c2.id }); // ciclo direto, só possível fora do serviço
  const doCiclo = await cicloRepo.descendantUnitIds(a.tenantId, c1.id);
  assert.deepEqual([...doCiclo].sort(), [c1.id, c2.id].sort(), "termina, deduplica e cobre o ciclo");
});

// ── T-017 — matriz 403 (HTTP real pelo app, RBAC persistente em memória) ────────────────────────────────────────
function headers(roles: string, tenantId: string, userId: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-roles": roles,
  };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("T-017 matriz 403 das unidades: manager bloqueado em GET/POST/PATCH; legacy_unit_manager passa", async () => {
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  await withServer(async (baseUrl) => {
    const url = `${baseUrl}/api/v1/authority-units`;
    // manager NÃO tem authority_units:* (E4(b): manager/operator AUSENTES do catálogo).
    const bloqueado = headers("manager", tenantId, randomUUID());
    const get403 = await fetch(url, { method: "GET", headers: bloqueado });
    assert.equal(get403.status, 403, "sem authority_units:read → 403 GET");
    const post403 = await fetch(url, {
      method: "POST",
      headers: bloqueado,
      body: JSON.stringify({ kind: "ORGAO", name: "Órgão Bloqueado" }),
    });
    assert.equal(post403.status, 403, "sem authority_units:create → 403 POST");
    const patch403 = await fetch(`${url}/${randomUUID()}`, {
      method: "PATCH",
      headers: bloqueado,
      body: JSON.stringify({ name: "Tentativa" }),
    });
    assert.equal(patch403.status, 403, "sem authority_units:update → 403 PATCH");

    // legacy_unit_manager tem read/create/update (§5.1) → 201/200/200.
    const permitido = headers("legacy_unit_manager", tenantId, randomUUID());
    const post201 = await fetch(url, {
      method: "POST",
      headers: permitido,
      body: JSON.stringify({ kind: "ORGAO", name: "Órgão Permitido", default_yard_id: randomUUID() }),
    });
    assert.equal(post201.status, 201);
    const criado = (await post201.json()) as { data: { id: string; kind: string; name: string; isActive: boolean; tenantId?: string } };
    assert.equal(criado.data.kind, "ORGAO");
    assert.equal(criado.data.tenantId, undefined, "DTO nunca ecoa tenant_id (§2 item 8)");

    const get200 = await fetch(url, { method: "GET", headers: permitido });
    assert.equal(get200.status, 200);
    const listagem = (await get200.json()) as { data: Array<{ id: string }> };
    assert.ok(listagem.data.some((unit) => unit.id === criado.data.id));

    const patch200 = await fetch(`${url}/${criado.data.id}`, {
      method: "PATCH",
      headers: permitido,
      body: JSON.stringify({ is_active: false }),
    });
    assert.equal(patch200.status, 200);
    const desativado = (await patch200.json()) as { data: { isActive: boolean } };
    assert.equal(desativado.data.isActive, false, "desativação lógica via PATCH");

    // Leitura liberada aos 7 papéis legacy de leitura (§5.3) — amostra: legacy_yard_operator lê, não cria.
    const leitor = headers("legacy_yard_operator", tenantId, randomUUID());
    assert.equal((await fetch(url, { method: "GET", headers: leitor })).status, 200);
    const postLeitor = await fetch(url, {
      method: "POST",
      headers: leitor,
      body: JSON.stringify({ kind: "UOP", name: "UOP Sem Create" }),
    });
    assert.equal(postLeitor.status, 403, "legacy_yard_operator não tem authority_units:create");
  });
});

// ── T-032 — B-FIX-761: 404 uniforme ENTRE organizações no detalhe da unidade (rota, memória) ──────────────────
// P-761-TESTES-CROSS-TENANT-PUT-PATCH: sem este caso, retirar o filtro de tenant do `update` da memória
// (M6) ou diferenciar a mensagem do 404 de leitura (M8) mantém toda a suíte verde.
test("B-FIX-761 (T-032): PATCH e GET de unidade de outra organizacao dao 404 uniforme e alvo intacto (rota, memoria)", async () => {
  resetAuthorityUnitRuntimeForTests();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const uuidAleatorio = randomUUID();

  // (a) repositório de memória DIRETO: o serviço faz findById ANTES do update, então o caminho de rota
  // mascararia a M6 — aqui o update é chamado sem a proteção prévia do findById.
  const repository = new InMemoryAuthorityUnitRepository();
  const criada = await repository.create({
    tenantId: tenantA, kind: "ORGAO", name: "Unidade de A", parentUnitId: null, defaultYardId: null, createdBy: null,
  });
  assert.equal(
    await repository.update(tenantB, criada.id, { name: "Invasao" }),
    undefined,
    "update de memória com tenant alheio → undefined",
  );
  assert.equal((await repository.findById(tenantA, criada.id))?.name, "Unidade de A", "a linha de A permanece intacta");

  // (b) rota real: os QUATRO 404 (PATCH/GET × id alheio/uuid aleatório) têm o corpo byte a byte igual.
  await withServer(async (baseUrl) => {
    const url = `${baseUrl}/api/v1/authority-units`;
    const adminA = headers("legacy_unit_manager", tenantA, randomUUID());
    const post = await fetch(url, {
      method: "POST",
      headers: adminA,
      body: JSON.stringify({ kind: "ORGAO", name: "Unidade de A", default_yard_id: randomUUID() }),
    });
    assert.equal(post.status, 201);
    const unidadeA = ((await post.json()) as { data: { id: string } }).data;

    const adminB = headers("legacy_unit_manager", tenantB, randomUUID());
    const corpo = JSON.stringify({ name: "Invasao" });
    const patchAlheio = await fetch(`${url}/${unidadeA.id}`, { method: "PATCH", headers: adminB, body: corpo });
    const textoPatchAlheio = await patchAlheio.text();
    const patchAleatorio = await fetch(`${url}/${uuidAleatorio}`, { method: "PATCH", headers: adminB, body: corpo });
    const textoPatchAleatorio = await patchAleatorio.text();
    const getAlheio = await fetch(`${url}/${unidadeA.id}`, { headers: adminB });
    const textoGetAlheio = await getAlheio.text();
    const getAleatorio = await fetch(`${url}/${uuidAleatorio}`, { headers: adminB });
    const textoGetAleatorio = await getAleatorio.text();

    assert.equal(patchAlheio.status, 404, "PATCH de unidade de outra organização → 404");
    assert.equal(getAlheio.status, 404, "GET de unidade de outra organização → 404");
    assert.equal(patchAleatorio.status, 404, "PATCH de uuid inexistente → 404");
    assert.equal(getAleatorio.status, 404, "GET de uuid inexistente → 404");

    // Base = PATCH do uuid aleatório (E-2): os quatro corpos são comparados como TEXTO CRU, nunca como
    // objeto re-serializado. A igualdade GET × PATCH é o que mata a M8 e fecha o oráculo nas duas ops.
    assert.equal(textoPatchAlheio, textoPatchAleatorio, "404 uniforme: PATCH alheio ≡ PATCH inexistente");
    assert.equal(textoGetAlheio, textoPatchAleatorio, "404 uniforme: GET alheio ≡ PATCH inexistente");
    assert.equal(textoGetAleatorio, textoPatchAleatorio, "404 uniforme: GET inexistente ≡ PATCH inexistente");

    // Alvo intacto: A relê a própria unidade (a tentativa de B não renomeou nem desativou).
    const getA = await fetch(`${url}/${unidadeA.id}`, { headers: adminA });
    assert.equal(getA.status, 200);
    const intacta = ((await getA.json()) as { data: { name: string; isActive: boolean } }).data;
    assert.equal(intacta.name, "Unidade de A", "a tentativa alheia não renomeou a unidade");
    assert.equal(intacta.isActive, true, "a tentativa alheia não desativou a unidade");
  });
});

test("T-53/T-58: o menu de vínculos exige a chave de leitura e alcance da organização", async () => {
  const { getMenuForCurrentUser } = await import("../src/modules/navigation/navigation.service.js");
  const context = { roles: [], tenantId: randomUUID(), enabledModules: ["patios"] };
  const path = "/patios/unidades-autoridade";
  const menu = (permissions: string[], organizationWide?: boolean) =>
    getMenuForCurrentUser({ ...context, permissions, organizationWide }).find((entry) => entry.path === path);
  assert.equal(menu(["authority_units:read"]), undefined);
  assert.equal(menu(["authority_units:read"], false), undefined);
  assert.equal(menu([], true), undefined);
  const visible = menu(["authority_units:read", "screen:patios.authorityUnitYards"], true);
  assert.equal(visible?.path, path);
  assert.equal(Object.hasOwn(visible!, "requiredAccessScope"), false);
});

test("T-53: configuração de pátios preserva o padrão e recusa lista vazia", async (t) => {
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const yards = getMemoryYardRepositoryForTests();
  const seed = { tenantId, branchId: randomUUID(), timezone: "America/Sao_Paulo", address: "Rua de teste" };
  const { id: yardId } = await yards.createYard({ ...seed, name: "Pátio A" });
  const second = await yards.createYard({ ...seed, name: "Pátio B" });
  const allowed = headers("legacy_unit_manager", tenantId, randomUUID());
  await withServer(async (baseUrl) => {
    const units = baseUrl + "/api/v1/authority-units";
    const created = await fetch(units, {
      method: "POST", headers: allowed,
      body: JSON.stringify({ kind: "ORGAO", name: "Unidade com pátio", default_yard_id: yardId }),
    });
    assert.equal(created.status, 201);
    const { data: { id } } = await created.json() as { data: { id: string } };
    const url = units + "/" + id + "/yards";
    const initial = await fetch(url, { headers: allowed });
    assert.equal(initial.status, 200);
    assert.deepEqual(await initial.json(), { data: {
      unitId: id, defaultYardId: yardId, items: [
        { id: yardId, name: "Pátio A", active: true, selected: true },
        { id: second.id, name: "Pátio B", active: true, selected: false },
      ],
    } });
    const scope = t.mock.method(AuthorityUnitService.prototype, "canConfigureYards", async () => false);
    const denied = await fetch(url, {
      method: "PUT", headers: allowed,
      body: JSON.stringify({ yardIds: [second.id], defaultYardId: second.id }),
    });
    assert.equal(denied.status, 403, "M-45: PUT exige alcance da organização");
    assert.equal((await fetch(url, { headers: allowed })).status, 403);
    scope.mock.restore();
    const unchanged = await fetch(url, { headers: allowed });
    assert.equal((await unchanged.json()).data.defaultYardId, yardId);
    const replacement = await fetch(url, {
      method: "PUT", headers: allowed,
      body: JSON.stringify({ yardIds: [second.id], defaultYardId: second.id }),
    });
    assert.equal(replacement.status, 200);
    const current = await replacement.json();
    assert.deepEqual(current, { data: {
      unitId: id, defaultYardId: second.id, items: [
        { id: yardId, name: "Pátio A", active: true, selected: false },
        { id: second.id, name: "Pátio B", active: true, selected: true },
      ],
    } });
    const empty = await fetch(url, { method: "PUT", headers: allowed, body: JSON.stringify({ yardIds: [] }) });
    assert.equal(empty.status, 422);
    const after = await fetch(url, { headers: allowed });
    assert.deepEqual(await after.json(), current);
  });
});
