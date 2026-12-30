import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

// Use the same PostgreSQL deparser for both definitions, independently of the migration.
const constraints = {
  action_key: "UNIQUE (tenant_id, proposed_by, client_action_id)",
  applied_ck: "CHECK ((status = 'applied') = (approval_basis IS NOT NULL) AND (status <> 'applied' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)))",
  basis_ck: "CHECK (approval_basis IN ('second_user', 'group_manager'))",
  connection_ck: "CHECK (operation = 'end_assignments' OR connection_id IS NOT NULL)",
  connection_fkey: "FOREIGN KEY (tenant_id, connection_id, kind, environment) REFERENCES provider_connections (tenant_id, id, kind, environment) ON DELETE RESTRICT",
  credential_ck: `CHECK (CASE WHEN operation = 'rotate_credential'
    THEN credential_kind IS NOT NULL AND credential_kind IN ('api_token', 'webhook_secret')
    ELSE credential_kind IS NULL END)`,
  decider_fkey: "FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id) ON DELETE RESTRICT",
  environment_ck: "CHECK (environment = 'production')",
  expiry_ck: "CHECK (expires_at = proposed_at + interval '24 hours')",
  group_manager_ck: "CHECK (approval_basis IS DISTINCT FROM 'group_manager' OR decided_by = proposed_by)",
  hash_ck: "CHECK (state_hash ~ '^[0-9a-f]{64}$' AND request_digest ~ '^[0-9a-f]{64}$')",
  kind_ck: "CHECK (kind = 'payment')",
  operation_ck: "CHECK (operation IN ('activate_connection', 'set_default', 'rotate_credential', 'assign_yards', 'end_assignments'))",
  pending_secret_ck: `CHECK ((pending_ciphertext IS NOT NULL) = (status = 'pending' AND operation = 'rotate_credential')
    AND (pending_ciphertext IS NULL) = (pending_iv IS NULL)
    AND (pending_ciphertext IS NULL) = (pending_auth_tag IS NULL)
    AND (pending_ciphertext IS NULL) = (pending_key_version IS NULL)
    AND (pending_ciphertext IS NULL OR (octet_length(pending_iv) = 12 AND octet_length(pending_auth_tag) = 16)))`,
  pkey: "PRIMARY KEY (id)",
  proposer_fkey: "FOREIGN KEY (tenant_id, proposed_by) REFERENCES users (tenant_id, id) ON DELETE RESTRICT",
  reason_ck: "CHECK (char_length(reason) BETWEEN 10 AND 500)",
  second_user_ck: "CHECK (approval_basis IS DISTINCT FROM 'second_user' OR decided_by <> proposed_by)",
  status_ck: "CHECK (status IN ('pending', 'applied', 'cancelled', 'expired', 'stale'))",
  tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT",
  tenant_id_id_key: "UNIQUE (tenant_id, id)",
  value_mac_ck: `CHECK ((operation = 'rotate_credential') = (value_mac IS NOT NULL)
    AND (value_mac IS NULL OR octet_length(value_mac) = 32)
    AND (value_mac IS NULL) = (value_mac_key_version IS NULL))`,
  window_ck: "CHECK (status <> 'applied' OR decided_at < expires_at)",
  yards_ck: `CHECK (CASE WHEN operation IN ('assign_yards', 'end_assignments')
    THEN cardinality(yard_ids) BETWEEN 1 AND 200 AND array_position(yard_ids, NULL) IS NULL
    ELSE cardinality(yard_ids) = 0 END)`,
};

const indexes = {
  one_pending_key: {
    unique: "UNIQUE ",
    definition: "(tenant_id, operation, connection_id, (COALESCE(credential_kind, ''))) WHERE status = 'pending' AND connection_id IS NOT NULL AND operation <> 'assign_yards'",
  },
  tenant_status_expiry_idx: { unique: "", definition: "(tenant_id, status, expires_at)" },
};

async function drillMigration(
  migration: string,
  table: string,
  expectedChecks: Record<string, string>,
  expectedIndexes: Record<string, { unique: string; definition: string }>,
) {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const url = new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url);
  const statements = splitStatements(await readFile(url, "utf8"));
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  const body = statements.slice(1, -1);

  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    const schema = `f3b_drill_${randomUUID().replaceAll("-", "")}`;
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query("SELECT set_config('search_path', $1, true)", [schema]);
    await db.query(`
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE economic_groups (id uuid PRIMARY KEY);
      CREATE TABLE users (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE provider_connections (
        tenant_id uuid, id uuid, kind text, environment text,
        PRIMARY KEY (tenant_id, id, kind, environment)
      );
    `);
    const texts = async (sql: string) => (await db.query<{ value: string }>(sql, [`${schema}.${table}`])).rows.map(row => row.value);
    const tableExists = async () => (await texts("SELECT to_regclass($1)::text AS value"))[0] !== null;

    for (let prefix = 1; prefix <= body.length; prefix++) {
      await db.query("SAVEPOINT before_prefix");
      for (const statement of body.slice(0, prefix)) await db.query(statement.text);
      await db.query("ROLLBACK TO SAVEPOINT before_prefix");
      await db.query("RELEASE SAVEPOINT before_prefix");
      assert.equal(await tableExists(), false, `prefixo ${prefix} deixou a tabela`);
    }
    for (const statement of body) await db.query(statement.text);
    assert.equal(await tableExists(), true);

    const reference = "expected_" + table;
    await db.query(`CREATE TABLE ${reference} (LIKE ${table})`);
    for (const [suffix, definition] of Object.entries(expectedChecks)) {
      await db.query(`ALTER TABLE ${reference} ADD CONSTRAINT ${reference}_${suffix} ${definition}`);
    }
    for (const [suffix, { unique, definition }] of Object.entries(expectedIndexes)) {
      await db.query(`CREATE ${unique}INDEX ${reference}_${suffix} ON ${reference} ${definition}`);
    }

    // PostgreSQL 18 also lists each NOT NULL as a constraint.
    const constraintDefinitions = (relation: string) => db.query<{ name: string; definition: string }>(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid = $1::regclass AND contype IN ('p', 'u', 'f', 'c')
      ORDER BY conname COLLATE "C"`, [`${schema}.${relation}`]).then(result => result.rows);
    const expectedConstraints = (await constraintDefinitions(reference)).map(({ name, definition }) => ({
      name: table + name.slice(reference.length), definition,
    }));
    assert.deepEqual(await constraintDefinitions(table), expectedConstraints);

    for (const suffix of Object.keys(expectedIndexes)) {
      const indexDefinition = async (relation: string) => {
        const result = await db.query<{ definition: string }>(`
          SELECT pg_get_indexdef(indexrelid) AS definition FROM pg_index
          WHERE indrelid = $1::regclass AND indexrelid = $2::regclass`,
        [`${schema}.${relation}`, `${schema}.${relation}_${suffix}`]);
        assert.equal(result.rowCount, 1, `index ${relation}_${suffix}`);
        return result.rows[0].definition;
      };
      const expected = (await indexDefinition(reference)).replaceAll(reference, table);
      assert.equal(await indexDefinition(table), expected, suffix);
    }

    assert.deepEqual(await texts(`SELECT relrowsecurity::text || ' ' || relforcerowsecurity::text AS value FROM pg_class
      WHERE oid = $1::regclass`), ["true true"]);
    const policies = await texts(`SELECT polname || ' ' || pg_get_expr(polqual, polrelid) || ' ' || pg_get_expr(polwithcheck, polrelid) AS value
      FROM pg_policy WHERE polrelid = $1::regclass`);
    assert.equal(policies.length, 1);
    assert.equal(policies[0].split("app.current_tenant_id").length, 3, "leitura e escrita usam a organização do contexto");

    await db.query(`DROP TABLE ${table}`);
    assert.equal(await tableExists(), false, "a volta manual documentada remove tudo");
    for (const statement of body) await db.query(statement.text);
    assert.equal(await tableExists(), true, "a migração reaplica depois da volta");
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
}

test("F3b: a migração dos pedidos reverte cada prefixo, reaplica e grava os nomes e os textos combinados", () =>
  drillMigration("20270110135000_provider_change_requests", "provider_change_requests", constraints, indexes));

test("T-CDA-01: a migração de confirmadores reverte cada prefixo e preserva RLS, chaves e índices", () =>
  drillMigration("20270113030001_provider_change_confirmers", "provider_change_confirmers", {
    basis_ck: "CHECK (designated_basis IN ('group_manager', 'platform'))",
    designated_group_id_fkey: "FOREIGN KEY (designated_group_id) REFERENCES economic_groups(id) ON DELETE RESTRICT",
    designator_ck: `CHECK (((designated_basis = 'group_manager') = (designated_by IS NOT NULL))
      AND ((designated_basis = 'group_manager') = (designated_group_id IS NOT NULL)))`,
    designator_fkey: "FOREIGN KEY (tenant_id, designated_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT",
    not_self_ck: "CHECK (designated_by IS NULL OR designated_by <> user_id)",
    pkey: "PRIMARY KEY (id)",
    reason_ck: `CHECK (char_length(reason) BETWEEN 10 AND 500 AND
      (revoke_reason IS NULL OR char_length(revoke_reason) BETWEEN 10 AND 500))`,
    revocation_ck: `CHECK (((revoked_at IS NULL) = (revoked_basis IS NULL))
      AND ((revoked_at IS NULL) = (revoke_reason IS NULL))
      AND (revoked_basis IS NULL OR revoked_basis IN ('group_manager', 'platform'))
      AND ((revoked_basis IS NOT DISTINCT FROM 'group_manager') = (revoked_by IS NOT NULL))
      AND (revoked_at IS NULL OR revoked_at >= designated_at))`,
    revoker_fkey: "FOREIGN KEY (tenant_id, revoked_by) REFERENCES users(tenant_id, id) ON DELETE RESTRICT",
    tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
    tenant_id_key: "UNIQUE (tenant_id, id)",
    user_fkey: "FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE RESTRICT",
  }, {
    one_live_key: { unique: "UNIQUE ", definition: "(tenant_id, user_id) WHERE revoked_at IS NULL" },
    tenant_revoked_idx: { unique: "", definition: "(tenant_id, revoked_at)" },
  }));
