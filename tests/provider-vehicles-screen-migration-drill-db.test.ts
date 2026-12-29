import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import { buildApplyOrder } from "../scripts/migration-apply-order.mjs";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole, withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";

const MIGRATION_NAME = "20261220130000_grant_provider_vehicles_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:registry.providerVehicles";
const ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
  "legacy_complement_transport_authorizations",
] as const;

test("B-LEG-M09-07: migração da tela de reboques é transacional, aditiva e idempotente", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, new RegExp(PERMISSION.replace(".", "\\.")));
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  for (const role of ROLES) assert.match(sql, new RegExp(`'${role}'`));
});

test("B-LEG-M09-07: catálogo aplicado contém a permissão da tela de reboques", async () => {
  if (!process.env.DATABASE_URL) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { Client } = await import("pg");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    // `platform_admin` não pode ter linha global sobrando: a suíte cria, usa e apaga sob a trava das fixtures.
    await withPlatformAdminFixtureLock(db, async () => {
      const disposable: string[] = [];
      try {
        for (const role of ROLES) {
          const { id, created } = await ensureSharedGlobalRole(db, { key: role, name: role });
          if (created && role === "platform_admin") disposable.push(id);
        }

        const sql = await readFile(MIGRATION_URL, "utf8");
        await client.connect();
        await client.query(sql);
        const secondApplication = await client.query(sql);
        const commands = Array.isArray(secondApplication) ? secondApplication : [secondApplication];
        const insertCounts = commands.filter((result) => result.command === "INSERT").map((result) => result.rowCount);
        assert.deepEqual(insertCounts, [0, 0], "2ª aplicação precisa devolver INSERT 0 0 para chave e grants");

        const rows = await db.$queryRawUnsafe<Array<{ role: string }>>(
          `SELECT r.key AS role
             FROM role_permissions rp
             JOIN roles r ON r.id = rp.role_id
             JOIN permissions p ON p.id = rp.permission_id
            WHERE r.tenant_id IS NULL AND p.key = $1
            ORDER BY r.key`,
          PERMISSION,
        );
        assert.deepEqual(rows.map((row) => row.role), [...ROLES].sort());
        assert.equal(rows.length, 12, "a tela é concedida aos doze papéis exatos autorizados");
      } finally {
        await dropDisposableGlobalRoles(db, disposable);
      }
    });
  } finally {
    await client.end();
    await db.$disconnect();
  }
});

test("B-LEG-M09-07 M-09: ordem de aplicação (piso congelado + lexical) cobre a migração nova e todo o disco", async () => {
  // A fixture antiga `migration-apply-order.json` saiu da main no trem #1005 (piso congelado em
  // `migration-entry-order-frozen.json`); a ordem é gerada por `scripts/migration-apply-order.mjs`.
  const order = buildApplyOrder() as { lexical: string[]; inputOrder: string[] };
  const migrationRoot = new URL("../prisma/migrations/", import.meta.url);
  const onDisk = (await readdir(migrationRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assert.equal(order.lexical.length, onDisk.length);
  assert.deepEqual(order.lexical, onDisk);
  assert.deepEqual([...order.inputOrder].sort(), onDisk);
  // Inclusão, não "a última": qualquer migração posterior (ex.: B-MAPA-OPERADOR-ALOCA) tornaria
  // `.at(-1)` falso sem que a ordem deixasse de cobrir esta migração.
  assert.ok(order.lexical.includes(MIGRATION_NAME), `${MIGRATION_NAME} fora da ordem de aplicação`);
  assert.ok(order.inputOrder.includes(MIGRATION_NAME), `${MIGRATION_NAME} fora da ordem de entrada`);
});
