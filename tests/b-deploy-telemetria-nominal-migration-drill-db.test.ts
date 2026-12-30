import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

test("F8 drill: revoga só herança das duas telas e preserva concessões pessoais", async () => {
  assert.ok(process.env.DATABASE_URL, "PostgreSQL do CI obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const sql = await readFile(new URL("../prisma/migrations/20261230182500_telemetry_location_nominal_screens/migration.sql", import.meta.url), "utf8");
    const statements = sql.split(";").map((s) => s.trim()).filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
    await db.$transaction(async (tx) => {
      // Tabelas temporárias sombreiam as públicas somente nesta conexão; a migração literal é executada.
      await tx.$executeRawUnsafe("CREATE TEMP TABLE permissions (id int PRIMARY KEY, key text) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE role_permissions (role_id int, permission_id int) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE user_permission_grants (user_id int, permission_id int) ON COMMIT DROP");
      await tx.$executeRawUnsafe("INSERT INTO permissions VALUES (1, 'screen:telemetry.rastreamento'), (2, 'screen:telemetry.quilometragem'), (3, 'telemetry:read')");
      await tx.$executeRawUnsafe("INSERT INTO role_permissions VALUES (1,1), (1,2), (1,3), (2,1), (2,2), (2,3)");
      await tx.$executeRawUnsafe("INSERT INTO user_permission_grants VALUES (1,1), (1,2)");
      for (let run = 0; run < 2; run++) {
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        assert.deepEqual(await tx.$queryRaw`SELECT role_id, permission_id FROM role_permissions ORDER BY role_id`, [
          { role_id: 1, permission_id: 3 }, { role_id: 2, permission_id: 3 },
        ]);
        assert.deepEqual(await tx.$queryRaw`SELECT user_id, permission_id FROM user_permission_grants ORDER BY permission_id`, [
          { user_id: 1, permission_id: 1 }, { user_id: 1, permission_id: 2 },
        ]);
      }
    });
  } finally { await db.$disconnect(); }
});
