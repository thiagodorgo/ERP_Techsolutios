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

// B-GRV-VARREDURA-DIARIA-500 (F1) — ensaio da migração `20261222180000_daily_accrual_run_progress`, em banco DESCARTÁVEL
// exclusivo: interrompida em qualquer ponto não deixa coluna nenhuma; inteira, só acrescenta e preserva a RLS forçada; a
// versão anterior do código continua gravando; e a volta atrás escrita no arquivo funciona.
// Cada sentença vai numa consulta separada, como faz o `prisma migrate deploy`: juntas numa consulta só, o próprio servidor
// as poria numa transação e o ensaio passaria mesmo sem o `BEGIN`.

const connectionString = process.env.DATABASE_URL?.trim();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261222180000_daily_accrual_run_progress";
const COLUMNS = ["cursor_process_id", "last_progress_at", "lease_token", "lease_until", "remaining_count", "slice_count"];

const source = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function split(sql: string): string[] {
  return sql.split(";").map((statement) => statement.trim()).filter(Boolean);
}

function statements(): string[] {
  return split(source.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n"));
}

// A volta atrás é a que está ESCRITA no cabeçalho da migração, entre o BEGIN e o COMMIT comentados.
function rollbackStatements(): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => /^--\s+BEGIN;$/.test(line));
  const end = lines.findIndex((line) => /^--\s+COMMIT;$/.test(line));
  assert.ok(start >= 0 && end > start, "o cabeçalho traz a volta atrás entre BEGIN e COMMIT");
  return split(lines.slice(start, end + 1).map((line) => line.replace(/^--\s+/, "")).join("\n"));
}

if (!connectionString) {
  test(`varredura: drill ${MIGRATION} exige DATABASE_URL`, { skip: "Defina DATABASE_URL." });
} else {
  test("varredura: migracao por prefixo", { timeout: 600_000 }, async () => {
    const admin = createPrismaClient(connectionString);
    const url = new URL(connectionString);
    const base = decodeURIComponent(url.pathname.replace(/^\//, "")) || "postgres";
    const databaseName = `${base.slice(0, 40)}_varredura_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
          "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'daily_accrual_runs' AND column_name = ANY($1) ORDER BY 1",
          [COLUMNS],
        );
        return rows.map((row) => row.name);
      };
      const protection = async () => {
        const { rows } = await db.query(
          `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname, pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
           FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.oid = 'public.daily_accrual_runs'::regclass ORDER BY p.polname`,
        );
        return rows as Array<Record<string, unknown>>;
      };

      assert.deepEqual(await added(), COLUMNS, "aplicada pelo deploy");
      const guarded = await protection();
      assert.equal(guarded.length, 1);
      assert.equal(guarded[0].relrowsecurity, true);
      assert.equal(guarded[0].relforcerowsecurity, true);

      // Uma volta parada, para a volta atrás ter o que fechar.
      const tenantId = randomUUID();
      await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `varredura-${databaseName.slice(-8)}`]);
      await db.query("INSERT INTO daily_accrual_runs (tenant_id, run_date, status, slice_count) VALUES ($1::uuid, CURRENT_DATE, 'partial', 1)", [tenantId]);

      for (const statement of rollbackStatements()) await db.query(statement);
      assert.deepEqual(await added(), [], "a volta atrás escrita retira as seis colunas");
      const { rows: closed } = await db.query<{ status: string; finished: boolean }>("SELECT status, finished_at IS NOT NULL AS finished FROM daily_accrual_runs WHERE tenant_id = $1::uuid", [tenantId]);
      assert.deepEqual(closed, [{ status: "failed", finished: true }], "e fecha a volta que estava aberta");

      const body = statements();
      assert.equal(body[0], "BEGIN");
      assert.equal(body.at(-1), "COMMIT");
      for (let prefix = 1; prefix < body.length; prefix += 1) {
        const interrupted = await connect();
        for (const statement of body.slice(0, prefix)) await interrupted.query(statement);
        await assert.rejects(interrupted.query(`SELECT * FROM varredura_prefixo_${prefix}`), new RegExp(`varredura_prefixo_${prefix}`));
        await interrupted.end();
        assert.deepEqual(await added(), [], `interrompida depois da sentença ${prefix}: nada fica pela metade`);
      }

      for (const statement of body) await db.query(statement);
      assert.deepEqual(await added(), COLUMNS, "inteira, acrescenta as seis colunas");
      assert.deepEqual(await protection(), guarded, "a RLS forçada e a política não mudam");
      const { rows: kept } = await db.query<{ slice_count: number }>("SELECT slice_count FROM daily_accrual_runs WHERE tenant_id = $1::uuid", [tenantId]);
      assert.deepEqual(kept, [{ slice_count: 0 }], "a linha que já existia continua, com o padrão");

      // O INSERT e o UPDATE da versão anterior do código, sem as colunas novas.
      const { rows: previous } = await db.query<{ id: string }>("INSERT INTO daily_accrual_runs (tenant_id, run_date, status) VALUES ($1::uuid, CURRENT_DATE, 'running') RETURNING id", [tenantId]);
      await db.query("UPDATE daily_accrual_runs SET status = 'completed', processed_count = 1, accrued_count = 1, error_count = 0, finished_at = now() WHERE id = $1::uuid", [previous[0].id]);
      const { rows: written } = await db.query("SELECT status, slice_count, lease_token FROM daily_accrual_runs WHERE id = $1::uuid", [previous[0].id]);
      assert.deepEqual(written, [{ status: "completed", slice_count: 0, lease_token: null }]);
    } finally {
      for (const client of clients) await client.end().catch(() => undefined);
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
