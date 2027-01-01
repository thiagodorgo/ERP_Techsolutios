// Drill da migração 20270118220000_impound_process_authority_unit em base própria: o processo antigo segue igual, todo
// prefixo quebrado é atômico, unidade de outra organização é recusada, a abertura grava a unidade e a volta desfaz.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { PrismaProcessReportRepository } from "../src/modules/reports/report.process.repository.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20270118220000_impound_process_authority_unit";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const [up, down] = sql.split(/^-- ROLLBACK.*$/m) as [string, string];
const statementsOf = (text: string) => text.split(";").map((part) => part.trim()).filter((part) => part && !/^(BEGIN|COMMIT)$/.test(part));
const body = statementsOf(up.split("\n").filter((line) => !line.startsWith("--")).join("\n"));
const back = statementsOf(down.split("\n").map((line) => line.replace(/^-- ?/, "")).join("\n"));
const connectionString = process.env.DATABASE_URL;

test("a migração é atômica e só acrescenta uma coluna opcional", () => {
  assert.deepEqual([body.length, back.length], [3, 3]);
  assert.deepEqual([(up.match(/^BEGIN;$/gm) ?? []).length, (up.match(/^COMMIT;$/gm) ?? []).length], [1, 1]);
  assert.doesNotMatch(body.join(";"), /\b(DROP|UPDATE (?!CASCADE)|DELETE (?!RESTRICT)|INSERT|NOT NULL|POLICY)\b/);
});

if (!connectionString) {
  test("o drill em base própria exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill." });
} else {
  test("drill: processo antigo, prefixos, chave por organização e volta", async (t) => {
    const name = `${decodeURIComponent(new URL(connectionString).pathname.slice(1))}_drill_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/);
    const admin = new Client({ connectionString });
    await admin.connect();
    const target = new URL(connectionString);
    target.pathname = `/${name}`;
    const db = new Client({ connectionString: target.toString() });
    t.after(async () => {
      await db.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    });
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    execFileSync(process.execPath, [createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"],
      { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    await db.connect();

    const run = async (statements: readonly string[]) => {
      await db.query("BEGIN");
      try { for (const statement of statements) await db.query(statement); await db.query("COMMIT"); }
      catch (error) { await db.query("ROLLBACK"); throw error; }
    };
    const shape = async () => JSON.stringify((await db.query(`SELECT
      (SELECT json_agg(json_build_array(column_name, is_nullable) ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'impound_processes') AS columns,
      (SELECT json_agg(json_build_array(conname, pg_get_constraintdef(oid)) ORDER BY conname) FROM pg_constraint WHERE conrelid = 'impound_processes'::regclass) AS checks,
      (SELECT json_agg(indexdef ORDER BY indexname) FROM pg_indexes WHERE tablename = 'impound_processes') AS indexes,
      (SELECT json_agg(json_build_array(policyname, qual, with_check)) FROM pg_policies WHERE tablename = 'impound_processes') AS policies`)).rows[0]);
    const after = await shape();
    await run(back);
    const before = await shape();
    assert.notEqual(before, after);

    const client = createPrismaClient(target.toString());
    t.after(() => client.$disconnect());
    const [tenantA, tenantB, profile, former, yard, unitA, unitB, oldProcess] = Array.from({ length: 8 }, () => randomUUID());
    for (const id of [tenantA, tenantB]) await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Organização fictícia', $2)", [id, `uop-${id.slice(0, 8)}`]);
    await client.jurisdictionProfile.create({ data: { id: profile, tenant_id: tenantA, name: "Perfil fictício", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [] } });
    const branch = randomUUID();
    await client.branch.create({ data: { id: branch, tenant_id: tenantA, name: "Filial fictícia", code: "F01" } });
    await client.yard.create({ data: { id: yard, tenant_id: tenantA, branch_id: branch, name: "Pátio fictício", address: "Rua fictícia" } });
    await client.branch.create({ data: { id: former, tenant_id: tenantA, name: "UOP antiga", code: "UOP01", kind: "UOP", parent_branch_id: branch, yard_id: yard } });
    await db.query("INSERT INTO authority_units (id, tenant_id, kind, name, default_yard_id) VALUES ($1, $2, 'UOP', 'UOP Norte', $3)", [unitA, tenantA, yard]);
    await db.query("INSERT INTO authority_units (id, tenant_id, kind, name) VALUES ($1, $2, 'UOP', 'UOP alheia')", [unitB, tenantB]);
    const processSql = (extra: string, value: string) => `INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, regime_scope, regime_owner_notif_days, regime_notice_edict_day,
      regime_auction_eligible_day, regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements, ${extra})
      VALUES ($1, $2, $3, $4, $5, 'Autoridade', 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'CALENDAR', 'SIX_MONTHS', '[]', ${value})`;
    await db.query(processSql("uop_id", "$6"), [oldProcess, tenantA, profile, yard, "OLD1A11", former]);
    const kept = async () => (await db.query("SELECT to_jsonb(p) - 'authority_unit_id' AS row FROM impound_processes p WHERE id = $1", [oldProcess])).rows[0].row;
    const original = await kept();

    for (let size = 0; size <= body.length; size += 1) {
      await assert.rejects(run([...body.slice(0, size), "SELECT * FROM falha_de_proposito"]), /falha_de_proposito/);
      assert.equal(await shape(), before, `prefixo ${size} não deixa resíduo`);
    }
    await run(body);
    assert.equal(await shape(), after);
    assert.deepEqual(await kept(), original, "o processo antigo não muda");
    assert.equal((await db.query("SELECT authority_unit_id FROM impound_processes WHERE id = $1", [oldProcess])).rows[0].authority_unit_id, null);

    const newProcess = randomUUID();
    await assert.rejects(db.query(processSql("authority_unit_id", "$6"), [newProcess, tenantA, profile, yard, "NEW1A11", unitB]), /authority_unit_id_fkey/);
    await db.query(processSql("authority_unit_id", "$6"), [newProcess, tenantA, profile, yard, "NEW1A11", unitA]);

    const units = new PrismaAuthorityUnitRepository(client);
    assert.deepEqual(await units.listEntryUnits(tenantA, yard), [{ id: unitA, name: "UOP Norte", linked: true }]);
    assert.equal(await units.findById(tenantA, unitB), undefined, "unidade de outra organização é invisível");
    assert.deepEqual([...await units.unitNames(tenantA, [unitA, unitB])], [[unitA, "UOP Norte"]]);
    const impound = new RlsPrismaImpoundRepository(client);
    const byUop = async (uopId: string) => (await impound.listProcesses({ tenantId: tenantA, uopId, limit: 10, offset: 0 })).items.map((item) => item.id);
    assert.deepEqual([await byUop(unitA), await byUop(former)], [[newProcess], [oldProcess]]);
    const reports = new PrismaProcessReportRepository(client);
    assert.deepEqual([await reports.isAuthorityUnit(tenantA, unitA), await reports.isAuthorityUnit(tenantA, unitB), await reports.isAuthorityUnit(tenantA, former)], [true, false, false]);

    await run(back);
    assert.equal(await shape(), before);
    assert.deepEqual(await kept(), original);
  });
}
