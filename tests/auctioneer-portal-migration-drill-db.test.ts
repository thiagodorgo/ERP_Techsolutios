import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("auctioneer portal migration drill requer DATABASE_URL");
const migration = new URL("../prisma/migrations/20270118130100_auctioneer_portal_access/migration.sql", import.meta.url);
const TABLES = ["auctioneer_portal_accesses", "auctioneer_portal_keys"];
const HASH = "a".repeat(64);

test("a migração do portal do leiloeiro volta inteira se falhar, instala as travas e tem retorno que funciona", async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  const schema = `auctioneer_portal_drill_${randomUUID().replaceAll("-", "")}`;
  const sql = readFileSync(migration, "utf8");
  const ddl = sql.replace(/^BEGIN;\s*/, "").replace(/\bCOMMIT;[\s\S]*$/, "");
  const rollback = [...sql.matchAll(/^-- (DROP TABLE .*;)\r?$/gm)].map(([, statement]) => statement).join("\n");
  const present = async () => (await client.query(
    "SELECT relname FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND relname = ANY($1) ORDER BY relname",
    [TABLES],
  )).rows.map(({ relname }) => relname);
  const refused = async (query: string, values: unknown[], code: string, constraint: string) => {
    await client.query("SAVEPOINT before_invalid");
    await assert.rejects(client.query(query, values), { code, constraint });
    await client.query("ROLLBACK TO SAVEPOINT before_invalid");
  };

  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE official_auctioneers (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE auction_lot_dispatches (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
    `);
    await client.query("SAVEPOINT before_migration");
    await assert.rejects(client.query(`${ddl}\nSELECT * FROM tabela_ausente_do_drill;`), { code: "42P01" });
    await client.query("ROLLBACK TO SAVEPOINT before_migration");
    assert.deepEqual(await present(), []);

    await client.query(ddl);
    assert.deepEqual(await present(), TABLES);
    await client.query(rollback);
    assert.deepEqual(await present(), [], "o retorno comentado remove as duas tabelas");
    await client.query(ddl);

    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    const policies = await client.query(`
      SELECT relname, relrowsecurity, relforcerowsecurity, policyname, qual, with_check
        FROM pg_class JOIN pg_policies ON tablename = relname AND schemaname = current_schema()
       WHERE relnamespace = current_schema()::regnamespace ORDER BY relname`);
    assert.deepEqual(policies.rows, TABLES.map((relname) => ({
      relname, relrowsecurity: true, relforcerowsecurity: true,
      policyname: `${relname}_tenant_isolation`, qual: predicate, with_check: predicate,
    })));

    const [tenant, auctioneer, dispatch, issuer] = Array.from({ length: 4 }, () => randomUUID());
    await client.query("INSERT INTO tenants (id) VALUES ($1)", [tenant]);
    await client.query("INSERT INTO official_auctioneers (id, tenant_id) VALUES ($1, $2)", [auctioneer, tenant]);
    await client.query("INSERT INTO auction_lot_dispatches (id, tenant_id) VALUES ($1, $2)", [dispatch, tenant]);
    // A sessão do ensaio pode ser dona das tabelas; a política vale para ela também.
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenant]);

    const insertKey = `INSERT INTO auctioneer_portal_keys (tenant_id, auctioneer_id, secret_hash, expires_at, created_by, revoke_reason)
      VALUES ($1, $2, $3, now() + make_interval(days => $4::int), $5, $6) RETURNING id`;
    const key = (await client.query(insertKey, [tenant, auctioneer, HASH, 30, issuer, null])).rows[0].id;
    await refused(insertKey, [tenant, auctioneer, "chave em claro", 30, issuer, null], "23514", "auctioneer_portal_keys_secret_hash_chk");
    await refused(insertKey, [tenant, auctioneer, HASH, 0, issuer, null], "23514", "auctioneer_portal_keys_validity_chk");
    await refused(insertKey, [tenant, auctioneer, HASH, 30, issuer, "Sem autor e data"], "23514", "auctioneer_portal_keys_revocation_chk");
    await refused(insertKey, [tenant, auctioneer, HASH, 30, issuer, null], "23505", "auctioneer_portal_keys_current_key");
    await client.query(
      "UPDATE auctioneer_portal_keys SET revoked_at = now(), revoked_by = $1, revoke_reason = 'Troca' WHERE id = $2", [issuer, key]);
    await refused(insertKey, [tenant, randomUUID(), HASH, 30, issuer, null], "23503", "auctioneer_portal_keys_auctioneer_fk");
    await client.query(insertKey, [tenant, auctioneer, HASH, 30, issuer, null]);

    const insertAccess = `INSERT INTO auctioneer_portal_accesses (tenant_id, key_id, dispatch_id, action, outcome, ip_hash)
      VALUES ($1, $2, $3, $4, $5, 'origem') RETURNING id`;
    await client.query(insertAccess, [tenant, key, null, "ENTER", "DENIED"]);
    await client.query(insertAccess, [tenant, key, dispatch, "DOWNLOAD", "ALLOWED"]);
    await refused(insertAccess, [tenant, key, null, "CONFIRM", "ALLOWED"], "23514", "auctioneer_portal_accesses_action_chk");
    await refused(insertAccess, [tenant, key, dispatch, "ENTER", "ALLOWED"], "23514", "auctioneer_portal_accesses_action_chk");
    await refused(insertAccess, [tenant, key, null, "ENTER", "OUTRO"], "23514", "auctioneer_portal_accesses_outcome_chk");
    await refused(insertAccess, [tenant, randomUUID(), null, "ENTER", "ALLOWED"], "23503", "auctioneer_portal_accesses_key_fk");
    await refused(insertAccess, [tenant, key, randomUUID(), "DOWNLOAD", "ALLOWED"], "23503", "auctioneer_portal_accesses_dispatch_fk");
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
