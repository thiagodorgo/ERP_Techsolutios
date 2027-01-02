import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F1) — reenviar a entrada do veículo não abre dois processos. PostgreSQL 16, app inteiro no
// modo prisma, papel efêmero NOSUPERUSER NOBYPASSRLS, duas organizações e dois pátios. Toda chamada manda a página de verdade
// em X-Screen-Path e entra com token de sessão viva: perfil, permissão e recorte são os gravados no banco. Os perfis de pátio usam o papel global no estado que o deploy deixa (migrações + provisionamento).
// Dados sintéticos; preços fictícios.

const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 180_000;
const FIVE = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
const SCREEN = "/patios/processos";
const CONFLICT = "client_action_conflict";
const SAME_PLATE = "open_process_same_plate";

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json; readonly text: string };
type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Org = {
  readonly id: string; readonly yards: readonly string[]; readonly profileId: string; readonly otherProfileId: string;
  readonly typeId: string; readonly catalogId: string; readonly tariffId: string;
};

if (!connectionString) {
  test("B-GRV-PROCESSO-ENTRADA-REENVIO no PostgreSQL requer DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  const applicationName = buildApplicationName("reenvio-entrada");
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let catalog: Record<string, readonly string[]> = {};
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let orgA: Org;
  let orgB: Org;
  let manager: Actor;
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

  async function open(actor: Actor, body: Json): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}`, "x-screen-path": SCREEN },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as Json, text };
  }

  async function seedOrg(label: string): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Reenvio ${label} ${tag}`, slug: `reenvio-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    tenants.push(tenant_id);
    const branch = await admin.branch.create({ data: { tenant_id, name: `Filial ${label}`, code: `FIL-${tag}`, kind: "FILIAL", status: "active" } });
    const yards: string[] = [];
    for (const n of [1, 2]) yards.push((await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: `Pátio ${label}${n}`, address: "Rua Exemplo, 1" } })).id);
    const profileBase = { tenant_id, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } as const;
    const profile = await admin.jurisdictionProfile.create({ data: { ...profileBase, name: `Perfil ${label}` } });
    const other = await admin.jurisdictionProfile.create({ data: { ...profileBase, name: `Perfil ${label} sem remoção` } });
    const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Remoção", custody_profile_id: profile.id } });
    const table = await admin.priceTable.create({ data: { tenant_id, name: `Tabela ${tag}`, currency: "BRL", status: "published", is_active: true } });
    const tariff = await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id: service.id, name: null, unit_price: "180.00", currency: "BRL", origin: "test", status: "active", is_active: true, billing_mode: "AMOUNT" } });
    const type = await admin.vehicleType.create({ data: { tenant_id, name: `Automóvel ${label}`, category: "CAR" } });
    return { id: tenant_id, yards, profileId: profile.id, otherProfileId: other.id, typeId: type.id, catalogId: service.id, tariffId: tariff.id };
  }

  type Scope = { readonly yardId?: string; readonly profileId?: string; readonly organization?: true };
  async function actorOf(org: Org, roleKey: string, scopes: readonly Scope[]): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: roleKey, email: `${roleKey}-${randomUUID().slice(0, 8)}@reenvio.test`, status: "active" } });
    let roleId = (await admin.role.findFirst({ where: { tenant_id: roleKey.startsWith("legacy_") ? null : tenant_id, key: roleKey } }))?.id;
    if (!roleId) {
      roleId = (await admin.role.create({ data: { tenant_id, key: roleKey, name: roleKey, scope: "tenant" } })).id;
      // Papel da organização do teste: só chaves de operação. As de tela entrariam na conta global de outra suíte (T-P4-a).
      await grantCatalog(roleId, roleKey, (key) => !key.startsWith("screen:"));
    }
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    for (const scope of scopes) {
      await admin.userAccessScope.create({ data: {
        tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id,
        scope_type: scope.organization ? "ORGANIZATION" : scope.yardId ? "YARD" : "AUTHORITY",
        ...(scope.yardId ? { yard_id: scope.yardId } : {}), ...(scope.profileId ? { jurisdiction_profile_id: scope.profileId } : {}),
      } });
    }
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 60 * 60 * 1000) } });
    const token = await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: [roleKey], session_id: session.id });
    return { tenantId: tenant_id, userId: user.id, token };
  }
  async function grantCatalog(role_id: string, roleKey: string, wanted: (key: string) => boolean = () => true): Promise<void> {
    const ids: string[] = [];
    for (const key of catalog[roleKey]!.filter(wanted)) ids.push((await ensurePermission(admin as never, key)).id);
    await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id, permission_id })), skipDuplicates: true });
  }

  const plate = () => `R${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`;
  const entry = (org: Org, overrides: Json = {}): Json => ({
    profile_id: org.profileId, yard_id: org.yards[0], vehicle_type_id: org.typeId, origin_authority: "Autoridade Municipal", vehicle_plate: plate(),
    owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-0001",
    charge_items: [{ kind: "REMOVAL", tariff_id: org.tariffId, service_catalog_id: org.catalogId, quantity: "1" }], ...overrides,
  });
  const keyed = (org: Org, overrides: Json = {}): Json => entry(org, { client_action_id: randomUUID(), ...overrides });
  const withoutCharge = (org: Org): Json => ({ profile_id: org.otherProfileId, charge_items: [] });

  /** O que ficou gravado para uma placa: processos, cobranças, eventos (com a sequência) e auditoria de abertura. */
  async function recorded(tenantId: string, vehiclePlate: string): Promise<Json> {
    const processes = await admin.impoundProcess.findMany({ where: { tenant_id: tenantId, vehicle_plate: vehiclePlate }, select: { id: true } });
    const ids = processes.map((row) => row.id);
    const charges = await admin.processCharge.findMany({ where: { process_id: { in: ids } } });
    const events = await admin.custodyEvent.findMany({ where: { process_id: { in: ids } }, orderBy: { seq: "asc" } });
    const audits = await admin.auditLog.findMany({ where: { tenant_id: tenantId, action: "impound.created", entity_id: { in: ids } } });
    return { processes: ids.length, charges: charges.map((row) => Number(row.total_amount).toFixed(2)), events: events.map((row) => row.seq), audits: audits.length };
  }
  const ONCE = { processes: 1, charges: ["180.00"], events: [1, 2], audits: 1 };
  const ONCE_NO_CHARGE = { processes: 1, charges: [], events: [1], audits: 1 };
  const reason = (reply: Reply) => [reply.status, reply.body.error?.reason];

  /** Põe o processo num estado de partida sem passar pelos gatilhos da máquina de estados (só preparo). */
  async function setProcess(id: string, data: Json): Promise<void> {
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.impoundProcess.update({ where: { id }, data });
    });
  }

  test("preparo: papel sem superusuário e sem bypass, app no modo prisma, duas organizações", { timeout: TIMEOUT }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, withApplicationName(connectionString, applicationName));
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls, current_setting('application_name') AS name FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false, name: applicationName });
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
    for (const key of FIVE) await grantCatalog((await admin.role.findFirstOrThrow({ where: { tenant_id: null, key } })).id, key);
    manager = await actorOf(orgA, "manager", [{ organization: true }]);
  });

  test("T-01 reenvio da entrada devolve o processo aberto, com e sem cobrança", { timeout: TIMEOUT }, async () => {
    for (const [label, body, expected] of [["com cobrança", keyed(orgA), ONCE], ["sem cobrança", keyed(orgA, withoutCharge(orgA)), ONCE_NO_CHARGE]] as const) {
      const first = await open(manager, body);
      const again = await open(manager, body);
      assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), expected, label);
      assert.deepEqual([first.status, again.status], [201, 200], `${label}: ${first.text} ${again.text}`);
      assert.equal(again.body.data.id, first.body.data.id, label);
      assert.deepEqual([first.body.replayed, again.body.replayed], [undefined, true], label);
    }
  });

  test("T-01b os cinco perfis de pátio: abrir, repetir, mudar o dado", { timeout: TIMEOUT }, async () => {
    for (const roleKey of FIVE) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: orgA.yards[0] }]);
      const body = keyed(orgA);
      const first = await open(actor, body);
      const again = await open(actor, body);
      const changed = await open(actor, { ...body, vehicle_color: "Outra cor" });
      assert.deepEqual([first.status, again.status, ...reason(changed)], [201, 200, 409, CONFLICT], `${roleKey}: ${first.text} ${again.text} ${changed.text}`);
      assert.deepEqual(changed.body.error.details, { processId: first.body.data.id }, roleKey);
      assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE, roleKey);
    }
    // Controle: quem não tem a permissão gravada no banco é recusado, com chave ou sem.
    const consultation = await actorOf(orgA, "legacy_consultation", [{ yardId: orgA.yards[0] }]);
    const refused = keyed(orgA);
    assert.equal((await open(consultation, refused)).status, 403);
    assert.equal((await recorded(orgA.id, refused.vehicle_plate)).processes, 0);
  });

  test("T-01c a repetição vale depois de trocar a tarifa e de vencer a autorização do dia", { timeout: TIMEOUT }, async () => {
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const { deriveBusinessDate } = await import("../src/config/business-time.js");
    const grantor = await actorOf(orgA, "manager", [{ organization: true }]);
    const grant = await admin.impoundLateEntryGrant.create({ data: {
      tenant_id: orgA.id, requester_user_id: manager.userId, approver_user_id: grantor.userId, scope: "impound_entry",
      valid_on: new Date(`${deriveBusinessDate(new Date())}T00:00:00Z`), reason: "Lançamento de outro dia",
    } });
    const body = keyed(orgA, { entered_at: twoDaysAgo, entry_date_reason: "Lançado depois" });
    const first = await open(manager, body);
    assert.equal(first.status, 201, first.text);
    await admin.impoundLateEntryGrant.delete({ where: { id: grant.id } });
    await admin.tariff.update({ where: { id: orgA.tariffId }, data: { status: "inactive", is_active: false } });
    try {
      const again = await open(manager, body);
      assert.deepEqual([again.status, again.body.data?.id], [200, first.body.data.id], again.text);
      assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE);
      // Controle: o mesmo pedido com chave nova é recusado, então foi a chave que devolveu o processo.
      assert.equal((await open(manager, { ...body, client_action_id: randomUUID() })).status, 403);
    } finally {
      await admin.tariff.update({ where: { id: orgA.tariffId }, data: { status: "active", is_active: true } });
    }
  });

  test("T-01e reenviar a chave de um processo anulado: 409 com o motivo, nada criado nem cobrado; com chave nova, abre outro", { timeout: TIMEOUT }, async () => {
    const body = keyed(orgA);
    const first = await open(manager, body);
    assert.equal(first.status, 201, first.text);
    await setProcess(first.body.data.id, { status: "CANCELLED", voided_at: new Date() });
    const replies = [await open(manager, body), ...(await Promise.all([open(manager, body), open(manager, body)]))];
    assert.deepEqual(replies.map(reason), Array(3).fill([409, "open_process_voided"]), replies.map((reply) => reply.text).join("\n"));
    assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE);
    assert.equal((await open(manager, { ...body, client_action_id: randomUUID(), warn_open_process: true })).status, 201);
    assert.equal((await recorded(orgA.id, body.vehicle_plate)).processes, 2);
  });

  /** Segura a tarifa numa transação à parte: a abertura para DEPOIS do INSERT do processo e do evento, na leitura da tarifa. */
  async function holdingTariff(run: (holderPid: number, release: () => void) => Promise<void>): Promise<void> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let ready!: (pid: number) => void;
    const held = new Promise<number>((resolve) => { ready = resolve; });
    const holder = admin.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid FROM tariffs WHERE id = ${orgA.tariffId}::uuid FOR UPDATE`;
      ready(row!.pid);
      await released;
    }, { timeout: 60_000 });
    try {
      await run(await held, release);
    } finally {
      release();
      await holder;
    }
  }
  async function pidBlockedBy(blocker: number): Promise<number> {
    const rows = await admin.$queryRaw<Array<{ pid: number }>>`
      SELECT pid::int AS pid FROM pg_stat_activity WHERE application_name = ${applicationName} AND ${blocker}::int = ANY(pg_blocking_pids(pid))`;
    assert.equal(rows.length, 1, "uma só sessão do app presa neste bloqueador");
    return rows[0]!.pid;
  }

  test("T-02 dois envios ao mesmo tempo abrem um processo", { timeout: TIMEOUT }, async () => {
    const body = keyed(orgA);
    await holdingTariff(async (holder, release) => {
      const first = open(manager, body);
      assert.match(await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: holder, loser: first, label: "1º parado depois do INSERT" }), /^bloqueado: .*tariff/);
      const winner = await pidBlockedBy(holder);
      const second = open(manager, body);
      // No código sem a chave, o 2º não espera o 1º: para na mesma tarifa. A asserção da espera é o vermelho da corrida.
      const wait = await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 2, loser: second, label: "2º esperando" });
      const waitingOnWinner = await admin.$queryRaw<Json[]>`SELECT 1 AS um FROM pg_stat_activity WHERE application_name = ${applicationName} AND ${winner}::int = ANY(pg_blocking_pids(pid))`;
      release();
      const [a, b] = await Promise.all([first, second]);
      assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE, wait);
      assert.deepEqual([a.status, b.status], [201, 200], `${a.text} ${b.text}`);
      assert.equal(a.body.data.id, b.body.data.id);
      assert.equal(waitingOnWinner.length, 1, `o 2º esperava o 1º na chave: ${wait}`);
    });
  });

  test("T-02b se o 1º se desfaz, o 2º abre, e a cadeia não tem buraco", { timeout: TIMEOUT }, async () => {
    const body = keyed(orgA);
    await holdingTariff(async (holder, release) => {
      const first = open(manager, body);
      await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: holder, loser: first, label: "1º parado depois do INSERT" });
      const winner = await pidBlockedBy(holder);
      const second = open(manager, body);
      await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 2, loser: second, label: "2º esperando" });
      await admin.$queryRaw`SELECT pg_terminate_backend(${winner}::int)`;
      const lost = await first;
      assert.ok(lost.status >= 500, `o 1º caiu: ${lost.status} ${lost.text}`);
      release();
      const opened = await second;
      assert.equal(opened.status, 201, opened.text);
    });
    assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE);
  });

  test("T-02c seis envios simultâneos, com e sem cobrança e com o aviso ligado: um 201, o resto 200", { timeout: TIMEOUT }, async () => {
    for (const [overrides, expected] of [[{}, ONCE], [withoutCharge(orgA), ONCE_NO_CHARGE]] as const) {
      const body = keyed(orgA, { ...overrides, warn_open_process: true });
      const replies = await Promise.all(Array.from({ length: 6 }, () => open(manager, body)));
      assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 200, 200, 200, 201], replies.map((reply) => reply.text).join("\n"));
      assert.equal(new Set(replies.map((reply) => reply.body.data.id)).size, 1);
      assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), expected);
    }
  });

  test("T-03 mesma chave com outro dado é recusada, campo a campo", { timeout: TIMEOUT }, async () => {
    const { OPEN_REQUEST_FIELDS } = await import("../src/modules/impound/impound.open-request.js");
    const body = keyed(orgA, withoutCharge(orgA));
    const first = await open(manager, body);
    assert.equal(first.status, 201, first.text);
    // Um valor válido e diferente do pedido, por campo. O teste sem banco repete a lista com TODOS os campos preenchidos.
    const special: Json = {
      yard_id: orgA.yards[1], vehicle_unidentified: true, vehicle_renavam: "00123456780", vehicle_year: 2021, vehicle_category: "MOTORCYCLE", removal_called_time: "08:01", removal_arrival_time: "09:01",
      removal_distance_km: "10.6", owner_postal_code: "01001001", owner_state: "RJ", owner_ibge: "3304557", entered_at: new Date().toISOString(),
      charge_items: [{ kind: "REMOVAL", tariff_id: orgA.tariffId, service_catalog_id: orgA.catalogId, quantity: "1" }],
    };
    const wrong: string[] = [];
    for (const field of Object.keys(OPEN_REQUEST_FIELDS)) {
      const value = special[field] ?? (field.endsWith("_id") ? randomUUID() : field === "vehicle_plate" ? plate() : "Outro valor");
      const reply = await open(manager, { ...body, [field]: value, ...(field === "vehicle_unidentified" ? { unidentified_reason: "Placa ilegível" } : {}) });
      if (reply.status !== 409 || reply.body.error?.reason !== CONFLICT || reply.body.error?.details?.processId !== first.body.data.id) wrong.push(`${field}: ${reply.status} ${reply.text.slice(0, 160)}`);
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE_NO_CHARGE);
  });

  test("T-04 alcance: outra pessoa, pátio retirado, outra organização, sem chave e mesma placa", { timeout: TIMEOUT }, async () => {
    const [yard, otherYard] = orgA.yards as [string, string];
    const owner = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard }]);
    const colleague = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard }]);
    const body = keyed(orgA);
    const first = await open(owner, body);
    assert.equal(first.status, 201, first.text);

    const byColleague = await open(colleague, body);
    assert.deepEqual([...reason(byColleague), byColleague.body.error?.details], [409, CONFLICT, undefined], byColleague.text);
    assert.ok(!byColleague.text.includes(first.body.data.id), "o identificador do processo não vaza");

    const inB = await actorOf(orgB, "legacy_yard_operator", [{ yardId: orgB.yards[0] }]);
    const sameKeyInB = await open(inB, entry(orgB, { client_action_id: body.client_action_id }));
    assert.equal(sameKeyInB.status, 201, `a mesma chave é livre em outra organização: ${sameKeyInB.text}`);

    await admin.userAccessScope.updateMany({ where: { user_id: owner.userId }, data: { yard_id: otherYard } });
    assert.equal((await open(owner, body)).status, 404, "pátio retirado do acesso");
    const elsewhere = await open(owner, { ...body, yard_id: otherYard });
    assert.deepEqual([...reason(elsewhere), elsewhere.body.error?.details], [409, CONFLICT, undefined], elsewhere.text);
    assert.ok(!elsewhere.text.includes(first.body.data.id));
    assert.deepEqual(await recorded(orgA.id, body.vehicle_plate), ONCE);

    const noKey = entry(orgA);
    assert.deepEqual([(await open(manager, noKey)).status, (await open(manager, noKey)).status], [201, 201], "sem chave: como hoje");
    const samePlate = entry(orgA);
    for (let n = 0; n < 2; n += 1) assert.equal((await open(manager, { ...samePlate, client_action_id: randomUUID() })).status, 201);
    assert.equal((await recorded(orgA.id, samePlate.vehicle_plate)).processes, 2, "mesma placa com duas chaves: duas passagens");
  });

  test("T-05 placa já aberta no pátio avisa e só grava com confirmação", { timeout: TIMEOUT }, async () => {
    const [yard, otherYard] = orgA.yards as [string, string];
    const first = await open(manager, keyed(orgA, { yard_id: yard, warn_open_process: true }));
    assert.equal(first.status, 201, first.text);
    const vehicle_plate = first.body.data.vehiclePlate as string;
    const again = keyed(orgA, { vehicle_plate: ` ${vehicle_plate.toLowerCase()} `, warn_open_process: true });
    const warned = await open(manager, again);
    assert.deepEqual(reason(warned), [409, SAME_PLATE], warned.text);
    const [cited, ...rest] = warned.body.error.details.processes;
    assert.deepEqual([rest.length, Object.keys(cited).sort(), cited.id, cited.status], [0, ["id", "openedAt", "status"], first.body.data.id, "IN_REMOVAL"]);
    assert.equal((await recorded(orgA.id, vehicle_plate)).processes, 1, "nada gravado");

    // Alcance só pelo perfil normativo: o processo existente é de outro perfil, a pessoa não o vê, e o 409 vem sem detalhes.
    const byAuthority = await actorOf(orgA, "manager", [{ profileId: orgA.otherProfileId }]);
    const hidden = await open(byAuthority, keyed(orgA, { ...withoutCharge(orgA), vehicle_plate, warn_open_process: true }));
    assert.deepEqual([...reason(hidden), hidden.body.error?.details], [409, SAME_PLATE, undefined], hidden.text);
    assert.ok(!hidden.text.includes(first.body.data.id));

    const confirmed = await open(manager, { ...again, confirm_open_process: true });
    assert.equal(confirmed.status, 201, confirmed.text);
    assert.equal((await open(manager, again)).status, 200, "a mesma chave, depois de confirmada, devolve o processo em vez do aviso");
    assert.equal((await recorded(orgA.id, vehicle_plate)).processes, 2);

    assert.equal((await open(manager, keyed(orgA, { vehicle_plate, yard_id: otherYard, warn_open_process: true }))).status, 201, "outro pátio: sem aviso");
    assert.equal((await open(manager, keyed(orgA, { vehicle_plate }))).status, 201, "sem pedir o aviso: como hoje");
    for (let n = 0; n < 2; n += 1) {
      const nameless = await open(manager, keyed(orgA, { vehicle_plate: undefined, vehicle_unidentified: true, unidentified_reason: "Placa ilegível", warn_open_process: true }));
      assert.deepEqual(reason(nameless), [422, "creation_requirement_missing"], `sem placa não nasce, e o aviso não muda isso: ${nameless.text}`);
    }

    const { IMPOUND_STATUSES } = await import("../src/modules/impound/impound.types.js");
    const closed = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
    for (const status of IMPOUND_STATUSES) {
      const old = await open(manager, keyed(orgA));
      await setProcess(old.body.data.id, { status, ...(status === "CANCELLED" ? { voided_at: new Date() } : {}) });
      const reply = await open(manager, keyed(orgA, { vehicle_plate: old.body.data.vehiclePlate, warn_open_process: true }));
      assert.equal(reply.status, closed.includes(status) ? 201 : 409, `${status}: ${reply.text.slice(0, 200)}`);
    }
  });

  test("T-09 o portal ignora anulado e prefere quem chegou ao pátio", { timeout: TIMEOUT }, async () => {
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    const portal = await createDefaultImpoundService();
    const passages = async (count: number): Promise<{ plate: string; ids: string[] }> => {
      const vehicle_plate = plate();
      const ids: string[] = [];
      for (let n = 0; n < count; n += 1) {
        const reply = await open(manager, keyed(orgA, { vehicle_plate }));
        assert.equal(reply.status, 201, reply.text);
        await setProcess(reply.body.data.id, { created_at: new Date(Date.now() - (count - n) * 60_000) });
        ids.push(reply.body.data.id);
      }
      return { plate: vehicle_plate, ids };
    };
    const seen = async (vehiclePlate: string) => (await portal.findByIdentity(orgA.id, vehiclePlate))?.id;
    const voided = { status: "CANCELLED", voided_at: new Date() };

    const repeated = await passages(2);
    assert.equal(await seen(repeated.plate), repeated.ids[1], "dois sem chegada: o mais novo, como hoje");
    await setProcess(repeated.ids[1]!, voided);
    assert.equal(await seen(repeated.plate), repeated.ids[0], "anulado mais novo não aparece");
    await setProcess(repeated.ids[0]!, voided);
    assert.equal(await seen(repeated.plate), undefined, "só anulados: nada");

    const arrived = await passages(2);
    await setProcess(arrived.ids[0]!, { status: "ACTIVE_CUSTODY", entered_at: new Date() });
    assert.equal(await seen(arrived.plate), arrived.ids[0], "entre dois abertos, o que chegou ao pátio");

    const reentry = await passages(2);
    await setProcess(reentry.ids[0]!, { status: "RELEASED", entered_at: new Date() });
    assert.equal(await seen(reentry.plate), reentry.ids[1], "reentrada legítima: a passagem nova");
    assert.equal(await portal.findByIdentity(orgB.id, reentry.plate), undefined, "outra organização não vê");
  });

  test("T-12 remoção pela OS abre um processo por OS, em sequência e ao mesmo tempo", { timeout: TIMEOUT }, async () => {
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    const service = await createDefaultImpoundService();
    const os = await admin.workOrder.create({ data: { tenant_id: orgA.id, code: `WO-${randomUUID().slice(0, 8)}`, title: "Remoção", customer_name: "Cliente Sintético", status: "completed", yard_id: orgA.yards[0] } });
    const removal = { tenantId: orgA.id, serviceOrderId: os.id, profileId: orgA.profileId, yardId: orgA.yards[0], originAuthority: "Autoridade Municipal", completedAt: new Date() };
    const passes = [await service.openFromRemoval(removal), await service.openFromRemoval(removal), ...(await Promise.all([service.openFromRemoval(removal), service.openFromRemoval(removal)]))];
    assert.deepEqual(passes.map((pass) => pass.opened), [true, false, false, false]);
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: orgA.id, service_order_id: os.id } }), 1);
  });
}
