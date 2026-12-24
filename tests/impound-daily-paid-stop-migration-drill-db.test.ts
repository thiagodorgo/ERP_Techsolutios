import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-PAGOU-PARA-DIARIA — ensaio da migração `20261224092000_impound_daily_paid_stop`, em banco DESCARTÁVEL exclusivo: sobe,
// desce pela volta escrita no arquivo, não deixa nada pela metade e sobe de novo, com um processo gravado o tempo todo.
// Cada sentença vai numa consulta separada, como faz o `prisma migrate deploy`.

const connectionString = process.env.DATABASE_URL?.trim();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261224092000_impound_daily_paid_stop";
const COLUMNS = ["daily_paid_stop_at", "daily_paid_stop_recorded_at"];

const source = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const split = (sql: string): string[] => sql.split(";").map((statement) => statement.trim()).filter(Boolean);
const statements = (): string[] => split(source.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n"));

function rollbackStatements(): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^--\s+BEGIN;$/.test(line));
  const end = lines.findIndex((line) => /^--\s+COMMIT;$/.test(line));
  assert.ok(start >= 0 && end > start, "o cabeçalho traz a volta atrás entre BEGIN e COMMIT");
  return split(lines.slice(start, end + 1).map((line) => line.replace(/^--\s+/, "")).join("\n"));
}

if (!connectionString) {
  test(`parada da diária: drill ${MIGRATION} exige DATABASE_URL`, { skip: "Defina DATABASE_URL." });
} else {
  test("a migracao da parada sobe, desce e sobe", { timeout: 600_000 }, async () => {
    const admin = createPrismaClient(connectionString);
    const url = new URL(connectionString);
    const base = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
    const databaseName = `${base.slice(0, 40)}_parada_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    assert.match(databaseName, /^[a-z0-9_]+$/, "o banco do ensaio tem nome validado antes de existir");
    url.pathname = `/${databaseName}`;
    const clientUrl = new URL(url);
    clientUrl.searchParams.delete("schema");
    const clients: pg.Client[] = [];
    const connect = async (): Promise<pg.Client> => {
      const client = new pg.Client({ connectionString: clientUrl.toString() });
      clients.push(client);
      await client.connect();
      return client;
    };
    try {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
      const db = await connect();
      const { rows: identity } = await db.query<{ name: string }>("SELECT current_database() AS name");
      assert.equal(identity[0].name, databaseName, "o ensaio só mexe no banco descartável");

      const added = async (): Promise<string[]> => {
        const { rows } = await db.query<{ name: string }>(
          "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'impound_processes' AND column_name = ANY($1) ORDER BY 1",
          [COLUMNS],
        );
        return rows.map((row) => row.name);
      };
      const protection = async () => {
        const { rows } = await db.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname, pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
           FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.oid = 'public.impound_processes'::regclass ORDER BY p.polname`,
        );
        return rows as Array<Record<string, unknown>>;
      };

      assert.deepEqual(await added(), COLUMNS, "aplicada pelo deploy");
      const guarded = await protection();
      assert.ok(guarded.length > 0 && guarded.every((row) => row.relrowsecurity === true && row.relforcerowsecurity === true));

      const tenantId = randomUUID();
      await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `parada-${databaseName.slice(-8)}`]);
      const { rows: profiles } = await db.query<{ id: string }>(
        "INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id",
        [tenantId],
      );
      await db.query(
        `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
         VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', now())`,
        [tenantId, profiles[0].id],
      );
      // Tudo do processo, menos as colunas novas: a migração não muda um byte dele.
      const picture = async () =>
        (await db.query<{ row: string }>("SELECT (to_jsonb(p) - 'daily_paid_stop_at' - 'daily_paid_stop_recorded_at')::text AS row FROM impound_processes p")).rows;
      const before = await picture();
      assert.equal(before.length, 1);

      for (const statement of rollbackStatements()) await db.query(statement);
      assert.deepEqual([await added(), await picture()], [[], before], "a volta atrás escrita retira as duas colunas e preserva o processo");

      const body = statements();
      assert.deepEqual([body[0], body.at(-1)], ["BEGIN", "COMMIT"]);
      for (let prefix = 1; prefix < body.length; prefix += 1) {
        const interrupted = await connect();
        for (const statement of body.slice(0, prefix)) await interrupted.query(statement);
        await assert.rejects(interrupted.query(`SELECT * FROM parada_prefixo_${prefix}`), new RegExp(`parada_prefixo_${prefix}`));
        await interrupted.end();
        assert.deepEqual(await added(), [], `interrompida depois da sentença ${prefix}: nada fica pela metade`);
      }
      for (const statement of body) await db.query(statement);
      assert.deepEqual([await added(), await picture(), await protection()], [COLUMNS, before, guarded], "sobe de novo; processo, RLS forçada e política iguais");
      const { rows: empty } = await db.query("SELECT daily_paid_stop_at, daily_paid_stop_recorded_at FROM impound_processes");
      assert.deepEqual(empty, [{ daily_paid_stop_at: null, daily_paid_stop_recorded_at: null }], "nenhuma quitação antiga é reinterpretada");

      for (const column of COLUMNS) {
        await assert.rejects(db.query(`UPDATE impound_processes SET ${column} = now()`), /impound_processes_daily_paid_stop_check/, "uma data sem a outra");
      }
      await db.query("UPDATE impound_processes SET daily_paid_stop_at = now(), daily_paid_stop_recorded_at = now()");
    } finally {
      for (const client of clients) await client.end().catch(() => undefined);
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
