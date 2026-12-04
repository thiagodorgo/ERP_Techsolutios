import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

const MIGRATION = "20261204110000_add_legacy_archive_screens";
const SCREEN_KEYS = [
  "screen:tenant.legacyArchive",
  "screen:tenant.legacyArchiveAccessLog",
  "screen:tenant.legacyArchiveMedia",
  "screen:tenant.legacyHolds",
] as const;

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

test(`${MIGRATION}: versiona as 4 chaves de tela do M14-08 e só insere/allow (sem revogar outra chave)`, () => {
  const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
  assert.match(sql, /^BEGIN;$/m);
  assert.match(sql, /^COMMIT;$/m);
  for (const key of SCREEN_KEYS) assert.ok(sql.includes(`'${key}'`), `migração provisiona ${key}`);
  assert.doesNotMatch(sql, /DELETE FROM|DROP TABLE|TRUNCATE/);
});

if (!connectionString) {
  test(`${MIGRATION}: drill exige DATABASE_URL`, { skip: "O drill roda no job backend-postgres." });
} else {
  test(`${MIGRATION}: as 4 chaves existem e o tenant_admin recebe o allow de tela`, async () => {
    const db = await getPrisma();
    const missing = await db.$queryRawUnsafe<Array<{ key: string }>>(`
      SELECT p.key
        FROM permissions p
       WHERE p.key = ANY(string_to_array('${[...SCREEN_KEYS].join(",")}', ','))
         AND NOT EXISTS (
           SELECT 1 FROM role_permissions rp
             JOIN roles r ON r.id = rp.role_id
            WHERE rp.permission_id = p.id AND r.key = 'tenant_admin' AND r.tenant_id IS NULL
         )`);
    assert.deepEqual(missing, []);
  });
}
