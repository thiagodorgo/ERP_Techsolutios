import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
const migration = new URL("../prisma/migrations/20270102103000_national_nfse_dps/migration.sql", import.meta.url);
const SQL = readFileSync(migration, "utf8");

test("T-NAC-09 PostgreSQL | catálogo por nome, chaves tenant-first e XML privado anulável", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const indexes = await client.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[]) ORDER BY indexname",
      [["fiscal_documents_tenant_dps_key", "fiscal_dps_sequences_pkey"]],
    );
    assert.deepEqual(indexes.rows, [
      { indexname: "fiscal_documents_tenant_dps_key", indexdef: "CREATE UNIQUE INDEX fiscal_documents_tenant_dps_key ON public.fiscal_documents USING btree (tenant_id, dps_id)" },
      { indexname: "fiscal_dps_sequences_pkey", indexdef: "CREATE UNIQUE INDEX fiscal_dps_sequences_pkey ON public.fiscal_dps_sequences USING btree (tenant_id, issuer_document, issuer_municipality_code, series)" },
    ]);
    const constraints = await client.query(
      "SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint " +
      "WHERE conrelid = 'public.fiscal_dps_sequences'::regclass AND conname = ANY($1::text[]) ORDER BY conname",
      [["fiscal_dps_sequences_number_chk", "fiscal_dps_sequences_tenant_fkey"]],
    );
    assert.deepEqual(constraints.rows, [
      { conname: "fiscal_dps_sequences_number_chk", definition: "CHECK ((last_number > 0))" },
      {
        conname: "fiscal_dps_sequences_tenant_fkey",
        definition: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      },
    ]);
    const rls = await client.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.fiscal_dps_sequences'::regclass",
    );
    assert.deepEqual(rls.rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policy = await client.query(
      "SELECT cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 AND policyname = $2",
      ["fiscal_dps_sequences", "fiscal_dps_sequences_tenant_isolation"],
    );
    const tenantPredicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policy.rows, [{ cmd: "ALL", qual: tenantPredicate, with_check: tenantPredicate }]);

    const documents = ["dps_id", "dps_number", "dps_series", "provider_code", "provider_contract_version", "provider_xml", "provider_xml_sha256"];
    const columns = await client.query(
      "SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns " +
      "WHERE table_schema = 'public' AND table_name = 'fiscal_documents' AND column_name = ANY($1::text[]) ORDER BY column_name",
      [documents],
    );
    assert.deepEqual(columns.rows, documents.map((column_name) => ({
      column_name,
      data_type: column_name === "provider_xml" ? "bytea" : column_name === "dps_number" ? "bigint" : "text",
      is_nullable: "YES",
      column_default: null,
    })));
  } finally {
    await client.end();
  }
});

test("T-NAC-09 PostgreSQL | ida e volta da migração conservam linha anterior e aceitam gravador antigo", {
  skip: !connectionString && "Roda no job backend-postgres.",
}, async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    assert.match(SQL, /^BEGIN;\s/);
    assert.match(SQL.trimEnd(), /COMMIT;$/);
    await client.query("SET search_path TO pg_temp");
    await client.query("CREATE TEMP TABLE tenants (id uuid PRIMARY KEY)");
    await client.query("CREATE TEMP TABLE tenant_fiscal_settings (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))");
    await client.query("CREATE TEMP TABLE fiscal_documents (id int PRIMARY KEY, tenant_id uuid, issuer_setting_id uuid)");
    await client.query("INSERT INTO fiscal_documents (id) VALUES (1)");
    await client.query(SQL);
    await client.query("INSERT INTO fiscal_documents (id) VALUES (2)");
    const rows = await client.query("SELECT * FROM fiscal_documents ORDER BY id");
    assert.deepEqual(rows.rows, [1, 2].map((id) => ({
      id, tenant_id: null, issuer_setting_id: null, provider_code: null, provider_contract_version: null,
      dps_id: null, dps_series: null, dps_number: null, provider_xml: null, provider_xml_sha256: null,
    })));

    // Reverte apenas os objetos descartáveis deste ensaio, após o COMMIT da ida.
    await client.query(`
      BEGIN;
      DROP INDEX pg_temp.fiscal_documents_tenant_dps_key;
      ALTER TABLE pg_temp.fiscal_documents
        DROP COLUMN provider_code,
        DROP COLUMN provider_contract_version,
        DROP COLUMN dps_id,
        DROP COLUMN dps_series,
        DROP COLUMN dps_number,
        DROP COLUMN provider_xml,
        DROP COLUMN provider_xml_sha256;
      DROP TABLE pg_temp.fiscal_dps_sequences;
      ALTER TABLE pg_temp.tenant_fiscal_settings DROP COLUMN dps_series;
      COMMIT;
    `);
    const reverted = await client.query("SELECT to_regclass('pg_temp.fiscal_dps_sequences') AS sequence");
    assert.deepEqual(reverted.rows, [{ sequence: null }]);
    const legacySetting = await client.query("SELECT * FROM tenant_fiscal_settings LIMIT 0");
    assert.deepEqual(legacySetting.fields.map(({ name }) => name), ["tenant_id", "id"]);
    await client.query("INSERT INTO fiscal_documents (id) VALUES (3)");
    const legacyDocuments = await client.query("SELECT * FROM fiscal_documents ORDER BY id");
    assert.deepEqual(legacyDocuments.rows, [1, 2, 3].map((id) => ({ id, tenant_id: null, issuer_setting_id: null })));
  } finally {
    await client.end();
  }
});
