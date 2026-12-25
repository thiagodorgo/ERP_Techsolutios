// B-SAIDA-JUDICIAL-MANDADO — ensaio da migração 20261224160144_judicial_exit_order_document em base DESCARTÁVEL: a coluna
// nasce anulável (saída antiga fica "sem mandado, antes da regra"), a ligação composta e restritiva não deixa o anexo sumir,
// e o corte no meio não deixa nada. A regra que obriga o mandado é do servidor; a migração só cria o lugar e a trava.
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
const MIGRATION = "20261224160144_judicial_exit_order_document";

const migrationSql = (): string =>
  readFileSync(path.join(root, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

test("mandado no ato (texto): transação única, só soma coluna, ligação e índice", () => {
  const body = migrationSql().split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE\s+FROM|UPDATE\s+"?\w+"?\s+SET|INSERT|DROP|TRUNCATE|grant|NOT NULL,)\b/i);
});

if (!connectionString) {
  test("mandado no ato exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("mandado no ato: sobe, desce e sobe sem tocar nas saídas antigas; cortada no meio não deixa nada; o documento fica preso", async () => {
    const databaseName = `mandado_ensaio_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

      const shape = async () => ({
        columns: (await client.query(
          `SELECT column_name, data_type, is_nullable FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'process_exits' AND column_name = 'order_document_id'`)).rows,
        rule: (await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'process_exits'::regclass AND conname = 'process_exits_order_document_fkey'`)).rows,
        index: (await client.query(
          `SELECT indexdef FROM pg_indexes WHERE tablename = 'process_exits' AND indexname = 'process_exits_tenant_id_order_document_id_idx'`)).rows,
      });
      const NOTHING = { columns: [], rule: [], index: [] };
      const sql = migrationSql();
      const rollback = (() => {
        const lines = sql.split("\n");
        const start = lines.findIndex((line) => line.startsWith("-- Rollback"));
        const statements = lines.slice(start + 1).filter((line) => line.startsWith("--   ")).map((line) => line.slice(5));
        return `BEGIN;\n${statements.join("\n")}\nCOMMIT;`;
      })();

      // 1) Banco SÓ migrado: coluna anulável (UUID), ligação composta restritiva e índice.
      const deployed = await shape();
      assert.deepEqual(deployed.columns, [{ column_name: "order_document_id", data_type: "uuid", is_nullable: "YES" }]);
      assert.equal(deployed.rule.length, 1);
      assert.match(deployed.rule[0].def, /FOREIGN KEY \(tenant_id, order_document_id\) REFERENCES attachments\(tenant_id, id\) ON UPDATE CASCADE ON DELETE RESTRICT/);
      assert.equal(deployed.index.length, 1);

      // 2) A volta tira tudo.
      await client.query(rollback);
      assert.deepEqual(await shape(), NOTHING);

      // 3) Saídas antigas (anteriores à regra) sobem sem mandado: a coluna nasce e fica vazia para elas.
      const tenant = (await client.query(
        `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [databaseName])).rows[0].id;
      const profile = (await client.query(
        `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'P', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`, [tenant])).rows[0].id;
      let plate = 0;
      const vehicle = async () => (await client.query(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority) VALUES ($1::uuid, $2::uuid, $3, 'TRANSFERRED_OUT', 'Órgão') RETURNING id`,
        [tenant, profile, `MAND${String(++plate).padStart(4, "0")}`])).rows[0].id;
      await client.query(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, reason) VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', 'OTHER', 'Antiga', now(), now(), 'Antiga')`,
        [tenant, await vehicle()]);
      await client.query(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, court_case_number, court_name, officer_name, order_reference, debt_open_amount)
         VALUES ($1::uuid, $2::uuid, 'JUDICIAL', 'AUTHORITY', 'Antiga', now(), now(), '1', 'Vara', 'Oficial', 'Ordem', 10)`, [tenant, await vehicle()]);

      const cuts = [`\nALTER TABLE "process_exits" ADD COLUMN "order_document_id" UUID;`, `\nALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_order_document_fkey"`, `\nCREATE INDEX "process_exits_tenant_id_order_document_id_idx"`, "\nCOMMIT;"];
      for (const round of ["1ª vez", "2ª vez"]) {
        for (const anchor of cuts) {
          const cut = sql.replace(anchor, () => `\nSELECT 1/0;${anchor}`);
          assert.notEqual(cut, sql, anchor);
          await assert.rejects(client.query(cut), /division by zero/);
          await client.query("ROLLBACK");
        }
        assert.deepEqual(await shape(), NOTHING, `${round}: corte no meio não deixa nada`);
      }

      // 4) Repetida: recusa inteira, e as saídas antigas continuam sem mandado.
      await client.query(sql);
      assert.deepEqual(await shape(), deployed);
      const filled = await client.query(`SELECT count(*)::int AS total FROM process_exits WHERE order_document_id IS NOT NULL`);
      assert.equal(filled.rows[0].total, 0, "nenhuma saída antiga ganha mandado");
      await assert.rejects(client.query(sql), /already exists/);
      await client.query("ROLLBACK");

      // 5) O documento fica preso: com o ato gravado apontando para o mandado, deletar o anexo é recusado.
      const paper = (await client.query(
        `INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata) VALUES ($1::uuid, 'custody_document', gen_random_uuid(), 'local://mandado', 'stored', '{"documentType":"mandado"}') RETURNING id`,
        [tenant])).rows[0].id;
      const judicialProcess = await client.query(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority) VALUES ($1::uuid, $2::uuid, $3, 'RELEASED_BY_COURT', 'Órgão') RETURNING id`,
        [tenant, profile, `MAND${String(++plate).padStart(4, "0")}`]);
      await client.query(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, court_case_number, court_name, officer_name, order_reference, order_document_id)
         VALUES ($1::uuid, $2::uuid, 'JUDICIAL', 'AUTHORITY', 'Nova', now(), now(), '1', 'Vara', 'Oficial', 'Ordem', $3::uuid)`,
        [tenant, judicialProcess.rows[0].id, paper]);
      await assert.rejects(client.query(`DELETE FROM attachments WHERE id = $1::uuid`, [paper]), /process_exits_order_document_fkey/);
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootClient.end();
    }
  });
}