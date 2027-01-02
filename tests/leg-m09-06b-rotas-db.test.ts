import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-LEG-M09-06 (fechamento do servidor) — pelas rotas, com PostgreSQL e papel efêmero sem superusuário e sem bypass:
// equipamento usual do guincheiro, prestador/guincheiro/credencial do processo (T-GC-db-1..6), os filtros iguais na lista,
// no relatório e na exportação, a segunda placa do equipamento e a distância gravada na fila. Dados sintéticos.

const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 180_000;

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json; readonly text: string };
type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Party = { readonly supplier: string; readonly driver: string };
type Org = {
  readonly id: string; readonly yards: readonly [string, string]; readonly profileId: string; readonly typeId: string;
  /** `both` atende os dois pátios; `second`, só o segundo; `stopped` está inativo. */
  readonly both: Party; readonly second: Party; readonly stopped: Party; readonly stoppedDriver: string;
  readonly credential: string; readonly revoked: string;
};

if (!connectionString) {
  test("B-LEG-M09-06 pelas rotas exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const applicationName = buildApplicationName("m0906b-rotas");
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let catalog: Record<string, readonly string[]> = {};
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let orgA: Org;
  let orgB: Org;
  let wide: Actor;
  let firstYard: Actor;
  const tenants: string[] = [];

  after(async () => {
    if (server) await closeServer(server);
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        // A trilha de custódia é só-inserção (gatilho): a limpeza roda em modo réplica, só nesta transação.
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, []);
      }, { timeout: 60_000 });
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function call(actor: Actor, method: string, path: string, body?: Json): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${actor.token}`,
        ...(path.startsWith("/impound-processes") ? { "x-screen-path": "/patios/processos" } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, text, body: response.headers.get("content-type")?.includes("json") ? (JSON.parse(text) as Json) : {} };
  }
  const outcome = (reply: Reply) => [reply.status, reply.body.error?.reason];

  async function seedOrg(label: string): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Remoção ${label} ${tag}`, slug: `m0906b-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    tenants.push(tenant_id);
    const branch = await admin.branch.create({ data: { tenant_id, name: `Filial ${label}`, code: `FIL-${tag}`, kind: "FILIAL", status: "active" } });
    const yard = async (n: number) => (await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: `Pátio ${label}${n}`, address: "Rua Exemplo, 1" } })).id;
    const yards = [await yard(1), await yard(2)] as const;
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Perfil ${label}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
    const type = await admin.vehicleType.create({ data: { tenant_id, name: `Automóvel ${label}`, category: "CAR" } });
    const author = (await admin.user.create({ data: { tenant_id, name: "Cadastro", email: `cadastro-${tag}@m0906b.test`, status: "active" } })).id;
    const party = async (name: string, reach: readonly string[], active = true): Promise<Party> => {
      const supplier = (await admin.supplier.create({ data: { tenant_id, name, is_active: active, status: active ? "active" : "inactive" } })).id;
      for (const yard_id of reach) await admin.supplierAccessScope.create({ data: { tenant_id, supplier_id: supplier, scope_type: "YARD", yard_id, created_by: author, updated_by: author } });
      const driver = (await admin.towDriver.create({ data: { tenant_id, supplier_id: supplier, full_name: `Guincheiro de ${name}`, yard_id: reach[0] } })).id;
      return { supplier, driver };
    };
    const both = await party("Prestador dos dois", yards);
    const second = await party("Prestador do segundo", [yards[1]]);
    const stopped = await party("Prestador parado", yards, false);
    const stoppedDriver = (await admin.towDriver.create({ data: { tenant_id, supplier_id: both.supplier, full_name: "Guincheiro parado", yard_id: yards[0], is_active: false } })).id;
    // F13 (credential_unit_not_null): credencial só nasce com unidade. A unidade SEM pátio padrão preserva o
    // comportamento medido antes do NOT NULL (alcance com yardId nulo: "unidade sem pátio, só a organização inteira").
    const unidade = (await admin.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: `Unidade ${label} ${tag}` } })).id;
    const credential = async (status: string) => (await admin.authorityCredential.create({ data: { tenant_id, authority_name: `Órgão ${label}`, username: `org-${status.toLowerCase()}-${tag}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA", status, authority_unit_id: unidade } })).id;
    return { id: tenant_id, yards, profileId: profile.id, typeId: type.id, both, second, stopped, stoppedDriver, credential: await credential("ACTIVE"), revoked: await credential("REVOKED") };
  }

  async function actorOf(org: Org, roleKey: string, yardId?: string): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: roleKey, email: `${roleKey}-${randomUUID().slice(0, 8)}@m0906b.test`, status: "active" } });
    let roleId = (await admin.role.findFirst({ where: { tenant_id, key: roleKey } }))?.id;
    if (!roleId) {
      roleId = (await admin.role.create({ data: { tenant_id, key: roleKey, name: roleKey, scope: "tenant" } })).id;
      const ids: string[] = [];
      // Papel da organização do teste: só chaves de operação. As de tela entrariam na conta global de outra suíte (T-P4-a).
      for (const key of catalog[roleKey]!.filter((item) => !item.startsWith("screen:") || item === "screen:registry.providerVehicles")) ids.push((await ensurePermission(admin as never, key)).id);
      await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: roleId!, permission_id })), skipDuplicates: true });
    }
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    await admin.userAccessScope.create({ data: { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id, ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }) } });
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 60 * 60 * 1000) } });
    return { tenantId: tenant_id, userId: user.id, token: await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: [roleKey], session_id: session.id }) };
  }

  const plate = () => `R${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`;
  const entry = (org: Org, overrides: Json = {}): Json => ({
    profile_id: org.profileId, yard_id: org.yards[0], vehicle_type_id: org.typeId, origin_authority: "Autoridade Municipal", vehicle_plate: plate(),
    owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-0001",
    charge_items: [], ...overrides,
  });
  /** Processo aberto pela rota e posto em custódia, para a correção valer (só preparo). */
  async function inCustody(actor: Actor, org: Org, overrides: Json): Promise<{ id: string; plate: string }> {
    const created = await call(actor, "POST", "/impound-processes", entry(org, overrides));
    assert.equal(created.status, 201, created.text);
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.impoundProcess.update({ where: { id: created.body.data.id }, data: { status: "ACTIVE_CUSTODY", entered_at: new Date() } });
    });
    return { id: created.body.data.id as string, plate: created.body.data.vehiclePlate as string };
  }
  const stored = async (id: string) => {
    const row = await admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    return [row.supplier_id, row.tow_driver_id, row.authority_credential_id];
  };

  test("preparo: papel sem superusuário e sem bypass, app no modo prisma, duas organizações", { timeout: TIMEOUT }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, withApplicationName(connectionString, applicationName));
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, permissions] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
    ]);
    ({ signAccessToken } = await import("../src/modules/auth/services/jwt.service.js"));
    impound.resetImpoundRuntimeForTests();
    catalog = permissions.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    orgA = await seedOrg("A");
    orgB = await seedOrg("B");
    wide = await actorOf(orgA, "tenant_admin");
    firstYard = await actorOf(orgA, "manager", orgA.yards[0]);
  });

  test("T-GC-db-1 a abertura grava os três e o detalhe devolve", { timeout: TIMEOUT }, async () => {
    const created = await call(wide, "POST", "/impound-processes", entry(orgA, { supplier_id: orgA.both.supplier, tow_driver_id: orgA.both.driver, authority_credential_id: orgA.credential }));
    assert.equal(created.status, 201, created.text);
    const expected = [orgA.both.supplier, orgA.both.driver, orgA.credential];
    assert.deepEqual(await stored(created.body.data.id), expected);
    const detail = (await call(wide, "GET", `/impound-processes/${created.body.data.id}`)).body.data;
    assert.deepEqual([detail.supplierId, detail.towDriverId, detail.authorityCredentialId], expected);
  });

  test("T-GC-db-2 e T-GC-db-3 cadastro inativo e par errado são 422 com motivo, sem processo gravado", { timeout: TIMEOUT }, async () => {
    const before = await admin.impoundProcess.count({ where: { tenant_id: orgA.id } });
    const cases: ReadonlyArray<readonly [Json, string]> = [
      [{ supplier_id: orgA.stopped.supplier }, "supplier_inactive"],
      [{ supplier_id: orgA.both.supplier, tow_driver_id: orgA.stoppedDriver }, "tow_driver_inactive"],
      [{ supplier_id: orgA.both.supplier, tow_driver_id: orgA.second.driver }, "tow_driver_supplier_mismatch"],
      [{ authority_credential_id: orgA.revoked }, "authority_credential_inactive"],
    ];
    for (const [overrides, reason] of cases) assert.deepEqual(outcome(await call(wide, "POST", "/impound-processes", entry(orgA, overrides))), [422, reason]);
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: orgA.id } }), before);
  });

  test("T-GC-db-4 outra organização e fora do alcance respondem igual a um id desconhecido", { timeout: TIMEOUT }, async () => {
    const send = async (actor: Actor, overrides: Json) => {
      const reply = await call(actor, "POST", "/impound-processes", entry(orgA, overrides));
      return `${reply.status} ${reply.text}`;
    };
    const unknown = randomUUID();
    const reference = await send(wide, { supplier_id: unknown });
    assert.match(reference, /^404 .*supplier_not_found/);
    assert.equal(await send(wide, { supplier_id: orgB.both.supplier }), reference, "prestador de outra organização");
    assert.equal(await send(firstYard, { supplier_id: orgA.second.supplier }), reference, "prestador só de outro pátio");
    const driver = await send(wide, { supplier_id: orgA.both.supplier, tow_driver_id: unknown });
    assert.match(driver, /^404 .*tow_driver_not_found/);
    assert.equal(await send(wide, { supplier_id: orgA.both.supplier, tow_driver_id: orgB.both.driver }), driver);
    assert.equal(await send(firstYard, { supplier_id: orgA.both.supplier, tow_driver_id: orgA.second.driver }), driver);
    const credential = await send(wide, { authority_credential_id: unknown });
    assert.match(credential, /^404 .*authority_credential_not_found/);
    assert.equal(await send(wide, { authority_credential_id: orgB.credential }), credential);
    // Credencial da mesma organização: vale o pátio da unidade; unidade sem pátio, só a organização inteira.
    const own = async (yard?: string) => {
      const tag = randomUUID().slice(0, 8);
      // F13 (credential_unit_not_null): sem pátio, a unidade nasce SEM default_yard — o alcance continua nulo
      // (a mesma recusa de antes para quem tem escopo de pátio); com pátio, o comportamento não muda.
      const unit = (await admin.authorityUnit.create({ data: { tenant_id: orgA.id, kind: "ORGAO", name: `Unidade ${tag}`, default_yard_id: yard ?? null } })).id;
      return (await admin.authorityCredential.create({ data: { tenant_id: orgA.id, authority_name: "Órgão A", username: `org-${tag}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authority_unit_id: unit } })).id;
    };
    const [first, second] = [await own(orgA.yards[0]), await own(orgA.yards[1])];
    assert.equal(await send(firstYard, { authority_credential_id: second }), credential, "credencial de outro pátio");
    assert.equal(await send(firstYard, { authority_credential_id: orgA.credential }), credential, "unidade sem pátio");
    assert.match(await send(wide, { authority_credential_id: second }), /^201 /);
    const { id } = await inCustody(firstYard, orgA, { authority_credential_id: first });
    const refused = await call(firstYard, "PATCH", `/impound-processes/${id}`, { authority_credential_id: second });
    assert.equal(`${refused.status} ${refused.text}`, credential);
    assert.deepEqual(await stored(id), [null, null, first]);
  });

  test("o cadastro que muda durante a gravação é visto por ela: a abertura e a correção esperam e recusam", { timeout: TIMEOUT }, async () => {
    const { id } = await inCustody(wide, orgA, {});
    const sends: ReadonlyArray<readonly [string, () => Promise<Reply>]> = [
      ["abertura", () => call(wide, "POST", "/impound-processes", entry(orgA, { supplier_id: orgA.second.supplier }))],
      ["correção", () => call(wide, "PATCH", `/impound-processes/${id}`, { supplier_id: orgA.second.supplier })],
      ["correção com data", () => call(wide, "PATCH", `/impound-processes/${id}`, { supplier_id: orgA.second.supplier, entered_at: new Date(Date.now() - 1000).toISOString(), entry_date_reason: "Conferido" })],
    ];
    for (const [label, send] of sends) {
      const before = await admin.impoundProcess.count({ where: { tenant_id: orgA.id } });
      let reply: Promise<Reply> | undefined;
      await admin.$transaction(async (tx) => {
        await tx.supplier.update({ where: { id: orgA.second.supplier }, data: { is_active: false } });
        reply = send();
        await waitForOwnBlockedStatement(admin as never, { applicationName, fragment: "FROM suppliers", label });
      }, { timeout: 60_000 });
      assert.deepEqual(outcome(await reply!), [422, "supplier_inactive"], label);
      assert.equal(await admin.impoundProcess.count({ where: { tenant_id: orgA.id } }), before, label);
      await admin.supplier.update({ where: { id: orgA.second.supplier }, data: { is_active: true } });
    }
    assert.deepEqual(await stored(id), [null, null, null]);
  });

  test("T-GC-db-5 e T-GC-db-6 a correção confere o par final, não grava a recusa e retira com nulo", { timeout: TIMEOUT }, async () => {
    const { id } = await inCustody(wide, orgA, { supplier_id: orgA.both.supplier, tow_driver_id: orgA.both.driver, authority_credential_id: orgA.credential });
    const patch = (body: Json) => call(wide, "PATCH", `/impound-processes/${id}`, body);
    assert.deepEqual(outcome(await patch({ supplier_id: orgA.second.supplier })), [422, "tow_driver_supplier_mismatch"]);
    assert.deepEqual(outcome(await patch({ supplier_id: orgB.both.supplier, tow_driver_id: null })), [404, "supplier_not_found"]);
    assert.deepEqual(await stored(id), [orgA.both.supplier, orgA.both.driver, orgA.credential], "recusa não grava");
    const changed = await patch({ supplier_id: orgA.second.supplier, tow_driver_id: orgA.second.driver });
    assert.equal(changed.status, 200, changed.text);
    assert.deepEqual(await stored(id), [orgA.second.supplier, orgA.second.driver, orgA.credential]);
    const cleared = await patch({ supplier_id: null, tow_driver_id: null, authority_credential_id: null });
    assert.equal(cleared.status, 200, cleared.text);
    assert.deepEqual(await stored(id), [null, null, null]);
  });

  test("filtros: a lista, o relatório e a exportação trazem os mesmos processos, dentro da organização e do pátio", { timeout: TIMEOUT }, async () => {
    const otherWide = await actorOf(orgB, "tenant_admin");
    const mine = await inCustody(wide, orgA, { supplier_id: orgA.second.supplier, tow_driver_id: orgA.second.driver });
    const secondYard = await inCustody(wide, orgA, { yard_id: orgA.yards[1], supplier_id: orgA.second.supplier, tow_driver_id: orgA.second.driver });
    const noDriver = await inCustody(wide, orgA, { yard_id: orgA.yards[1], supplier_id: orgA.second.supplier });
    const foreign = await inCustody(otherWide, orgB, { supplier_id: orgB.second.supplier, tow_driver_id: orgB.second.driver });
    const watched = [mine, secondYard, noDriver, foreign];
    const cases: ReadonlyArray<readonly [string, Actor, string, readonly { plate: string }[]]> = [
      ["prestador, empresa inteira", wide, `supplier_id=${orgA.second.supplier}`, [mine, secondYard, noDriver]],
      ["guincheiro, empresa inteira", wide, `tow_driver_id=${orgA.second.driver}`, [mine, secondYard]],
      ["os dois juntos", wide, `supplier_id=${orgA.second.supplier}&tow_driver_id=${orgA.second.driver}`, [mine, secondYard]],
      ["par que não existe", wide, `supplier_id=${orgA.both.supplier}&tow_driver_id=${orgA.second.driver}`, []],
      ["só o primeiro pátio", firstYard, `supplier_id=${orgA.second.supplier}`, [mine]],
      ["id de outra organização", wide, `supplier_id=${orgB.second.supplier}`, []],
      ["a outra organização vê a dela", otherWide, `supplier_id=${orgB.second.supplier}`, [foreign]],
    ];
    for (const [label, actor, query, expected] of cases) {
      const plates = expected.map((row) => row.plate).sort();
      const listed = await call(actor, "GET", `/impound-processes?limit=100&${query}`);
      assert.equal(listed.status, 200, `${label}: ${listed.text}`);
      assert.deepEqual(listed.body.items.map((row: Json) => row.vehiclePlate).sort(), plates, `lista, ${label}`);
      const report = await call(actor, "GET", `/reports/process-movements?limit=100&${query}`);
      assert.equal(report.status, 200, `${label}: ${report.text}`);
      assert.deepEqual([report.body.data.items.map((row: Json) => row.plate).sort(), report.body.data.pagination.total], [plates, plates.length], `relatório, ${label}`);
      const file = await call(actor, "GET", `/reports/process-movements/export?format=csv&${query}`);
      assert.equal(file.status, 200, `${label}: ${file.text}`);
      assert.deepEqual(watched.map((row) => row.plate).filter((value) => file.text.includes(value)).sort(), plates, `exportação, ${label}`);
    }
    for (const path of ["/impound-processes", "/reports/process-movements", "/reports/process-movements/export"]) {
      assert.equal((await call(wide, "GET", `${path}?supplier_id=nao-e-id`)).status, 400, path);
    }
  });

  test("equipamento usual do guincheiro: recusa o de outro fornecedor, solta na troca e retira com nulo", { timeout: TIMEOUT }, async () => {
    const vehicle = async (supplier: string) => {
      const created = await call(wide, "POST", "/provider-vehicles", { plate: plate(), kind: "RAMPA", supplier_id: supplier, yard_id: orgA.yards[1], authorized_until: "2099-12-31", brand: "Marca", model: "Modelo", trailer_plate: "abc-1d23" });
      assert.equal(created.status, 201, created.text);
      return created.body.data as Json;
    };
    const [ofBoth, ofSecond] = [await vehicle(orgA.both.supplier), await vehicle(orgA.second.supplier)];
    const row = await admin.providerVehicle.findUniqueOrThrow({ where: { id: ofBoth.id } });
    assert.deepEqual([row.brand, row.model, row.trailer_plate], ["Marca", "Modelo", "ABC1D23"]);
    const emptied = await call(wide, "PATCH", `/provider-vehicles/${ofBoth.id}`, { brand: "", trailer_plate: null });
    assert.deepEqual([emptied.status, emptied.body.data?.brand, emptied.body.data?.model, emptied.body.data?.trailerPlate], [200, null, "Modelo", null], emptied.text);

    const candidate = await actorOf(orgA, "tenant_admin");
    const link = (vehicleId: string) => call(wide, "POST", "/tow-drivers/from-user", {
      user_id: candidate.userId,
      full_name: "Guincheiro vinculado",
      supplier_id: orgA.both.supplier,
      yard_id: orgA.yards[1],
      usual_vehicle_id: vehicleId,
    });
    const linkedRows = () => admin.towDriver.findMany({ where: { tenant_id: orgA.id, user_id: candidate.userId } });
    assert.deepEqual(outcome(await link(ofSecond.id)), [400, "supplier_mismatch"]);
    assert.deepEqual(await linkedRows(), []);
    const linked = await link(ofBoth.id);
    assert.equal(linked.status, 201, linked.text);
    assert.deepEqual((await linkedRows()).map((row) => [row.supplier_id, row.usual_vehicle_id]), [[orgA.both.supplier, ofBoth.id]]);

    const fullName = "Guincheiro do equipamento";
    const register = (vehicleId: string) => call(wide, "POST", "/tow-drivers", {
      supplier_id: orgA.both.supplier,
      full_name: fullName,
      yard_id: orgA.yards[1],
      usual_vehicle_id: vehicleId,
    });
    assert.deepEqual(outcome(await register(ofSecond.id)), [422, "supplier_mismatch"]);
    assert.equal(await admin.towDriver.count({ where: { tenant_id: orgA.id, full_name: fullName } }), 0);
    const registered = await register(ofBoth.id);
    assert.equal(registered.status, 201, registered.text);
    const id = registered.body.data.id as string;
    const patch = (body: Json) => call(wide, "PATCH", `/tow-drivers/${id}`, body);
    const now = async () => { const driver = await admin.towDriver.findUniqueOrThrow({ where: { id } }); return [driver.supplier_id, driver.usual_vehicle_id]; };
    assert.deepEqual(outcome(await patch({ usual_vehicle_id: ofSecond.id })), [422, "supplier_mismatch"]);
    assert.deepEqual(await now(), [orgA.both.supplier, ofBoth.id]);
    const moved = await patch({ supplier_id: orgA.second.supplier });
    assert.equal(moved.status, 200, moved.text);
    assert.deepEqual(await now(), [orgA.second.supplier, null], "a troca solta o equipamento do fornecedor antigo");
    assert.equal((await patch({ usual_vehicle_id: ofSecond.id })).status, 200);
    assert.equal((await patch({ usual_vehicle_id: null })).status, 200);
    assert.deepEqual(await now(), [orgA.second.supplier, null]);
  });

  test("equipamento usual fora do alcance de quem grava responde igual ao desconhecido, e a escrita segue fechada a quem não vê a empresa inteira", { timeout: TIMEOUT }, async () => {
    const tenant_id = orgA.id;
    const [near, far] = await Promise.all(["Perto", "Longe"].map(async (name) => {
      const branch = await admin.branch.create({ data: { tenant_id, name: `Filial ${name}`, code: `F${randomUUID().slice(0, 7)}`, kind: "FILIAL", status: "active" } });
      const yard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: `Pátio ${name}`, address: "Rua Exemplo, 2" } });
      await admin.supplierAccessScope.create({ data: { tenant_id, supplier_id: orgA.both.supplier, scope_type: "YARD", yard_id: yard.id, created_by: wide.userId, updated_by: wide.userId } });
      const vehicle = await admin.providerVehicle.create({ data: { tenant_id, branch_id: branch.id, supplier_id: orgA.both.supplier, yard_id: yard.id, plate: plate(), kind: "RAMPA" } });
      return { branch: branch.id, yard: yard.id, vehicle: vehicle.id };
    })) as [{ branch: string; yard: string; vehicle: string }, { branch: string; yard: string; vehicle: string }];
    const local = await actorOf(orgA, "tenant_admin");
    await admin.userAccessScope.updateMany({ where: { tenant_id, user_id: local.userId }, data: { scope_type: "BRANCH", branch_id: near.branch } });
    const { id } = await admin.towDriver.create({ data: { tenant_id, branch_id: near.branch, supplier_id: orgA.both.supplier, full_name: "Guincheiro de perto", yard_id: near.yard } });
    const patch = async (actor: Actor, vehicleId: string) => { const reply = await call(actor, "PATCH", `/tow-drivers/${id}`, { usual_vehicle_id: vehicleId }); return `${reply.status} ${reply.text}`; };
    const unknown = await patch(local, randomUUID());
    // A gravação de guincheiro é área FECHADA (yard-areas): a trava responde antes de ler o equipamento.
    assert.match(unknown, /^403 .*area_needs_whole_company/);
    assert.equal(await patch(local, far.vehicle), unknown);
    assert.equal((await admin.towDriver.findUniqueOrThrow({ where: { id } })).usual_vehicle_id, null);
    assert.equal(await patch(local, near.vehicle), unknown);
    assert.equal((await admin.towDriver.findUniqueOrThrow({ where: { id } })).usual_vehicle_id, null);
    assert.match(await patch(wide, randomUUID()), /^404 .*vehicle_not_found/);
    assert.match(await patch(wide, far.vehicle), /^200 /);
  });
}
