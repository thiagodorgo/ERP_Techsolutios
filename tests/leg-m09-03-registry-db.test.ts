import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { ProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import {
  PROVIDER_VEHICLE_KINDS,
  ProviderVehicleError,
  type ProviderVehicleActorContext,
} from "../src/modules/provider-vehicles/provider-vehicle.types.js";
import {
  PrismaTowDriverRepository,
  RlsPrismaTowDriverRepository,
} from "../src/modules/tow-drivers/tow-driver-prisma.repository.js";
import type { TowDriverRepository } from "../src/modules/tow-drivers/tow-driver.repository.js";
import { TowDriverService, type UserResolver } from "../src/modules/tow-drivers/tow-driver.service.js";
import {
  TowDriverError,
  type LinkUserToTowDriverInput,
  type TowDriver,
  type TowDriverActorContext,
} from "../src/modules/tow-drivers/tow-driver.types.js";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// ---------------------------------------------------------------------------
// B-LEG-M09-03a — Testes de persistência PostgreSQL (D4b reais)
// Executado no job backend-postgres do CI via fixtures/ci-routing
// Serviço + repositório Prisma REAIS sob papel NOSUPERUSER NOBYPASSRLS
// (createEphemeralRole) e RLS FORCE; acesso semeado no arranjo por grant
// ORGANIZATION (nunca INSERT de concessão como prova de provisionamento).
// ---------------------------------------------------------------------------

const MIGRATION = "20261205140000_m09_03_provider_registry";

function isPvErr(statusCode: number, reason?: string) {
  return (e: unknown) =>
    e instanceof ProviderVehicleError &&
    e.statusCode === statusCode &&
    (reason === undefined || e.reason === reason);
}

function isTdErr(statusCode: number, reason?: string) {
  return (e: unknown) =>
    e instanceof TowDriverError &&
    e.statusCode === statusCode &&
    (reason === undefined || e.reason === reason);
}

// Unidade transacional do PRODUTO (withTenantRls + PrismaTowDriverRepository — a mesma
// composição de RlsPrismaTowDriverRepository.linkUserToDriver) com ponto de injeção DEPOIS
// da criação do driver: prova "uma transação só" — erro posterior desfaz o vínculo inteiro.
function repoComFalhaPosCreate(client: PrismaClient, base: RlsPrismaTowDriverRepository): TowDriverRepository {
  return {
    create: (input) => base.create(input),
    list: (input) => base.list(input),
    findById: (tenantId, driverId) => base.findById(tenantId, driverId),
    findVisibleById: (actor, driverId) => base.findVisibleById(actor, driverId),
    findByUserId: (tenantId, userId) => base.findByUserId(tenantId, userId),
    update: (input) => base.update(input),
    linkUserToDriver: (input: LinkUserToTowDriverInput): Promise<TowDriver> =>
      withTenantRls(client, input.tenantId, async (tx) => {
        const driver = await new PrismaTowDriverRepository(tx).linkUserToDriver(input);
        assert.ok(driver.id, "driver criado dentro da transação antes da injeção");
        throw new Error("falha-injetada-pos-create");
      }),
  };
}

if (!process.env.DATABASE_URL) {
  test("B-LEG-M09-03a · testes -db exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  const connectionString = process.env.DATABASE_URL;
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  // Fiação F10a/F10b: chamadas DIRETAS ao repositório Prisma (sem o serviço) declaram o alcance da organização inteira.
  const orgReach = {
    organizationWide: true,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  };
  const orgReadable = { organizationWide: true, branchIds: new Set<string>(), includesGlobal: true };

  after(async () => {
    try {
      if (role) await role.drop();
      if (tenantIds.length > 0) await cleanup(admin, tenantIds);
    } finally {
      await admin.$disconnect();
    }
  });

  async function world() {
    role ??= await createEphemeralRole(admin, connectionString);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
    const tenant = await admin.tenant.create({ data: { name: `Registro sintético ${suffix}`, slug: `reg-db-${suffix.toLowerCase()}` } });
    tenantIds.push(tenant.id);
    const foreignTenant = await admin.tenant.create({ data: { name: `Registro externo ${suffix}`, slug: `reg-db-ext-${suffix.toLowerCase()}` } });
    tenantIds.push(foreignTenant.id);

    const userRow = async (tenantId = tenant.id, status = "active") =>
      admin.user.create({ data: { tenant_id: tenantId, name: "Usuário sintético", email: `reg-${randomUUID()}@example.invalid`, status } });

    const orgUser = await userRow();
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: orgUser.id, scope_type: "ORGANIZATION", created_by: orgUser.id, updated_by: orgUser.id },
    });
    const restrictedUser = await userRow(); // sem concessão e sem vínculo: recorte do pai exclui tudo
    const inactiveUser = await userRow(tenant.id, "inactive");
    const foreignUser = await userRow(foreignTenant.id);

    const supplier = await admin.supplier.create({ data: { tenant_id: tenant.id, name: `Prestador ${suffix}`, created_by: orgUser.id, updated_by: orgUser.id } });
    const supplierB = await admin.supplier.create({ data: { tenant_id: tenant.id, name: `Prestador B ${suffix}`, created_by: orgUser.id, updated_by: orgUser.id } });

    // Cadastros 2412: o reboque agora exige fornecedor + pátio + validade; um pátio sintético por tenant.
    const libBranch = await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial reg ${suffix}`, code: `REG-${suffix}` } });
    const libYard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: libBranch.id, name: `Pátio reg ${suffix}`, address: "Endereço sintético" } });

    const pvPermissions = ["provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update"] as const;
    const tdPermissions = ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"] as const;
    const org: ProviderVehicleActorContext = { tenantId: tenant.id, userId: orgUser.id, roles: ["manager"], permissions: pvPermissions };
    const restricted: ProviderVehicleActorContext = { tenantId: tenant.id, userId: restrictedUser.id, roles: ["manager"], permissions: pvPermissions };
    const orgTd: TowDriverActorContext = { tenantId: tenant.id, userId: orgUser.id, roles: ["manager"], permissions: tdPermissions };
    const restrictedTd: TowDriverActorContext = { tenantId: tenant.id, userId: restrictedUser.id, roles: ["manager"], permissions: tdPermissions };

    // Costura de composição do produto (UserResolver): leitura REAL do banco.
    const resolveUser: UserResolver = async (tenantId, userId) => {
      const row = await admin.user.findFirst({ where: { id: userId, tenant_id: tenantId }, select: { id: true, name: true, status: true } });
      return row ? { id: row.id, name: row.name, status: row.status } : undefined;
    };

    const pvSvc = new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(role.client), undefined, new RlsUserAccessScopeRepository(role.client), new RlsYardBranchReader(role.client));
    const tdBase = new RlsPrismaTowDriverRepository(role.client);
    const tdSvc = new TowDriverService(tdBase, resolveUser, undefined, undefined, new RlsUserAccessScopeRepository(role.client), new RlsYardBranchReader(role.client));
    const tdSvcFalhaPosCreate = new TowDriverService(repoComFalhaPosCreate(role.client, tdBase), resolveUser, undefined, undefined, new RlsUserAccessScopeRepository(role.client), new RlsYardBranchReader(role.client));

    return {
      tenantId: tenant.id,
      foreignTenantId: foreignTenant.id,
      supplierId: supplier.id,
      supplierBId: supplierB.id,
      yardId: libYard.id,
      orgUser,
      restrictedUser,
      inactiveUser,
      foreignUser,
      org,
      restricted,
      orgTd,
      restrictedTd,
      pvSvc,
      tdSvc,
      tdSvcFalhaPosCreate,
      userRow,
      plate: (tag: string) => `R${suffix.slice(0, 4)}${tag}`.toUpperCase(),
    };
  }

  test("T-01-db: ProviderVehicle CRUD via Prisma — POST/GET/PATCH reais, 8 tipos fechados, placa normalizada, duplicada ativa 409, histórico preservado, recorte do pai", async () => {
    const w = await world();

    // POST real: placa normalizada no banco ("abc-1d23" → "ABC1D23").
    const v = await w.pvSvc.create(w.org, { plate: "abc-1d23", kind: "LANCA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    assert.equal(v.plate, "ABC1D23");
    assert.equal(v.kind, "LANCA");
    assert.equal(v.isActive, true);
    const rawVehicle = await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: v.id } });
    assert.equal(rawVehicle?.plate, "ABC1D23");

    // GET real + PATCH real (persistido).
    assert.equal((await w.pvSvc.get(w.org, v.id)).id, v.id);
    const patched = await w.pvSvc.update(w.org, v.id, { kind: "MUNK" });
    assert.equal(patched.kind, "MUNK");
    assert.equal((await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: v.id } }))?.kind, "MUNK");

    // 8 tipos fechados: todos aceitos e persistidos; tipo fora do elenco → 400.
    assert.equal(PROVIDER_VEHICLE_KINDS.length, 8);
    for (let i = 0; i < PROVIDER_VEHICLE_KINDS.length; i += 1) {
      const kind = PROVIDER_VEHICLE_KINDS[i]!;
      const created = await w.pvSvc.create(w.org, { plate: w.plate(`K${i}`), kind, supplier_id: w.supplierBId, yard_id: w.yardId, authorized_until: "2099-12-31" });
      assert.equal(created.kind, kind);
      assert.equal((await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: created.id } }))?.kind, kind);
    }
    await assert.rejects(() => w.pvSvc.create(w.org, { plate: w.plate("X1"), kind: "JET_SKI" }), isPvErr(400));
    await assert.rejects(() => w.pvSvc.create(w.org, { plate: "AB-12", kind: "RAMPA" }), isPvErr(400));

    // Placa ATIVA duplicada → 409 por ORGANIZAÇÃO (o prestador não importa mais).
    await w.pvSvc.create(w.org, { plate: w.plate("DU"), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    await assert.rejects(
      () => w.pvSvc.create(w.org, { plate: w.plate("DU").toLowerCase(), kind: "LANCA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" }),
      isPvErr(409, "duplicate_plate"),
    );
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId, plate: w.plate("DU") } }), 1);
    await assert.rejects(
      () => w.pvSvc.create(w.org, { plate: w.plate("DU"), kind: "LANCA", supplier_id: w.supplierBId, yard_id: w.yardId, authorized_until: "2099-12-31" }),
      isPvErr(409, "duplicate_plate"),
    );

    // Placa única por organização (incluindo INATIVA): inativa + nova ativa com a mesma placa → 409 inactive_plate_duplicate.
    const old = await w.pvSvc.create(w.org, { plate: w.plate("OL"), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    await w.pvSvc.update(w.org, old.id, { is_active: false });
    await assert.rejects(
      () => w.pvSvc.create(w.org, { plate: w.plate("OL"), kind: "LANCA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" }),
      isPvErr(409, "inactive_plate_duplicate"),
    );
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId, plate: w.plate("OL") } }), 1);

    // B-LEG-M09-03a (D345.4): PEND-2 — casos de update com pré-checagem de placa ATIVA duplicada.

    // (i) reativar por PATCH (is_active: true) viatura inativa cuja placa está ATIVA em outra do legado isento → 409.
    const rxPlate = w.plate("RX");
    await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: rxPlate, kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, is_active: false, plate_duplicate_exempt: true } });
    await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: rxPlate, kind: "LANCA", supplier_id: w.supplierId, yard_id: w.yardId, is_active: true, plate_duplicate_exempt: true } });
    const vInactive = await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, plate: rxPlate, is_active: false } });
    await assert.rejects(
      () => w.pvSvc.update(w.org, vInactive.id, { is_active: true }),
      isPvErr(409, "duplicate_plate"),
    );
    // Estado gravado não muda.
    const vInactiveAfter = await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: vInactive.id } });
    assert.equal(vInactiveAfter?.is_active, false);
    assert.equal(vInactiveAfter?.plate, rxPlate);

    // (ii) trocar a placa por PATCH para uma placa ATIVA do mesmo prestador → 409.
    const vSwap = await w.pvSvc.create(w.org, { plate: w.plate("SW"), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    const vTarget = await w.pvSvc.create(w.org, { plate: w.plate("TG"), kind: "MUNK", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    await assert.rejects(
      () => w.pvSvc.update(w.org, vSwap.id, { plate: w.plate("TG") }),
      isPvErr(409, "duplicate_plate"),
    );
    // Estado gravado não muda.
    const vSwapAfter = await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: vSwap.id } });
    assert.equal(vSwapAfter?.plate, w.plate("SW"));

    // (iii) placa é única por ORGANIZAÇÃO, não por prestador: trocar o prestador de uma placa única não conflita.
    const vSP1 = await w.pvSvc.create(w.org, { plate: w.plate("SP"), kind: "RAMPA", supplier_id: w.supplierId, yard_id: w.yardId, authorized_until: "2099-12-31" });
    const vSP1Swapped = await w.pvSvc.update(w.org, vSP1.id, { supplier_id: w.supplierBId });
    assert.equal(vSP1Swapped.supplierId, w.supplierBId);
    const vSP1After = await admin.providerVehicle.findFirst({ where: { tenant_id: w.tenantId, id: vSP1.id } });
    assert.equal(vSP1After?.supplier_id, w.supplierBId);

    // Recorte do pai: ator ORGANIZATION vê tudo; restrito sem vínculo não vê nada (lista vazia, detalhe 404).
    const orgList = await w.pvSvc.list(w.org, {});
    assert.equal(orgList.total, 16);
    assert.ok(orgList.items.every((item) => item.tenantId === w.tenantId));
    const restrictedList = await w.pvSvc.list(w.restricted, {});
    assert.equal(restrictedList.total, 0);
    await assert.rejects(() => w.pvSvc.get(w.restricted, v.id), isPvErr(404));
  });

  test("T-02-db: TowDriver CRUD via Prisma — cria sem user_id, inativo não selecionado e sem login, histórico permanece, recorte do pai", async () => {
    const w = await world();

    // POST real SEM user_id (motorista terceirizado sem conta).
    const d = await w.tdSvc.create(w.orgTd, { full_name: "Motorista sintético", supplier_id: w.supplierId, yard_id: w.yardId });
    assert.equal(d.userId, undefined);
    assert.equal((await admin.towDriver.findFirst({ where: { tenant_id: w.tenantId, id: d.id } }))?.user_id, null);

    // GET real + PATCH real.
    assert.equal((await w.tdSvc.get(w.orgTd, d.id)).fullName, "Motorista sintético");
    const patched = await w.tdSvc.update(w.orgTd, d.id, { full_name: "Motorista renomeado" });
    assert.equal(patched.fullName, "Motorista renomeado");

    // Inativo: não selecionado como vínculo (getMeInfo vazio = sem login) e histórico permanece.
    const linkedUser = await w.userRow();
    const linked = await w.tdSvc.linkUserToDriver(w.orgTd, { user_id: linkedUser.id, supplier_id: w.supplierId, full_name: "Motorista vinculado", yard_id: w.yardId });
    assert.equal((await w.tdSvc.getMeInfo(w.tenantId, linkedUser.id))?.id, linked.id);
    await w.tdSvc.update(w.orgTd, linked.id, { is_active: false });
    assert.equal(await w.tdSvc.getMeInfo(w.tenantId, linkedUser.id), undefined);
    const inativos = await w.tdSvc.list(w.orgTd, { is_active: false });
    assert.ok(inativos.items.some((item) => item.id === linked.id));
    const historico = await admin.towDriver.findFirst({ where: { tenant_id: w.tenantId, id: linked.id } });
    assert.equal(historico?.is_active, false);

    // Recorte do pai: ORGANIZATION vê; restrito sem vínculo não vê.
    const orgList = await w.tdSvc.list(w.orgTd, {});
    assert.equal(orgList.total, 2);
    const restrictedList = await w.tdSvc.list(w.restrictedTd, {});
    assert.equal(restrictedList.total, 0);
    await assert.rejects(() => w.tdSvc.get(w.restrictedTd, d.id), isTdErr(404));
  });

  test("T-03-db: from-user transacional — replay idempotente, recusas de usuário, injeção pós-create com snapshot idêntico, unique parcial", async () => {
    const w = await world();
    const targetUser = await w.userRow();

    // Cria vínculo e replay retorna o MESMO (resource_state: mesmo id, nenhuma linha nova).
    const d1 = await w.tdSvc.linkUserToDriver(w.orgTd, { user_id: targetUser.id, supplier_id: w.supplierId, full_name: "Motorista T03", yard_id: w.yardId });
    assert.equal(d1.userId, targetUser.id);
    assert.equal(d1.isActive, true);
    const d2 = await w.tdSvc.linkUserToDriver(w.orgTd, { user_id: targetUser.id, supplier_id: w.supplierId, full_name: "Motorista T03", yard_id: w.yardId });
    assert.equal(d2.id, d1.id);
    // Segundo from-user do MESMO usuário não duplica (unique parcial tow_drivers_user_active_key).
    assert.equal(await admin.towDriver.count({ where: { tenant_id: w.tenantId, user_id: targetUser.id, is_active: true } }), 1);
    // Mesmo usuário com prestador DIFERENTE → 409 (nunca um segundo vínculo ativo).
    await assert.rejects(
      () => w.tdSvc.linkUserToDriver(w.orgTd, { user_id: targetUser.id, supplier_id: w.supplierBId, full_name: "Motorista T03", yard_id: w.yardId }),
      isTdErr(409, "user_already_linked"),
    );

    // Usuário de OUTRO tenant recusado: 404 no serviço e a FK (tenant_id, user_id) recusa INSERT direto.
    await assert.rejects(
      () => w.tdSvc.linkUserToDriver(w.orgTd, { user_id: w.foreignUser.id, supplier_id: w.supplierId, full_name: "Motorista Externo", yard_id: w.yardId }),
      isTdErr(404, "user_not_found"),
    );
    await assert.rejects(
      withTenantRls(role!.client, w.tenantId, (tx) =>
        tx.towDriver.create({
          data: { tenant_id: w.tenantId, user_id: w.foreignUser.id, supplier_id: w.supplierId, created_by: w.orgTd.userId, updated_by: w.orgTd.userId },
        }),
      ),
      (e: unknown) => /P2003|foreign key/i.test(String((e as Error)?.message ?? e)),
    );
    assert.equal(await admin.towDriver.count({ where: { tenant_id: w.tenantId, user_id: w.foreignUser.id } }), 0);

    // Usuário INATIVO recusado (400) sem persistir nada.
    await assert.rejects(
      () => w.tdSvc.linkUserToDriver(w.orgTd, { user_id: w.inactiveUser.id, supplier_id: w.supplierId, full_name: "Motorista Inativo", yard_id: w.yardId }),
      isTdErr(400, "user_inactive"),
    );
    assert.equal(await admin.towDriver.count({ where: { tenant_id: w.tenantId, user_id: w.inactiveUser.id } }), 0);

    // Injeção após criar o driver → erro e snapshot IDÊNTICO (uma transação só: rollback completo).
    const injectUser = await w.userRow();
    const snapshot = async () =>
      JSON.stringify(await admin.towDriver.findMany({ where: { tenant_id: w.tenantId }, orderBy: [{ created_at: "asc" }, { id: "asc" }] }));
    const antes = await snapshot();
    await assert.rejects(
      () => w.tdSvcFalhaPosCreate.linkUserToDriver(w.orgTd, { user_id: injectUser.id, supplier_id: w.supplierId, full_name: "Motorista Injetado", yard_id: w.yardId }),
      /falha-injetada-pos-create/,
    );
    assert.equal(await snapshot(), antes);
    assert.equal(await admin.towDriver.count({ where: { tenant_id: w.tenantId, user_id: injectUser.id } }), 0);
  });

  test("T-13-db: drill — nome da migração cita este arquivo", () => {
    const thisFile = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(thisFile.includes(MIGRATION), `Este arquivo deve citar "${MIGRATION}"`);
  });

  // --- T-03-rota: from-user via rota HTTP real, composicao PADRAO ---
  test("T-03-rota: from-user producao — composicao padrao (createDefaultTowDriverService), tenant_admin", { skip: !process.env.DATABASE_URL ? "sem banco" : undefined }, async () => {
    const { randomUUID: ruuid } = await import("node:crypto");
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    const { resetDefaultTowDriverService } = await import("../src/modules/tow-drivers/tow-driver.service.js");

    const tag = ruuid().replaceAll("-", "").slice(0, 10).toLowerCase();
    const tenantA = await admin.tenant.create({ data: { name: "Rota A " + tag, slug: "rota-a-" + tag, modules: ["patios", "suppliers"] } });
    const tenantB = await admin.tenant.create({ data: { name: "Rota B " + tag, slug: "rota-b-" + tag, modules: ["patios", "suppliers"] } });
    tenantIds.push(tenantA.id, tenantB.id);

    const mkUser = (tenantId, status = "active") =>
      admin.user.create({ data: { tenant_id: tenantId, name: "Usuario Rota", email: "rota-" + ruuid() + "@example.invalid", status } });
    const adminA = await mkUser(tenantA.id);
    const activeUser = await mkUser(tenantA.id);
    const inactiveUser = await mkUser(tenantA.id, "inactive");
    const foreignUser = await mkUser(tenantB.id);
    await admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: adminA.id, scope_type: "ORGANIZATION", created_by: adminA.id, updated_by: adminA.id } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantB.id, user_id: foreignUser.id, scope_type: "ORGANIZATION", created_by: foreignUser.id, updated_by: foreignUser.id } });

    const s1 = await admin.supplier.create({ data: { tenant_id: tenantA.id, name: "S1 " + tag, created_by: adminA.id, updated_by: adminA.id } });
    const s2 = await admin.supplier.create({ data: { tenant_id: tenantA.id, name: "S2 " + tag, created_by: adminA.id, updated_by: adminA.id } });
    const branchA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: "Filial Rota " + tag, code: "ROTA-" + tag, kind: "FILIAL", status: "active" } });
    const yardA = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA.id, name: "Pátio Rota " + tag, address: "Endereço sintético" } });

    const v1 = await admin.providerVehicle.create({ data: { tenant_id: tenantA.id, plate: "RT" + tag.toUpperCase().slice(0,4) + "1", kind: "RAMPA", supplier_id: s1.id, created_by: adminA.id, updated_by: adminA.id } });
    const v2 = await admin.providerVehicle.create({ data: { tenant_id: tenantA.id, plate: "RT" + tag.toUpperCase().slice(0,4) + "2", kind: "RAMPA", supplier_id: s2.id, created_by: adminA.id, updated_by: adminA.id } });

    globalThis.prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    const { env: mutableEnv } = await import("../src/config/env.js");
    const prevCorePersistence = mutableEnv.CORE_SAAS_PERSISTENCE;
    mutableEnv.CORE_SAAS_PERSISTENCE = "prisma";
    resetDefaultTowDriverService();

    const store = new InMemoryCoreSaasStore();
    store.saveTenant({ id: tenantA.id, name: tenantA.name, status: "active", modules: [...tenantA.modules], createdAt: tenantA.created_at });
    store.saveTenant({ id: tenantB.id, name: tenantB.name, status: "active", modules: [...tenantB.modules], createdAt: tenantB.created_at });
    const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(store)));
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const baseUrl = "http://127.0.0.1:" + server.address().port;
    const responses = [];

    const hdrs = (tenantId, userId, role = "tenant_admin") => ({
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": userId,
      "x-role": role,
    });

    async function post(path, tid, uid, body) {
      const res = await fetch(baseUrl + path, { method: "POST", headers: hdrs(tid, uid), body: JSON.stringify(body) });
      const text = await res.text();
      responses.push(text);
      let json = undefined;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, text, json };
    }

    try {
      const cid1 = ruuid();
      const r1 = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: activeUser.id, supplier_id: s1.id, full_name: "Motorista Rota", yard_id: yardA.id, client_action_id: cid1 });
      assert.equal(r1.status, 201, "ativo -> 201; obtido " + r1.status + ": " + r1.text.slice(0, 200));

      const r1b = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: activeUser.id, supplier_id: s1.id, full_name: "Motorista Rota", yard_id: yardA.id, client_action_id: cid1 });
      assert.equal(r1b.status, 201, "replay -> 201");
      assert.equal(r1b.json.data.id, r1.json.data.id, "replay mesmo id");

      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenantA.id, user_id: inactiveUser.id } }), 0);
      const r2 = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: inactiveUser.id, supplier_id: s1.id, full_name: "Motorista Rota", yard_id: yardA.id, client_action_id: ruuid() });
      assert.equal(r2.status, 400, "inativo -> 400");
      assert.ok(r2.text.includes("user_inactive"), "body contem user_inactive");
      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenantA.id, user_id: inactiveUser.id } }), 0);

      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenantA.id, user_id: foreignUser.id } }), 0);
      const r3 = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: foreignUser.id, supplier_id: s1.id, full_name: "Motorista Rota", yard_id: yardA.id, client_action_id: ruuid() });
      assert.equal(r3.status, 404, "cross-tenant -> 404");
      assert.ok(r3.text.includes("user_not_found"), "body contem user_not_found");
      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenantA.id, user_id: foreignUser.id } }), 0);

      const fakeId = ruuid();
      const r4 = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: fakeId, supplier_id: s1.id, full_name: "Motorista Rota", yard_id: yardA.id, client_action_id: ruuid() });
      assert.equal(r4.status, 404, "inexistente -> 404");
      assert.ok(r4.text.includes("user_not_found"));

      const activeUser2 = await mkUser(tenantA.id);
      const r5 = await post("/api/v1/tow-drivers/from-user", tenantA.id, adminA.id, { user_id: activeUser2.id, supplier_id: s1.id, full_name: "Motorista Rota 2", yard_id: yardA.id, usual_vehicle_id: v2.id, client_action_id: ruuid() });
      assert.equal(r5.status, 400, "supplier_mismatch -> 400");
      assert.ok(r5.text.includes("supplier_mismatch"));
      assert.equal(await admin.towDriver.count({ where: { tenant_id: tenantA.id, user_id: activeUser2.id } }), 0);

      for (const entry of responses) {
        const forbidden = /"(token|access_token|refresh_token|path|bucket|storage_key|storageKey|base64|password|tenant_id|tenantId)"\s*:/i;
        assert.equal(forbidden.test(entry), false, "campo proibido: " + entry.slice(0, 200));
      }
    } finally {
      mutableEnv.CORE_SAAS_PERSISTENCE = prevCorePersistence;
      resetDefaultTowDriverService();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });


  // --- T-05-tenant-predicado-repositorio-pv ---
  test("T-05-tenant-predicado-repositorio-pv: repositorio Prisma de viatura SEM predicado de tenant", async () => {
    const w = await world();
    const supplierForeignPv = await admin.supplier.create({ data: { tenant_id: w.foreignTenantId, name: "Supplier Foreign Pv", created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });
    await admin.userAccessScope.create({ data: { tenant_id: w.foreignTenantId, user_id: w.foreignUser.id, scope_type: "ORGANIZATION", created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });
    const vA1 = await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate("P1"), kind: "RAMPA", supplier_id: w.supplierId, created_by: w.org.userId, updated_by: w.org.userId } });
    const vA2 = await admin.providerVehicle.create({ data: { tenant_id: w.tenantId, plate: w.plate("P2"), kind: "MUNK", supplier_id: w.supplierId, created_by: w.org.userId, updated_by: w.org.userId } });
    const vB1 = await admin.providerVehicle.create({ data: { tenant_id: w.foreignTenantId, plate: w.plate("P3"), kind: "RAMPA", supplier_id: supplierForeignPv.id, created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });

    const { RlsPrismaProviderVehicleRepository: RlsRepo } = await import("../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js");
    const seen = [];
    const observed = role.client.$extends({
      query: {
        providerVehicle: {
          findMany({ args, query }) { seen.push(args); return query(args); },
          count({ args, query }) { seen.push(args); return query(args); },
        },
      },
    });

    const repo = new RlsRepo(observed);
    const listA = await repo.list({ tenantId: w.tenantId, actorUserId: w.org.userId, actorReach: orgReach, readable: orgReadable, limit: 50, offset: 0 });
    const idsA = listA.items.map((v) => v.id);
    assert.ok(idsA.includes(vA1.id), "vA1 visivel no tenant A");
    assert.ok(idsA.includes(vA2.id), "vA2 visivel no tenant A");
    assert.equal(idsA.includes(vB1.id), false, "vB1 NAO visivel no tenant A");

    const assertPhase = (expectedTenantId: string) => {
      assert.ok(seen.length > 0, "seen vazio: a observação não alcançou a consulta real");
      for (const args of seen) {
        const wa = args;
        assert.ok(Array.isArray(wa.where?.AND), "where sem AND: " + JSON.stringify(wa.where));
        assert.ok(
          wa.where.AND.some((clause: { tenant_id?: unknown }) => clause && clause.tenant_id === expectedTenantId),
          "where sem tenant_id: " + JSON.stringify(wa.where),
        );
      }
    };

    assertPhase(w.tenantId);
    seen.length = 0;

    const listB = await repo.list({ tenantId: w.foreignTenantId, actorUserId: w.foreignUser.id, actorReach: orgReach, readable: orgReadable, limit: 50, offset: 0 });
    const idsB = listB.items.map((v) => v.id);
    assert.ok(idsB.includes(vB1.id), "vB1 visivel no tenant B");
    assert.equal(idsB.includes(vA1.id), false, "vA1 NAO visivel no tenant B");

    assertPhase(w.foreignTenantId);
  });


  // --- T-05-tenant-predicado-repositorio-td ---
  test("T-05-tenant-predicado-repositorio-td: repositorio Prisma de motorista SEM predicado de tenant", async () => {
    const w = await world();
    await admin.userAccessScope.create({ data: { tenant_id: w.foreignTenantId, user_id: w.foreignUser.id, scope_type: "ORGANIZATION", created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });
    const tdA1 = await admin.towDriver.create({ data: { tenant_id: w.tenantId, full_name: "TD Pred A1", supplier_id: w.supplierId, created_by: w.orgTd.userId, updated_by: w.orgTd.userId } });
    const tdA2 = await admin.towDriver.create({ data: { tenant_id: w.tenantId, full_name: "TD Pred A2", supplier_id: w.supplierId, created_by: w.orgTd.userId, updated_by: w.orgTd.userId } });
    const supplierForeign = await admin.supplier.create({ data: { tenant_id: w.foreignTenantId, name: "Supplier Foreign Pred", created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });
    const tdB1 = await admin.towDriver.create({ data: { tenant_id: w.foreignTenantId, full_name: "TD Pred B1", supplier_id: supplierForeign.id, created_by: w.foreignUser.id, updated_by: w.foreignUser.id } });

    const { RlsPrismaTowDriverRepository: RlsRepo } = await import("../src/modules/tow-drivers/tow-driver-prisma.repository.js");
    const seen = [];
    const observed = role.client.$extends({
      query: {
        towDriver: {
          findMany({ args, query }) { seen.push(args); return query(args); },
          count({ args, query }) { seen.push(args); return query(args); },
        },
      },
    });

    const repo = new RlsRepo(observed);
    const listA = await repo.list({ tenantId: w.tenantId, actorUserId: w.orgTd.userId, actorReach: orgReach, readable: orgReadable, limit: 50, offset: 0 });
    const idsA = listA.items.map((d) => d.id);
    assert.ok(idsA.includes(tdA1.id), "tdA1 visivel no tenant A");
    assert.ok(idsA.includes(tdA2.id), "tdA2 visivel no tenant A");
    assert.equal(idsA.includes(tdB1.id), false, "tdB1 NAO visivel no tenant A");

    const assertPhase = (expectedTenantId: string) => {
      assert.ok(seen.length > 0, "seen vazio: a observação não alcançou a consulta real");
      for (const args of seen) {
        const wa = args;
        assert.ok(Array.isArray(wa.where?.AND), "where sem AND: " + JSON.stringify(wa.where));
        assert.ok(
          wa.where.AND.some((clause: { tenant_id?: unknown }) => clause && clause.tenant_id === expectedTenantId),
          "where sem tenant_id: " + JSON.stringify(wa.where),
        );
      }
    };

    assertPhase(w.tenantId);
    seen.length = 0;

    const listB = await repo.list({ tenantId: w.foreignTenantId, actorUserId: w.foreignUser.id, actorReach: orgReach, readable: orgReadable, limit: 50, offset: 0 });
    const idsB = listB.items.map((d) => d.id);
    assert.ok(idsB.includes(tdB1.id), "tdB1 visivel no tenant B");
    assert.equal(idsB.includes(tdA1.id), false, "tdA1 NAO visivel no tenant B");

    assertPhase(w.foreignTenantId);
  });

}

async function cleanup(admin: PrismaClient, tenantIds: string[]) {
  for (const tenantId of tenantIds) {
    try {
      await admin.towDriver.deleteMany({ where: { tenant_id: tenantId } });
      await admin.providerVehicle.deleteMany({ where: { tenant_id: tenantId } });
      await admin.supplierAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.supplier.deleteMany({ where: { tenant_id: tenantId } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.user.deleteMany({ where: { tenant_id: tenantId } });
      await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
      await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await admin.tenant.delete({ where: { id: tenantId } });
    } catch {
      // best-effort cleanup
    }
  }
}
