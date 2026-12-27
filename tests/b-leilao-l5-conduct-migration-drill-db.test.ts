import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20270106151700_auction_edict_conduct";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

test("T-L5-CONDUCT-DB: rodada anterior, default, CHECK e ida/volta/ida", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const databaseName = `l5conduct_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(process.env.DATABASE_URL);
  target.pathname = `/${databaseName}`;
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  let db: pg.Client | undefined;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], {
      cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe",
    });
    db = new pg.Client({ connectionString: target.toString() });
    await db.connect();
    // Recria a situação anterior na tabela real, num banco que só existe para este teste.
    await db.query('ALTER TABLE auction_edicts DROP CONSTRAINT auction_edicts_conduct_check; ALTER TABLE auction_edicts DROP COLUMN conduct');
    // A tabela clonada conserva colunas, defaults, checks e índices; não precisa fabricar entidades alheias ao contrato.
    await db.query('CREATE SCHEMA l5_drill; CREATE TABLE l5_drill.auction_edicts (LIKE public.auction_edicts INCLUDING ALL); SET search_path TO l5_drill, public');
    const insert = async (round: number, conduct?: string) => {
      const tenant = "00000000-0000-0000-0000-000000000001";
      const process = "00000000-0000-0000-0000-000000000002";
      if (conduct === undefined) return db!.query('INSERT INTO auction_edicts (tenant_id, process_id, round_number) VALUES ($1,$2,$3) RETURNING conduct', [tenant, process, round]);
      return db!.query('INSERT INTO auction_edicts (tenant_id, process_id, round_number, conduct) VALUES ($1,$2,$3,$4) RETURNING conduct', [tenant, process, round, conduct]);
    };
    await db.query("INSERT INTO auction_edicts (tenant_id, process_id, round_number) VALUES ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002', 1)");
    // Uma falha após o primeiro DDL não pode deixar a coluna aplicada.
    const firstDdl = sql.match(/ALTER TABLE "auction_edicts" ADD COLUMN[^;]+;/)?.[0];
    assert.ok(firstDdl, "primeiro DDL da migração deve existir");
    await db.query("BEGIN");
    await db.query(firstDdl);
    await assert.rejects(db.query("SELECT * FROM l5_drill.tabela_inexistente"), (error: { code?: string }) => error.code === "42P01");
    await db.query("ROLLBACK");
    const afterFailure = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='l5_drill' AND table_name='auction_edicts' AND column_name='conduct'");
    assert.equal(afterFailure.rowCount, 0, "falha no prefixo deve desfazer a coluna");
    await db.query(sql);
    const prior = await db.query('SELECT conduct FROM auction_edicts WHERE round_number = 1');
    assert.equal(prior.rows[0].conduct, "INTERNAL");
    assert.equal((await insert(2)).rows[0].conduct, "INTERNAL");
    assert.equal((await insert(3, "INTERNAL")).rows[0].conduct, "INTERNAL");
    assert.equal((await insert(4, "AUCTIONEER")).rows[0].conduct, "AUCTIONEER");
    await assert.rejects(insert(5, "OTHER"), (error: { code?: string }) => error.code === "23514");
    await assert.rejects(db.query('UPDATE auction_edicts SET conduct = NULL WHERE round_number = 1'), (error: { code?: string }) => error.code === "23502");
    const check = async () => {
      const result = await db!.query("SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'l5_drill.auction_edicts'::regclass AND conname = 'auction_edicts_conduct_check'");
      assert.deepEqual(result.rows.map((row) => [row.conname, normalize(row.definition)]), [["auction_edicts_conduct_check", "CHECK ((conduct = ANY (ARRAY['INTERNAL'::text, 'AUCTIONEER'::text])))"]]);
    };
    await check();
    await db.query('BEGIN; ALTER TABLE auction_edicts DROP CONSTRAINT auction_edicts_conduct_check; ALTER TABLE auction_edicts DROP COLUMN conduct; COMMIT;');
    const absent = await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='l5_drill' AND table_name='auction_edicts' AND column_name='conduct'");
    assert.equal(absent.rowCount, 0);
    await db.query(sql);
    await check();
    const restored = await db.query('SELECT DISTINCT conduct FROM auction_edicts');
    assert.deepEqual(restored.rows, [{ conduct: "INTERNAL" }]);
  } finally {
    await db?.end();
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});
