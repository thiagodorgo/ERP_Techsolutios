// B-SUPERVISOR-AUTORIZA-SAIDA (T-07) — ensaio da migração 20261224070000_release_approval_document em base DESCARTÁVEL: `migrate deploy`
// sozinho entrega as duas concessões e as duas colunas; papel próprio de organização não é tocado; as linhas que já existem
// ficam iguais; repetida não muda nada; cortada no meio não deixa nada; a volta escrita nela desfaz só isso.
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const MIGRATION = "20261224070000_release_approval_document";
const KEY = "release:approve";
const GAINED = ["legacy_unit_manager", "legacy_yard_supervisor"];
const COLUMNS = ["authority_document_id", "authority_same_person_reason"];

function migrationSql(): string {
  return readFileSync(path.join(root, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
}

test("duas concessoes e duas colunas (texto): transação única, só soma, só papel de sistema", () => {
  const body = migrationSql().split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE\s+FROM|UPDATE\s+\w+\s+SET|DROP|TRUNCATE)\b/i);
  assert.match(body, /r\.tenant_id IS NULL/);
});

if (!connectionString) {
  test("duas concessoes e duas colunas exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("duas concessoes e duas colunas", async () => {
    const databaseName = `autoriza_ensaio_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const rootClient = new pg.Client({ connectionString });
    const client = new pg.Client({ connectionString: target.toString() });
    let connected = false;
    await rootClient.connect();
    try {
      await rootClient.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], {
        cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000,
      });
      await client.connect();
      connected = true;

      const pairs = async (): Promise<string[]> => (await client.query<{ pair: string }>(
        `SELECT COALESCE(r.tenant_id::text, 'sistema') || '|' || r.key || '|' || p.key AS pair
           FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id ORDER BY 1`)).rows.map((row) => row.pair);
      const shape = async () => ({
        columns: (await client.query(
          `SELECT column_name, data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'impound_releases' AND column_name = ANY($1) ORDER BY 1`, [COLUMNS])).rows,
        link: (await client.query<{ def: string }>(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'impound_releases'::regclass AND conname LIKE '%authority_document_id%'`)).rows.map((row) => row.def),
        index: (await client.query<{ def: string }>(
          `SELECT indexdef AS def FROM pg_indexes WHERE tablename = 'impound_releases' AND indexname LIKE '%authority_document_id%'`)).rows.map((row) => row.def),
      });
      const existing = async () => (await client.query(
        `SELECT md5(string_agg((to_jsonb(r) - 'authority_document_id' - 'authority_same_person_reason')::text, '|' ORDER BY r.id)) AS digest, count(*)::int AS total FROM impound_releases r`)).rows[0];
      const expectedPairs = GAINED.map((key) => `sistema|${key}|${KEY}`);

      // 1) Banco SÓ migrado: é assim que a produção recebe.
      const deployed = await pairs();
      for (const pair of expectedPairs) assert.ok(deployed.includes(pair), pair);
      assert.equal(deployed.includes(`sistema|legacy_unit_authority_manager|${KEY}`), false);
      assert.equal((await client.query(`SELECT 1 FROM permissions WHERE key = $1`, [KEY])).rowCount, 1, "a chave existe sem semente");
      const after = await shape();
      assert.deepEqual(after.columns.map((column) => [column.column_name, column.data_type, column.character_maximum_length, column.is_nullable, column.column_default]), [
        ["authority_document_id", "uuid", null, "YES", null],
        ["authority_same_person_reason", "character varying", 500, "YES", null],
      ]);
      assert.equal(after.link.length, 1);
      assert.match(after.link[0]!, /FOREIGN KEY \(tenant_id, authority_document_id\) REFERENCES attachments\(tenant_id, id\) ON UPDATE CASCADE ON DELETE RESTRICT/);
      assert.equal(after.index.length, 1);

      // 2) A volta escrita na migração, com uma liberação antiga e um papel PRÓPRIO de organização de mesmo nome.
      const sql = migrationSql();
      const rollback = sql.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
      assert.match(rollback, /DELETE FROM role_permissions[\s\S]*DROP COLUMN/);
      await client.query(rollback);
      const before = await pairs();
      assert.deepEqual(deployed.filter((pair) => !before.includes(pair)), expectedPairs, "a volta tira só as duas concessões");
      assert.deepEqual(await shape(), { columns: [], link: [], index: [] });

      const one = async (text: string, ...params: unknown[]): Promise<string> => (await client.query<{ id: string }>(text, params)).rows[0]!.id;
      const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, databaseName);
      const ownRole = await one(`INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'legacy_yard_supervisor', 'Próprio', 'tenant') RETURNING id`, tenantId);
      const profile = await one(
        `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'P', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`, tenantId);
      const processId = await one(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority) VALUES ($1::uuid, $2::uuid, 'ENS0001', 'RELEASE_IN_PROGRESS', 'Órgão') RETURNING id`, tenantId, profile);
      await client.query(
        `INSERT INTO impound_releases (tenant_id, process_id, status, authority_approved_at, authority_approved_by, authority_reference) VALUES ($1::uuid, $2::uuid, 'AUTHORIZED', now(), gen_random_uuid(), 'ANTIGA')`, [tenantId, processId]);
      const rows = await existing();
      assert.equal(rows.total, 1);

      // 3) Cortes no meio: a transação única não deixa concessão, coluna, ligação nem índice.
      for (const anchor of ["\nDO $$", "\nCREATE INDEX", "\nINSERT INTO permissions", "\nINSERT INTO role_permissions", "\nCOMMIT;"]) {
        const cut = sql.replace(anchor, () => `\nSELECT 1/0;${anchor}`);
        assert.notEqual(cut, sql, anchor);
        await assert.rejects(client.query(cut), /division by zero/);
        await client.query("ROLLBACK");
        assert.deepEqual([await pairs(), await shape(), await existing()], [before, { columns: [], link: [], index: [] }, rows], `corte antes de ${anchor.trim()}`);
      }

      // 4) A migração, duas vezes.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(sql);
        const now = await pairs();
        assert.deepEqual(now.filter((pair) => !before.includes(pair)), expectedPairs, `${round}: só os dois pares entram`);
        assert.equal(now.length, before.length + 2, `${round}: nenhum sai nem se repete`);
        assert.deepEqual(await shape(), after, round);
        assert.deepEqual(await existing(), rows, `${round}: a linha antiga fica igual`);
      }
      assert.equal((await client.query(`SELECT 1 FROM role_permissions WHERE role_id = $1::uuid`, [ownRole])).rowCount, 0, "o papel próprio da organização não ganha nada");
      const filled = await client.query(`SELECT count(*)::int AS total FROM impound_releases WHERE authority_document_id IS NOT NULL OR authority_same_person_reason IS NOT NULL`);
      assert.equal(filled.rows[0].total, 0, "nenhuma linha antiga é preenchida");
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootClient.end();
    }
  });
}
