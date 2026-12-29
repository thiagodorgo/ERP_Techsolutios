import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  test("isolamento: lista de apresentações não cruza organizações", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("isolamento: lista de apresentações não cruza organizações", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const profileA = randomUUID();
    const profileB = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const yardA = randomUUID();
    const yardB = randomUUID();
    const processA = randomUUID();
    const processB = randomUUID();
    const releaseA = randomUUID();
    const releaseB = randomUUID();
    let server: Server | undefined;

    const seed = async (tenantId: string, userId: string, profileId: string, yardId: string, processId: string, releaseId: string, plate: string) => {
      await admin.$executeRawUnsafe(
        "INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)",
        tenantId,
        `Organização ${plate}`,
        `m0109b-${plate.toLowerCase()}-${tenantId.slice(0, 8)}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO users (id, tenant_id, name, email) VALUES ($1::uuid, $2::uuid, $3, $4)",
        userId,
        tenantId,
        `Usuário ${plate}`,
        `m0109b-${userId.slice(0, 8)}@example.invalid`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')",
        profileId,
        tenantId,
        `Perfil ${plate}`,
      );
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe(
        "INSERT INTO yards (id, tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $5::uuid, $3, $4)",
        yardId,
        tenantId,
        `Pátio ${plate}`,
        `Endereço ${plate}`,
        branchId,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
        tenantId,
        userId,
        yardId,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_processes
           (id, tenant_id, profile_id, yard_id, vehicle_plate, vehicle_brand, vehicle_model, vehicle_color,
            origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'Marca', 'Modelo', 'Cinza',
                 'Autoridade de teste', false, 'RELEASED_FOR_REPAIR', $6::timestamptz)`,
        processId,
        tenantId,
        profileId,
        yardId,
        plate,
        new Date("2026-12-01T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz)`,
        releaseId,
        tenantId,
        processId,
        new Date("2026-12-20T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`,
        tenantId,
        processId,
        releaseId,
        new Date("2026-12-20T12:00:00.000Z"),
      );
    };

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(
        "SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual({ su, bypass }, { su: false, bypass: false });

      await seed(tenantA, userA, profileA, yardA, processA, releaseA, "AAA1A11");
      await seed(tenantB, userB, profileB, yardB, processB, releaseB, "BBB2B22");

      const { createApp } = await import("../src/app.js");
      server = createApp().listen(0);
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const response = await fetch(`${baseUrl}/api/v1/impound-presentations`, {
        headers: {
          "x-tenant-id": tenantA,
          "x-user-id": userA,
          "x-role": "manager",
          "x-permissions": "presentation:read",
        },
      });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      assert.equal(body.total, 1);
      assert.deepEqual(body.items.map((item: { processId: string }) => item.processId), [processA]);
      assert.equal(JSON.stringify(body).includes(processB), false);
      assert.equal(JSON.stringify(body).includes("BBB2B22"), false);

      const visible = await role.client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantA);
        return tx.$queryRawUnsafe<Array<{ tenantId: string; processId: string }>>(
          `SELECT tenant_id::text AS "tenantId", process_id::text AS "processId"
             FROM impound_presentations
            WHERE tenant_id = ANY($1::uuid[])
            ORDER BY process_id`,
          [tenantA, tenantB],
        );
      });
      assert.deepEqual(visible, [{ tenantId: tenantA, processId: processA }]);
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tenantId of [tenantA, tenantB]) {
          for (const table of ["impound_presentation_versions", "impound_presentations", "user_access_scopes", "impound_releases", "impound_processes", "yards", "branches", "jurisdiction_profiles", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        }
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}
