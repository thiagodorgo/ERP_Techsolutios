import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

const route = "/api/v1/work-orders/field-vehicle/resolve-qr";
const denied = { error: { code: "FIELD_VEHICLE_NOT_FOUND", message: "Este veículo não está em nenhuma OS sua." } };
const vehicle = { plateMasked: "ABC1D**", model: "Modelo fictício", color: "Azul" };
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F3 QR de campo requer banco migrado", { skip: "backend-postgres fornece DATABASE_URL" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  let db: PrismaClient;
  let server: Server | undefined;
  let baseUrl: string;
  let signCode: (processId: string) => string;
  const tenantIds: string[] = [];

  async function seedTenant() {
    const tenant = await db.tenant.create({
      data: { name: "Organização fictícia", slug: `qr-field-${randomUUID()}`, modules: ["work_orders"] },
    });
    tenantIds.push(tenant.id);
    const tenant_id = tenant.id;
    const branch = await db.branch.create({ data: { tenant_id, code: "QR", name: "Filial fictícia" } });
    const yard = await db.yard.create({
      data: { tenant_id, branch_id: branch.id, name: "Pátio fictício", address: "Rua fictícia", address_city: "Cidade", address_state: "SP" },
    });
    const profile = await db.jurisdictionProfile.create({
      data: {
        tenant_id, name: "Autoridade fictícia", scope: "PUBLIC_AGREEMENT",
        owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [],
      },
    });
    return { tenant_id, yard_id: yard.id, profile_id: profile.id };
  }

  async function seedActor(tenant_id: string, roles: readonly string[], tokenRoles = roles) {
    const user = await db.user.create({
      data: { tenant_id, name: "Pessoa fictícia", email: `qr-${randomUUID()}@example.test`, status: "active" },
    });
    for (const key of roles) {
      const role = await db.role.findFirstOrThrow({ where: { key, tenant_id: null } });
      await db.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: role.id } });
    }
    const session = await db.authSession.create({
      data: {
        tenant_id, user_id: user.id, refresh_token_hash: randomUUID(),
        expires_at: new Date(Date.now() + 3_600_000),
      },
    });
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const token = await signAccessToken({
      tenant_id, user_id: user.id, email: user.email, roles: [...tokenRoles], session_id: session.id,
    });
    return { id: user.id, token, sessionId: session.id };
  }

  async function seedOrder(tenant_id: string, assigned_operator_id: string, serviceDetails?: Prisma.InputJsonObject) {
    return db.workOrder.create({
      data: {
        tenant_id, assigned_operator_id, service_details: serviceDetails, code: randomUUID(), title: "OS fictícia",
        customer_name: "Cliente fictício", customer_document: "documento-fictício",
      },
    });
  }

  async function denyPermission(tenant_id: string, user_id: string, key: string) {
    const permission = await db.permission.findUniqueOrThrow({ where: { key } });
    await db.userPermissionGrant.create({
      data: {
        tenant_id, user_id, permission_id: permission.id, effect: "deny",
        reason: "Fixture QR de campo", created_by: user_id, updated_by: user_id,
      },
    });
  }

  async function seedProcess(tenant: Awaited<ReturnType<typeof seedTenant>>, service_order_id?: string) {
    const process = await db.impoundProcess.create({
      data: {
        ...tenant, service_order_id, origin_authority: "Autoridade fictícia", status: "ACTIVE_CUSTODY",
        vehicle_plate: "XYZ9A87", vehicle_brand: "Marca do processo", vehicle_model: "Modelo do processo",
        entered_at: new Date("2026-01-05T12:00:00.000Z"),
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      },
    });
    return signCode(process.id);
  }

  async function scan(code: unknown, token?: string, extra = {}) {
    const response = await fetch(baseUrl + route, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ ...extra, code }),
    });
    const raw = await response.text();
    let body: unknown = raw;
    if (response.headers.get("content-type")?.includes("application/json")) body = JSON.parse(raw);
    return { status: response.status, body, cache: response.headers.get("cache-control") };
  }

  const rejects = { status: 404, body: denied, cache: "no-store" };
  const accepts = (attendedVehicle: { plateMasked: string | null; model: string | null; color: string | null } | null) => ({
    status: 200, body: { data: { attendedVehicle } }, cache: "no-store",
  });

  before(async () => {
    // A base do CI recebe as migrações sem seed de papéis nem de suas concessões.
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
      env: process.env,
      stdio: "pipe",
      timeout: 900_000,
    });
    const [{ createApp }, { PrismaCoreSaasService }, { prisma }, { env }, qr] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/database/prisma.js"),
      import("../src/config/env.js"),
      import("../src/modules/impound/impound.qr-code.js"),
    ]);
    db = prisma;
    const key = qr.deriveImpoundQrKey(env.PORTAL_LOG_SECRET);
    signCode = (id) => qr.signImpoundQrCode(key, id);
    server = createApp(new PrismaCoreSaasService()).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
  });

  after(async () => {
    if (server) await closeServer(server);
    if (!db) return;
    const where = { tenant_id: { in: tenantIds } };
    try {
      await db.impoundProcess.deleteMany({ where });
      await db.workOrder.deleteMany({ where });
      await db.operatorProfile.deleteMany({ where });
      await db.userAccessScope.deleteMany({ where });
      await db.userPermissionGrant.deleteMany({ where });
      await db.authSession.deleteMany({ where });
      await db.userRoleAssignment.deleteMany({ where });
      await db.user.deleteMany({ where });
      await db.yard.deleteMany({ where });
      await db.branch.deleteMany({ where });
      await db.jurisdictionProfile.deleteMany({ where });
      await db.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    } finally {
      await db.$disconnect();
    }
  });

  test("T-QR-11: usuário e perfil atribuídos, inclusive com papel amplo, seguem a atribuição atual", async () => {
    const tenant = await seedTenant();
    const technician = await seedActor(tenant.tenant_id, ["technician"], ["viewer"]);
    await denyPermission(tenant.tenant_id, technician.id, "impound:read");
    const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
    const authorization = await createPersistentAuthorizationResolver(db)({ tenantId: tenant.tenant_id, userId: technician.id });
    assert.ok(!authorization.permissions.includes("impound:read"), "a sessão de campo do caso positivo não lê custódia");
    const mixed = await seedActor(tenant.tenant_id, ["field_technician", "manager"]);
    const profile = await db.operatorProfile.create({ data: { tenant_id: tenant.tenant_id, user_id: mixed.id } });
    await db.userAccessScope.create({
      data: {
        tenant_id: tenant.tenant_id, user_id: mixed.id, scope_type: "ORGANIZATION",
        created_by: mixed.id, updated_by: mixed.id,
      },
    });

    const details = { plate: "ABC1D23", vehicle: "Modelo fictício", color: "Azul" };
    const byUser = await seedOrder(tenant.tenant_id, technician.id, details);
    const byProfile = await seedOrder(tenant.tenant_id, profile.id, details);
    const userCode = await seedProcess(tenant, byUser.id);
    const profileCode = await seedProcess(tenant, byProfile.id);

    assert.deepEqual(await scan(userCode, technician.token), accepts(vehicle), "papel persistido, mesmo com papel diferente no JWT");
    assert.deepEqual(await scan(profileCode, mixed.token), accepts(vehicle), "atribuição pelo perfil");
    assert.deepEqual(await scan(profileCode, technician.token), rejects, "OS fora da porta de leitura do técnico");

    const broadRead = () => fetch(`${baseUrl}/api/v1/work-orders/${byProfile.id}`, {
      headers: { authorization: `Bearer ${mixed.token}` },
    });
    await db.workOrder.update({ where: { id: byProfile.id }, data: { assigned_operator_id: technician.id } });
    const ordinaryRead = await broadRead();
    assert.equal(ordinaryRead.status, 200);
    await ordinaryRead.body?.cancel();
    assert.deepEqual(await scan(profileCode, mixed.token), rejects, "a leitura ampla persiste, a atribuição acabou");
    assert.deepEqual(await scan(profileCode, technician.token), accepts(vehicle), "novo operador passa com o mesmo código");
  });

  test("T-QR-12: recusas uniformes, sessão padrão e DTO de campo fechado", async () => {
    const tenant = await seedTenant();
    const foreign = await seedTenant();
    const technician = await seedActor(tenant.tenant_id, ["field_technician"]);
    const administrator = await seedActor(tenant.tenant_id, ["tenant_admin"], ["field_technician"]);
    const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
    const adminAuthorization = await createPersistentAuthorizationResolver(db)({
      tenantId: tenant.tenant_id, userId: administrator.id,
    });
    assert.ok(adminAuthorization.permissions.includes("work_orders:read"));
    assert.ok(adminAuthorization.permissions.includes("mobile:tow:access"));
    const deniedRead = await seedActor(tenant.tenant_id, ["field_technician"]);
    const deniedMobile = await seedActor(tenant.tenant_id, ["field_technician"]);

    await denyPermission(tenant.tenant_id, deniedRead.id, "work_orders:read");
    await denyPermission(tenant.tenant_id, deniedMobile.id, "mobile:tow:access");

    const details = {
      plate: "ABC1D23", vehicle: "Modelo ABC-1D23", color: "Azul",
      access_code: "senha-fictícia", description: "texto sensível",
    };
    const order = await seedOrder(tenant.tenant_id, technician.id, details);
    const code = await seedProcess(tenant, order.id);
    assert.deepEqual(await scan(code, technician.token), accepts({ ...vehicle, model: null }));
    const empty = await seedOrder(tenant.tenant_id, technician.id);
    assert.deepEqual(await scan(await seedProcess(tenant, empty.id), technician.token), accepts(null));

    const unlinked = await seedProcess(tenant);
    const foreignOperator = await seedActor(foreign.tenant_id, ["field_technician"]);
    const foreignOrder = await seedOrder(foreign.tenant_id, foreignOperator.id, details);
    const foreignCode = await seedProcess(foreign, foreignOrder.id);
    assert.deepEqual(await scan(foreignCode, foreignOperator.token), accepts({ ...vehicle, model: null }));
    const [version, payload, signature] = code.split(".");
    const tampered = `${version}.${payload}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    for (const [label, value] of [
      ["ausente", undefined], ["vazio", ""], ["inválido", "etiqueta-inválida"], ["adulterado", tampered],
      ["inexistente", signCode(randomUUID())], ["outra organização", foreignCode], ["sem vínculo", unlinked],
    ] as const) {
      assert.deepEqual(await scan(value, technician.token, {
        workOrderId: order.id, tenantId: tenant.tenant_id, attendedVehicle: vehicle,
      }), rejects, label);
    }
    for (const [label, user] of [["sem papel", administrator], ["sem leitura", deniedRead], ["sem acesso móvel", deniedMobile]] as const) {
      const ownOrder = await seedOrder(tenant.tenant_id, user.id, details);
      assert.deepEqual(await scan(await seedProcess(tenant, ownOrder.id), user.token), rejects, label);
    }

    assert.equal((await scan(code)).status, 401);
    await db.authSession.update({ where: { id: technician.sessionId }, data: { expires_at: new Date(0) } });
    assert.equal((await scan(code, technician.token)).status, 401);
    await db.authSession.update({
      where: { id: technician.sessionId }, data: { expires_at: new Date(Date.now() + 3_600_000) },
    });
    await db.tenant.update({ where: { id: tenant.tenant_id }, data: { modules: [] } });
    const disabled = await scan(code, technician.token);
    assert.equal(disabled.status, 403);
    assert.match(JSON.stringify(disabled.body), /module_not_enabled/);
  });
}
