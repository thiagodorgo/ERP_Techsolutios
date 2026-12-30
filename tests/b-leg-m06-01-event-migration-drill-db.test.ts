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
const migration = "20261206230000_add_auction_events_lots";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;

// Semicolon inside the PL/pgSQL body is not a migration boundary.
function statements(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  let dollar = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (!quote && source.slice(i, i + 2) === "$$") {
      dollar = !dollar;
      i += 1;
    } else if (!dollar && (char === "'" || char === '"')) {
      if (quote === char && source[i + 1] === char) i += 1;
      else if (quote === char) quote = null;
      else if (!quote) quote = char;
    } else if (char === ";" && !quote && !dollar) {
      const part = source.slice(start, i).trim();
      if (part && part !== "BEGIN" && part !== "COMMIT") result.push(part);
      start = i + 1;
    }
  }
  assert.equal(quote, null);
  assert.equal(dollar, false);
  return result;
}

const ddl = statements(sql);

test("T-07 migration drill: every failed DDL prefix rolls back and deploy converges", async () => {
  assert.ok(connectionString, "DATABASE_URL is required for the DB drill");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const source = new URL(connectionString);
  const databaseName = `m0601a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const admin = createPrismaClient(connectionString);
  let db: ReturnType<typeof createPrismaClient> | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], {
      cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000,
    });
    deploy();
    db = createPrismaClient(target.toString());
    // Assinatura do que a migração cria: as 3 tabelas, mais a coluna do edital, a função append-only e as 3 policies.
    // Prefixo que falha não pode deixar NENHUM desses objetos para trás.
    const count = async () => {
      const rows = await db!.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT (SELECT count(*) FROM pg_class WHERE relname IN ('auction_events','auction_event_changes','auction_lots') AND relkind = 'r')
          + (SELECT count(*) FROM information_schema.columns WHERE table_name = 'auction_edicts' AND column_name = 'event_id')
          + (SELECT count(*) FROM pg_proc WHERE proname = 'auction_event_changes_block_mutation')
          + (SELECT count(*) FROM pg_policies WHERE tablename IN ('auction_events','auction_event_changes','auction_lots')) AS count`,
      );
      return Number(rows[0]?.count);
    };
    assert.equal(await count(), 8);
    // Down is test-only, on a disposable database. The published migration remains up-only.
    await db.$executeRawUnsafe(`
      BEGIN;
      ALTER TABLE auction_edicts DROP CONSTRAINT auction_edicts_tenant_id_event_id_fkey;
      DROP INDEX auction_edicts_tenant_id_event_id_idx;
      ALTER TABLE auction_edicts DROP COLUMN event_id;
      -- Trem AF: retorno, diferença de resultado e acesso do leiloeiro apontam para lote, envio e evento; saem antes.
      DROP TABLE auction_return_entries;
      DROP TABLE auction_result_differences;
      DROP TABLE auctioneer_portal_accesses;
      DROP TABLE auction_lot_dispatch_outboxes;
      DROP TABLE auction_lot_dispatch_tokens;
      DROP TABLE auction_lot_dispatch_attempts;
      DROP TABLE auction_lot_dispatch_items;
      DROP TABLE auction_lot_dispatches;
      DROP TABLE auction_lots;
      DROP TABLE auction_event_changes;
      DROP FUNCTION auction_event_changes_block_mutation();
      -- B-LEG-M06-04a (20261213000000): auction_result_imports aponta para auction_events; derrubar ANTES do evento.
      DROP TABLE auction_result_import_rows;
      DROP TABLE auction_result_imports;
      DROP TABLE auction_events;
      DELETE FROM _prisma_migrations WHERE migration_name = '${migration}';
      COMMIT;
    `);
    assert.equal(await count(), 0);
    assert.ok(ddl.length > 10);
    for (let prefix = 1; prefix <= ddl.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...ddl.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM m0601a_missing_prefix_${prefix}`),
      ]), `prefix ${prefix} must fail`);
      assert.equal(await count(), 0, `prefix ${prefix} left a table behind`);
    }
    deploy();
    assert.equal(await count(), 8);
    deploy();
    assert.equal(await count(), 8);
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});
