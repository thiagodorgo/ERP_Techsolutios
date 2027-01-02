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

// Bloco S — uma gravação atravessa dezenas de conjuntos de rotas até achar o seu. A permissão é lida no banco UMA vez por
// pedido e o token é conferido UMA vez por pedido. Aplicativo inteiro no modo prisma, papel efêmero sem superusuário e sem
// contorno do RLS, sessão viva. O reaproveitamento morre com o pedido: permissão retirada vale já no pedido seguinte.

const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 180_000;
type Json = Record<string, any>;
type Actor = { readonly userId: string; readonly roleId: string; readonly token: string };

if (!connectionString) {
  test("Bloco S no PostgreSQL requer DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let tenantId = "";
  let entry: () => Json;
  let permitted: Actor;
  let permissionReads: string[] = [];
  let tokenChecks = 0;
  let restoreVerify: (() => void) | undefined;

  after(async () => {
    restoreVerify?.();
    if (server) await closeServer(server);
    if (tenantId) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, []);
      }, { timeout: 60_000 });
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function call(actor: Actor, method: "GET" | "POST", body?: Json) {
    permissionReads = [];
    tokenChecks = 0;
    const response = await fetch(`${baseUrl}/api/v1/impound-processes`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}`, "x-screen-path": "/patios/processos" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, text: await response.text() };
  }

  const openedFor = (plate: string) => admin.impoundProcess.count({ where: { tenant_id: tenantId, vehicle_plate: plate } });

  test("preparo: organização, pátio e duas pessoas com permissão gravada no banco", { timeout: TIMEOUT }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const posture = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { ROLE_PERMISSIONS }, { PersistentAuthorizationService }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/core-saas/services/persistent-authorization.service.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);

    // Contadores sobre o código de verdade: cada leitura de permissão no banco e cada conferência de assinatura.
    const resolve = PersistentAuthorizationService.prototype.resolveForActor;
    PersistentAuthorizationService.prototype.resolveForActor = function (input, options) {
      permissionReads.push(input.userId);
      return resolve.call(this, input, options);
    };
    const subtle = globalThis.crypto.subtle;
    const verify = subtle.verify;
    Object.defineProperty(subtle, "verify", { configurable: true, value: (...args: Parameters<typeof verify>) => {
      tokenChecks += 1;
      return verify.apply(subtle, args);
    } });
    restoreVerify = () => {
      PersistentAuthorizationService.prototype.resolveForActor = resolve;
      delete (subtle as { verify?: unknown }).verify;
    };

    const tag = randomUUID().slice(0, 8);
    tenantId = (await admin.tenant.create({ data: { name: `Carga ${tag}`, slug: `carga-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } })).id;
    const tenant_id = tenantId;
    const branch = await admin.branch.create({ data: { tenant_id, name: "Filial", code: `FIL-${tag}`, kind: "FILIAL", status: "active" } });
    const yard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio", address: "Rua Exemplo, 1" } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
    const type = await admin.vehicleType.create({ data: { tenant_id, name: "Automóvel", category: "CAR" } });
    entry = () => ({
      client_action_id: randomUUID(), profile_id: profile.id, yard_id: yard.id, vehicle_type_id: type.id, origin_authority: "Autoridade Municipal",
      vehicle_plate: `S${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`, owner_name: "Proprietario de teste", vehicle_brand: "Fabricante",
      vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-0001", charge_items: [],
    });

    const keys = (ROLE_PERMISSIONS as Record<string, readonly string[]>).manager!.filter((key) => !key.startsWith("screen:"));
    const roleRow = await admin.role.create({ data: { tenant_id, key: "manager", name: "Gestor", scope: "tenant" } });
    for (const key of keys) {
      const permission = await ensurePermission(admin as never, key);
      await admin.rolePermission.create({ data: { role_id: roleRow.id, permission_id: permission.id } });
    }
    const user = await admin.user.create({ data: { tenant_id, name: "Com permissão", email: `com-${tag}@carga.test`, status: "active" } });
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleRow.id } });
    await admin.userAccessScope.create({ data: { tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
    permitted = { userId: user.id, roleId: roleRow.id, token: await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: ["manager"], session_id: session.id }) };

    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
  });

  test("gravar um processo lê a permissão uma vez no banco", { timeout: TIMEOUT }, async (t) => {
    const first = entry();
    const reply = await call(permitted, "POST", first);
    const reads = permissionReads;
    const checks = tokenChecks;
    assert.equal(reply.status, 201, reply.text);
    assert.equal(await openedFor(first.vehicle_plate), 1);

    const times: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      const started = performance.now();
      const again = await call(permitted, "POST", entry());
      times.push(performance.now() - started);
      assert.equal(again.status, 201, again.text);
    }
    times.sort((a, b) => a - b);
    t.diagnostic(`gravação: ${reads.length} leitura(s) de permissão, ${checks} conferência(s) de token; 12 gravações, mediana ${times[6]!.toFixed(0)} ms, menor ${times[0]!.toFixed(0)}, maior ${times[11]!.toFixed(0)}`);
    assert.deepEqual(reads, [permitted.userId]);
  });

  test("gravar e consultar conferem o token uma vez", { timeout: TIMEOUT }, async () => {
    assert.equal((await call(permitted, "GET")).status, 200);
    assert.equal(tokenChecks, 1, "consulta");
    assert.equal((await call(permitted, "POST", entry())).status, 201);
    assert.equal(tokenChecks, 1, "gravação");
  });

  test("pedidos simultâneos de pessoas diferentes não se misturam", { timeout: TIMEOUT }, async () => {
    const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
    const other = await admin.user.create({ data: { tenant_id: tenantId, name: "Sem permissão", email: `sem-${randomUUID()}@carga.test`, status: "active" } });
    const viewer = await admin.role.create({ data: { tenant_id: tenantId, key: "viewer", name: "Consulta", scope: "tenant" } });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: other.id, role_id: viewer.id } });
    const session = await admin.authSession.create({ data: { tenant_id: tenantId, user_id: other.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
    // O token diz "manager"; quem manda é o que está gravado no banco.
    const denied: Actor = { userId: other.id, roleId: viewer.id, token: await signAccessToken({ user_id: other.id, tenant_id: tenantId, email: other.email, roles: ["manager"], session_id: session.id }) };
    const pairs = await Promise.all([1, 2, 3, 4].map(async () => {
      const [yes, no] = [entry(), entry()];
      const [allowed, refused] = await Promise.all([call(permitted, "POST", yes), call(denied, "POST", no)]);
      return [allowed.status, refused.status, await openedFor(no.vehicle_plate)];
    }));
    assert.deepEqual(pairs, [1, 2, 3, 4].map(() => [201, 403, 0]));
  });

  test("permissão retirada ou dada vale já no pedido seguinte, com o mesmo token", { timeout: TIMEOUT }, async () => {
    assert.equal((await call(permitted, "POST", entry())).status, 201);
    const permission = await admin.permission.findUniqueOrThrow({ where: { key: "impound:create" } });
    await admin.rolePermission.deleteMany({ where: { role_id: permitted.roleId, permission_id: permission.id } });
    const refused = entry();
    assert.equal((await call(permitted, "POST", refused)).status, 403);
    assert.equal(await openedFor(refused.vehicle_plate), 0);

    await admin.rolePermission.create({ data: { role_id: permitted.roleId, permission_id: permission.id } });
    const granted = entry();
    assert.equal((await call(permitted, "POST", granted)).status, 201);
    assert.equal(await openedFor(granted.vehicle_plate), 1);
  });

  test("sessão encerrada vale já no pedido seguinte, com o mesmo token", { timeout: TIMEOUT }, async () => {
    assert.equal((await call(permitted, "GET")).status, 200);
    await admin.authSession.updateMany({ where: { tenant_id: tenantId, user_id: permitted.userId }, data: { revoked_at: new Date() } });
    assert.equal((await call(permitted, "GET")).status, 401);
  });
}
