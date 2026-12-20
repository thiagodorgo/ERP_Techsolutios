import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;

const getPrisma = (): Promise<PrismaClient> =>
  (prismaPromise ??= import("../src/database/prisma.js").then((module) => module.prisma as PrismaClient));

if (!connectionString) {
  test("[CA-04] T-10-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para exercitar a RLS." });
} else {
  test("[CA-04] T-10-db isola categorias por organização e preserva o catálogo global", async () => {
    const db = await getPrisma();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenants = (await db.$queryRawUnsafe(
      `INSERT INTO tenants (name, slug) VALUES ($1, $1), ($2, $2) RETURNING id`,
      `hist-a-${suffix}`,
      `hist-b-${suffix}`,
    )) as Array<{ id: string }>;
    const [tenantA, tenantB] = tenants;
    assert.ok(tenantA && tenantB);

    const globalId = randomUUID();
    const ownId = randomUUID();
    await db.$executeRawUnsafe(
      `INSERT INTO financial_categories (id, tenant_id, kind, name) VALUES ($1::uuid, NULL, 'HISTORICO', $2), ($3::uuid, $4::uuid, 'HISTORICO', $5)`,
      globalId,
      `Global ${suffix}`,
      ownId,
      tenantA.id,
      `A ${suffix}`,
    );

    const role = await createEphemeralRole(db, connectionString);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const visibleA = await withTenantRls(role.client, tenantA.id, (tx) =>
        tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM financial_categories WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [globalId, ownId],
        ),
      );
      assert.deepEqual(new Set(visibleA.map((row) => row.id)), new Set([globalId, ownId]));

      const visibleB = await withTenantRls(role.client, tenantB.id, (tx) =>
        tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM financial_categories WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [globalId, ownId],
        ),
      );
      assert.deepEqual(visibleB.map((row) => row.id), [globalId]);

      await assert.rejects(
        withTenantRls(role.client, tenantA.id, (tx) =>
          tx.$executeRawUnsafe(
            `INSERT INTO financial_categories (tenant_id, kind, name) VALUES ($1::uuid, 'HISTORICO', $2)`,
            tenantB.id,
            `Cruzada ${suffix}`,
          ),
        ),
      );
    } finally {
      await role.drop();
      await db.$executeRawUnsafe(`DELETE FROM financial_categories WHERE id = ANY($1::uuid[])`, [globalId, ownId]);
      await db.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [tenantA.id, tenantB.id]);
    }
  });
}
