import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationName = "20261206210000_external_vehicle_lookup";
const migrationPath = path.join(ROOT, "prisma", "migrations", migrationName, "migration.sql");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
if (!connectionString) {
  test("B-LEG-M01-13a1 drill da migração exige DATABASE_URL", { skip: "DATABASE_URL ausente" });
} else {
  let admin: any, db: any, databaseName: string | undefined;
  before(async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString); const base = decodeURIComponent(source.pathname.slice(1)) || "postgres";
    databaseName = `${base}_vehicle_drill_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    source.pathname = `/${databaseName}`;
    const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: source.toString() }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(source.toString());
  });
  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });
  async function constraints() {
    const rows = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(`SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN ('external_lookup_calls_lookup_kind_chk','external_lookup_calls_vehicle_application_chk','external_lookup_calls_vehicle_result_chk') ORDER BY conname`);
    return Object.fromEntries(rows.map((row) => [row.conname, normalize(row.def)]));
  }
  async function index() {
    const rows = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(`SELECT c.relname AS name,pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='external_lookup_reservations_client_action_key'`);
    return rows[0] ? { name: rows[0].name, def: normalize(rows[0].def) } : null;
  }
  async function policies() {
    return db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; polname: string; qual: string; check: string }>>(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,p.polname,pg_get_expr(p.polqual,p.polrelid) AS qual,pg_get_expr(p.polwithcheck,p.polrelid) AS "check" FROM pg_class c JOIN pg_policy p ON p.polrelid=c.oid WHERE c.relname IN ('external_lookup_calls','external_lookup_reservations') ORDER BY c.relname`);
  }

  test("[D1] CHECKs e índice têm nome e texto inteiro exatos", async () => {
    assert.deepEqual(await constraints(), {
      external_lookup_calls_lookup_kind_chk: "CHECK ((lookup_kind = ANY (ARRAY['OWNER'::text, 'VEHICLE'::text])))",
      external_lookup_calls_vehicle_application_chk: "CHECK (((vehicle_application IS NULL) OR ((lookup_kind = 'VEHICLE'::text) AND (status = 'FOUND'::text) AND (vehicle_application = ANY (ARRAY['FILLED'::text, 'NO_EMPTY_FIELD'::text, 'NOT_APPLIED'::text])))))",
      external_lookup_calls_vehicle_result_chk: "CHECK (((vehicle_result IS NULL) OR ((lookup_kind = 'VEHICLE'::text) AND (status = 'FOUND'::text) AND (jsonb_typeof(vehicle_result) = 'object'::text))))",
    });
    assert.deepEqual(await index(), { name: "external_lookup_reservations_client_action_key", def: "CREATE UNIQUE INDEX external_lookup_reservations_client_action_key ON public.external_lookup_reservations USING btree (tenant_id, user_id, client_action_id) WHERE (client_action_id IS NOT NULL)" });
  });

  test("[D2] migração é atômica em cada prefixo e sobe após volta", async () => {
    const sql = readFileSync(migrationPath, "utf8");
    assert.match(sql, /(?:^|\n)BEGIN;\s*[\s\S]*\bCOMMIT;\s*$/);
    const statements = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter((s) => s && s !== "BEGIN" && s !== "COMMIT");
    assert.equal(statements.length, 4);
    const beforePolicy = await policies();
    const slug = `vehicle-old-${randomUUID().slice(0, 8)}`;
    const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants(name,slug) VALUES ($1,$1) RETURNING id::text`, slug);
    const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO users(tenant_id,name,email,status) VALUES ($1::uuid,'Operador Sintético',$2,'ACTIVE') RETURNING id::text`, tenant!.id, `${slug}@example.invalid`);
    const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO jurisdiction_profiles(tenant_id,name,scope) VALUES ($1::uuid,'Perfil Sintético','PUBLIC_AGREEMENT') RETURNING id::text`, tenant!.id);
    const [process] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO impound_processes(tenant_id,profile_id,vehicle_plate,origin_authority,vehicle_unidentified,status,entered_at,custody_seq_head,custody_hash_head) VALUES ($1::uuid,$2::uuid,'ABC1D23','Autoridade Sintética',false,'ACTIVE_CUSTODY',now(),1,$3) RETURNING id::text`, tenant!.id, profile!.id, "b".repeat(64));
    const [reservation] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO external_lookup_reservations(tenant_id,user_id,process_id,usage_date,status) VALUES ($1::uuid,$2::uuid,$3::uuid,current_date,'CONSUMED') RETURNING id::text`, tenant!.id, user!.id, process!.id);
    const [oldCall] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO external_lookup_calls(tenant_id,user_id,process_id,reservation_id,source,status,unit_cost,currency) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'synthetic','NOT_FOUND',0,'BRL') RETURNING id::text`, tenant!.id, user!.id, process!.id, reservation!.id);
    await db.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(`DROP INDEX external_lookup_reservations_client_action_key`);
      await tx.$executeRawUnsafe(`ALTER TABLE external_lookup_reservations DROP COLUMN client_action_id`);
      await tx.$executeRawUnsafe(`ALTER TABLE external_lookup_calls DROP CONSTRAINT external_lookup_calls_vehicle_result_chk, DROP CONSTRAINT external_lookup_calls_vehicle_application_chk, DROP CONSTRAINT external_lookup_calls_lookup_kind_chk, DROP COLUMN vehicle_result, DROP COLUMN vehicle_application, DROP COLUMN lookup_kind`);
    });
    assert.equal(await index(), null);
    for (let prefix = 1; prefix <= statements.length; prefix++) {
      await assert.rejects(() => db.$transaction(async (tx: any) => {
        for (const statement of statements.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
        await tx.$executeRawUnsafe(`SELECT 1/0`);
      }));
      assert.equal(await index(), null, `prefixo ${prefix} não comitou`);
      assert.equal(Object.keys(await constraints()).length, 0, `prefixo ${prefix} reverteu os CHECKs`);
    }
    await db.$transaction(async (tx: any) => { for (const statement of statements) await tx.$executeRawUnsafe(statement); });
    assert.equal((await index())?.name, "external_lookup_reservations_client_action_key");
    const oldRows = await db.$queryRawUnsafe<Array<{ id: string; lookup_kind: string }>>(`SELECT id::text,lookup_kind FROM external_lookup_calls WHERE id=$1::uuid`, oldCall!.id);
    assert.deepEqual(oldRows, [{ id: oldCall!.id, lookup_kind: "OWNER" }]);
    assert.deepEqual(await policies(), beforePolicy);
  });

  test("[D3] predicados dos CHECKs recusam tipo, aplicação e JSON indevidos", async () => {
    const slug = `vehicle-drill-${randomUUID().slice(0, 8)}`;
    const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants(name,slug) VALUES ($1,$1) RETURNING id::text`, slug);
    const tenantId = tenant!.id;
    const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO users(tenant_id,name,email,status) VALUES ($1::uuid,'Operador Sintético',$2,'ACTIVE') RETURNING id::text`, tenantId, `${slug}@example.invalid`);
    const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO jurisdiction_profiles(tenant_id,name,scope) VALUES ($1::uuid,'Perfil Sintético','PUBLIC_AGREEMENT') RETURNING id::text`, tenantId);
    const [process] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO impound_processes(tenant_id,profile_id,vehicle_plate,origin_authority,vehicle_unidentified,status,entered_at,custody_seq_head,custody_hash_head) VALUES ($1::uuid,$2::uuid,'ABC1D23','Autoridade Sintética',false,'ACTIVE_CUSTODY',now(),1,$3) RETURNING id::text`, tenantId, profile!.id, "b".repeat(64));
    for (const [kind, status, application, json] of [
      ["UNKNOWN", "NOT_FOUND", null, null], ["OWNER", "FOUND", "FILLED", null],
      ["OWNER", "FOUND", null, "{}"], ["VEHICLE", "NOT_FOUND", "FILLED", null], ["VEHICLE", "NOT_FOUND", null, "{}"],
    ]) {
      const [reservation] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO external_lookup_reservations(tenant_id,user_id,process_id,usage_date,status) VALUES ($1::uuid,$2::uuid,$3::uuid,current_date,'RESERVED') RETURNING id::text`, tenantId, user!.id, process!.id);
      await assert.rejects(() => db.$executeRawUnsafe(`INSERT INTO external_lookup_calls(tenant_id,user_id,process_id,reservation_id,source,status,unit_cost,currency,lookup_kind,vehicle_application,vehicle_result) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'synthetic',$5,0,'BRL',$6,$7,$8::jsonb)`, tenantId, user!.id, process!.id, reservation!.id, status, kind, application, json), (error: unknown) => error instanceof Error && error.message.includes("23514"));
    }
  });

  test("[D4] RLS ENABLE/FORCE e política original permanecem idênticos", async () => {
    const expected = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(await policies(), [
      { relname: "external_lookup_calls", relrowsecurity: true, relforcerowsecurity: true, polname: "external_lookup_calls_tenant_isolation", qual: expected, check: expected },
      { relname: "external_lookup_reservations", relrowsecurity: true, relforcerowsecurity: true, polname: "external_lookup_reservations_tenant_isolation", qual: expected, check: expected },
    ]);
  });
}
