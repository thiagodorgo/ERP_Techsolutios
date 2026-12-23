// B-SAIDA-SEM-AUTORIZACAO (T-07) — ensaio da migração 20261224090000_process_exit_authorization em base DESCARTÁVEL: as saídas
// antigas ficam iguais; cortada no meio não deixa nada; a volta escrita nela desfaz só isso, e ela sobe de novo; a regra do
// banco recusa documento sem forma; o documento de uma saída não some do banco.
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
const MIGRATION = "20261224090000_process_exit_authorization";
const COLUMNS = [
  "authorization_document_id", "authorization_document_kind", "authorization_issuer_body",
  "authorization_issuer_name", "authorization_reference", "same_person_reason",
];

const migrationSql = (): string =>
  readFileSync(path.join(root, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

test("atos antigos iguais e documento preso (texto): transação única, só soma, sem dado e sem concessão", () => {
  const body = migrationSql().split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE\s+FROM|UPDATE\s+"?\w+"?\s+SET|INSERT|DROP|TRUNCATE|GRANT|NOT NULL,)\b/i);
});

if (!connectionString) {
  test("atos antigos iguais e documento preso exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("atos antigos iguais e documento preso", async () => {
    const databaseName = `saida_ensaio_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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
          `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'process_exits' AND column_name = ANY($1) ORDER BY 1`, [COLUMNS])).rows,
        rules: (await client.query(
          `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'process_exits'::regclass AND conname LIKE 'process_exits_authorization%' ORDER BY 1`)).rows,
        index: (await client.query(`SELECT indexdef FROM pg_indexes WHERE tablename = 'process_exits' AND indexname LIKE '%authorization%'`)).rows,
      });
      const NOTHING = { columns: [], rules: [], index: [] };
      const old = async () => (await client.query(
        `SELECT md5(string_agg((to_jsonb(e) - $1::text[])::text, '|' ORDER BY e.id)) AS digest, count(*)::int AS total FROM process_exits e`, [COLUMNS])).rows[0];
      const one = async (text: string, ...params: unknown[]): Promise<string> => (await client.query<{ id: string }>(text, params)).rows[0]!.id;

      // 1) Banco SÓ migrado: é assim que a produção recebe.
      const deployed = await shape();
      assert.deepEqual(deployed.columns.map((column) => [column.column_name, column.is_nullable, column.column_default]), COLUMNS.map((name) => [name, "YES", null]));
      assert.deepEqual(deployed.rules.map((rule) => rule.conname), ["process_exits_authorization_document_fkey", "process_exits_authorization_form_ck"]);
      assert.match(deployed.rules[0].def, /FOREIGN KEY \(tenant_id, authorization_document_id\) REFERENCES attachments\(tenant_id, id\) ON UPDATE CASCADE ON DELETE RESTRICT/);
      assert.equal(deployed.index.length, 1);

      // 2) A volta escrita na migração; depois, saídas de antes dela: uma por destino e uma judicial.
      const sql = migrationSql();
      const lines = sql.split("\n");
      const start = lines.findIndex((line) => line.startsWith("-- Rollback"));
      const rollback = `BEGIN;\n${lines.slice(start + 1).filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n")}\nCOMMIT;`;
      await client.query(rollback);
      assert.deepEqual(await shape(), NOTHING, "a volta tira tudo");

      const organization = async (name: string) => {
        const tenant = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, `${databaseName}-${name}`);
        const profile = await one(
          `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'P', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`, tenant);
        return { tenant, profile };
      };
      const [mine, other] = [await organization("a"), await organization("b")];
      let plate = 0;
      const vehicle = () => one(
        `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority) VALUES ($1::uuid, $2::uuid, $3, 'TRANSFERRED_OUT', 'Órgão') RETURNING id`,
        mine.tenant, mine.profile, `ENS${String(++plate).padStart(4, "0")}`);
      for (const destination of ["AUTHORITY", "SAME_TENANT_YARD", "REPAIR", "THEFT_REPORT", "OTHER"]) {
        await client.query(
          `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, reason) VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', $3, 'Antiga', now(), now(), 'Antiga')`,
          [mine.tenant, await vehicle(), destination]);
      }
      await client.query(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, court_case_number, court_name, officer_name, order_reference, debt_open_amount)
         VALUES ($1::uuid, $2::uuid, 'JUDICIAL', 'AUTHORITY', 'Antiga', now(), now(), '1', 'Vara', 'Oficial', 'Ordem', 10)`, [mine.tenant, await vehicle()]);
      const before = await old();
      assert.equal(before.total, 6);

      // 3) Cortes no meio: a transação única não deixa coluna, regra, ligação nem índice.
      for (const anchor of [`\nALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_authorization_form_ck"`, `\nALTER TABLE "process_exits" ADD CONSTRAINT "process_exits_authorization_document_fkey"`, "\nCREATE INDEX", "\nCOMMIT;"]) {
        const cut = sql.replace(anchor, () => `\nSELECT 1/0;${anchor}`);
        assert.notEqual(cut, sql, anchor);
        await assert.rejects(client.query(cut), /division by zero/);
        await client.query("ROLLBACK");
        assert.deepEqual([await shape(), await old()], [NOTHING, before], `corte antes de ${anchor.trim()}`);
      }

      // 4) Sobe, desce e sobe: as saídas antigas ficam iguais e sem documento. Repetida, recusa inteira e não estraga nada.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(sql);
        assert.deepEqual([await shape(), await old()], [deployed, before], round);
        const filled = await client.query(`SELECT count(*)::int AS total FROM process_exits WHERE num_nonnulls(authorization_document_id, authorization_document_kind, authorization_reference, authorization_issuer_name, authorization_issuer_body, same_person_reason) > 0`);
        assert.equal(filled.rows[0].total, 0, `${round}: nenhuma linha antiga é preenchida`);
        if (round === "1ª vez") await client.query(rollback);
      }
      await assert.rejects(client.query(sql), /already exists/);
      await client.query("ROLLBACK");
      assert.deepEqual([await shape(), await old()], [deployed, before], "repetida");

      // 5) A forma do documento, linha a linha.
      const attachment = (tenant: string) => one(
        `INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata) VALUES ($1::uuid, 'custody_document', gen_random_uuid(), 'local://x', 'stored', '{"documentType":"oficio"}') RETURNING id`, tenant);
      const paper = await attachment(mine.tenant);
      const insert = async (destination: string, kind: string | null, values: { doc?: string | null; ref?: string | null; name?: string | null; body?: string | null; reason?: string | null }) => client.query(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, authorization_document_kind, authorization_document_id, authorization_reference, authorization_issuer_name, authorization_issuer_body, same_person_reason)
         VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', $3, 'Nova', now(), now(), $4, $5::uuid, $6, $7, $8, $9)`,
        [mine.tenant, await vehicle(), destination, kind, values.doc === undefined ? paper : values.doc, values.ref === undefined ? "N-1" : values.ref, values.name ?? null, values.body ?? null, values.reason ?? null]);
      const FORM = /process_exits_authorization_form_ck/;
      for (const [label, attempt] of Object.entries({
        "boletim sem delegacia": () => insert("THEFT_REPORT", "POLICE_REPORT", {}),
        "boletim fora de furto": () => insert("OTHER", "POLICE_REPORT", { body: "1ª DP" }),
        "ordem sem nome": () => insert("OTHER", "WRITTEN_ORDER", { body: "Órgão" }),
        "ordem sem órgão": () => insert("OTHER", "WRITTEN_ORDER", { name: "Quem" }),
        "ordem no furto": () => insert("THEFT_REPORT", "WRITTEN_ORDER", { name: "Quem", body: "Órgão" }),
        "documento sem número": () => insert("OTHER", "RELEASE_DOCUMENT", { ref: null }),
        "tipo sem documento": () => insert("OTHER", "RELEASE_DOCUMENT", { doc: null }),
        "documento de liberação no furto": () => insert("THEFT_REPORT", "RELEASE_DOCUMENT", {}),
        "tipo desconhecido": () => insert("OTHER", "OFICIO", {}),
        "documento sem dizer o que é": () => insert("OTHER", null, { ref: null }),
        "motivo solto": () => insert("OTHER", null, { doc: null, ref: null, reason: "Motivo" }),
      })) await assert.rejects(attempt(), FORM, label);
      await insert("THEFT_REPORT", "POLICE_REPORT", { body: "1ª DP" });
      await insert("AUTHORITY", "WRITTEN_ORDER", { name: "Quem", body: "Órgão", reason: "Só eu no plantão" });
      await insert("OTHER", "RELEASE_DOCUMENT", {});

      // 6) O documento fica preso: não some do banco, e o de outra organização não serve.
      await assert.rejects(client.query(`DELETE FROM attachments WHERE id = $1::uuid`, [paper]), /process_exits_authorization_document_fkey/);
      await assert.rejects(insert("OTHER", "RELEASE_DOCUMENT", { doc: await attachment(other.tenant) }), /process_exits_authorization_document_fkey/);
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootClient.end();
    }
  });
}
