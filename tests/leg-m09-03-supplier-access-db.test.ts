import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaSupplierRepository } from "../src/modules/suppliers/supplier-prisma.repository.js";
import { SupplierService } from "../src/modules/suppliers/supplier.service.js";
import type { SupplierWriteProbes } from "../src/modules/suppliers/supplier-access-scope.repository.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { ProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import { RlsPrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { TowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import { RlsPrismaTowDriverRepository } from "../src/modules/tow-drivers/tow-driver-prisma.repository.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M09-03a-v — o recorte do prestador e a escrita do vínculo contra o Postgres REAL, sob papel
// NOSUPERUSER/NOBYPASSRLS (createEphemeralRole) e RLS FORCE. Serviço, repositório e unidade REAIS.
// Concessões/vínculos de motorista são semeados pelo admin só no ARRANJO (R3); o provisionamento real
// pela rota é o T-05-volta-provisionamento-db, pendente da TRAVA (B-LEG-M09-02 Fatia 1 na main).

const connectionString = process.env.DATABASE_URL;

type Grant = { type: "ORGANIZATION" | "BRANCH" | "YARD" | "TEAM" | "AUTHORITY"; resourceId: string | null };

if (!connectionString) {
  test("B-LEG-M09-03a-v · recorte do prestador exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) await cleanup(admin, tenantIds);
    } finally {
      await admin.$disconnect();
    }
  });

  async function world() {
    role ??= await createEphemeralRole(admin, connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await admin.tenant.create({ data: { name: `Prestador sintético ${suffix}`, slug: `sup-scope-${suffix}` } });
    tenantIds.push(tenant.id);
    const branch = async (tag: string) => (await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${tag}`, code: `F-${tag}-${suffix}` } })).id;
    const yard = async (branchId: string, tag: string) => (await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${tag}`, address: "Endereço sintético" } })).id;
    const profile = async (tag: string) => (await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Autoridade ${tag}-${suffix}`, scope: "MUNICIPAL" } })).id;
    const user = async (grants: Grant[], legacyBranchId?: string): Promise<SupplierActorContext> => {
      const row = await admin.user.create({ data: { tenant_id: tenant.id, name: "Usuário sintético", email: `sup-${randomUUID()}@example.invalid`, branch_id: legacyBranchId ?? null } });
      for (const grant of grants) {
        await admin.userAccessScope.create({
          data: {
            tenant_id: tenant.id, user_id: row.id, scope_type: grant.type, created_by: row.id, updated_by: row.id,
            branch_id: grant.type === "BRANCH" ? grant.resourceId : null,
            yard_id: grant.type === "YARD" ? grant.resourceId : null,
            team_id: grant.type === "TEAM" ? grant.resourceId : null,
            jurisdiction_profile_id: grant.type === "AUTHORITY" ? grant.resourceId : null,
          },
        });
      }
      return { tenantId: tenant.id, userId: row.id, roles: ["manager"], permissions: ["suppliers:read", "suppliers:create", "suppliers:update"] };
    };
    const driver = async (ctx: SupplierActorContext, supplierId: string | null) => {
      await admin.towDriver.create({ data: { tenant_id: tenant.id, user_id: ctx.userId, supplier_id: supplierId, full_name: "Motorista sintético", is_active: true } });
    };
    const org = await user([{ type: "ORGANIZATION", resourceId: null }]);
    const service = (probes: SupplierWriteProbes = {}) => new SupplierService(new RlsPrismaSupplierRepository(role!.client), probes);
    const svc = service();
    // CA-F12-4: semente de ARRANJO (ex.: "Sem vínculo"/"Inv"/"Só órgão"), sempre direto no banco — nunca pela
    // rota, para não depender das regras de completude da criação (documento+contato+≥1 pátio/filial).
    const supplier = async (name: string, links: { type: "BRANCH" | "YARD" | "AUTHORITY"; resourceId: string }[] = []) => {
      const created = await admin.supplier.create({ data: { tenant_id: tenant.id, name, status: "active" } });
      for (const link of links) {
        await admin.supplierAccessScope.create({
          data: {
            tenant_id: tenant.id,
            supplier_id: created.id,
            scope_type: link.type,
            branch_id: link.type === "BRANCH" ? link.resourceId : null,
            yard_id: link.type === "YARD" ? link.resourceId : null,
            jurisdiction_profile_id: link.type === "AUTHORITY" ? link.resourceId : null,
            is_active: true,
            created_by: org.userId,
            updated_by: org.userId,
          },
        });
      }
      return created.id;
    };
    const links = async (supplierId: string) =>
      (await admin.supplierAccessScope.findMany({ where: { tenant_id: tenant.id, supplier_id: supplierId }, orderBy: { created_at: "asc" } }))
        .map((row) => ({ id: row.id, type: row.scope_type, resourceId: row.branch_id ?? row.yard_id ?? row.jurisdiction_profile_id, isActive: row.is_active }));
    const snapshot = async (supplierId: string) => JSON.stringify({
      s: await admin.supplier.findUnique({ where: { id: supplierId } }),
      l: (await links(supplierId)).sort((a, b) => a.id.localeCompare(b.id)),
    });
    return { tenantId: tenant.id, branch, yard, profile, user, driver, org, service, svc, supplier, links, snapshot };
  }

  const isErr = (status: number, reason?: string) => (e: unknown) =>
    e instanceof SupplierError && e.statusCode === status && (reason === undefined || e.reason === reason);
  const ids = async (svc: SupplierService, ctx: SupplierActorContext, query: Record<string, unknown> = {}) => {
    const r = await svc.list(ctx, { limit: 100, ...query });
    return { ids: r.items.map((i) => i.id).sort(), total: r.total };
  };

  test("T-05-rls-tres-tenants (-db): três organizações, recorte por dimensão e sem inferência (papel sem bypass)", async () => {
    const [w1, w2, w3] = [await world(), await world(), await world()];
    const b = await w1.branch("b"); const b2 = await w1.branch("b2");
    const y = await w1.yard(b2, "y"); const p = await w1.profile("p");
    const sB = await w1.supplier("SB", [{ type: "BRANCH", resourceId: b }]);
    const sY = await w1.supplier("SY", [{ type: "YARD", resourceId: y }]);
    const sP = await w1.supplier("SP", [{ type: "AUTHORITY", resourceId: p }]);
    await w1.supplier("Sem vínculo");
    const o2 = await w2.supplier("Outro tenant 2");
    await w3.supplier("Outro tenant 3");
    assert.deepEqual(await ids(w1.svc, await w1.user([{ type: "BRANCH", resourceId: b }])), { ids: [sB], total: 1 });
    assert.deepEqual(await ids(w1.svc, await w1.user([{ type: "YARD", resourceId: y }])), { ids: [sY], total: 1 });
    assert.deepEqual(await ids(w1.svc, await w1.user([{ type: "AUTHORITY", resourceId: p }])), { ids: [sP], total: 1 });
    // Q-VOLTA-01 = A: BRANCH b2 explícita deriva o pátio y na LEITURA; YARD y não deriva a filial.
    assert.deepEqual(await ids(w1.svc, await w1.user([{ type: "BRANCH", resourceId: b2 }])), { ids: [sY], total: 1 });
    assert.deepEqual(await ids(w1.svc, await w1.user([])), { ids: [], total: 0 });
    assert.equal((await ids(w1.svc, w1.org)).total, 4);
    await assert.rejects(() => w1.svc.get(w1.org, o2), isErr(404));
    assert.deepEqual(await ids(w1.svc, w1.org, { tenant_id: w2.tenantId }), await ids(w1.svc, w1.org));
  });

  test("T-05-volta-leitura-legada (-db): sem concessão + User.branch_id=B vê B e pátio derivado; C não; persistida vence", async () => {
    const w = await world();
    const b = await w.branch("b"); const c = await w.branch("c"); const y = await w.yard(b, "y");
    const s1 = await w.supplier("S1", [{ type: "BRANCH", resourceId: b }]);
    const s2 = await w.supplier("S2", [{ type: "YARD", resourceId: y }]);
    const s3 = await w.supplier("S3", [{ type: "BRANCH", resourceId: c }]);
    const legacy = await w.user([], b);
    assert.deepEqual(await ids(w.svc, legacy), { ids: [s1, s2].sort(), total: 2 });
    await assert.rejects(() => w.svc.get(legacy, s3), isErr(404));
    const persisted = await w.user([{ type: "BRANCH", resourceId: c }], b);
    assert.deepEqual(await ids(w.svc, persisted), { ids: [s3], total: 1 });
    // A herança legada NÃO dá alçada de escrita do vínculo.
    await assert.rejects(() => w.svc.update(legacy, s1, { accessScopes: [{ type: "BRANCH", resourceId: b }] }), isErr(403));
    assert.equal((await w.links(s1)).length, 1);
  });

  test("T-05-volta-nulos e T-05-volta-post-motorista (-db): motorista nulo não vê nada; motorista não cria", async () => {
    const w = await world();
    const b = await w.branch("b");
    const own = await w.supplier("Próprio", [{ type: "BRANCH", resourceId: b }]);
    const other = await w.supplier("Outro", [{ type: "BRANCH", resourceId: b }]);
    const nulo = await w.user([{ type: "ORGANIZATION", resourceId: null }]);
    await w.driver(nulo, null);
    assert.deepEqual(await ids(w.svc, nulo), { ids: [], total: 0 });
    await assert.rejects(() => w.svc.get(nulo, own), isErr(404));
    const before = await w.snapshot(own);
    await assert.rejects(() => w.svc.update(nulo, own, { name: "X" }), isErr(404));
    assert.equal(await w.snapshot(own), before);
    await assert.rejects(() => w.svc.create(nulo, { name: "Novo nulo" }), isErr(403));
    const motorista = await w.user([{ type: "ORGANIZATION", resourceId: null }, { type: "BRANCH", resourceId: b }]);
    await w.driver(motorista, own);
    assert.deepEqual(await ids(w.svc, motorista), { ids: [own], total: 1 });
    await assert.rejects(() => w.svc.get(motorista, other), isErr(404));
    await assert.rejects(() => w.svc.create(motorista, { name: "Novo mot", accessScopes: [{ type: "BRANCH", resourceId: b }] }), isErr(403));
    assert.equal(await admin.supplier.count({ where: { tenant_id: w.tenantId, name: { in: ["Novo nulo", "Novo mot"] } } }), 0);
    await assert.rejects(() => w.svc.update(motorista, own, { accessScopes: [] }), isErr(403));
  });

  test("T-05-escrita-* (-db): POST restrito 422; preserva fora; reativa mesmo ID; alvo de outro tenant 404; invisível 404; sem inferência na escrita", async () => {
    const w = await world(); const wOther = await world();
    const b1 = await w.branch("b1"); const b2 = await w.branch("b2"); const bOther = await wOther.branch("bo");
    const restrito = await w.user([{ type: "BRANCH", resourceId: b1 }]);
    await assert.rejects(() => w.svc.create(restrito, { name: "Sem escopo" }), isErr(422, "access_scope_required"));
    assert.equal(await admin.supplier.count({ where: { tenant_id: w.tenantId, name: "Sem escopo" } }), 0);
    const s = await w.supplier("S", [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }]);
    const b1Id = (await w.links(s)).find((l) => l.resourceId === b1)!.id;
    const updated = await w.svc.update(restrito, s, { name: "S2", accessScopes: [] });
    assert.deepEqual(updated.accessScopes, []);
    const after1 = await w.links(s);
    assert.equal(after1.find((l) => l.resourceId === b1)!.isActive, false);
    assert.equal(after1.find((l) => l.resourceId === b2)!.isActive, true);
    await assert.rejects(() => w.svc.get(restrito, s), isErr(404));
    await w.svc.update(w.org, s, { accessScopes: [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }] });
    const after2 = await w.links(s);
    assert.equal(after2.length, 2);
    assert.equal(after2.find((l) => l.resourceId === b1)!.id, b1Id);
    await assert.rejects(() => w.svc.update(w.org, s, { accessScopes: [{ type: "BRANCH", resourceId: bOther }] }), isErr(404, "access_scope_target_not_found"));
    await assert.rejects(() => w.svc.update(w.org, s, { accessScopes: [{ type: "BRANCH", resourceId: randomUUID() }] }), isErr(404, "access_scope_target_not_found"));
    const inv = await w.supplier("Invisível");
    const before = await w.snapshot(inv);
    await assert.rejects(() => w.svc.update(restrito, inv, { name: "Capturado", accessScopes: [{ type: "BRANCH", resourceId: b1 }] }), isErr(404));
    await assert.rejects(() => w.svc.update(restrito, inv, { is_active: false }), isErr(404));
    assert.equal(await w.snapshot(inv), before);
    // T-05-escrita-sem-inferencia (-db): a alçada de ESCRITA é só explícita — BRANCH b1 não gere o pátio
    // derivado de b1, embora o leitor canônico o mostre na leitura (Q-VOLTA-01 = A).
    const yDerived = await w.yard(b1, "yd");
    const sv = await w.supplier("Visível b1", [{ type: "BRANCH", resourceId: b1 }]);
    const beforeSv = await w.snapshot(sv);
    await assert.rejects(() => w.svc.update(restrito, sv, { accessScopes: [{ type: "BRANCH", resourceId: b1 }, { type: "YARD", resourceId: yDerived }] }), isErr(403));
    assert.equal(await w.snapshot(sv), beforeSv);
    const audit = await admin.auditLog.count({ where: { tenant_id: w.tenantId, action: "supplier.access_scopes_reconciled", entity_id: s } });
    assert.ok(audit >= 2, "toda reconciliação deixa trilha de auditoria");
  });

  test("T-05-escrita-atomicidade-post-db e T-05-escrita-atomicidade-patch-db: falha após a 1ª escrita de vínculo → nada persiste", async () => {
    const w = await world();
    const b1 = await w.branch("b1"); const b2 = await w.branch("b2");
    const s = await w.supplier("S", [{ type: "BRANCH", resourceId: b1 }]);
    const failing = w.service({ afterFirstScopeWrite: async () => { throw new Error("falha-injetada"); } });
    const before = await w.snapshot(s);
    await assert.rejects(() => failing.update(w.org, s, { name: "Mudou", accessScopes: [{ type: "BRANCH", resourceId: b2 }] }), /falha-injetada/);
    assert.equal(await w.snapshot(s), before);
    await assert.rejects(() => failing.create(w.org, { name: "Novo atômico", document: "12345678901", phone: "1123456789", accessScopes: [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }] }), /falha-injetada/);
    assert.equal(await admin.supplier.count({ where: { tenant_id: w.tenantId, name: "Novo atômico" } }), 0);
    assert.equal(await admin.supplierAccessScope.count({ where: { tenant_id: w.tenantId, supplier: { name: "Novo atômico" } } }), 0);
  });

  test("T-05-escrita-lock-pai-db, T-05-escrita-lock-pai-foto-nova-db e T-05-escrita-dois-gestores-db: o 2º escritor espera a trava e lê a foto nova", async () => {
    const w = await world();
    const b1 = await w.branch("b1"); const b2 = await w.branch("b2");
    // O pai é visível aos dois gestores (vínculo b2); os dois pedem b1 novo ao mesmo tempo.
    const s = await w.supplier("S", [{ type: "BRANCH", resourceId: b2 }]);
    const gestorA = await w.user([{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }]);
    const gestorB = await w.user([{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }]);

    let releaseA!: () => void;
    const holdA = new Promise<void>((resolve) => { releaseA = resolve; });
    let aHolding!: () => void;
    const aIsHolding = new Promise<void>((resolve) => { aHolding = resolve; });
    const writerA = w.service({ afterFirstScopeWrite: async () => { aHolding(); await holdA; } });
    const writerB = w.service();
    const desired = [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }];
    const pA = writerA.update(gestorA, s, { accessScopes: desired });
    await aIsHolding;
    const pB = writerB.update(gestorB, s, { accessScopes: desired });
    // Barreira causal: o 2º escritor tem de estar ESPERANDO uma trava (sem relógio).
    for (let attempt = 0; ; attempt += 1) {
      const [row] = await admin.$queryRawUnsafe<Array<{ waiting: number }>>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'`, role!.roleName,
      );
      if (row!.waiting >= 1) break;
      assert.ok(attempt < 20_000, "o 2º escritor nunca chegou a esperar a trava");
    }
    releaseA();
    const [rA, rB] = await Promise.allSettled([pA, pB]);
    assert.equal(rA.status, "fulfilled", String((rA as PromiseRejectedResult).reason));
    assert.equal(rB.status, "fulfilled", `o 2º escritor tem de ler a foto NOVA depois da trava: ${String((rB as PromiseRejectedResult).reason)}`);
    const final = await w.links(s);
    assert.equal(final.filter((l) => l.resourceId === b1).length, 1);
    assert.ok(final.every((l) => l.isActive));
  });

  test("T-05-escrita-sobreposicao-db: escritores com alcances sobrepostos compõem em série (C_depois = (C_antes − M) ∪ P)", async () => {
    const w = await world();
    const b1 = await w.branch("b1"); const b2 = await w.branch("b2");
    const s = await w.supplier("S", [{ type: "BRANCH", resourceId: b1 }, { type: "BRANCH", resourceId: b2 }]);
    const gA = await w.user([{ type: "BRANCH", resourceId: b1 }]);
    const gB = await w.user([{ type: "BRANCH", resourceId: b2 }]);
    await Promise.all([w.svc.update(gA, s, { accessScopes: [] }), w.service().update(gB, s, { accessScopes: [{ type: "BRANCH", resourceId: b2 }] })]);
    const final = await w.links(s);
    assert.equal(final.find((l) => l.resourceId === b1)!.isActive, false);
    assert.equal(final.find((l) => l.resourceId === b2)!.isActive, true);
  });

  test("T-05-recorte-filial-patio-perfil-filtros (-db, filhos): ProviderVehicle/TowDriver de prestador invisível ou nulo não são enumerados nem lidos", async () => {
    const w = await world();
    const b = await w.branch("b");
    const y = await w.yard(b, "filhos");
    const vis = await w.supplier("Vis", [{ type: "BRANCH", resourceId: b }]);
    const inv = await w.supplier("Inv");
    const pv = new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(role!.client), undefined, new RlsUserAccessScopeRepository(role!.client), new RlsYardBranchReader(role!.client));
    const td = new TowDriverService(new RlsPrismaTowDriverRepository(role!.client), undefined, undefined, undefined, new RlsUserAccessScopeRepository(role!.client), new RlsYardBranchReader(role!.client));
    const mkPlate = (prefix: string) => `${prefix}${randomUUID().slice(0, 6)}`.toUpperCase().replace(/[^A-Z0-9]/g, "A");
    const vVis = await pv.create(w.org, { plate: mkPlate("V"), kind: "RAMPA", supplier_id: vis, yard_id: y, authorized_until: "2099-12-31" });
    const vInv = await pv.create(w.org, { plate: mkPlate("I"), kind: "RAMPA", supplier_id: inv, yard_id: y, authorized_until: "2099-12-31" });
    // Legado sem prestador: só existe como carga antiga — a rota exige fornecedor+pátio+validade.
    const vNul = await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: mkPlate("N"), kind: "RAMPA", supplier_id: null, yard_id: null, branch_id: null, authorized_until: null, is_active: true, plate_duplicate_exempt: false } });
    const dVis = await td.create(w.org, { full_name: "Motorista Vis", supplier_id: vis, yard_id: y });
    // Sem prestador (cadastro antigo incompleto): só existe por carga/legado — semeado direto no banco, nunca pelo serviço.
    const dNul = await admin.towDriver.create({ data: { tenant_id: w.tenantId, full_name: "Motorista Nulo", created_by: w.org.userId, updated_by: w.org.userId } });
    const restrito = await w.user([{ type: "BRANCH", resourceId: b }]);
    const listIds = (r: { items: readonly { id: string }[]; total: number }) => ({ ids: r.items.map((i) => i.id).sort(), total: r.total });
    assert.deepEqual(listIds(await pv.list(restrito, {})), { ids: [vVis.id], total: 1 });
    assert.deepEqual(listIds(await pv.list(restrito, { supplier_id: inv })), { ids: [], total: 0 });
    assert.deepEqual(listIds(await td.list(restrito, {})), { ids: [dVis.id], total: 1 });
    for (const id of [vInv.id, vNul.id]) await assert.rejects(() => pv.get(restrito, id), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
    await assert.rejects(() => td.get(restrito, dNul.id), (e: unknown) => (e as { statusCode?: number }).statusCode === 404);
    assert.equal((await pv.get(restrito, vVis.id)).id, vVis.id);
    assert.equal(listIds(await pv.list(w.org, {})).total, 3);
    assert.equal(listIds(await td.list(w.org, {})).total, 2);
  });

  test("T-13-vinculo-check-fk-unique, T-13-vinculo-rls e T-13-vinculo-catalogo-integral (-db)", async () => {
    const w = await world(); const wOther = await world();
    const b = await w.branch("b"); const y = await w.yard(b, "y"); const bOther = await wOther.branch("bo");
    const s = await w.supplier("S");
    const base = { tenant_id: w.tenantId, supplier_id: s, created_by: w.org.userId, updated_by: w.org.userId };
    await assert.rejects(admin.supplierAccessScope.create({ data: { ...base, scope_type: "YARD", branch_id: b } }), /supplier_access_scopes_exact_scope_check|23514|check/i);
    await assert.rejects(admin.supplierAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id: b, yard_id: y } }), /check|23514/i);
    await admin.supplierAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id: b, is_active: false } });
    await assert.rejects(admin.supplierAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id: b } }), /unique|P2002/i, "histórico inativo também ocupa a chave (reativa o mesmo ID)");
    await assert.rejects(admin.supplierAccessScope.create({ data: { ...base, scope_type: "BRANCH", branch_id: bOther } }), /foreign key|P2003|23503/i);
    // RLS: sob a organização A, gravar linha da B falha e ler a B dá zero.
    await assert.rejects(withTenantRls(role!.client, w.tenantId, (tx) => tx.supplierAccessScope.create({ data: { ...base, tenant_id: wOther.tenantId } })));
    const crossRead = await withTenantRls(role!.client, wOther.tenantId, (tx) => tx.supplierAccessScope.count({ where: { tenant_id: w.tenantId } }));
    assert.equal(crossRead, 0);
    const [catalog] = await admin.$queryRawUnsafe<Array<{ check_def: string; branch_idx: string; policy_qual: string; policy_check: string; forced: boolean }>>(
      `SELECT pg_get_constraintdef(c.oid) AS check_def,
              (SELECT indexdef FROM pg_indexes WHERE indexname = 'supplier_access_scopes_branch_key') AS branch_idx,
              (SELECT qual FROM pg_policies WHERE policyname = 'supplier_access_scopes_tenant_isolation') AS policy_qual,
              (SELECT with_check FROM pg_policies WHERE policyname = 'supplier_access_scopes_tenant_isolation') AS policy_check,
              (SELECT relforcerowsecurity FROM pg_class WHERE relname = 'supplier_access_scopes') AS forced
         FROM pg_constraint c WHERE c.conname = 'supplier_access_scopes_exact_scope_check'`,
    );
    const norm = (text: string) => text.replace(/\s+/g, " ").trim();
    assert.equal(
      norm(catalog!.check_def),
      "CHECK ((((scope_type = 'BRANCH'::text) AND (branch_id IS NOT NULL) AND (yard_id IS NULL) AND (jurisdiction_profile_id IS NULL)) OR ((scope_type = 'YARD'::text) AND (branch_id IS NULL) AND (yard_id IS NOT NULL) AND (jurisdiction_profile_id IS NULL)) OR ((scope_type = 'AUTHORITY'::text) AND (branch_id IS NULL) AND (yard_id IS NULL) AND (jurisdiction_profile_id IS NOT NULL))))",
    );
    assert.equal(
      norm(catalog!.branch_idx),
      "CREATE UNIQUE INDEX supplier_access_scopes_branch_key ON public.supplier_access_scopes USING btree (tenant_id, supplier_id, branch_id) WHERE (scope_type = 'BRANCH'::text)",
    );
    assert.equal(norm(catalog!.policy_qual), "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)");
    assert.equal(norm(catalog!.policy_check), norm(catalog!.policy_qual));
    assert.equal(catalog!.forced, true);
  });
}

async function cleanup(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const table of ["audit_logs", "supplier_access_scopes", "tow_drivers", "provider_vehicles", "suppliers", "user_access_scopes", "yards", "jurisdiction_profiles", "branches", "users"]) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
  });
}
