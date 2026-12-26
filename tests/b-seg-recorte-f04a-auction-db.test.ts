import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

test("T-F04a-DB/eligibility: a rota protege o processo antes da transição", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do banco descartável é obrigatória");
  const admin = createPrismaClient(url);
  let server: Server | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    const q = async <T>(sql: string, ...args: unknown[]) => await admin.$queryRawUnsafe<T[]>(sql, ...args);
    const one = async (sql: string, ...args: unknown[]) => (await q<{ id: string }>(sql, ...args))[0]!.id;
    const tag = randomUUID().slice(0, 8);
    const email = (label: string) => [`f04a-${label}-${tag}`, "example.invalid"].join("@");
    const tenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `f04a-${tag}`);
    const otherTenant = await one("INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios']) RETURNING id::text", `f04a-other-${tag}`);
    const branch = await one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial F04a',$2) RETURNING id::text", tenant, `F${tag}`);
    const yardA = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio A','Rua A') RETURNING id::text", tenant, branch);
    const yardB = await one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,'Pátio B','Rua B') RETURNING id::text", tenant, branch);
    const yardOther = await one("INSERT INTO yards (tenant_id,name,address) VALUES ($1::uuid,'Pátio C','Rua C') RETURNING id::text", otherTenant);
    const profile = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04a','PUBLIC_AGREEMENT') RETURNING id::text", tenant);
    const profileOther = await one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Perfil F04a','PUBLIC_AGREEMENT') RETURNING id::text", otherTenant);
    const makeProcess = async (t: string, p: string, y: string, suffix: string) => one("INSERT INTO impound_processes (tenant_id,profile_id,yard_id,vehicle_plate,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'Autoridade F04a',true,'Teste','ACTIVE_CUSTODY',now()) RETURNING id::text", t, p, y, `F04${suffix}${tag}`);
    const a = await makeProcess(tenant, profile, yardA, "A");
    const b = await makeProcess(tenant, profile, yardB, "B");
    const other = await makeProcess(otherTenant, profileOther, yardOther, "C");
    const roleId = await one("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,'tenant_admin','Admin F04a','TENANT') RETURNING id::text", tenant);
    for (const key of ["auction:manage", "impound:transition"]) {
      const permission = await ensurePermission(admin as never, key);
      await q("INSERT INTO role_permissions (role_id,permission_id) VALUES ($1::uuid,$2::uuid)", roleId, permission.id);
    }
    const user = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Ator F04a',$2,'active') RETURNING id::text", tenant, email("user"));
    const unprivileged = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Sem permissão',$2,'active') RETURNING id::text", tenant, email("unprivileged"));
    const noScope = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Sem alcance',$2,'active') RETURNING id::text", tenant, email("noscope"));
    const orgUser = await one("INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Organização',$2,'active') RETURNING id::text", tenant, email("org"));
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, user, roleId);
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, noScope, roleId);
    await q("INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES ($1::uuid,$2::uuid,$3::uuid)", tenant, orgUser, roleId);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)", tenant, user, yardA);
    await q("INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)", tenant, orgUser);
    role = await createEphemeralRole(admin, url);
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/auth/index.js"), import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: user, tenant_id: tenant, email: email("user"), roles: ["tenant_admin"] });
    const unprivilegedToken = await signAccessToken({ user_id: unprivileged, tenant_id: tenant, email: email("unprivileged"), roles: ["tenant_admin"] });
    const noScopeToken = await signAccessToken({ user_id: noScope, tenant_id: tenant, email: email("noscope"), roles: ["tenant_admin"] });
    const orgToken = await signAccessToken({ user_id: orgUser, tenant_id: tenant, email: email("org"), roles: ["tenant_admin"] });
    const request = async (id: string, accessToken = token) => {
      const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction/eligibility`, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: "{}" });
      return { status: response.status, body: await response.json() };
    };
    const snapshot = async () => ({
      processes: await q("SELECT id::text,status,updated_at FROM impound_processes WHERE id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      charges: await q("SELECT id::text,process_id::text FROM process_charges WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
      events: await q("SELECT id::text,process_id::text FROM custody_events WHERE process_id = ANY($1::uuid[]) ORDER BY id", [a, b, other]),
    });
    const before = await snapshot();
    const denied = await Promise.all([b, other, randomUUID()].map((id) => request(id)));
    for (const result of denied) assert.equal(result.status, 404, JSON.stringify(result.body));
    assert.deepEqual(denied[0]!.body, denied[1]!.body);
    assert.deepEqual(denied[0]!.body, denied[2]!.body);
    assert.deepEqual(await snapshot(), before);
    const forbidden = await request(a, unprivilegedToken);
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden.body));
    const withoutScope = await request(a, noScopeToken);
    assert.equal(withoutScope.status, 404, JSON.stringify(withoutScope.body));
    assert.deepEqual(withoutScope.body, denied[0]!.body);
    assert.deepEqual(await snapshot(), before);
    const own = await request(a);
    assert.equal(own.status, 409, JSON.stringify(own.body));
    assert.notEqual((own.body as { error?: { reason?: string } }).error?.reason, "process_not_found");
    const organization = await request(b, orgToken);
    assert.equal(organization.status, 409, JSON.stringify(organization.body));
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      await role?.drop();
    } finally {
      await admin.$disconnect();
    }
  }
});
