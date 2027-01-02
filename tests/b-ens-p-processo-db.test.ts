import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// O pátio e a remuneração enxergam o necessário, no PostgreSQL, com o app inteiro sob papel sem superusuário e sem bypass
// de isolamento. Duas organizações; dois pátios na primeira. Dados sintéticos.

const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 180_000;
const LIST = "/patios/processos";
// Só o que o cenário usa: papel e concessão são tabelas globais, lidas por outras suítes no mesmo banco.
const NEEDED: Record<string, readonly string[]> = { legacy_yard_operator: ["impound:read", "impound:allocate"], finance: ["commissions:settle", "impound:read"], auditor: ["audit.read", "impound:read"] };

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json; readonly text: string };
type Actor = { readonly token: string; readonly userId: string };
type Yard = { readonly id: string; readonly name: string; readonly spot: { readonly id: string; readonly code: string } };
type Org = { readonly id: string; readonly profileId: string; readonly typeId: string; readonly yards: readonly Yard[] };

if (!connectionString) {
  test("bloco P no PostgreSQL requer DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let signToken: (input: { user_id: string; tenant_id: string; email: string; roles: string[] }) => Promise<string>;
  let orgA: Org;
  let orgB: Org;
  let operator: Actor;
  const tenants: string[] = [];

  after(async () => {
    if (server) await closeServer(server);
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, []);
      }, { timeout: 60_000 });
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function get(actor: Actor, route: string, screen = LIST): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${route}`, { headers: { authorization: `Bearer ${actor.token}`, "x-screen-path": screen } });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as Json, text };
  }

  async function seedOrg(label: string, yardNames: readonly string[]): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({
      data: { name: `Bloco P ${label} ${tag}`, slug: `bloco-p-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] },
    });
    tenants.push(tenant_id);
    const { id: branch_id } = await admin.branch.create({ data: { tenant_id, name: `Filial ${label}`, code: `FIL-${tag}`, kind: "FILIAL", status: "active" } });
    const yards: Yard[] = [];
    for (const name of yardNames) {
      const yard = await admin.yard.create({ data: { tenant_id, branch_id, name, address: "Rua Exemplo, 1" } });
      const area = await admin.yardArea.create({ data: { tenant_id, yard_id: yard.id, kind: "AREA", name: "Setor A" } });
      const spot = await admin.yardSpot.create({ data: { tenant_id, area_id: area.id, code: `V-${randomUUID().slice(0, 4)}` } });
      yards.push({ id: yard.id, name, spot: { id: spot.id, code: spot.code } });
    }
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Perfil ${label}`, scope: "PUBLIC_AGREEMENT" } });
    const type = await admin.vehicleType.create({ data: { tenant_id, name: `Automóvel ${label}`, category: "CAR" } });
    return { id: tenant_id, profileId: profile.id, typeId: type.id, yards };
  }

  async function seedProcess(org: Org, yard: Yard, ownerName: string | null, parked = false): Promise<string> {
    const [row] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_type_id, vehicle_unidentified, status, entered_at, yard_id, owner_name)
      VALUES (${org.id}::uuid, ${org.profileId}::uuid, 'Autoridade Municipal', ${`P${randomUUID().slice(0, 6).toUpperCase()}`}, ${org.typeId}::uuid, false, 'ACTIVE_CUSTODY', now(), ${yard.id}::uuid, ${ownerName})
      RETURNING id`;
    if (parked) await admin.yardSpot.update({ where: { id: yard.spot.id }, data: { status: "OCCUPIED", current_process_id: row!.id } });
    return row!.id;
  }

  async function actorOf(org: Org, roleKey: string, yardId?: string): Promise<Actor> {
    const user = await admin.user.create({ data: { tenant_id: org.id, name: roleKey, email: `${roleKey}-${randomUUID().slice(0, 8)}@bloco-p.test`, status: "active" } });
    const legacy = roleKey.startsWith("legacy_");
    const found = legacy
      ? await admin.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey } })
      : await admin.role.create({ data: { tenant_id: org.id, key: roleKey, name: roleKey, scope: "tenant" } });
    const ids: string[] = [];
    for (const key of NEEDED[roleKey]!) ids.push((await ensurePermission(admin as never, key)).id);
    await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: found.id, permission_id })), skipDuplicates: true });
    await admin.userRoleAssignment.create({ data: { tenant_id: org.id, user_id: user.id, role_id: found.id } });
    await admin.userAccessScope.create({
      data: { tenant_id: org.id, user_id: user.id, created_by: user.id, updated_by: user.id, scope_type: yardId ? "YARD" : "ORGANIZATION", ...(yardId ? { yard_id: yardId } : {}) },
    });
    return { userId: user.id, token: await signToken({ user_id: user.id, tenant_id: org.id, email: user.email, roles: [roleKey] }) };
  }

  test("preparo: app no modo prisma, sob papel sem superusuário e sem bypass", { timeout: TIMEOUT }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, auth, { env }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/auth/index.js"),
      import("../src/config/env.js"),
    ]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    impound.resetImpoundRuntimeForTests();
    signToken = auth.signAccessToken;
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    orgA = await seedOrg("A", ["Pátio Norte", "Pátio Sul"]);
    orgB = await seedOrg("B", ["Pátio Alheio"]);
    operator = await actorOf(orgA, "legacy_yard_operator", orgA.yards[0]!.id);
  });

  test("P1: o Operador de Pátio recebe pátio, tipo e vaga do próprio processo; o cadastro de Pátios segue 403", { timeout: TIMEOUT }, async () => {
    const [own] = orgA.yards as [Yard, Yard];
    const parked = await seedProcess(orgA, own, null, true);
    const noSpot = await seedProcess(orgA, own, "");
    const detail = await get(operator, `/impound-processes/${parked}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.body.data.yardName, "Pátio Norte");
    assert.equal(detail.body.data.vehicleTypeName, "Automóvel A");
    assert.deepEqual(detail.body.data.currentSpot, own.spot);
    const empty = await get(operator, `/impound-processes/${noSpot}`);
    assert.equal(empty.body.data.currentSpot, null);
    for (const route of ["/yards", `/yards/${own.id}/occupancy`]) assert.equal((await get(operator, route, "/patios/mapa")).status, 403, route);
  });

  test("P1: processo de outro pátio ou de outra organização dá 404 e não aparece na lista", { timeout: TIMEOUT }, async () => {
    const other = await seedProcess(orgA, orgA.yards[1]!, "Pessoa de Teste", true);
    const foreign = await seedProcess(orgB, orgB.yards[0]!, null, true);
    for (const id of [other, foreign]) {
      const response = await get(operator, `/impound-processes/${id}`);
      assert.equal(response.status, 404, response.text);
      assert.doesNotMatch(response.text, /Pátio (Sul|Alheio)|V-/);
    }
    const list = await get(operator, "/impound-processes");
    assert.equal(list.status, 200, list.text);
    assert.deepEqual([...new Set((list.body.items as Json[]).map((item) => item.yardName))], ["Pátio Norte"]);
    for (const hidden of [other, foreign, "Pátio Sul", "Pátio Alheio"]) assert.ok(!list.text.includes(hidden), hidden);
  });

  test("P5: 'sem proprietário' no banco é o mesmo da memória: vazio conta, nome e só espaços não", { timeout: TIMEOUT }, async () => {
    const [own] = orgA.yards as [Yard, Yard];
    const named = await seedProcess(orgA, own, "Pessoa de Teste");
    const blanks = await seedProcess(orgA, own, "   ");
    const reply = await get(operator, "/impound-processes?person_gap=missing_owner");
    assert.equal(reply.status, 200, reply.text);
    const ids = (reply.body.items as Json[]).map((item) => item.id);
    assert.equal(ids.length, 2, "os dois da P1: nulo e vazio");
    assert.equal(reply.body.pagination.total, 2);
    for (const filled of [named, blanks]) assert.ok(!ids.includes(filled));
  });

  test("P4: a auditoria só entrega o processo que o leitor pode abrir", { timeout: TIMEOUT }, async () => {
    const reader = await actorOf(orgA, "auditor", orgA.yards[0]!.id);
    const own = await seedProcess(orgA, orgA.yards[0]!, "Pessoa de Teste");
    const other = await seedProcess(orgA, orgA.yards[1]!, "Pessoa de Teste");
    const foreign = await seedProcess(orgB, orgB.yards[0]!, "Pessoa de Teste");
    const { EnterpriseAuditLogService } = await import("../src/modules/core-saas/audit/audit-log.service.js");
    const { AuditLogRepository } = await import("../src/modules/core-saas/repositories/audit-log.repository.js");
    const writer = new EnterpriseAuditLogService(new AuditLogRepository(admin), { publishEvent: false });
    for (const id of [own, other, foreign]) {
      await writer.record({ tenantId: orgA.id, actorId: reader.userId, action: "impound.updated", resourceType: "impound_process", resourceId: id });
    }
    const reply = await get(reader, "/audit-events?action=impound.updated", "/audit");
    assert.equal(reply.status, 200, reply.text);
    assert.equal((reply.body.data as Json[]).length, 3, "os três eventos aparecem");
    assert.deepEqual((reply.body.data as Json[]).flatMap((event) => event.processId ?? []), [own]);
    for (const hidden of [other, foreign]) assert.ok(!reply.text.includes(hidden), "processo fora do alcance não sai");
  });

  test("P3: quem paga acha o profissional pelo nome; CNH, rastreamento e a outra organização não aparecem", { timeout: TIMEOUT }, async () => {
    const payer = await actorOf(orgA, "finance");
    const person = async (org: Org, full_name: string, cnh_number: string, tracking_consent: boolean) => {
      const user = await admin.user.create({ data: { tenant_id: org.id, name: full_name, email: `${randomUUID()}@bloco-p.test`, status: "active" } });
      await admin.operatorProfile.create({ data: { tenant_id: org.id, user_id: user.id, full_name, cnh_number, tracking_consent } });
    };
    await person(orgA, "Ana Exemplo", "55501234567", true);
    await person(orgA, "Beto Exemplo", "55509876543", false);
    await person(orgB, "Carla Exemplo", "55500000000", true);
    const names = async (query: string) => {
      const reply = await get(payer, `/operator-profiles${query}`, "/finance/commissions");
      assert.equal(reply.status, 200, reply.text);
      for (const item of reply.body.items as Json[]) assert.deepEqual(Object.keys(item).sort(), ["fullName", "id", "isActive", "userId"]);
      return (reply.body.items as Json[]).map((item) => item.fullName as string).sort();
    };
    assert.deepEqual(await names(""), ["Ana Exemplo", "Beto Exemplo"]);
    assert.deepEqual(await names("?search=Ana"), ["Ana Exemplo"]);
    assert.deepEqual(await names("?search=5550"), [], "a CNH não é pesquisada");
    for (const consent of ["true", "false"]) assert.equal((await names(`?has_consent=${consent}`)).length, 2, "o filtro não revela quem é rastreado");
  });
}
