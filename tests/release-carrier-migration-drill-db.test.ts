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

// B-LEG-M01-06a (T-07) — drill por prefixo da 20261221220000_add_release_transport_recipient_fields: 13 colunas
// anuláveis em impound_releases, 3 CHECKs nomeados, FK composta RESTRICT para provider_vehicles e o índice dela.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261221220000_add_release_transport_recipient_fields";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const COLUMNS = {
  carrier_authorized_until: "timestamp with time zone",
  carrier_plate: "character varying(7)",
  carrier_vehicle_id: "uuid",
  recipient_city: "character varying(80)",
  recipient_complement: "character varying(60)",
  recipient_neighborhood: "character varying(80)",
  recipient_number: "character varying(20)",
  recipient_phone: "character varying(20)",
  recipient_postal_code: "character varying(9)",
  recipient_state: "character varying(2)",
  recipient_street: "character varying(120)",
  release_date_informed: "date",
  transport_mode: "text",
};
const CONSTRAINTS = {
  impound_releases_carrier_plate_ck: "CHECK (transport_mode IS NULL OR transport_mode <> 'THIRD_PARTY'::text OR carrier_plate IS NOT NULL)",
  impound_releases_carrier_plate_format_ck: "CHECK (carrier_plate IS NULL OR carrier_plate::text ~ '^[A-Z0-9]{7}$'::text)",
  impound_releases_tenant_id_carrier_vehicle_id_fkey:
    "FOREIGN KEY (tenant_id, carrier_vehicle_id) REFERENCES provider_vehicles(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  impound_releases_transport_mode_ck: "CHECK (transport_mode IS NULL OR (transport_mode = ANY (ARRAY['CONVENIADO'::text, 'THIRD_PARTY'::text])))",
};
const INDEX = "CREATE INDEX impound_releases_tenant_id_carrier_vehicle_id_idx ON public.impound_releases USING btree (tenant_id, carrier_vehicle_id)";
const APPLIED = { columns: COLUMNS, constraints: CONSTRAINTS, index: INDEX };
const EMPTY = { columns: {}, constraints: {}, index: null };

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O roteiro de rollback é o do cabeçalho do próprio arquivo: o drill executa o que está escrito lá. */
function rollbackStatements(): string[] {
  const lines = sql.split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- Rollback:"));
  const end = lines.findIndex((line, index) => index > start && !line.startsWith("--"));
  return lines.slice(start + 1, end).map((line) => line.replace(/^--\s*/, "")).join(" ").split(";").map((s) => s.trim()).filter(Boolean);
}

test("release carrier migration file is explicitly transactional and additive", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|NOT\s+NULL,|DEFAULT|CONCURRENTLY)/i.test(executable.join("\n")), false);
  assert.equal(bodyStatements().length, 6, "o drill exercita cada prefixo do arquivo real");
});

if (!connectionString) {
  test("release carrier migration drill requer DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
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

  async function objectState(client: Db) {
    const columns = await client.$queryRawUnsafe<Array<{ name: string; type: string; notnull: boolean; def: boolean }>>(
      `SELECT attname::text AS name, format_type(atttypid, atttypmod) AS type, attnotnull AS notnull, atthasdef AS def FROM pg_attribute
        WHERE attrelid = 'public.impound_releases'::regclass AND attnum > 0 AND NOT attisdropped AND attname::text = ANY($1::text[]) ORDER BY attname::text`, Object.keys(COLUMNS));
    assert.ok(columns.every((column) => !column.notnull && !column.def), "colunas anuláveis e sem padrão");
    const constraints = await client.$queryRawUnsafe<Array<{ name: string; def: string }>>(
      `SELECT conname::text AS name, pg_get_constraintdef(oid, true) AS def FROM pg_constraint
        WHERE conrelid = 'public.impound_releases'::regclass AND conname::text = ANY($1::text[]) AND convalidated ORDER BY conname::text`, Object.keys(CONSTRAINTS));
    const [index] = await client.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'impound_releases_tenant_id_carrier_vehicle_id_idx'`);
    return {
      columns: Object.fromEntries(columns.map((column) => [column.name, column.type])),
      constraints: Object.fromEntries(constraints.map((constraint) => [constraint.name, constraint.def])),
      index: index?.def ?? null,
    };
  }

  const rls = (client: Db) => client.$queryRawUnsafe(
    `SELECT c.relrowsecurity, c.relforcerowsecurity, p.policyname::text, p.cmd, p.qual, p.with_check
       FROM pg_class c JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
      WHERE c.oid = 'public.impound_releases'::regclass ORDER BY p.policyname`);

  test("release carrier migration is atomic and matches named catalog definitions", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_rel_carrier_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(target.toString());
    assert.deepEqual(await objectState(db), APPLIED);
    const policies = (await rls(db)) as Array<Record<string, unknown>>;
    const byTenant = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(policies.map(({ policyname: _name, ...rest }) => rest), [{ relrowsecurity: true, relforcerowsecurity: true, cmd: "ALL", qual: byTenant, with_check: byTenant }]);

    for (const statement of rollbackStatements()) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await objectState(db), EMPTY, "o rollback escrito no cabeçalho desfaz tudo");

    // Linha LEGADA, gravada antes das colunas existirem.
    const [tenantId, profileId, processId, releaseId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil', 'PRIVATE')`, profileId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO impound_processes (id, tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem placa', 'RELEASED')`, processId, tenantId, profileId);
    await db.$executeRawUnsafe(`INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, recipient_name, released_at, settled_total) VALUES ($1::uuid, $2::uuid, $3::uuid, 'STANDARD', 'COMPLETED', 'Quem Retirou', now(), 10)`, releaseId, tenantId, processId);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM release_carrier_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await objectState(db), EMPTY, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectState(db), APPLIED);
    assert.deepEqual(await rls(db), policies, "RLS e policy intactas");
    const [legacy] = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT recipient_name, ${Object.keys(COLUMNS).join(", ")} FROM impound_releases WHERE id = $1::uuid`, releaseId);
    assert.deepEqual(legacy, { recipient_name: "Quem Retirou", ...Object.fromEntries(Object.keys(COLUMNS).map((name) => [name, null])) });
  });
}
