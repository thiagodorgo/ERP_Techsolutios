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

// B-CORRECAO-DEPOIS-DA-SAIDA — ensaio da 20261223140000_impound_billing_entry_lock em base própria: desce pelo roteiro escrito
// no cabeçalho, recebe uma linha, sobe de novo e desce outra vez, com a linha intacta.
const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261223140000_impound_billing_entry_lock", "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const lines = sql.split("\n");
const executable = lines.filter((line) => line.trim() && !line.trimStart().startsWith("--"));
const forward = executable.slice(1, -1).join("\n");
const rollback = lines.slice(lines.indexOf("-- Rollback:") + 1).filter((line) => line.startsWith("--")).map((line) => line.replace(/^--\s*/, "")).join(" ");
const APPLIED = {
  columns: ["billing_entered_at timestamp with time zone", "billing_entry_locked_at timestamp with time zone"],
  check: "CHECK (billing_entry_locked_at IS NOT NULL OR billing_entered_at IS NULL)",
};
const ABSENT = { columns: [], check: null };

test("a migracao da data presa tem transacao explicita e so acrescenta", () => {
  assert.deepEqual([executable[0]?.trim(), executable.at(-1)?.trim(), forward.match(/;/g)?.length], ["BEGIN;", "COMMIT;", 1]);
  assert.doesNotMatch(forward, /\b(?:DROP|RENAME|TRUNCATE|DELETE|UPDATE|DEFAULT|CONCURRENTLY)\b/i);
});

if (!connectionString) {
  test("o ensaio da data presa requer DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  type Db = ReturnType<typeof createPrismaClient>;
  let admin: Db | undefined;
  let db: Db | undefined;
  let databaseName: string | undefined;
  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  async function state(client: Db) {
    const columns = await client.$queryRawUnsafe<Array<{ text: string; strict: boolean }>>(
      `SELECT attname || ' ' || format_type(atttypid, NULL) AS text, attnotnull OR atthasdef AS strict FROM pg_attribute
        WHERE attrelid = 'public.impound_processes'::regclass AND attname IN ('billing_entry_locked_at', 'billing_entered_at') AND NOT attisdropped ORDER BY attname`);
    assert.ok(columns.every((column) => !column.strict), "colunas anuláveis e sem padrão");
    const [check] = await client.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid, true) AS def FROM pg_constraint WHERE conname = 'impound_processes_billing_entry_lock_check' AND convalidated`);
    return { columns: columns.map((column) => column.text), check: check?.def ?? null };
  }

  test("a migracao da data presa sobe, desce e sobe", { timeout: 900_000 }, async () => {
    admin = createPrismaClient(connectionString);
    const target = new URL(connectionString);
    databaseName = `${decodeURIComponent(target.pathname.slice(1)) || "postgres"}_entrada_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    target.pathname = `/${databaseName}`;
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
    assert.deepEqual(await state(db), APPLIED);
    const policies = `SELECT policyname::text, cmd, qual, with_check FROM pg_policies WHERE tablename = 'impound_processes' ORDER BY policyname`;
    const isolation = await db.$queryRawUnsafe(policies);

    await db.$executeRawUnsafe(rollback);
    assert.deepEqual(await state(db), ABSENT, "o roteiro de volta desfaz tudo");
    const [tenantId, profileId, processId] = [randomUUID(), randomUUID(), randomUUID()];
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil', 'PRIVATE')`, profileId, tenantId);
    await db.$executeRawUnsafe(
      `INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'RELEASED', '2026-06-14T18:00:00Z')`, processId, tenantId, profileId);
    const record = `SELECT to_jsonb(p) - 'billing_entry_locked_at' - 'billing_entered_at' AS row, to_jsonb(p)->>'billing_entry_locked_at' AS locked, to_jsonb(p)->>'billing_entered_at' AS entered FROM impound_processes p WHERE id = $1::uuid`;
    const before = await db.$queryRawUnsafe(record, processId);

    await db.$executeRawUnsafe(forward);
    assert.deepEqual([await state(db), await db.$queryRawUnsafe(record, processId)], [APPLIED, before], "a linha que já existia não é reinterpretada");
    assert.deepEqual(await db.$queryRawUnsafe(policies), isolation, "o isolamento por organização não muda");
    const set = (locked: string | null, entered: string | null) => db!.$executeRawUnsafe(
      `UPDATE impound_processes SET billing_entry_locked_at = $2::timestamptz, billing_entered_at = $3::timestamptz WHERE id = $1::uuid`, processId, locked, entered);
    await assert.rejects(set(null, "2026-06-14T18:00:00Z"), /impound_processes_billing_entry_lock_check/, "data da cobrança sem a trava é recusada pelo banco");
    await set("2026-06-23T12:00:00Z", null); // presa sem data: passagem encerrada sem data de entrada
    await set("2026-06-23T12:00:00Z", "2026-06-14T18:00:00Z");

    await db.$executeRawUnsafe(rollback);
    assert.deepEqual([await state(db), await db.$queryRawUnsafe(record, processId)], [ABSENT, before], "a volta com dado preso preserva o registro");
    await db.$executeRawUnsafe(forward);
    assert.deepEqual(await state(db), APPLIED);
  });
}
