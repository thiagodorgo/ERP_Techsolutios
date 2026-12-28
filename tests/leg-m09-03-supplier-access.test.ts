// B-LEG-M09-03a-v — recorte do cadastro de prestador por vínculo explícito (D-DONO-0512-Q-M09-03-VINCULO-B),
// escrita do vínculo (VINCULO-ESCRITA-B, ESCRITA-B-01/02 = A) e Q-VOLTA-01/02/03 = A/B/A.
// Modo memória: serviço e repositório REAIS; o diretório de acesso é semeado só no arranjo (R3/R4).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemorySupplierService,
  getMemorySupplierRepositoryForTests,
  resetSupplierRuntimeForTests,
} from "../src/modules/suppliers/supplier.service.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";
import { RepoPartyBridge } from "../src/modules/financial-titles/financial-title-party-bridge.js";
import { InMemoryCustomerRepository } from "../src/modules/customers/customer.repository.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

type Grant = { type: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY"; resourceId: string | null };

function setup() {
  resetSupplierRuntimeForTests();
  const repo = getMemorySupplierRepositoryForTests();
  const dir = repo.accessDirectory;
  const svc = createMemorySupplierService();
  const tenant = randomUUID();
  const actor = (grants: Grant[] = [], tenantId = tenant): SupplierActorContext => {
    const ctx: SupplierActorContext = {
      tenantId, userId: randomUUID(), roles: ["manager"],
      permissions: ["suppliers:read", "suppliers:create", "suppliers:update"],
    };
    for (const g of grants) dir.grant(tenantId, ctx.userId, g);
    return ctx;
  };
  const target = (type: "BRANCH" | "YARD" | "AUTHORITY", tenantId = tenant) => {
    const id = randomUUID();
    dir.registerTarget(tenantId, type, id);
    return id;
  };
  const org = actor([{ type: "ORGANIZATION", resourceId: null }]);
  // M-32: semear no ARRANJO (como legado), para não depender da regra de completude da rota de criação.
  const supplier = async (name: string, links: { type: "BRANCH" | "YARD" | "AUTHORITY"; resourceId: string; active?: boolean }[] = [], tenantId = tenant) => {
    const created = await repo.create({ tenantId, name, status: "active" });
    for (const link of links) repo.seedLinkForTests(tenantId, created.id, { type: link.type, resourceId: link.resourceId }, link.active ?? true);
    return created.id;
  };
  const snapshot = (supplierId: string) => JSON.stringify({
    s: repo.memoryRows().suppliers.get(supplierId),
    l: repo.linksForTests(supplierId).sort((a, b) => a.id.localeCompare(b.id)),
  });
  return { repo, dir, svc, tenant, actor, target, org, supplier, snapshot };
}

const isErr = (status: number, reason?: string) => (e: unknown) =>
  e instanceof SupplierError && e.statusCode === status && (reason === undefined || e.reason === reason);

async function listIds(svc: ReturnType<typeof setup>["svc"], ctx: SupplierActorContext, query: Record<string, unknown> = {}) {
  const result = await svc.list(ctx, { limit: 100, ...query });
  return { ids: result.items.map((item) => item.id).sort(), total: result.total };
}

// ── Recorte de leitura (462 §6, com R1/R6) ─────────────────────────────────────────────────────

test("T-05-recorte-filial-patio-perfil-filial: só BRANCH B coincide → visível; B2 invisível/404", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const s1 = await t.supplier("S1", [{ type: "BRANCH", resourceId: b }]);
  const s2 = await t.supplier("S2", [{ type: "BRANCH", resourceId: b2 }]);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [s1], total: 1 });
  assert.equal((await t.svc.get(ctx, s1)).id, s1);
  await assert.rejects(() => t.svc.get(ctx, s2), isErr(404, "not_found"));
});

test("T-05-recorte-filial-patio-perfil-patio: só YARD Y coincide → visível; Y2 invisível", async () => {
  const t = setup();
  const y = t.target("YARD"); const y2 = t.target("YARD");
  const s1 = await t.supplier("S1", [{ type: "YARD", resourceId: y }]);
  await t.supplier("S2", [{ type: "YARD", resourceId: y2 }]);
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "YARD", resourceId: y }])), { ids: [s1], total: 1 });
});

test("T-05-recorte-filial-patio-perfil-perfil: só AUTHORITY P coincide → visível; P2 invisível", async () => {
  const t = setup();
  const p = t.target("AUTHORITY"); const p2 = t.target("AUTHORITY");
  const s1 = await t.supplier("S1", [{ type: "AUTHORITY", resourceId: p }]);
  await t.supplier("S2", [{ type: "AUTHORITY", resourceId: p2 }]);
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "AUTHORITY", resourceId: p }])), { ids: [s1], total: 1 });
});

test("T-05-recorte-filial-patio-perfil-ou: três dimensões, só uma coincide → visível uma vez, total 1 (cada dimensão)", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const y = t.target("YARD"); const p = t.target("AUTHORITY");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b }, { type: "YARD", resourceId: y }, { type: "AUTHORITY", resourceId: p }]);
  for (const g of [{ type: "BRANCH", resourceId: b }, { type: "YARD", resourceId: y }, { type: "AUTHORITY", resourceId: p }] as Grant[]) {
    assert.deepEqual(await listIds(t.svc, t.actor([g])), { ids: [s], total: 1 });
  }
});

test("T-05-recorte-filial-patio-perfil-sem-vinculo: prestador sem vínculo invisível; sem concessão (e sem legada) e TEAM-only não veem nada", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const sem = await t.supplier("SemVinculo");
  const com = await t.supplier("ComVinculo", [{ type: "BRANCH", resourceId: b }]);
  const ctxB = t.actor([{ type: "BRANCH", resourceId: b }]);
  assert.deepEqual(await listIds(t.svc, ctxB), { ids: [com], total: 1 });
  await assert.rejects(() => t.svc.get(ctxB, sem), isErr(404));
  assert.deepEqual(await listIds(t.svc, t.actor([])), { ids: [], total: 0 });
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "TEAM", resourceId: randomUUID() }])), { ids: [], total: 0 });
});

test("T-05-recorte-filial-patio-perfil-sem-inferencia: vínculo B × ator só Y (Y.branch=B) e vínculo Y × ator só B → invisíveis", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const y = randomUUID(); t.dir.registerYard(t.tenant, y, b);
  const sB = await t.supplier("SB", [{ type: "BRANCH", resourceId: b }]);
  const sY = await t.supplier("SY", [{ type: "YARD", resourceId: y }]);
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "YARD", resourceId: y }])), { ids: [sY], total: 1 });
  // Q-VOLTA-01 = A: concessão BRANCH explícita deriva os pátios dela na LEITURA (canônico).
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "BRANCH", resourceId: b }])), { ids: [sB, sY].sort(), total: 2 });
});

test("T-05-recorte-filial-patio-perfil-outro-tenant e T-05-recorte-filial-patio-perfil-tenant-query: prestador/ator de outro tenant não aparece; tenant forjado não muda sessão", async () => {
  const t = setup();
  const other = randomUUID();
  const b = t.target("BRANCH");
  const bOther = t.target("BRANCH", other);
  const mine = await t.supplier("Meu", [{ type: "BRANCH", resourceId: b }]);
  const theirs = await t.supplier("Deles", [{ type: "BRANCH", resourceId: bOther }], other);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }, { type: "BRANCH", resourceId: bOther }]);
  assert.deepEqual(await listIds(t.svc, ctx, { tenant_id: other }), { ids: [mine], total: 1 });
  await assert.rejects(() => t.svc.get(ctx, theirs), isErr(404));
  // tenant-query: a consulta do Supplier carrega o tenant do ATOR também no ramo ORGANIZATION.
  assert.deepEqual(await listIds(t.svc, t.org, { tenant_id: other }), { ids: [mine], total: 1 });
  await assert.rejects(() => t.svc.get(t.org, theirs), isErr(404));
  await assert.rejects(() => t.svc.update(t.org, theirs, { name: "Capturado" }), isErr(404));
});

test("T-05-recorte-filial-patio-perfil-inativo: vínculo inativo não concede; reativar mesmo ID concede", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b, active: false }]);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [], total: 0 });
  const [link] = t.repo.linksForTests(s);
  await t.svc.update(t.org, s, { accessScopes: [{ type: "BRANCH", resourceId: b }] });
  const [after] = t.repo.linksForTests(s);
  assert.equal(after!.id, link!.id);
  assert.equal(after!.isActive, true);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [s], total: 1 });
});

test("T-05-recorte-filial-patio-perfil-motorista: motorista vê só o próprio, mesmo com ORGANIZATION; outro no mesmo escopo invisível", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const own = await t.supplier("Proprio");
  const other = await t.supplier("Outro", [{ type: "BRANCH", resourceId: b }]);
  const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }, { type: "BRANCH", resourceId: b }]);
  t.dir.setDriver(t.tenant, ctx.userId, own);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [own], total: 1 });
  await assert.rejects(() => t.svc.get(ctx, other), isErr(404));
});

test("T-05-recorte-filial-patio-perfil-organizacao-explicita: ORGANIZATION vê o tenant; retirar concessão (sem legada) → vazio", async () => {
  const t = setup();
  const a = await t.supplier("A"); const b = await t.supplier("B");
  const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }]);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [a, b].sort(), total: 2 });
  t.dir.revokeAll(t.tenant, ctx.userId);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [], total: 0 });
});

test("T-05-recorte-filial-patio-perfil-filtros e T-05-volta-get-lista-filtros-total: busca/ativo/paginação não substituem visibilidade (BRANCH/YARD/AUTHORITY e motorista)", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const y = t.target("YARD"); const p = t.target("AUTHORITY");
  const vis = await t.supplier("Guincho Visivel", [{ type: "BRANCH", resourceId: b }, { type: "YARD", resourceId: y }, { type: "AUTHORITY", resourceId: p }]);
  const inv = await t.supplier("Guincho Invisivel");
  await t.svc.update(t.org, inv, { document: "123" });
  for (const g of [{ type: "BRANCH", resourceId: b }, { type: "YARD", resourceId: y }, { type: "AUTHORITY", resourceId: p }] as Grant[]) {
    const ctx = t.actor([g]);
    assert.deepEqual(await listIds(t.svc, ctx, { search: "Guincho" }), { ids: [vis], total: 1 });
    assert.deepEqual(await listIds(t.svc, ctx, { search: "Invisivel" }), { ids: [], total: 0 });
    assert.deepEqual(await listIds(t.svc, ctx, { search: "123" }), { ids: [], total: 0 });
    assert.deepEqual(await listIds(t.svc, ctx, { is_active: "true" }), { ids: [vis], total: 1 });
    const page = await t.svc.list(ctx, { limit: 1, offset: 1 });
    assert.equal(page.total, 1); assert.equal(page.items.length, 0);
    await assert.rejects(() => t.svc.get(ctx, inv), isErr(404));
  }
  const drv = t.actor([]); t.dir.setDriver(t.tenant, drv.userId, vis);
  assert.deepEqual(await listIds(t.svc, drv, { search: "Invisivel" }), { ids: [], total: 0 });
});

// ── Q-VOLTA-01 = A (leitor canônico) ─────────────────────────────────────────────────────────────

test("T-05-volta-leitura-legada: sem concessão + User.branch_id=B → S1 (B) e S2 (pátio de B) visíveis, S3 (C) não; concessão persistida vence", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const c = t.target("BRANCH"); const y = randomUUID(); t.dir.registerYard(t.tenant, y, b);
  const s1 = await t.supplier("S1", [{ type: "BRANCH", resourceId: b }]);
  const s2 = await t.supplier("S2", [{ type: "YARD", resourceId: y }]);
  const s3 = await t.supplier("S3", [{ type: "BRANCH", resourceId: c }]);
  const ctx = t.actor([]);
  t.dir.setLegacyBranch(t.tenant, ctx.userId, b);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [s1, s2].sort(), total: 2 });
  assert.equal((await t.svc.get(ctx, s1)).id, s1);
  await assert.rejects(() => t.svc.get(ctx, s3), isErr(404));
  // Controle positivo: concessão explícita coincidente dá o mesmo.
  assert.deepEqual(await listIds(t.svc, t.actor([{ type: "BRANCH", resourceId: b }])), { ids: [s1, s2].sort(), total: 2 });
  // Com concessão persistida presente, a filial legada NÃO é usada.
  t.dir.grant(t.tenant, ctx.userId, { type: "BRANCH", resourceId: c });
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [s3], total: 1 });
});

// ── Q-VOLTA-03 = A (nulos e criação pelo motorista) ─────────────────────────────────────────────

test("T-05-volta-nulos: TowDriver ativo com supplier_id nulo → lista vazia/total 0, detalhe/PATCH 404, POST 403, nem com ORGANIZATION", async () => {
  const t = setup();
  const s = await t.supplier("S");
  const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }]);
  t.dir.setDriver(t.tenant, ctx.userId, null);
  assert.deepEqual(await listIds(t.svc, ctx), { ids: [], total: 0 });
  await assert.rejects(() => t.svc.get(ctx, s), isErr(404));
  const before = t.snapshot(s);
  await assert.rejects(() => t.svc.update(ctx, s, { name: "X" }), isErr(404));
  assert.equal(t.snapshot(s), before);
  await assert.rejects(() => t.svc.create(ctx, { name: "Novo" }), isErr(403));
  // Controle positivo: motorista com prestador vê só o próprio.
  const drv = t.actor([]); t.dir.setDriver(t.tenant, drv.userId, s);
  assert.deepEqual(await listIds(t.svc, drv), { ids: [s], total: 1 });
});

test("T-05-volta-post-motorista: POST de motorista (nulo e não nulo) sem e com array → 403, nada criado", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const own = await t.supplier("Proprio");
  for (const supplierId of [null, own]) {
    const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }, { type: "BRANCH", resourceId: b }]);
    t.dir.setDriver(t.tenant, ctx.userId, supplierId);
    const before = t.repo.memoryRows().suppliers.size;
    await assert.rejects(() => t.svc.create(ctx, { name: `M-${supplierId}` }), isErr(403));
    await assert.rejects(() => t.svc.create(ctx, { name: `M2-${supplierId}`, accessScopes: [{ type: "BRANCH", resourceId: b }] }), isErr(403));
    assert.equal(t.repo.memoryRows().suppliers.size, before);
  }
});

// ── Escrita (468 + VOLTA §8) ────────────────────────────────────────────────────────────────────

test("T-05-escrita-post-restrito: omitido e [] → 422 access_scope_required sem criar; ≥1 vínculo → criado, GET visível", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  const before = t.repo.memoryRows().suppliers.size;
  await assert.rejects(() => t.svc.create(ctx, { name: "Omitido" }), isErr(422, "access_scope_required"));
  await assert.rejects(() => t.svc.create(ctx, { name: "Vazio", accessScopes: [] }), isErr(422, "access_scope_required"));
  assert.equal(t.repo.memoryRows().suppliers.size, before);
  const created = await t.svc.create(ctx, { name: "Ok", document: "111", phone: "11", accessScopes: [{ type: "BRANCH", resourceId: b }] });
  assert.deepEqual(created.accessScopes, [{ type: "BRANCH", resourceId: b }]);
  assert.equal((await t.svc.get(ctx, created.id)).id, created.id);
});

test("T-05-escrita-patch-invisivel: PATCH com array permitido + nome em invisível → 404, nada muda", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const s = await t.supplier("Invisivel");
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  const before = t.snapshot(s);
  await assert.rejects(() => t.svc.update(ctx, s, { name: "Capturado", accessScopes: [{ type: "BRANCH", resourceId: b }] }), isErr(404));
  assert.equal(t.snapshot(s), before);
});

test("T-05-volta-patch-comum-restrito: sem array, PATCH nome/documento em invisível → 404 sem mudança; visível → 200 com vínculos preservados", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const inv = await t.supplier("Inv", [{ type: "BRANCH", resourceId: b2 }]);
  const vis = await t.supplier("Vis", [{ type: "BRANCH", resourceId: b }, { type: "BRANCH", resourceId: b2 }]);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  const before = t.snapshot(inv);
  await assert.rejects(() => t.svc.update(ctx, inv, { name: "X", document: "999" }), isErr(404));
  assert.equal(t.snapshot(inv), before);
  const linksBefore = JSON.stringify(t.repo.linksForTests(vis));
  const updated = await t.svc.update(ctx, vis, { name: "Vis2" });
  assert.equal(updated.name, "Vis2");
  assert.equal(JSON.stringify(t.repo.linksForTests(vis)), linksBefore);
});

test("T-05-volta-patch-comum-motorista: motorista com update+ORGANIZATION, PATCH sem array em alheio → 404; próprio → 200 accessScopes []", async () => {
  const t = setup();
  const own = await t.supplier("Proprio");
  const other = await t.supplier("Alheio");
  const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }]);
  t.dir.setDriver(t.tenant, ctx.userId, own);
  const before = t.snapshot(other);
  await assert.rejects(() => t.svc.update(ctx, other, { name: "Capturado" }), isErr(404));
  assert.equal(t.snapshot(other), before);
  const updated = await t.svc.update(ctx, own, { phone: "11" });
  assert.deepEqual(updated.accessScopes, []);
});

test("T-05-volta-inativar: restrito e motorista, invisível + is_active=false e (separado) status → 404 sem mudança; visível positivo", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const inv = await t.supplier("Inv");
  const vis = await t.supplier("Vis", [{ type: "BRANCH", resourceId: b }]);
  const restrito = t.actor([{ type: "BRANCH", resourceId: b }]);
  const motorista = t.actor([{ type: "ORGANIZATION", resourceId: null }]); t.dir.setDriver(t.tenant, motorista.userId, vis);
  for (const ctx of [restrito, motorista]) {
    for (const body of [{ is_active: false }, { status: "inactive" }]) {
      const before = t.snapshot(inv);
      await assert.rejects(() => t.svc.update(ctx, inv, body), isErr(404));
      assert.equal(t.snapshot(inv), before);
    }
  }
  assert.equal((await t.svc.update(restrito, vis, { is_active: false })).isActive, false);
});

test("T-05-volta-precedencia: invisível + array proibido → 404; visível + array proibido → 403; motorista próprio + array → 403; outro tenant → 404", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const inv = await t.supplier("Inv");
  const vis = await t.supplier("Vis", [{ type: "BRANCH", resourceId: b }]);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  await assert.rejects(() => t.svc.update(ctx, inv, { accessScopes: [{ type: "BRANCH", resourceId: b2 }] }), isErr(404));
  await assert.rejects(() => t.svc.update(ctx, vis, { accessScopes: [{ type: "BRANCH", resourceId: b2 }] }), isErr(403, "access_scope_forbidden"));
  const drv = t.actor([{ type: "ORGANIZATION", resourceId: null }]); t.dir.setDriver(t.tenant, drv.userId, vis);
  await assert.rejects(() => t.svc.update(drv, vis, { accessScopes: [] }), isErr(403));
  const other = await t.supplier("Outro", [], randomUUID());
  await assert.rejects(() => t.svc.update(t.org, other, { name: "x" }), isErr(404));
  await assert.rejects(() => t.svc.update(ctx, inv, { accessScopes: "x" }), isErr(400, "invalid_access_scopes"));
});

test("T-05-escrita-preserva-fora: restrito B1 com B1/B2 ativos e Y2 inativo; PATCH [] + nome desativa B1, preserva B2/Y2; GET posterior 404", async () => {
  const t = setup();
  const b1 = t.target("BRANCH"); const b2 = t.target("BRANCH"); const y2 = t.target("YARD");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }, { type: "YARD", resourceId: y2, active: false }]);
  const outsideBefore = t.repo.linksForTests(s).filter((l) => l.resourceId !== b1);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b1 }]);
  const updated = await t.svc.update(ctx, s, { name: "S2", accessScopes: [] });
  assert.deepEqual(updated.accessScopes, []);
  const after = t.repo.linksForTests(s);
  assert.equal(after.find((l) => l.resourceId === b1)!.isActive, false);
  assert.deepEqual(after.filter((l) => l.resourceId !== b1), outsideBefore);
  await assert.rejects(() => t.svc.get(ctx, s), isErr(404));
});

test("T-05-escrita-fora-payload: array mistura permitido e proibido + nome → 403, nada muda; POST idem nada criado", async () => {
  const t = setup();
  const b1 = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b1 }]);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b1 }]);
  const before = t.snapshot(s);
  const mixed = [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }];
  await assert.rejects(() => t.svc.update(ctx, s, { name: "Z", accessScopes: mixed }), isErr(403));
  assert.equal(t.snapshot(s), before);
  const n = t.repo.memoryRows().suppliers.size;
  await assert.rejects(() => t.svc.create(ctx, { name: "Novo", document: "11", phone: "11", accessScopes: mixed }), isErr(403));
  assert.equal(t.repo.memoryRows().suppliers.size, n);
});

test("T-05-escrita-dimensoes: BRANCH/YARD autorizam o próprio alvo e recusam alvo distinto; AUTHORITY sozinho não basta (422); TEAM/vazio não são organização", async () => {
  const t = setup();
  for (const type of ["BRANCH", "YARD"] as const) {
    const mine = t.target(type); const other = t.target(type);
    const ctx = t.actor([{ type, resourceId: mine }]);
    const created = await t.svc.create(ctx, { name: `D-${type}`, document: "11", phone: "11", accessScopes: [{ type, resourceId: mine }] });
    assert.deepEqual(created.accessScopes, [{ type, resourceId: mine }]);
    await assert.rejects(() => t.svc.create(ctx, { name: `X-${type}`, document: "11", phone: "11", accessScopes: [{ type, resourceId: other }] }), isErr(403));
  }
  // #1182: vínculo só de órgão não basta — o prestador precisa de ao menos um pátio ou filial.
  const authority = t.target("AUTHORITY");
  const ctxAuthority = t.actor([{ type: "AUTHORITY", resourceId: authority }]);
  await assert.rejects(
    () => t.svc.create(ctxAuthority, { name: "D-AUTHORITY", document: "11", phone: "11", accessScopes: [{ type: "AUTHORITY", resourceId: authority }] }),
    isErr(422, "access_scope_requires_yard_or_branch"),
  );
  const team = t.actor([{ type: "TEAM", resourceId: randomUUID() }]);
  await assert.rejects(() => t.svc.create(team, { name: "Team" }), isErr(422));
});

test("T-05-escrita-sem-inferencia: BRANCH B não gere YARD Y (Y.branch=B), nem YARD Y gere B → 403 e nada muda", async () => {
  const t = setup();
  const b = t.target("BRANCH"); const y = randomUUID(); t.dir.registerYard(t.tenant, y, b);
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b }]);
  const ctxB = t.actor([{ type: "BRANCH", resourceId: b }]);
  const before = t.snapshot(s);
  await assert.rejects(() => t.svc.update(ctxB, s, { accessScopes: [{ type: "BRANCH", resourceId: b }, { type: "YARD", resourceId: y }] }), isErr(403));
  assert.equal(t.snapshot(s), before);
  const sy = await t.supplier("SY", [{ type: "YARD", resourceId: y }]);
  const ctxY = t.actor([{ type: "YARD", resourceId: y }]);
  await assert.rejects(() => t.svc.update(ctxY, sy, { accessScopes: [{ type: "YARD", resourceId: y }, { type: "BRANCH", resourceId: b }] }), isErr(403));
  // Positivo correspondente.
  assert.deepEqual((await t.svc.update(ctxB, s, { accessScopes: [{ type: "BRANCH", resourceId: b }] })).accessScopes, [{ type: "BRANCH", resourceId: b }]);
});

test("T-05-escrita-organizacao-total e T-05-escrita-reativa-id: ORGANIZATION substitui o conjunto, [] desativa todos, reativar mantém IDs", async () => {
  const t = setup();
  const b1 = t.target("BRANCH"); const b2 = t.target("BRANCH"); const y = t.target("YARD"); const p = t.target("AUTHORITY");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }, { type: "YARD", resourceId: y }]);
  const ids = new Map(t.repo.linksForTests(s).map((l) => [l.resourceId, l.id]));
  const r1 = await t.svc.update(t.org, s, { accessScopes: [{ type: "AUTHORITY", resourceId: p }, { type: "YARD", resourceId: y }] });
  assert.deepEqual(r1.accessScopes.map((x) => x.resourceId).sort(), [p, y].sort());
  // Retirar o último pátio/filial (vazio ou só autoridade) é recusado e nada muda.
  for (const accessScopes of [[], [{ type: "AUTHORITY", resourceId: p }]]) {
    await assert.rejects(() => t.svc.update(t.org, s, { accessScopes }), isErr(422, "access_scope_requires_yard_or_branch"));
  }
  assert.equal(t.repo.linksForTests(s).filter((l) => l.isActive).length, 2);
  await t.svc.update(t.org, s, { accessScopes: [{ type: "BRANCH", resourceId: b1 }] });
  await t.svc.update(t.org, s, { accessScopes: [{ type: "BRANCH", resourceId: b1 }] });
  const links = t.repo.linksForTests(s);
  assert.equal(links.length, 4);
  assert.equal(links.find((l) => l.resourceId === b1)!.id, ids.get(b1));
  assert.equal(links.find((l) => l.resourceId === b1)!.isActive, true);
  // Sem ORGANIZATION não há substituição global.
  const ctx = t.actor([{ type: "BRANCH", resourceId: b1 }]);
  await t.svc.update(t.org, s, { accessScopes: [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }] });
  await t.svc.update(ctx, s, { accessScopes: [{ type: "BRANCH", resourceId: b1 }] });
  assert.equal(t.repo.linksForTests(s).find((l) => l.resourceId === b2)!.isActive, true);
});

test("T-05-escrita-omissao: PATCH sem campo preserva todos os vínculos; null é 400; POST organizacional omitido/[] agora 422 (CA-F12-4)", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b }]);
  const links = JSON.stringify(t.repo.linksForTests(s));
  await t.svc.update(t.org, s, { name: "S2" });
  assert.equal(JSON.stringify(t.repo.linksForTests(s)), links);
  await assert.rejects(() => t.svc.update(t.org, s, { accessScopes: null }), isErr(400, "invalid_access_scopes"));
  // CA-F12-4: escopo obrigatório para QUALQUER autor. Organização-inteira omitido/[] não cria mais sem vínculo.
  const before = t.repo.memoryRows().suppliers.size;
  await assert.rejects(() => t.svc.create(t.org, { name: "O1", document: "1", phone: "1" }), isErr(422, "access_scope_required"));
  await assert.rejects(() => t.svc.create(t.org, { name: "O2", document: "2", phone: "2", accessScopes: [] }), isErr(422, "access_scope_required"));
  assert.equal(t.repo.memoryRows().suppliers.size, before);
});

test("T-05-escrita-formato: não array, tipo proibido, UUID inválido, campo extra, duplicata com caixa diferente → 400 antes de alterar", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const s = await t.supplier("S");
  const before = t.snapshot(s);
  for (const accessScopes of [
    {}, "x", [{ type: "TEAM", resourceId: b }], [{ type: "ORGANIZATION", resourceId: b }], [{ type: "BRANCH", resourceId: "nao-uuid" }],
    [{ type: "BRANCH", resourceId: b, isActive: true }], [{ type: "BRANCH", resourceId: b }, { type: "BRANCH", resourceId: b.toUpperCase() }],
  ]) {
    await assert.rejects(() => t.svc.update(t.org, s, { name: "Mudou", accessScopes }), isErr(400, "invalid_access_scopes"));
  }
  assert.equal(t.snapshot(s), before);
});

test("T-05-escrita-tenant-alvo: ORGANIZATION com alvo inexistente/outro tenant → mesmo 404; restrito fora do alcance → 403 independente da existência", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b }]);
  const bOther = t.target("BRANCH", randomUUID());
  for (const resourceId of [randomUUID(), bOther]) {
    await assert.rejects(() => t.svc.update(t.org, s, { accessScopes: [{ type: "BRANCH", resourceId }] }), isErr(404, "access_scope_target_not_found"));
  }
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  for (const resourceId of [randomUUID(), bOther]) {
    await assert.rejects(() => t.svc.update(ctx, s, { accessScopes: [{ type: "BRANCH", resourceId }] }), isErr(403));
  }
});

test("T-05-escrita-dto: restrito não vê vínculo externo; ORGANIZATION vê todos ativos; motorista []", async () => {
  const t = setup();
  const b1 = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }]);
  assert.deepEqual((await t.svc.get(t.actor([{ type: "BRANCH", resourceId: b1 }]), s)).accessScopes, [{ type: "BRANCH", resourceId: b1 }]);
  assert.equal((await t.svc.get(t.org, s)).accessScopes!.length, 2);
  const drv = t.actor([]); t.dir.setDriver(t.tenant, drv.userId, s);
  assert.deepEqual((await t.svc.get(drv, s)).accessScopes, []);
});

test("T-05-escrita-motorista: motorista com ORGANIZATION envia array no PATCH do próprio → 403, nada muda", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const own = await t.supplier("Proprio", [{ type: "BRANCH", resourceId: b }]);
  const ctx = t.actor([{ type: "ORGANIZATION", resourceId: null }]); t.dir.setDriver(t.tenant, ctx.userId, own);
  const before = t.snapshot(own);
  await assert.rejects(() => t.svc.update(ctx, own, { name: "X", accessScopes: [{ type: "BRANCH", resourceId: b }] }), isErr(403));
  assert.equal(t.snapshot(own), before);
});

test("T-05-escrita-atomicidade (memória): falha injetada após a 1ª escrita de vínculo → erro e snapshot integral", async () => {
  const t = setup();
  const b1 = t.target("BRANCH"); const b2 = t.target("BRANCH");
  const s = await t.supplier("S", [{ type: "BRANCH", resourceId: b1 }]);
  const failing = createMemorySupplierService({ afterFirstScopeWrite: async () => { throw new Error("falha-injetada"); } });
  const before = t.snapshot(s);
  await assert.rejects(() => failing.update(t.org, s, { name: "Z", accessScopes: [{ type: "BRANCH", resourceId: b2 }] }), /falha-injetada/);
  assert.equal(t.snapshot(s), before);
  const n = t.repo.memoryRows().suppliers.size;
  await assert.rejects(() => failing.create(t.org, { name: "Novo", document: "11", phone: "11", accessScopes: [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }] }), /falha-injetada/);
  assert.equal(t.repo.memoryRows().suppliers.size, n);
});

// ── Consumidores (VOLTA §4) ──────────────────────────────────────────────────────────────────────

test("T-05-volta-titulos-consumidor (ponte, memória): ID invisível não existe; documento reusa só o visível; cadastro rápido restrito → 422 sem escrita", async () => {
  const t = setup();
  const b = t.target("BRANCH");
  const vis = await t.supplier("Vis", [{ type: "BRANCH", resourceId: b }]);
  const inv = await t.supplier("Inv");
  await t.svc.update(t.org, vis, { document: "111" });
  await t.svc.update(t.org, inv, { document: "111" });
  const inv2 = await t.supplier("Inv2");
  await t.svc.update(t.org, inv2, { document: "222" });
  const bridge = new RepoPartyBridge(new InMemoryCustomerRepository(), t.repo);
  const ctx = t.actor([{ type: "BRANCH", resourceId: b }]);
  assert.equal(await bridge.exists(ctx, "supplier", inv), false);
  assert.equal(await bridge.exists(ctx, "supplier", vis), true);
  const reused = await bridge.resolveOrCreate(ctx, "supplier", { name: "Qualquer", document: "111" });
  assert.equal(reused.id, vis); assert.equal(reused.created, false);
  const n = t.repo.memoryRows().suppliers.size;
  await assert.rejects(() => bridge.resolveOrCreate(ctx, "supplier", { name: "Novo", document: "222" }), isErr(422, "access_scope_required"));
  assert.equal(t.repo.memoryRows().suppliers.size, n);
  // Fornecedor novo nasce completo também pela ponte, mesmo para a organização inteira.
  await assert.rejects(() => bridge.resolveOrCreate(t.org, "supplier", { name: "NovoOrg" }), isErr(422, "access_scope_required"));
  const created = await bridge.resolveOrCreate(t.org, "supplier", { name: "NovoOrg", document: "333", phone: "11", accessScopes: [{ type: "BRANCH", resourceId: b }] });
  assert.equal(created.created, true);
  assert.equal(t.repo.linksForTests(created.id).length, 1);
});

// ── Filhos ProviderVehicle/TowDriver (462 §3; MV-B11) ────────────────────────────────────────────

test("T-05-recorte-filial-patio-perfil-filtros (filhos) e T-05-volta-nulos (filhos): filho de prestador invisível ou sem prestador não é enumerado nem lido pelo restrito/motorista; ORGANIZATION vê o histórico", async () => {
  const t = setup();
  const { ProviderVehicleService } = await import("../src/modules/provider-vehicles/provider-vehicle.service.js");
  const { InMemoryProviderVehicleRepository } = await import("../src/modules/provider-vehicles/provider-vehicle.repository.js");
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const { TowDriverService } = await import("../src/modules/tow-drivers/tow-driver.service.js");
  const { InMemoryTowDriverRepository } = await import("../src/modules/tow-drivers/tow-driver.repository.js");
  const tdRepo = new InMemoryTowDriverRepository();
  const td = new TowDriverService(tdRepo);
  const b = t.target("BRANCH");
  const pvRepo = new InMemoryProviderVehicleRepository();
  const pv = new ProviderVehicleService(pvRepo);
  const vis = await t.supplier("Vis", [{ type: "BRANCH", resourceId: b }]);
  const inv = await t.supplier("Inv");
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: t.tenant, branchId: b, name: "Pátio filhos", address: "sint" });
  const vVis = await pv.create(t.org, { plate: "AAA1A11", kind: "RAMPA", supplier_id: vis, yard_id: yard.id, authorized_until: "2099-12-31" });
  const vInv = await pv.create(t.org, { plate: "BBB2B22", kind: "RAMPA", supplier_id: inv, yard_id: yard.id, authorized_until: "2099-12-31" });
  // Legado: reboque sem prestador só existe como carga antiga; a rota de criação não permite mais.
  const vNul = pvRepo.seedLegacyForTests({ tenantId: t.tenant, plate: "CCC3C33", kind: "RAMPA" });
  const dVis = await td.create(t.org, { full_name: "Motorista Vis", supplier_id: vis, yard_id: yard.id });
  const dInv = await td.create(t.org, { full_name: "Motorista Inv", supplier_id: inv, yard_id: yard.id });
  // Sem prestador (cadastro antigo incompleto): só existe por carga/legado — nasce direto no repositório, NUNCA pelo serviço.
  const dNul = await tdRepo.create({ tenantId: t.tenant, fullName: "Motorista Nulo", createdBy: t.org.userId, updatedBy: t.org.userId });
  const ids = (r: { items: readonly { id: string }[]; total: number }) => ({ ids: r.items.map((i) => i.id).sort(), total: r.total });
  const restrito = t.actor([{ type: "BRANCH", resourceId: b }]);
  assert.deepEqual(ids(await pv.list(restrito, {})), { ids: [vVis.id], total: 1 });
  assert.deepEqual(ids(await pv.list(restrito, { supplier_id: inv })), { ids: [], total: 0 });
  assert.deepEqual(ids(await td.list(restrito, {})), { ids: [dVis.id], total: 1 });
  assert.deepEqual(ids(await td.list(restrito, { search: "Motorista" })), { ids: [dVis.id], total: 1 });
  for (const id of [vInv.id, vNul.id]) await assert.rejects(() => pv.get(restrito, id), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
  for (const id of [dInv.id, dNul.id]) await assert.rejects(() => td.get(restrito, id), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
  assert.equal((await pv.get(restrito, vVis.id)).id, vVis.id);
  // Motorista com prestador: só os filhos do próprio; motorista sem prestador: nada.
  const drv = t.actor([{ type: "ORGANIZATION", resourceId: null }]); t.dir.setDriver(t.tenant, drv.userId, inv);
  assert.deepEqual(ids(await pv.list(drv, {})), { ids: [vInv.id], total: 1 });
  const drvNull = t.actor([{ type: "ORGANIZATION", resourceId: null }]); t.dir.setDriver(t.tenant, drvNull.userId, null);
  assert.deepEqual(ids(await td.list(drvNull, {})), { ids: [], total: 0 });
  await assert.rejects(() => td.get(drvNull, dNul.id), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
  // Controle positivo: ORGANIZATION de não motorista vê os três, inclusive o histórico sem prestador.
  assert.deepEqual(ids(await pv.list(t.org, {})), { ids: [vVis.id, vInv.id, vNul.id].sort(), total: 3 });
  assert.deepEqual(ids(await td.list(t.org, {})), { ids: [dVis.id, dInv.id, dNul.id].sort(), total: 3 });
});

// ---------------------------------------------------------------------------------------------
// Rotas reais (app em memória): consumidor do abastecimento e permissão de escrita do vínculo.
// ---------------------------------------------------------------------------------------------

type RouteSeed = {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly orgManagerId: string;
  readonly restrictedManagerId: string;
  readonly viewerId: string;
  readonly branchVisible: string;
  readonly branchOther: string;
};

async function withSupplierRoutes(callback: (seed: RouteSeed) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [
    { createApp },
    { resetFuelLogRuntimeForTests },
    { resetVehicleRuntimeForTests },
    { resetSupplierRuntimeForTests, getMemorySupplierRepositoryForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/fuel-logs/index.js"),
    import("../src/modules/vehicles/index.js"),
    import("../src/modules/suppliers/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetFuelLogRuntimeForTests();
  resetVehicleRuntimeForTests();
  resetSupplierRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = core.createTenant({ name: "Org Rotas M09-03", modules: ["dashboard", "work_orders"] });
  const mk = (name: string, roles: string[]) =>
    core.createUser({ tenantId: tenant.id, name, email: `${randomUUID()}@example.com`, roles });
  const orgManager = mk("Gestor Org", ["manager"]);
  const restrictedManager = store.saveUser({
    id: randomUUID(), tenantId: tenant.id, name: "Gestor Restrito", email: "restrito@example.com",
    roles: ["manager"], branchIds: [], teams: [], status: "active", createdAt: new Date(),
  });
  const viewer = mk("Consulta", ["viewer"]);
  const branchVisible = randomUUID();
  const branchOther = randomUUID();
  const directory = getMemorySupplierRepositoryForTests().accessDirectory;
  directory.registerTarget(tenant.id, "BRANCH", branchVisible);
  directory.registerTarget(tenant.id, "BRANCH", branchOther);
  directory.grant(tenant.id, orgManager.id, { type: "ORGANIZATION", resourceId: null });
  directory.grant(tenant.id, viewer.id, { type: "ORGANIZATION", resourceId: null });
  directory.grant(tenant.id, restrictedManager.id, { type: "BRANCH", resourceId: branchVisible });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as { port: number };
  try {
    await callback({
      baseUrl: `http://127.0.0.1:${address.port}`,
      tenantId: tenant.id,
      orgManagerId: orgManager.id,
      restrictedManagerId: restrictedManager.id,
      viewerId: viewer.id,
      branchVisible,
      branchOther,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFuelLogRuntimeForTests();
    resetVehicleRuntimeForTests();
    resetSupplierRuntimeForTests();
  }
}

async function call(
  seed: RouteSeed,
  userId: string,
  role: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly body: any }> {
  const response = await fetch(`${seed.baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": seed.tenantId, "x-user-id": userId, "x-role": role },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

test("T-05-volta-fuel-consumidor: referência invisível → 400 invalid_supplier_reference sem mudança; visível funciona; leitura não resolve nome invisível", async () => {
  await withSupplierRoutes(async (seed) => {
    const mkSupplier = async (name: string, branch: string) => {
      const res = await call(seed, seed.orgManagerId, "manager", "POST", "/api/v1/suppliers", {
        name,
        document: "123",
        phone: "11",
        accessScopes: [{ type: "BRANCH", resourceId: branch }],
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.data.id as string;
    };
    const visible = await mkSupplier("Posto Visível", seed.branchVisible);
    const hidden = await mkSupplier("Posto Oculto", seed.branchOther);
    const vehicle = await call(seed, seed.orgManagerId, "manager", "POST", "/api/v1/vehicles", { base_yard_id: "00000000-0000-4000-8000-0000000000b1", plate: "MNO9P03", model: "Guincho" });
    assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
    const vehicleId = vehicle.body.data.id as string;
    const base = { vehicle_id: vehicleId, operator_id: seed.restrictedManagerId, station_type: "external", liters: 10, total_value: 50, odometer: 1000 };

    const before = await call(seed, seed.orgManagerId, "manager", "GET", "/api/v1/fuel-logs");
    const denied = await call(seed, seed.restrictedManagerId, "manager", "POST", "/api/v1/fuel-logs", { ...base, supplier_id: hidden });
    assert.equal(denied.status, 400);
    assert.equal(denied.body.error.reason, "invalid_supplier_reference");
    const afterDenied = await call(seed, seed.orgManagerId, "manager", "GET", "/api/v1/fuel-logs");
    assert.equal(afterDenied.body.items.length, before.body.items.length);

    const ok = await call(seed, seed.restrictedManagerId, "manager", "POST", "/api/v1/fuel-logs", { ...base, supplier_id: visible });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.data.supplierId, visible);
    assert.equal(ok.body.data.supplierName, "Posto Visível");
    const logId = ok.body.data.id as string;

    const patchDenied = await call(seed, seed.restrictedManagerId, "manager", "PATCH", `/api/v1/fuel-logs/${logId}`, { supplier_id: hidden });
    assert.equal(patchDenied.status, 400);
    assert.equal(patchDenied.body.error.reason, "invalid_supplier_reference");
    const unchanged = await call(seed, seed.orgManagerId, "manager", "GET", `/api/v1/fuel-logs/${logId}`);
    assert.equal(unchanged.body.data.supplierId, visible);

    const hiddenLog = await call(seed, seed.orgManagerId, "manager", "POST", "/api/v1/fuel-logs", { ...base, odometer: 1200, supplier_id: hidden });
    assert.equal(hiddenLog.status, 201, JSON.stringify(hiddenLog.body));
    const readByOrg = await call(seed, seed.orgManagerId, "manager", "GET", `/api/v1/fuel-logs/${hiddenLog.body.data.id}`);
    assert.equal(readByOrg.body.data.supplierName, "Posto Oculto");
    const readByRestricted = await call(seed, seed.restrictedManagerId, "manager", "GET", `/api/v1/fuel-logs/${hiddenLog.body.data.id}`);
    assert.equal(readByRestricted.status, 200);
    assert.equal(readByRestricted.body.data.supplierName, null);
  });
});

test("T-05-vinculo-escrita-permissao e T-05-escrita-permissoes: sem create/update → 403 e nada muda; read sozinho não escreve; com permissão e escopo positivo POST/PATCH funcionam; GET só exige read", async () => {
  await withSupplierRoutes(async (seed) => {
    const listCount = async () =>
      (await call(seed, seed.orgManagerId, "manager", "GET", "/api/v1/suppliers")).body.items.length as number;
    const n0 = await listCount();
    const postDenied = await call(seed, seed.viewerId, "viewer", "POST", "/api/v1/suppliers", {
      name: "Sem permissão",
      accessScopes: [{ type: "BRANCH", resourceId: seed.branchVisible }],
    });
    assert.equal(postDenied.status, 403);
    assert.equal(await listCount(), n0);

    const created = await call(seed, seed.restrictedManagerId, "manager", "POST", "/api/v1/suppliers", {
      name: "Com permissão",
      document: "123",
      phone: "11",
      accessScopes: [{ type: "BRANCH", resourceId: seed.branchVisible }],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id as string;

    const patchDenied = await call(seed, seed.viewerId, "viewer", "PATCH", `/api/v1/suppliers/${id}`, {
      name: "Alterado sem update",
      accessScopes: [],
    });
    assert.equal(patchDenied.status, 403);
    const readByViewer = await call(seed, seed.viewerId, "viewer", "GET", `/api/v1/suppliers/${id}`);
    assert.equal(readByViewer.status, 200);
    assert.equal(readByViewer.body.data.name, "Com permissão");

    const patched = await call(seed, seed.restrictedManagerId, "manager", "PATCH", `/api/v1/suppliers/${id}`, { name: "Alterado" });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.data.name, "Alterado");
  });
});
