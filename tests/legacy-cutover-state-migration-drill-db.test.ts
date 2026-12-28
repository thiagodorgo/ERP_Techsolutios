import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const migration = "20270109010000_add_legacy_cutover_state";
const baseTip = "20270108085800_add_legacy_cutover_events";
const table = "legacy_cutover_states";
const currentIndex = "legacy_cutover_states_current_tenant_key";
const guard = "legacy_cutover_states_guard_evidence";
const normalize = (definition: string) => definition.replace(/\s+/g, " ").trim();

function migrationSql(name: string): string {
  return readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8");
}

async function assertAbsent(db: Client): Promise<void> {
  const result = await db.query(`
    SELECT to_regclass('public.legacy_cutover_states') AS state,
           to_regprocedure('public.legacy_cutover_states_guard_evidence()') AS guard,
           to_regclass('public.legacy_import_batches')::text AS batches,
           to_regclass('public.legacy_cutover_events')::text AS events
  `);
  assert.deepEqual(result.rows, [{ state: null, guard: null, batches: "legacy_import_batches", events: "legacy_cutover_events" }]);
}

async function assertCatalog(db: Client): Promise<void> {
  const tableSettings = await db.query(`
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced, relacl IS NULL AS default_acl
    FROM pg_class WHERE oid = 'public.legacy_cutover_states'::regclass
  `);
  assert.deepEqual(tableSettings.rows, [{ enabled: true, forced: true, default_acl: true }]);

  const indexes = await db.query<{ name: string; definition: string }>(`
    SELECT indexname AS name, indexdef AS definition FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = $1
  `, [table]);
  assert.deepEqual(Object.fromEntries(indexes.rows.map(({ name, definition }) => [name, normalize(definition)])), {
    legacy_cutover_states_pkey: "CREATE UNIQUE INDEX legacy_cutover_states_pkey ON public.legacy_cutover_states USING btree (tenant_id, import_batch_id)",
    [currentIndex]: "CREATE UNIQUE INDEX legacy_cutover_states_current_tenant_key ON public.legacy_cutover_states USING btree (tenant_id) WHERE is_current",
  });

  const constraints = await db.query<{ name: string; definition: string }>(`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid = 'public.legacy_cutover_states'::regclass
  `);
  assert.deepEqual(Object.fromEntries(constraints.rows.map(({ name, definition }) => [name, normalize(definition)])), {
    legacy_cutover_states_pkey: "PRIMARY KEY (tenant_id, import_batch_id)",
    legacy_cutover_states_batch_fkey: "FOREIGN KEY (tenant_id, import_batch_id) REFERENCES legacy_import_batches(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    legacy_cutover_states_phase_chk: "CHECK ((phase = ANY (ARRAY['BEFORE_OPEN'::text, 'AFTER_OPEN'::text])))",
    legacy_cutover_states_measurement_chk: "CHECK (((rehearsal_measurement IS NULL) OR (jsonb_typeof(rehearsal_measurement) = 'object'::text)))",
  });

  const policy = await db.query(`
    SELECT policyname AS name, permissive, roles::text, cmd, qual AS using, with_check AS check
    FROM pg_policies WHERE schemaname = 'public' AND tablename = $1
  `, [table]);
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policy.rows, [{
    name: "legacy_cutover_states_tenant_isolation",
    permissive: "PERMISSIVE",
    roles: "{public}",
    cmd: "ALL",
    using: predicate,
    check: predicate,
  }]);

  const triggers = await db.query(`
    SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid) AS definition
    FROM pg_trigger WHERE tgrelid = 'public.legacy_cutover_states'::regclass AND NOT tgisinternal
  `);
  assert.deepEqual(triggers.rows, [{
    name: guard,
    enabled: "O",
    definition: "CREATE TRIGGER legacy_cutover_states_guard_evidence BEFORE DELETE OR UPDATE ON public.legacy_cutover_states FOR EACH ROW EXECUTE FUNCTION legacy_cutover_states_guard_evidence()",
  }]);
}

async function rejectsStatement(db: Client, operation: () => Promise<unknown>, expected: object): Promise<void> {
  await db.query("SAVEPOINT fixture_check");
  try {
    await assert.rejects(operation, expected);
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT fixture_check");
    await db.query("RELEASE SAVEPOINT fixture_check");
  }
}

async function exerciseInvariants(db: Client, createCurrentIndex: string, context: TestContext): Promise<void> {
  const tenantId = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const missing = randomUUID();
  const t0 = "2027-01-01T03:42:15.271Z";
  const measurement = { execution_ref: "run-a", phase_durations_ms: [2], tests_and_acceptance_ms: 3, agreed_window_ms: 10 };

  await db.query("BEGIN");
  try {
    await db.query("INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Cutover drill', 'cutover-drill')", [tenantId]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    await db.query(`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, target_yard_legacy_id)
      VALUES ($1, $3, 'fixture', 'v1', 'v2', 'v1', 'archive', 'yard-a'),
             ($2, $3, 'fixture', 'v1', 'v2', 'v1', 'archive', 'yard-b')
    `, [first, second, tenantId]);
    const insert = (batchId: string, reference: string, current: boolean, phase = "BEFORE_OPEN") => db.query(`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, phase)
      VALUES ($1, $2, $3, repeat('a', 64), repeat('b', 64), repeat('c', 40), 'v1', 'v2', $4, $5)
    `, [tenantId, batchId, reference, current, phase]);

    await rejectsStatement(db, () => insert(missing, "absent-batch", true), {
      code: "23503", constraint: "legacy_cutover_states_batch_fkey",
    });
    await rejectsStatement(db, () => insert(first, "run-a", true, "T0"), {
      code: "23514", constraint: "legacy_cutover_states_phase_chk",
    });
    await insert(first, "run-a", true);
    await rejectsStatement(db, () => insert(first, "duplicate", false), {
      code: "23505", constraint: "legacy_cutover_states_pkey",
    });
    await rejectsStatement(db, () => db.query(`
      UPDATE public.legacy_cutover_states SET rehearsal_measurement = '[]' WHERE tenant_id = $1 AND import_batch_id = $2
    `, [tenantId, first]), { code: "23514", constraint: "legacy_cutover_states_measurement_chk" });
    await db.query(`
      UPDATE public.legacy_cutover_states SET t0 = $3, rehearsal_measurement = $4
      WHERE tenant_id = $1 AND import_batch_id = $2
    `, [tenantId, first, t0, measurement]);

    for (const assignment of ["t0 = NULL", "t0 = '2027-01-02T00:00:00.000Z'", "batch_ref = 'run-b'", "rehearsal_measurement = NULL"]) {
      await rejectsStatement(db, () => db.query(`
        UPDATE public.legacy_cutover_states SET ${assignment} WHERE tenant_id = $1 AND import_batch_id = $2
      `, [tenantId, first]), { code: "23001" });
    }
    await rejectsStatement(db, () => db.query(`
      DELETE FROM public.legacy_cutover_states WHERE tenant_id = $1 AND import_batch_id = $2
    `, [tenantId, first]), { code: "23001", message: "legacy cutover evidence cannot be deleted" });

    const insertSecondCurrent = () => insert(second, "run-b", true);
    const uniqueViolation = { code: "23505", constraint: currentIndex };
    await rejectsStatement(db, insertSecondCurrent, uniqueViolation);

    // Exercita a mesma asserção com o predicado invertido em uma base descartável.
    const predicate = 'WHERE "is_current"';
    assert.ok(createCurrentIndex.includes(predicate));
    await db.query("SAVEPOINT predicate_control");
    try {
      await db.query(`DROP INDEX public.${currentIndex}`);
      await db.query(createCurrentIndex.replace(predicate, 'WHERE NOT "is_current"'));
      await assert.rejects(rejectsStatement(db, insertSecondCurrent, uniqueViolation), {
        code: "ERR_ASSERTION", message: /Missing expected rejection/,
      });
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT predicate_control");
      await db.query("RELEASE SAVEPOINT predicate_control");
    }
    await rejectsStatement(db, insertSecondCurrent, uniqueViolation);
    context.diagnostic("Controle: a asserção de unicidade falhou com o predicado invertido. Após a restauração, a segunda linha vigente voltou a dar 23505.");

    await db.query(`
      UPDATE public.legacy_cutover_states SET is_current = false WHERE tenant_id = $1 AND import_batch_id = $2
    `, [tenantId, first]);
    await insertSecondCurrent();
    const evidence = await db.query(`
      SELECT batch_ref, t0, rehearsal_measurement, is_current
      FROM public.legacy_cutover_states WHERE tenant_id = $1 ORDER BY batch_ref
    `, [tenantId]);
    assert.deepEqual(evidence.rows, [
      { batch_ref: "run-a", t0, rehearsal_measurement: measurement, is_current: false },
      { batch_ref: "run-b", t0: null, rehearsal_measurement: null, is_current: true },
    ]);
  } finally {
    await db.query("ROLLBACK");
  }
}

test("V-10B-EST-1: immediate prefix, catalog, transactional reversal and current-state predicate", {
  timeout: 900_000,
}, async (context) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const ordered = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(ordered.filter((name) => name.startsWith("20270109010000_")), [migration]);
  const position = ordered.indexOf(migration);
  const basePosition = ordered.indexOf(baseTip);
  assert.ok(basePosition >= 0 && position > basePosition, "o carimbo deve suceder o maior da base X2");

  const sql = migrationSql(migration);
  const statements = splitStatements(sql);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  const body = statements.slice(1, -1);
  assert.ok(body.every(({ code }) => !/^\s*(?:grant|commit|rollback)\b/i.test(code)));
  const createCurrentIndex = body.find(({ text }) => text.startsWith(`CREATE UNIQUE INDEX "${currentIndex}"`))?.text;
  assert.ok(createCurrentIndex);

  const database = `legacy_cutover_state_drill_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  await admin.connect();
  const catalog = createPrismaClient(process.env.DATABASE_URL);
  try {
    // Hold the shared lock on a separate connection: database DDL requires autocommit.
    await withRoleCatalogLock(catalog, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      await db.query("SET TIME ZONE 'UTC'");
      for (const prior of ordered.slice(0, position)) await db.query(migrationSql(prior));
      await assertAbsent(db);

      const uncommitted = statements.slice(0, -1).map(({ text }) => text).join(";\n");
      try {
        await assert.rejects(db.query(`${uncommitted};\nSELECT 1 / 0;`), { code: "22012" });
      } finally {
        await db.query("ROLLBACK");
      }
      await assertAbsent(db);

      await db.query(sql);
      await assertCatalog(db);
      await exerciseInvariants(db, createCurrentIndex, context);
      await assertCatalog(db);

      await db.query(`
        BEGIN;
        DROP TABLE public.legacy_cutover_states;
        DROP FUNCTION public.legacy_cutover_states_guard_evidence();
        COMMIT;
      `);
      await assertAbsent(db);
      await db.query(sql);
      await assertCatalog(db);
    } finally {
      await db.end();
      await withRoleCatalogLock(catalog, () => admin.query(`DROP DATABASE "${database}"`));
    }
  } finally {
    await Promise.all([admin.end(), catalog.$disconnect()]);
  }
});
