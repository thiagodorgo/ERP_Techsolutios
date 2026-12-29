// Opções da troca de pátio (GET …/yard-transfer-options) no PostgreSQL: quem autoriza a saída escolhe o destino sem ler o
// cadastro de pátios, com as mesmas recusas do registro da troca, e só vê o que o registro aceita. A aplicação fala com o
// banco por um papel sem bypass de RLS; o filtro de organização é medido também sem essa proteção (papel administrador).
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "exige DATABASE_URL de um PostgreSQL próprio da tarefa.");

type Json = Record<string, any>;
const APPROVER = "impound:read,impound:transition,release:approve"; // sem yard:read, de propósito

let admin: PrismaClient;
let role: Awaited<ReturnType<typeof createEphemeralRole>>;
let server: Server;
let base: string;
let org: Awaited<ReturnType<typeof seedOrg>>;
let other: Awaited<ReturnType<typeof seedOrg>>;
let store: { saveTenant(tenant: any): unknown; saveUser(user: any): unknown };

async function seedOrg(tag: string) {
  const tenant = { id: randomUUID(), name: `Troca ${tag} ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
  store.saveTenant(tenant);
  await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `troca-${tenant.id.slice(0, 8)}` } });
  const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  const yard = async (name: string, active = true) => {
    const row = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await insertFilialSql(admin, tenant.id), name, address: "Endereço reservado", active } });
    const area = await admin.yardArea.create({ data: { tenant_id: tenant.id, yard_id: row.id, kind: "BLOCK", name: "Quadra" } });
    return { id: row.id, areaId: area.id };
  };
  const spot = (areaId: string, code: string, data: Json = {}) =>
    admin.yardSpot.create({ data: { tenant_id: tenant.id, area_id: areaId, code, status: "FREE", ...data } });
  const process = async (yardId: string, areaId: string, code: string, status = "ACTIVE_CUSTODY") => {
    const row = await admin.impoundProcess.create({
      data: {
        tenant_id: tenant.id, yard_id: yardId, profile_id: profile.id,
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
        status, entered_at: new Date(Date.now() - 60_000), origin_authority: "Autoridade", vehicle_plate: `TRC${code}`, vehicle_unidentified: false,
        vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Cinza", removal_document_number: `REM-${code}`,
      },
    });
    await spot(areaId, code, { status: "OCCUPIED", current_process_id: row.id });
    return row.id;
  };
  const user = async (yardId?: string) => {
    const id = randomUUID();
    const email = `troca-${id.slice(0, 8)}@example.test`;
    store.saveUser({ id, tenantId: tenant.id, name: "Pessoa", email, roles: ["manager"], branchIds: [], teams: [], status: "active", createdAt: new Date() });
    await admin.user.create({ data: { id, tenant_id: tenant.id, name: "Pessoa", email } });
    await admin.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: id, scope_type: yardId ? "YARD" : "ORGANIZATION", ...(yardId ? { yard_id: yardId } : {}), created_by: id, updated_by: id },
    });
    return id;
  };
  const from = await yard("A Origem");
  const to = await yard("B Destino");
  return {
    tenantId: tenant.id, from, to, yard, spot, process, user,
    boss: await user(),
    processId: await process(from.id, from.areaId, "0A01"),
    free: await spot(to.areaId, "L-01", { vehicle_class: "CAR", covered: true }),
  };
}

async function call(target: typeof org, userId: string, path: string, permissions = APPROVER, body?: Json) {
  const response = await fetch(`${base}/api/v1/impound-processes/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-tenant-id": target.tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: (await response.json()) as Json };
}
const options = (target: typeof org, userId: string, processId: string, permissions?: string) =>
  call(target, userId, `${processId}/yard-transfer-options`, permissions);

before(async () => {
  admin = createPrismaClient(connectionString);
  role = await createEphemeralRole(admin, connectionString);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  (globalThis as { prisma?: unknown }).prisma = role.client;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
  ]);
  resetImpoundRuntimeForTests();
  const memory = new InMemoryCoreSaasStore();
  store = memory;
  org = await seedOrg("um");
  other = await seedOrg("dois");
  server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(memory))).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await role?.drop();
  await admin?.$disconnect();
});

test("só pátios ativos da organização, diferentes do atual, e só vagas livres, sem nada além do combinado", async () => {
  const closed = await org.yard("C Fechado", false);
  await org.spot(closed.areaId, "F-01");
  await org.spot(org.from.areaId, "O-01");
  await org.spot(org.to.areaId, "L-02", { status: "BLOCKED" });
  await org.process(org.to.id, org.to.areaId, "L-03");
  const { status, body } = await options(org, org.boss, org.processId);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.data, {
    yards: [{ id: org.to.id, name: "B Destino", spots: [{ id: org.free.id, code: "L-01", vehicleClass: "CAR", covered: true }] }],
  });
});

test("outra organização nunca aparece, nem quando o banco não protege", async () => {
  const seen = async (target: typeof org) => (await options(target, target.boss, target.processId)).body.data.yards.map((yard: Json) => yard.id);
  assert.deepEqual([await seen(org), await seen(other)], [[org.to.id], [other.to.id]]);
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const listed = await new RlsPrismaImpoundRepository(admin).listYardTransferOptions({ tenantId: org.tenantId, processId: org.processId, fromYardId: org.from.id });
  assert.deepEqual(listed.map((yard) => yard.id), [org.to.id], "sem a proteção do banco, o filtro da consulta basta");
  const foreign = await options(org, org.boss, other.processId);
  assert.deepEqual([foreign.status, foreign.body.error?.reason], [404, "not_found"]);
});

test("quem não autoriza ou não dirige a saída recebe 403; fora do alcance é inexistente", async () => {
  const refusal = async (userId: string, permissions?: string) => {
    const { status, body } = await options(org, userId, org.processId, permissions);
    return [status, body.error?.reason];
  };
  assert.deepEqual(await refusal(org.boss, "impound:read,impound:transition,yard:read"), [403, "exit_authorization_required"]);
  assert.equal((await refusal(org.boss, "impound:read,release:approve,yard:read"))[0], 403);
  const missing = await options(org, org.boss, randomUUID());
  const outside = await options(org, await org.user(org.to.id), org.processId);
  assert.deepEqual([outside.status, outside.body.error?.reason], [404, "not_found"]);
  assert.deepEqual([missing.status, missing.body.error?.reason], [404, "not_found"]);
});

test("a opção mostrada é aceita pelo registro, mesmo de quem só alcança o pátio de saída; depois, a vaga some", async () => {
  const keeper = await org.user(org.from.id);
  const shown = (await options(org, keeper, org.processId)).body.data.yards[0];
  const started = await call(org, keeper, `${org.processId}/exits`, APPROVER, {
    ...(await authorizedExit({ tenantId: org.tenantId }, org.processId, admin)),
    destination_type: "SAME_TENANT_YARD", destination_yard_id: shown.id, destination_spot_id: shown.spots[0].id,
    exit_at: new Date().toISOString(), reason: "Pátio cheio",
  });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.deepEqual([started.body.data.toYardId, started.body.data.toSpotId], [org.to.id, org.free.id]);
  const again = await options(org, keeper, org.processId);
  assert.deepEqual([again.status, again.body.error?.reason], [409, "yard_transfer_in_transit"], "a troca aberta recusa como o registro");
  const next = await org.process(org.from.id, org.from.areaId, "0A02");
  assert.deepEqual((await options(org, keeper, next)).body.data.yards, [{ id: org.to.id, name: "B Destino", spots: [] }]);
});
