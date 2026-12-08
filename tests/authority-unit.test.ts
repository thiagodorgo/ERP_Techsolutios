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

function actor(): AuthorityUnitActorContext {
  return { tenantId: randomUUID(), userId: randomUUID() };
}

test("T-001 CRUD de unidade: cria órgão/filha/neta, lista com filtros e desativa sem apagar a linha", async () => {
  const repository = new InMemoryAuthorityUnitRepository();
  const service = new AuthorityUnitService(repository);
  const a = actor();

  const orgao = await service.create(a, { kind: "ORGAO", name: "Órgão Central" });
  const delegacia = await service.create(a, { kind: "DELEGACIA", name: "1ª Delegacia", parent_unit_id: orgao.id });
  const uop = await service.create(a, { kind: "uop", name: "UOP Norte", parent_unit_id: delegacia.id });
  assert.equal(orgao.parentUnitId, null);
  assert.equal(delegacia.parentUnitId, orgao.id);
  assert.equal(uop.kind, "UOP", "kind normalizado (maiúsculas)");
  assert.equal(uop.isActive, true);

  // Pai inexistente (ou de outro tenant — invisível) → 404 fail-closed.
  await assert.rejects(
    () => service.create(a, { kind: "SETOR", name: "Setor X", parent_unit_id: randomUUID() }),
    (error: { statusCode?: number }) => error.statusCode === 404,
  );
  const other = actor();
  await assert.rejects(
    () => service.create(other, { kind: "SETOR", name: "Setor Y", parent_unit_id: orgao.id }),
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

test("T-002 descendantUnitIds: self+filhos+neta, EXCLUI ancestrais e outro tenant, com teto e guarda de ciclo", async () => {
  const repository = new InMemoryAuthorityUnitRepository();
  const service = new AuthorityUnitService(repository);
  const a = actor();
  const orgao = await service.create(a, { kind: "ORGAO", name: "Órgão Raiz" });
  const delegacia = await service.create(a, { kind: "DELEGACIA", name: "Delegacia A", parent_unit_id: orgao.id });
  const uop = await service.create(a, { kind: "UOP", name: "UOP A1", parent_unit_id: delegacia.id });

  // Raiz vê a árvore inteira (self + filhos + neta).
  const daRaiz = await service.descendantUnitIds(a.tenantId, orgao.id);
  assert.deepEqual([...daRaiz].sort(), [orgao.id, delegacia.id, uop.id].sort());

  // FILHA não vê a RAIZ (ancestrais excluídos — a recursão é pai→filhos, P-M09-05=C).
  const daFilha = await service.descendantUnitIds(a.tenantId, delegacia.id);
  assert.deepEqual([...daFilha].sort(), [delegacia.id, uop.id].sort());
  assert.equal(daFilha.includes(orgao.id), false, "ancestrais NÃO entram no escopo");

  // Outro tenant: unidades homônimas não vazam; raiz alheia → VAZIO (fail-closed).
  const b = actor();
  const orgaoB = await service.create(b, { kind: "ORGAO", name: "Órgão Raiz" });
  await service.create(b, { kind: "DELEGACIA", name: "Delegacia B", parent_unit_id: orgaoB.id });
  const doOutroTenant = await service.descendantUnitIds(b.tenantId, orgao.id);
  assert.deepEqual(doOutroTenant, [], "raiz de outro tenant → conjunto VAZIO");
  const raizB = await service.descendantUnitIds(b.tenantId, orgaoB.id);
  assert.equal(raizB.includes(orgao.id), false);
  assert.equal(raizB.includes(delegacia.id), false);

  // TETO de profundidade: cadeia maior que o teto devolve no máximo 1 (raiz) + MAX_DEPTH níveis.
  const cadeia = new InMemoryAuthorityUnitRepository();
  const servicoCadeia = new AuthorityUnitService(cadeia);
  let pai: string | null = null;
  let raizCadeia = "";
  for (let level = 0; level < AUTHORITY_UNIT_MAX_DEPTH + 8; level += 1) {
    const unidade = await servicoCadeia.create(a, { kind: "SETOR", name: `Nível ${level}`, ...(pai ? { parent_unit_id: pai } : {}) });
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
      body: JSON.stringify({ kind: "ORGAO", name: "Órgão Permitido" }),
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
