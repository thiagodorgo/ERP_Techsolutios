import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");
const migration = readFileSync(new URL("../prisma/migrations/20270105141000_f19_charge_fiscal_links/migration.sql", import.meta.url), "utf8");

test("T-1 drill: rollback restaura legado, avanço instala índices, FKs e política", async () => {
  const db = new Client({ connectionString: url });
  const schema = "f19_link_" + randomUUID().replaceAll("-", "");
  const tenant = randomUUID();
  const classification = randomUUID();
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query(`SET search_path TO ${schema}, public`);
    await db.query(`
      CREATE TABLE yards (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE service_catalog (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE fiscal_service_classifications (
        tenant_id uuid NOT NULL, id uuid NOT NULL, service_code text NOT NULL, status text NOT NULL,
        municipal_service_code text, UNIQUE (tenant_id, id)
      )
    `);
    await db.query("INSERT INTO fiscal_service_classifications VALUES ($1,$2,'INTERNO','ACTIVE','14.01')", [tenant, classification]);
    const legacy = { tenant_id: tenant, id: classification, service_code: "INTERNO", status: "ACTIVE", municipal_service_code: "14.01" };
    const sql = migration.replaceAll("public.", schema + ".");
    assert.equal(sql.split("COMMIT;").length, 2);
    await assert.rejects(db.query(sql.replace("COMMIT;", "SELECT 1 / 0; COMMIT;")), { code: "22012" });
    await db.query("ROLLBACK");
    assert.deepEqual((await db.query("SELECT * FROM fiscal_service_classifications")).rows, [legacy]);
    assert.deepEqual((await db.query("SELECT to_regclass($1) AS links", [schema + ".fiscal_charge_service_links"])).rows, [{ links: null }]);

    await db.query(sql);
    assert.deepEqual((await db.query("SELECT * FROM fiscal_service_classifications")).rows, [
      { ...legacy, service_municipality_code: null, municipal_source_ref: null },
    ]);
    assert.deepEqual((await db.query(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'fiscal_charge_service_links' ORDER BY indexname",
      [schema],
    )).rows, [
      ["catalog_key", `CREATE UNIQUE INDEX fiscal_charge_service_links_catalog_key ON ${schema}.fiscal_charge_service_links USING btree (tenant_id, yard_id, kind, service_catalog_id) WHERE (service_catalog_id IS NOT NULL)`],
      ["classification_idx", `CREATE INDEX fiscal_charge_service_links_classification_idx ON ${schema}.fiscal_charge_service_links USING btree (tenant_id, classification_id)`],
      ["manual_key", `CREATE UNIQUE INDEX fiscal_charge_service_links_manual_key ON ${schema}.fiscal_charge_service_links USING btree (tenant_id, yard_id, kind) WHERE (service_catalog_id IS NULL)`],
      ["pkey", `CREATE UNIQUE INDEX fiscal_charge_service_links_pkey ON ${schema}.fiscal_charge_service_links USING btree (id)`],
      ["service_idx", `CREATE INDEX fiscal_charge_service_links_service_idx ON ${schema}.fiscal_charge_service_links USING btree (tenant_id, service_catalog_id)`],
    ].map(([name, indexdef]) => ({ indexname: "fiscal_charge_service_links_" + name, indexdef })));
    assert.deepEqual((await db.query(`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'fiscal_charge_service_links'::regclass AND contype = 'f' ORDER BY conname
    `)).rows, [
      ["catalog", "service_catalog_id", "service_catalog"],
      ["classification", "classification_id", "fiscal_service_classifications"],
      ["yard", "yard_id", "yards"],
    ].map(([name, column, table]) => ({
      conname: "fiscal_charge_service_links_tenant_" + name + "_fkey",
      definition: `FOREIGN KEY (tenant_id, ${column}) REFERENCES ${table}(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
    })));
    // Exercita cada FK composta com referência de outra organização e referência inexistente.
    const foreignTenant = randomUUID();
    const yard = randomUUID();
    const catalog = randomUUID();
    const foreignYard = randomUUID();
    const foreignCatalog = randomUUID();
    const foreignClassification = randomUUID();
    await db.query("SELECT set_config('app.current_tenant_id', $1, false)", [tenant]);
    await db.query("INSERT INTO yards VALUES ($1,$2),($3,$4)", [tenant, yard, foreignTenant, foreignYard]);
    await db.query("INSERT INTO service_catalog VALUES ($1,$2),($3,$4)", [tenant, catalog, foreignTenant, foreignCatalog]);
    await db.query("INSERT INTO fiscal_service_classifications (tenant_id,id,service_code,status) VALUES ($1,$2,'EXTERNO','ACTIVE')", [foreignTenant, foreignClassification]);
    const insertLink = (yardId: string, catalogId: string, classificationId: string) => db.query(
      "INSERT INTO fiscal_charge_service_links (tenant_id,yard_id,kind,service_catalog_id,classification_id) VALUES ($1,$2,'DAILY',$3,$4)",
      [tenant, yardId, catalogId, classificationId],
    );
    for (const [foreignId, constraint, column] of [
      [foreignYard, "fiscal_charge_service_links_tenant_yard_fkey", "yard"],
      [foreignCatalog, "fiscal_charge_service_links_tenant_catalog_fkey", "catalog"],
      [foreignClassification, "fiscal_charge_service_links_tenant_classification_fkey", "classification"],
    ]) {
      for (const invalidId of [foreignId, randomUUID()]) {
        await assert.rejects(insertLink(
          column === "yard" ? invalidId : yard,
          column === "catalog" ? invalidId : catalog,
          column === "classification" ? invalidId : classification,
        ), { code: "23503", constraint });
      }
    }
    await insertLink(yard, catalog, classification);
    assert.equal((await db.query("SELECT count(*)::int AS total FROM fiscal_charge_service_links")).rows[0]?.total, 1);
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual((await db.query(`
      SELECT c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.qual, p.with_check
      FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
      WHERE c.oid = 'fiscal_charge_service_links'::regclass AND p.schemaname = $1
    `, [schema])).rows, [{
      relrowsecurity: true, relforcerowsecurity: true, policyname: "fiscal_charge_service_links_tenant_isolation",
      qual: predicate, with_check: predicate,
    }]);
    await assert.rejects(db.query("UPDATE fiscal_service_classifications SET service_municipality_code = '3550308'"),
      { code: "23514", constraint: "fiscal_service_classifications_municipal_evidence_check" });
    await assert.rejects(db.query("UPDATE fiscal_service_classifications SET municipal_source_ref = 'https://example.test'"),
      { code: "23514", constraint: "fiscal_service_classifications_municipal_evidence_check" });
    assert.equal((await db.query("SELECT count(*)::int AS total FROM fiscal_charge_service_links")).rows[0]?.total, 1);
  } finally {
    await db.query("RESET search_path");
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await db.end();
  }
});
