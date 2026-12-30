import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const sql = readFileSync(new URL("../prisma/migrations/20261227200000_authority_credential_access_link/migration.sql", import.meta.url), "utf8");
const body = sql.replace(/^BEGIN;\s*/i, "").replace(/\bCOMMIT;[\s\S]*$/i, "");

test("CRED-LINK-14-db: preserva antigas, novas aguardam envio e a migração é atômica", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL necessário");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    const schema = `drill_${randomUUID().replaceAll("-", "")}`;
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}", public`);
    await client.query("CREATE TABLE tenants (id uuid PRIMARY KEY)");
    await client.query("CREATE TABLE authority_credentials (id uuid NOT NULL, tenant_id uuid NOT NULL, password_hash text NOT NULL, UNIQUE (tenant_id, id))");
    await client.query("CREATE TABLE portal_access_logs (action text NOT NULL)");
    await client.query("INSERT INTO authority_credentials VALUES ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'hash-antigo')");
    await client.query("SAVEPOINT antes_migracao");
    await assert.rejects(client.query(body + '\nSELECT * FROM tabela_ausente_do_drill;'));
    await client.query("ROLLBACK TO SAVEPOINT antes_migracao");
    const absent = await client.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'authority_credentials' AND column_name = 'access_status'");
    assert.equal(absent.rows[0].n, 0);
    await client.query(body);
    const old = await client.query("SELECT password_hash, agent_phone, agent_email, access_status FROM authority_credentials");
    assert.deepEqual(old.rows[0], { password_hash: "hash-antigo", agent_phone: null, agent_email: null, access_status: "PASSWORD_SET" });
    await client.query("INSERT INTO authority_credentials (id, tenant_id, password_hash) VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'hash-novo')");
    const fresh = await client.query("SELECT access_status FROM authority_credentials WHERE password_hash = 'hash-novo'");
    assert.equal(fresh.rows[0].access_status, "AWAITING_SEND");
    const rollback = sql.split("-- Rollback manual,")[1]!.split(/\r?\n/).slice(1).map((line) => line.replace(/^--\s?/, "")).filter((line) => line && !/^(BEGIN|COMMIT);$/i.test(line)).join("\n");
    await client.query(rollback);
    await client.query(body);
    const afterReapply = await client.query("SELECT count(*)::int AS n FROM authority_credentials WHERE access_status = 'PASSWORD_SET'");
    assert.equal(afterReapply.rows[0].n, 2);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});


// Deploy real em banco descartável do job backend-postgres; não roda na estação do desenvolvedor.
test("CRED-LINK-14-db deploy real preserva as colunas antigas e default das novas credenciais", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL necessário");
  const { execFileSync } = await import("node:child_process");
  const { createRequire } = await import("node:module");
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const database = `cred_link_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(process.env.DATABASE_URL);
  target.pathname = `/${database}`;
  const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe",
  });
  let drill: pg.Client | undefined;
  let created = false;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    deploy();
    drill = new pg.Client({ connectionString: target.toString() });
    await drill.connect();
    const rollback = sql.split("-- Rollback manual,")[1]!.split(/\r?\n/).slice(1).map((line) => line.replace(/^--\s?/, "")).join("\n");
    await drill.query(rollback);
    await drill.query("DELETE FROM _prisma_migrations WHERE migration_name = $1", ["20261227200000_authority_credential_access_link"]);
    const tenant = await drill.query("INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id", ["Organização teste", `cred-${randomUUID()}`]);
    // F13 (credential_unit_not_null): o deploy do head já traz a unidade obrigatória; a credencial sintética
    // nasce com vínculo inequívoco (dado de fixture — o drill aqui é do access-link, não da nulabilidade).
    const unit = await drill.query("INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1, 'ORGAO', 'Unidade teste') RETURNING id", [tenant.rows[0].id]);
    const { hashPassword, verifyPassword } = await import("../src/modules/authority/authority-password.js");
    const username = `user-${randomUUID()}`;
    const passwordHash = await hashPassword("senha-antiga-123", { N: 2 ** 10, r: 8, p: 1, keylen: 32 });
    const credential = await drill.query("INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1, $2, $3, $4, $5) RETURNING id", [tenant.rows[0].id, "Órgão teste", username, passwordHash, unit.rows[0].id]);
    const before = await drill.query("SELECT md5(to_jsonb(c)::text) AS hash FROM authority_credentials c WHERE id = $1", [credential.rows[0].id]);
    deploy();
    const after = await drill.query("SELECT md5((to_jsonb(c) - 'agent_phone' - 'agent_email' - 'access_status')::text) AS hash, agent_phone, agent_email, access_status FROM authority_credentials c WHERE id = $1", [credential.rows[0].id]);
    assert.equal(after.rows[0].hash, before.rows[0].hash);
    assert.equal(after.rows[0].agent_phone, null);
    assert.equal(after.rows[0].agent_email, null);
    assert.equal(after.rows[0].access_status, "PASSWORD_SET");
    // As duas condições que o login confere: a situação do acesso e a senha antiga, lidas pelo repositório do portal.
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
    const client = createPrismaClient(target.toString());
    try {
      const stored = await new PrismaAuthorityCredentialRepository(client).findByUsername(tenant.rows[0].id, username);
      assert.deepEqual([stored?.status, stored?.accessStatus], ["ACTIVE", "PASSWORD_SET"]);
      assert.equal(await verifyPassword("senha-antiga-123", stored!.passwordHash), true);
    } finally {
      await client.$disconnect();
    }
    const fresh = await drill.query("INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1, $2, $3, $4, $5) RETURNING access_status", [tenant.rows[0].id, "Órgão teste", `user-${randomUUID()}`, "hash-sintetico", unit.rows[0].id]);
    assert.equal(fresh.rows[0].access_status, "AWAITING_SEND");
  } finally {
    await drill?.end();
    if (created) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
    await admin.end();
  }
});
