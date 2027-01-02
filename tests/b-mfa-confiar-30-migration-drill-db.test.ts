import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-MFA-CONFIAR-30 — drill da migração em base PRÓPRIA e descartável: cada prefixo falho volta inteiro, o arquivo completo
// aplica, as definições valem (prazo de 30 dias, quatro métodos, RLS forçado) e a volta manual comentada funciona.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20270121100000_trusted_browsers";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const METHODS = "auth_sessions_second_factor_method_check";

const toStatements = (text: string) =>
  text.split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter((value) => value && !/^(BEGIN|COMMIT)$/i.test(value));

const forward = toStatements(sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n"));

// A volta é a que está escrita no topo do arquivo, sem cópia aqui.
const rollback = toStatements(
  sql.slice(0, sql.indexOf("BEGIN;")).split("\n").map((line) => line.replace(/^--\s?/, ""))
    .slice(2).join("\n"),
);

test("a migração é atômica, com limite de espera, aditiva e força o RLS", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable[1]?.trim(), "SET LOCAL lock_timeout = '5s';");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.doesNotMatch(executable.join("\n"), /^\s*(?:UPDATE|DELETE|DROP TABLE)\s+/im);
  assert.equal(rollback.length, 3, "a volta escrita no topo: reclassificar, repor a regra, apagar a tabela");
});

if (!connectionString) {
  test("drill por prefixo exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;
  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("cada prefixo falho volta inteiro, o arquivo completo aplica, as regras valem e a volta desfaz", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base.slice(0, 40)}_mfa30_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000,
    });
    const client = createPrismaClient(drillUrl);
    db = client;
    const run = (statements: readonly string[]) => client.$transaction(statements.map((statement) => client.$executeRawUnsafe(statement)));

    const migrated = await shape(client);
    await run(rollback);
    const original = await shape(client);
    assert.equal(original.columns.length, 0, "a volta apaga a tabela");
    assert.doesNotMatch(original.methods, /trusted_browser/);
    for (const method of ["totp", "recovery_code", "enrollment"]) assert.match(original.methods, new RegExp(`'${method}'`));

    for (let prefix = 1; prefix <= forward.length; prefix += 1) {
      await assert.rejects(run([...forward.slice(0, prefix), `SELECT * FROM mfa30_prefix_failure_${prefix}`]));
      assert.deepEqual(await shape(client), original, `prefixo ${prefix} não pode deixar resto`);
    }
    await run(forward);
    assert.deepEqual(await shape(client), migrated, "reaplicar dá as mesmas definições");
    assert.equal(migrated.rls, "true/true");
    assert.deepEqual(migrated.policies, ["trusted_browsers_tenant_isolation"]);
    for (const method of ["totp", "recovery_code", "enrollment", "trusted_browser"]) assert.match(migrated.methods, new RegExp(`'${method}'`));

    const person = await seed(client);
    const session = (method: string) => client.$executeRawUnsafe(
      `INSERT INTO auth_sessions (id, tenant_id, user_id, refresh_token_hash, expires_at, updated_at, second_factor_method)
       VALUES (gen_random_uuid(), '${person.tenantId}', '${person.userId}', '${randomUUID()}', now() + interval '1 hour', now(), '${method}')`);
    for (const method of ["totp", "recovery_code", "enrollment", "trusted_browser"]) await session(method);
    await assert.rejects(session("outro"), new RegExp(METHODS), "método inválido é recusado");

    const trust = (hash: string, interval: string) => client.$executeRawUnsafe(
      `INSERT INTO trusted_browsers (tenant_id, user_id, token_hash, created_at, expires_at)
       VALUES ('${person.tenantId}', '${person.userId}', '${hash}', '2027-01-01Z', timestamptz '2027-01-01Z' + interval '${interval}')`);
    await trust("a".repeat(64), "720 hours");
    await assert.rejects(trust("b".repeat(64), "720 hours 1 second"), /trusted_browsers_expiry_check/, "30 dias é o máximo");
    await assert.rejects(trust("c".repeat(64), "0 hours"), /trusted_browsers_expiry_check/);
    await assert.rejects(trust("a".repeat(64), "1 hour"), "o resumo do segredo é único");

    await run(rollback);
    assert.deepEqual(await shape(client), original, "a volta funciona também com dados");
  });
}

async function seed(client: ReturnType<typeof createPrismaClient>) {
  const tenant = await client.tenant.create({ data: { name: "Drill", slug: `drill-${randomUUID()}` } });
  const user = await client.user.create({ data: { tenant_id: tenant.id, name: "Drill", email: "drill@example.test", status: "active" } });
  await client.mfaEnrollment.create({
    data: { tenant_id: tenant.id, user_id: user.id, encrypted_secret: "x", secret_iv: "x", secret_auth_tag: "x", status: "active", verified_at: new Date() },
  });
  return { tenantId: tenant.id, userId: user.id };
}

async function shape(client: ReturnType<typeof createPrismaClient>) {
  const values = async (query: string) => (await client.$queryRawUnsafe<Array<{ value: string }>>(query)).map((row) => row.value);
  return {
    columns: await values(`SELECT column_name || ':' || data_type || ':' || is_nullable AS value FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'trusted_browsers' ORDER BY ordinal_position`),
    constraints: await values(`SELECT conname || ' ' || pg_get_constraintdef(oid) AS value FROM pg_constraint
      WHERE conrelid = to_regclass('public.trusted_browsers') ORDER BY conname`),
    indexes: await values(`SELECT indexdef AS value FROM pg_indexes WHERE tablename = 'trusted_browsers' ORDER BY indexname`),
    policies: await values(`SELECT policyname::text AS value FROM pg_policies WHERE tablename = 'trusted_browsers'`),
    rls: (await values(`SELECT relrowsecurity::text || '/' || relforcerowsecurity::text AS value FROM pg_class
      WHERE oid = to_regclass('public.trusted_browsers')`))[0] ?? "",
    methods: (await values(`SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conname = '${METHODS}'`))[0]!,
  };
}
