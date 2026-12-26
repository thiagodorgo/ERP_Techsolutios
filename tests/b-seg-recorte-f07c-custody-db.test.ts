// B-SEG-RECORTE-PATIO F07c — GET /impound-processes/:processId/custody-history sob recorte de pátio, na rota HTTP real,
// com o serviço default de produção e o papel de banco sem bypass de RLS. O mesmo veículo passou pelos pátios A e B
// (mesma filial) e C (outra filial, outra autoridade).
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-F07c-DB requires DATABASE_URL", { skip: "PostgreSQL test database required" });
} else {
  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let base = "";
  const tenants: string[] = [];
  const one = async (sql: string, ...args: unknown[]) => ((await admin.$queryRawUnsafe(sql, ...args)) as Array<{ id: string }>)[0]!.id;

  type Fixture = Record<"tenant" | "userA" | "userOrg" | "userNone" | "userBranch" | "userAuthority" | "a" | "b" | "c" | "alone" | "aloneB" | "other", string>;
  let fixture: Fixture;

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().slice(0, 8);
    async function organization(name: string) {
      const id = await one("INSERT INTO tenants (name,slug) VALUES ($1,$1) RETURNING id::text", `f07c-${name}-${tag}`);
      tenants.push(id);
      return id;
    }
    const tenant = await organization("own");
    const otherTenant = await organization("other");
    const branch = (code: string) => one("INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$2) RETURNING id::text", tenant, `${code}${tag}`);
    const yard = (tenantId: string, branchId: string | null, name: string) =>
      one("INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Rua de Teste, 100') RETURNING id::text", tenantId, branchId, name);
    const profile = (tenantId: string, name: string) =>
      one("INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT') RETURNING id::text", tenantId, name);
    const identity = (tenantId: string) =>
      one("INSERT INTO third_party_vehicle_identities (tenant_id,plate_key,unidentified,confidence) VALUES ($1::uuid,'ABC1D23',false,'PROVISIONAL') RETURNING id::text", tenantId);
    const process = (tenantId: string, profileId: string, yardId: string, identityId: string | null, enteredAt: string) =>
      one(
        "INSERT INTO impound_processes (tenant_id,profile_id,yard_id,identity_id,vehicle_plate,origin_authority,vehicle_unidentified,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'ABC1D23','Autoridade F07c',false,'ACTIVE_CUSTODY',$5::timestamptz) RETURNING id::text",
        tenantId, profileId, yardId, identityId, new Date(enteredAt),
      );
    const branchOne = await branch("U");
    const branchTwo = await branch("D");
    const yardA = await yard(tenant, branchOne, "Pátio A");
    const yardB = await yard(tenant, branchOne, "Pátio B");
    const yardC = await yard(tenant, branchTwo, "Pátio C");
    const profileOne = await profile(tenant, "Autoridade Um");
    const profileTwo = await profile(tenant, "Autoridade Dois");
    const vehicle = await identity(tenant);
    const a = await process(tenant, profileOne, yardA, vehicle, "2026-05-01T10:00:00Z");
    const b = await process(tenant, profileOne, yardB, vehicle, "2026-06-01T10:00:00Z");
    const c = await process(tenant, profileTwo, yardC, vehicle, "2026-07-01T10:00:00Z");
    // Sem identidade resolvida: a lista só tem o próprio processo.
    const alone = await process(tenant, profileOne, yardA, null, "2026-04-01T10:00:00Z");
    const aloneB = await process(tenant, profileOne, yardB, null, "2026-04-01T10:00:00Z");
    const otherBranch = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, otherTenant);
    const other = await process(otherTenant, await profile(otherTenant, "Autoridade Um"), await yard(otherTenant, otherBranch, "Pátio X"), await identity(otherTenant), "2026-05-01T10:00:00Z");

    const user = (name: string, branchId: string | null = null) =>
      one("INSERT INTO users (tenant_id,branch_id,name,email,status) VALUES ($1::uuid,$2::uuid,$3,$4,'ACTIVE') RETURNING id::text", tenant, branchId, name, `f07c-${name}-${tag}`);
    const grant = (userId: string, type: string, yardId: string | null, profileId: string | null) =>
      one(
        "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,jurisdiction_profile_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$2::uuid,$2::uuid) RETURNING id::text",
        tenant, userId, type, yardId, profileId,
      );
    const userA = await user("a");
    await grant(userA, "YARD", yardA, null);
    const userOrg = await user("org");
    await grant(userOrg, "ORGANIZATION", null, null);
    const userAuthority = await user("authority");
    await grant(userAuthority, "AUTHORITY", null, profileTwo);
    const userNone = await user("none");
    // Filial legada, sem concessão persistida: os pátios da filial vêm derivados do leitor canônico.
    const userBranch = await user("branch", branchOne);
    return { tenant, userA, userOrg, userNone, userBranch, userAuthority, a, b, c, alone, aloneB, other };
  }

  type Item = { id: string };
  async function history(user: string, processId: string) {
    const response = await fetch(`${base}/api/v1/impound-processes/${processId}/custody-history`, {
      headers: { "x-tenant-id": fixture.tenant, "x-user-id": user, "x-role": "tenant_admin" },
    });
    return { status: response.status, body: (await response.json()) as { items?: Item[] } & Record<string, unknown> };
  }
  async function visible(user: string, processId: string): Promise<string[]> {
    const response = await history(user, processId);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.items!.map((item) => item.id);
  }

  test("T-F07c-WIRE-DB setup: app real, default Prisma e papel sem bypass", async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
    const posture = await role.client.$queryRawUnsafe("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    fixture = await seed();
    process.env.LOG_LEVEL = "silent";
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-F07c-WIRE-DB/default: o default de produção liga o leitor canônico (A = 200, não 503)", async () => {
    const own = await history(fixture.userA, fixture.alone);
    assert.equal(own.status, 200, JSON.stringify(own.body));
  });

  test("T-F07c-DB/get: A = 200; pátio B, outra organização e inexistente = 404 idêntico, mesmo com o veículo também em A", async () => {
    assert.equal((await history(fixture.userA, fixture.a)).status, 200);
    // B compartilha o veículo com A: sem o portão do processo pedido, a rota devolveria 200 com a passagem de A.
    const unknown = await history(fixture.userA, randomUUID());
    assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
    for (const [name, id] of [["pátio B, mesmo veículo", fixture.b], ["pátio B, sem identidade", fixture.aloneB], ["outra organização", fixture.other]] as const) {
      const denied = await history(fixture.userA, id);
      assert.equal(denied.status, 404, `${name}: ${JSON.stringify(denied.body)}`);
      assert.deepEqual(denied.body, unknown.body, name);
    }
  });

  test("T-F07c-DB/passagens: o ator de A vê só a passagem de A; a organização vê todas, da mais recente à mais antiga", async () => {
    const own = await history(fixture.userA, fixture.a);
    assert.deepEqual(own.body.items!.map((item) => item.id), [fixture.a]);
    const text = JSON.stringify(own.body);
    for (const leaked of [fixture.b, fixture.c, "Pátio B", "Pátio C"]) assert.equal(text.includes(leaked), false, `vazou ${leaked}`);
    assert.deepEqual(await visible(fixture.userOrg, fixture.a), [fixture.c, fixture.b, fixture.a]);
    assert.deepEqual(await visible(fixture.userOrg, fixture.b), [fixture.c, fixture.b, fixture.a]);
  });

  test("T-F07c-DB/no-grant: usuário da organização sem concessão recebe o mesmo 404 do inexistente", async () => {
    const unknown = await history(fixture.userNone, randomUUID());
    for (const id of [fixture.a, fixture.b, fixture.c, fixture.alone]) {
      const denied = await history(fixture.userNone, id);
      assert.equal(denied.status, 404, JSON.stringify(denied.body));
      assert.deepEqual(denied.body, unknown.body);
    }
  });

  test("T-F07c-DB/filial: a filial legada alcança os pátios derivados A e B e não o pátio da outra filial", async () => {
    assert.deepEqual(await visible(fixture.userBranch, fixture.a), [fixture.b, fixture.a]);
    assert.deepEqual(await visible(fixture.userBranch, fixture.b), [fixture.b, fixture.a]);
    assert.equal((await history(fixture.userBranch, fixture.c)).status, 404);
  });

  test("T-F07c-DB/autoridade: a concessão de autoridade alcança só os processos dela", async () => {
    assert.deepEqual(await visible(fixture.userAuthority, fixture.c), [fixture.c]);
    assert.equal((await history(fixture.userAuthority, fixture.a)).status, 404);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    // Limpeza só das organizações criadas por este arquivo.
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const tenantId of tenants) {
        for (const table of ["audit_logs", "user_access_scopes", "impound_processes", "third_party_vehicle_identities", "users", "yards", "branches", "jurisdiction_profiles"]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
        }
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      }
    });
    await role?.drop();
    await admin.$disconnect();
  });
}
