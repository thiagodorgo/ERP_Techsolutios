import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
const migration = new URL("../prisma/migrations/20270105100000_external_consultation_credentials/migration.sql", import.meta.url);

test("T-2-drill a migração reverte seu prefixo e instala as restrições ao reaplicar", { skip: !databaseUrl }, async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  const schema = `external_cred_drill_${randomUUID().replaceAll("-", "")}`;
  const sql = readFileSync(migration, "utf8");
  const ddl = sql.replace(/^BEGIN;\s*/, "").replace(/\bCOMMIT;[\s\S]*$/, "");
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await client.query("SAVEPOINT before_migration");
    await assert.rejects(client.query(ddl + "\nSELECT * FROM tabela_ausente_do_drill;"), { code: "42P01" });
    await client.query("ROLLBACK TO SAVEPOINT before_migration");
    const absent = await client.query("SELECT to_regclass('external_consultation_credentials') AS relation");
    assert.equal(absent.rows[0].relation, null);
    await client.query(ddl);
    const policy = await client.query(`
      SELECT relrowsecurity, relforcerowsecurity, qual, with_check
      FROM pg_class JOIN pg_policies ON tablename = relname AND schemaname = current_schema()
      WHERE oid = 'external_consultation_credentials'::regclass
      AND policyname = 'external_consultation_credentials_tenant_isolation'`);
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policy.rows, [{
      relrowsecurity: true, relforcerowsecurity: true, qual: predicate, with_check: predicate,
    }]);
    const tenantId = randomUUID();
    const issuerId = randomUUID();
    await client.query("INSERT INTO tenants (id) VALUES ($1)", [tenantId]);
    const insert = (name: string, cnpj: string, reason: string | null) => client.query(
      "INSERT INTO external_consultation_credentials (tenant_id, partner_name, partner_cnpj, secret_hash, created_by, revoke_reason) VALUES ($1, $2, $3, $4, $5, $6)",
      [tenantId, name, cnpj, "hash-sintético", issuerId, reason],
    );
    for (const [entry, constraint] of [
      [["   ", "01020304000183", null], "external_consultation_credentials_partner_name_chk"],
      [["Parceiro", "0102030400018", null], "external_consultation_credentials_partner_cnpj_chk"],
      [["Parceiro", "01020304000183", "Sem autor e data"], "external_consultation_credentials_revocation_chk"],
    ] as const) {
      await client.query("SAVEPOINT before_invalid");
      await assert.rejects(insert(...entry), { code: "23514", constraint });
      await client.query("ROLLBACK TO SAVEPOINT before_invalid");
    }
    await insert("Parceiro", "01020304000183", null);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
