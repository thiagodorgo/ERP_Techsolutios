// B-LEG-M06-02 (fatia 02a) — T-11: drill da migração 20261208120000_add_auction_lot_balance_snapshot
// Aplica a migração, verifica CHECKs (balance_snapshot >= 0, balance_as_of_source IN conjunto),
// desfaz pelo rodapé transacional, reaplica e confirma idempotência.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261208120000_add_auction_lot_balance_snapshot";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;

if (!connectionString) throw new Error("T-11 requer DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");

// Parse statements from BEGIN/COMMIT block (strips BEGIN, COMMIT, empty lines)
function statements(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "'" || char === '"') {
      if (quote === char && source[i + 1] === char) { i++; }
      else if (quote === char) { quote = null; }
      else if (!quote) { quote = char; }
    } else if (char === ";" && !quote) {
      const part = source.slice(start, i).trim();
      if (part && part !== "BEGIN" && part !== "COMMIT") result.push(part);
      start = i + 1;
    }
  }
  return result;
}

const ddl = statements(sql);

test("B-LEG-M06-02 T-11: drill da migração 20261208120000 — aplica, desfaz, reaplica; CHECKs funcionam", async () => {
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-11");

  // Create disposable database for the drill
  const databaseName = `m0602b_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const admin = createPrismaClient(connectionString);
  let db: ReturnType<typeof createPrismaClient> | undefined;

  try {
    // Create fresh database
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);

    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
      timeout: 900_000,
    });

    // Apply all migrations up to and including the target
    deploy();

    db = createPrismaClient(target.toString());

    // 1. Verify the new columns and constraints exist by name
    const colRows = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'auction_lots'
       AND column_name IN ('balance_snapshot', 'balance_as_of', 'balance_as_of_source')
       ORDER BY column_name`,
    );
    assert.equal(colRows.length, 3, "as 3 colunas novas devem existir");
    assert.deepEqual(colRows.map((r) => r.column_name), ["balance_as_of", "balance_as_of_source", "balance_snapshot"]);

    // 2. Verify CHECK constraints exist by name and definition
    const ckRows = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE conrelid = 'auction_lots'::regclass
       AND conname IN ('auction_lots_balance_snapshot_nonnegative_ck', 'auction_lots_balance_as_of_source_ck')
       ORDER BY conname`,
    );
    assert.equal(ckRows.length, 2, "os 2 CHECK constraints devem existir pelo nome exato");
    assert.ok(ckRows[0].conname === "auction_lots_balance_as_of_source_ck");
    assert.ok(ckRows[1].conname === "auction_lots_balance_snapshot_nonnegative_ck");

    // Verify CHECK definition is complete (contains the exact predicates)
    const srcCk = ckRows[1].def;
    assert.ok(
      srcCk.includes("balance_snapshot") && (srcCk.includes(">= 0") || srcCk.includes(">= (0)")),
      `CHECK nonnegative deve referenciar balance_snapshot e >= 0; got: ${srcCk}`,
    );
    const srcCkSrc = ckRows[0].def;
    assert.ok(
      srcCkSrc.includes("balance_as_of_source") && srcCkSrc.includes("requested"),
      `CHECK source deve referenciar balance_as_of_source e 'requested'; got: ${srcCkSrc}`,
    );

    // 3. CHECK rejects balance_snapshot < 0 (23514 = check_violation)
    // We need an event and tenant to insert an auction_lot - seed the minimum
    const tenantRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m0602-t11-${randomUUID().slice(0, 8)}`,
    );
    const tenantId = tenantRows[0].id;

    const profileRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, `Perfil T-11`,
    );
    const profileId = profileRows[0].id;

    const userRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Sys', 'sys@test.invalid') RETURNING id",
      tenantId,
    );
    const sysUserId = userRows[0].id;

    const eventRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, 'Evento T-11', now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $2::uuid, $2::uuid) RETURNING id`,
      tenantId, sysUserId,
    );
    const eventId = eventRows[0].id;

    const processRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
        status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
      tenantId, profileId,
    );
    const processId = processRows[0].id;

    // Try inserting a lot with negative balance_snapshot — must fail with 23514
    let threw = false;
    try {
      await db.$executeRawUnsafe(
        `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by, balance_snapshot)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid, -1.00)`,
        tenantId, eventId, processId, sysUserId,
      );
    } catch (err: unknown) {
      threw = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(
        msg.includes("23514") || msg.includes("check") || msg.includes("auction_lots_balance_snapshot_nonneg"),
        `CHECK nonnegative deve rejeitar com 23514 ou mensagem de check; got: ${msg}`,
      );
    }
    assert.ok(threw, "INSERT com balance_snapshot < 0 deve falhar com violação de CHECK");

    // 4. CHECK rejects invalid balance_as_of_source
    let threwSource = false;
    try {
      await db.$executeRawUnsafe(
        `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by, balance_as_of_source)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid, 'invalid_source')`,
        tenantId, eventId, processId, sysUserId,
      );
    } catch (err: unknown) {
      threwSource = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(
        msg.includes("23514") || msg.includes("check") || msg.includes("auction_lots_balance_as_of_source"),
        `CHECK source deve rejeitar valor inválido; got: ${msg}`,
      );
    }
    assert.ok(threwSource, "INSERT com balance_as_of_source inválido deve falhar com violação de CHECK");

    // 5. Valid values are accepted (NULL and valid source)
    await db.$executeRawUnsafe(
      `INSERT INTO auction_lots (tenant_id, event_id, process_id, status, created_by, updated_by,
        balance_snapshot, balance_as_of, balance_as_of_source)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'PLANNED', $4::uuid, $4::uuid, 123.45, now(), 'requested')`,
      tenantId, eventId, processId, sysUserId,
    );
    const lotRows = await db.$queryRawUnsafe<Array<{ balance_snapshot: string; balance_as_of_source: string }>>(
      `SELECT balance_snapshot::text, balance_as_of_source FROM auction_lots WHERE process_id = $1::uuid`,
      processId,
    );
    assert.equal(lotRows.length, 1);
    assert.equal(lotRows[0].balance_snapshot, "123.45");
    assert.equal(lotRows[0].balance_as_of_source, "requested");

    // 6. Down migration (transactional rollback test): drop the columns and constraints
    await db.$executeRawUnsafe(`
      ALTER TABLE auction_lots DROP CONSTRAINT IF EXISTS auction_lots_balance_snapshot_nonnegative_ck;
      ALTER TABLE auction_lots DROP CONSTRAINT IF EXISTS auction_lots_balance_as_of_source_ck;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS balance_snapshot;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS balance_as_of;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS balance_as_of_source;
    `);

    // Verify columns are gone
    const colAfterDown = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'auction_lots'
       AND column_name IN ('balance_snapshot', 'balance_as_of', 'balance_as_of_source')`,
    );
    assert.equal(colAfterDown.length, 0, "colunas devem sumir após rollback manual");

    // 7. Re-apply (redeploy) — idempotent up: remove migration record so prisma re-applies it
    await db.$executeRawUnsafe(
      `DELETE FROM _prisma_migrations WHERE migration_name = '20261208120000_add_auction_lot_balance_snapshot'`,
    );
    await db.$disconnect();
    db = undefined;
    deploy();
    db = createPrismaClient(target.toString());

    const colAfterRedeploy = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'auction_lots'
       AND column_name IN ('balance_snapshot', 'balance_as_of', 'balance_as_of_source')
       ORDER BY column_name`,
    );
    assert.equal(colAfterRedeploy.length, 3, "colunas devem existir após re-deploy");
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.$disconnect();
  }
});
