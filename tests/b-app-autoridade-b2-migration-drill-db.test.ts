import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const databaseUrl = process.env.DATABASE_URL;
const nomeIndice = "authority_removal_requests_tenant_id_photo_target_ref_key";
const migration = "20270107233400_authority_removal_photo_target_ref";
const migrations = new URL("../prisma/migrations/", import.meta.url);

test("T-B2-01 drill: backfill, default, NOT NULL, unicidade composta e rollback", { skip: !databaseUrl }, async () => {
  const nomes = readdirSync(migrations).filter((name) => /^\d{14}_authority_removal_photo_target_ref$/.test(name));
  assert.equal(nomes.length, 1, nomes.join(", "));
  assert.equal(readdirSync(migrations).filter((name) => name.startsWith(nomes[0]!.slice(0, 14))).length, 1);
  assert.equal(nomes[0], migration);
  const sql = readFileSync(new URL(`${migration}/migration.sql`, migrations), "utf8");
  const statements = splitStatements(sql);
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code, statements.length], ["BEGIN", "COMMIT", 4]);
  assert.match(sql.replace(/^--[^\n]*\n/gm, ""), /^\s*BEGIN;\s*ALTER TABLE/);
  assert.match(sql, /COMMIT;\s*$/);

  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    const indice = async (schema: string) => (await db.query<{ indexdef: string }>(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = $1 AND tablename = 'authority_removal_requests' AND indexname = $2`, [schema, nomeIndice])).rows;
    const esperado = (schema: string) => `CREATE UNIQUE INDEX ${nomeIndice} ON ${schema}.authority_removal_requests USING btree (tenant_id, photo_target_ref)`;
    assert.deepEqual((await indice("public")).map(({ indexdef }) => indexdef.replace(/\s+/g, " ")), [esperado("public")]);

    // A tabela temporaria copia as colunas e os defaults do predecessor, sem alterar a tabela migrada do job.
    await db.query(`
      CREATE TEMP TABLE authority_removal_requests
        (LIKE public.authority_removal_requests INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
      ALTER TABLE authority_removal_requests DROP COLUMN photo_target_ref;`);
    const schema = (await db.query<{ schema: string }>("SELECT nspname AS schema FROM pg_namespace WHERE oid = pg_my_temp_schema()")).rows[0]?.schema;
    assert.ok(schema);
    const colunas = async () => (await db.query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'authority_removal_requests' ORDER BY column_name`, [schema])).rows;
    const antes = await colunas();

    const org = randomUUID();
    const credencial = randomUUID();
    const antigos = (await db.query<{ id: string; plate: string; status: string }>(`
      WITH inserted AS (
        INSERT INTO authority_removal_requests (tenant_id, credential_id, plate)
        VALUES ($1, $2, 'ANT1G00'), ($1, $2, 'ANT1G01') RETURNING id, plate, status
      ) SELECT * FROM inserted ORDER BY plate`, [org, credencial])).rows;

    for (let end = 2; end < statements.length; end++) {
      try {
        for (const statement of statements.slice(0, end)) await db.query(statement.text);
        await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      } finally {
        await db.query("ROLLBACK");
      }
      assert.deepEqual(await colunas(), antes, `colunas após prefixo ${end - 1}`);
      assert.deepEqual(await indice(schema), [], `índice após prefixo ${end - 1}`);
      assert.deepEqual((await db.query("SELECT id, plate, status FROM authority_removal_requests ORDER BY plate")).rows, antigos);
    }

    await db.query(sql);
    assert.deepEqual((await colunas()).find((col) => col.column_name === "photo_target_ref"), {
      column_name: "photo_target_ref", data_type: "uuid", is_nullable: "NO", column_default: "gen_random_uuid()",
    });
    assert.deepEqual((await indice(schema)).map(({ indexdef }) => indexdef.replace(" ON pg_temp.", ` ON ${schema}.`).replace(/\s+/g, " ")), [esperado(schema)]);
    const migrados = (await db.query<{ id: string; plate: string; status: string; photo_target_ref: string }>(`
      SELECT id, plate, status, photo_target_ref FROM authority_removal_requests ORDER BY plate`)).rows;
    assert.deepEqual(migrados.map(({ id, plate, status }) => ({ id, plate, status })), antigos);
    const novo = (await db.query<{ photo_target_ref: string }>(`
      INSERT INTO authority_removal_requests (tenant_id, credential_id) VALUES ($1, $2) RETURNING photo_target_ref`, [org, credencial])).rows[0]!;
    const refs = [...migrados, novo].map((row) => row.photo_target_ref);
    assert.equal(new Set(refs).size, 3);
    for (const [i, ref] of refs.entries()) {
      assert.match(ref, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      assert.notEqual(ref, antigos[i]?.id);
    }

    const inserir = (tenantId: string, ref: string | null) => db.query(`
      INSERT INTO authority_removal_requests (tenant_id, credential_id, photo_target_ref) VALUES ($1, $2, $3)`, [tenantId, credencial, ref]);
    await assert.rejects(inserir(org, refs[0]!), (error: { code?: string; constraint?: string }) =>
      error.code === "23505" && error.constraint === nomeIndice);
    await assert.rejects(inserir(org, null), (error: { code?: string; column?: string }) =>
      error.code === "23502" && error.column === "photo_target_ref");
    await inserir(randomUUID(), refs[0]!);

    const volta = sql.split(/\r?\n/).flatMap((line) => /^-- (BEGIN|DROP INDEX|ALTER TABLE|COMMIT)\b/.test(line) ? [line.slice(3)] : []);
    assert.equal(volta.length, 4);
    await db.query(volta.join("\n"));
    assert.deepEqual(await colunas(), antes);
    assert.deepEqual(await indice(schema), []);
  } finally {
    await db.end();
  }
});
