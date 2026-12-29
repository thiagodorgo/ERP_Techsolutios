import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

import { buildMeteringTables } from "../scripts/build-metering-census.mjs";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const migration = "20270108085800_add_legacy_cutover_events";
const migrations = new URL("../prisma/migrations/", import.meta.url);
const table = "legacy_cutover_events";
const guard = "legacy_cutover_events_guard_mutation";

function migrationSql(name: string): string {
  return readFileSync(new URL(`${name}/migration.sql`, migrations), "utf8");
}

const sql = migrationSql(migration);
const statements = splitStatements(sql);
const body = statements.slice(1, -1);
const normalize = (definition: string) => definition.replace(/\s+/g, " ").trim();

test("T-13: metering census includes legacy_cutover_events", () => {
  assert.ok(buildMeteringTables().includes(table), `${table} must be included in the metering census`);
});

test("T-14: migration contains no destructive statement or grant", () => {
  assert.match(sql, /^BEGIN;/);
  assert.match(sql, /COMMIT;\s*$/);
  assert.equal(statements[0]?.code, "BEGIN");
  assert.equal(statements.at(-1)?.code, "COMMIT");
  for (const statement of body) {
    assert.doesNotMatch(statement.code, /\b(?:DROP|TRUNCATE|GRANT|REVOKE|CASCADE)\b|\bDELETE FROM\b|\bUPDATE\s+["\w.]+\s+SET\b/);
  }
});

async function catalog(db: Client): Promise<void> {
  const state = await db.query(`
    SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced, relacl IS NULL AS default_acl
    FROM pg_class WHERE oid = 'public.legacy_cutover_events'::regclass
  `);
  assert.deepEqual(state.rows, [{ enabled: true, forced: true, default_acl: true }]);

  const indexes = await db.query<{ name: string; definition: string }>(`
    SELECT indexname AS name, indexdef AS definition FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = $1
  `, [table]);
  assert.deepEqual(definitions(indexes.rows), {
    legacy_cutover_events_pkey: indexDef("pkey", "id", true),
    legacy_cutover_events_tenant_id_id_key: indexDef("tenant_id_id_key", "tenant_id, id", true),
    legacy_cutover_events_rollback_seq_key: indexDef("rollback_seq_key", "tenant_id, rollback_id, sequence_no", true),
    legacy_cutover_events_rollback_action_key: indexDef("rollback_action_key", "tenant_id, rollback_id, client_action_id", true),
    legacy_cutover_events_batch_rollback_idx: indexDef("batch_rollback_idx", "tenant_id, import_batch_id, rollback_id"),
    legacy_cutover_events_type_date_idx: indexDef("type_date_idx", "tenant_id, event_type, source_occurred_at"),
    legacy_cutover_events_phase_date_idx: indexDef("phase_date_idx", "tenant_id, phase, source_occurred_at"),
  });

  const constraints = await db.query<{ name: string; definition: string }>(`
    SELECT conname AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid = 'public.legacy_cutover_events'::regclass
  `);
  const common = anyText("event_type", ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED", "FINALIZED"]);
  const beforeOpen = anyText("event_type", [
    "PREOPEN_READY", "PREOPEN_EXECUTED", "LEGACY_REOPEN_AUTHORIZED", "LEGACY_REOPEN_CONFIRMED",
  ]);
  const afterOpen = anyText("event_type", [
    "WRITES_FROZEN", "EVENTS_CAPTURED", "REENTRY_PENDING", "REENTRY_CONFIRMED", "RECONCILED",
  ]);
  assert.deepEqual(definitions(constraints.rows), {
    legacy_cutover_events_pkey: "PRIMARY KEY (id)",
    legacy_cutover_events_tenant_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    legacy_cutover_events_batch_fkey: "FOREIGN KEY (tenant_id, import_batch_id) REFERENCES legacy_import_batches(tenant_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT",
    legacy_cutover_events_sequence_chk: "CHECK ((sequence_no > 0))",
    legacy_cutover_events_phase_chk: `CHECK (${anyText("phase", ["BEFORE_OPEN", "AFTER_OPEN"])})`,
    legacy_cutover_events_event_type_chk: `CHECK ((${common} OR ((phase = 'BEFORE_OPEN'::text) AND ${beforeOpen}) OR ((phase = 'AFTER_OPEN'::text) AND ${afterOpen})))`,
    legacy_cutover_events_event_ref_chk: "CHECK ((event_ref ~ '^[a-zA-Z0-9_-]{1,80}$'::text))",
    legacy_cutover_events_reason_note_chk: "CHECK (((reason_note IS NULL) OR ((char_length(reason_note) <= 500) AND (reason_note !~ '[[:cntrl:]]'::text))))",
    legacy_cutover_events_metadata_chk: "CHECK ((jsonb_typeof(metadata) = 'object'::text))",
    legacy_cutover_events_integrity_chk: "CHECK ((integrity_sha256 ~ '^[0-9a-f]{64}$'::text))",
    legacy_cutover_events_previous_hash_chk: "CHECK (((previous_hash IS NULL) OR (previous_hash ~ '^[0-9a-f]{64}$'::text)))",
  });

  const policy = await db.query(`
    SELECT policyname AS name, permissive, roles::text, cmd,
      qual AS using, with_check AS check
    FROM pg_policies WHERE schemaname = 'public' AND tablename = $1
  `, [table]);
  const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policy.rows, [{
    name: "legacy_cutover_events_tenant_isolation",
    permissive: "PERMISSIVE",
    roles: "{public}",
    cmd: "ALL",
    using: predicate,
    check: predicate,
  }]);

  const trigger = await db.query<{ name: string; enabled: string; definition: string; source: string }>(`
    SELECT t.tgname AS name, t.tgenabled AS enabled, pg_get_triggerdef(t.oid) AS definition, p.prosrc AS source
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.legacy_cutover_events'::regclass AND NOT t.tgisinternal
  `);
  assert.deepEqual(trigger.rows.map(({ name, enabled, definition, source }) => ({
    name, enabled, definition: normalize(definition), source: normalize(source),
  })), [{
    name: guard,
    enabled: "O",
    definition: `CREATE TRIGGER ${guard} BEFORE DELETE OR UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION ${guard}()`,
    source: normalize(`
      BEGIN
        IF TG_OP IN ('UPDATE', 'DELETE') THEN
          RAISE EXCEPTION 'legacy_cutover_events is append-only' USING ERRCODE = 'restrict_violation';
        END IF;
        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;
        RETURN NEW;
      END;
    `),
  }]);
}

function definitions(rows: { name: string; definition: string }[]): Record<string, string> {
  return Object.fromEntries(rows.map(({ name, definition }) => [name, normalize(definition)]));
}

function indexDef(suffix: string, columns: string, unique = false): string {
  return `CREATE ${unique ? "UNIQUE " : ""}INDEX ${table}_${suffix} ON public.${table} USING btree (${columns})`;
}

function anyText(column: string, values: string[]): string {
  return `(${column} = ANY (ARRAY[${values.map((value) => `'${value}'::text`).join(", ")}]))`;
}

async function fixtures(db: Client, role: string, tenantA: string, batchA: string, tenantB: string, batchB: string): Promise<void> {
  const rollbackId = randomUUID();
  const actor = randomUUID();

  const insert = (overrides: {
    tenantId?: string; batchId?: string; sequenceNo?: number; actionId?: string; phase?: string;
    eventType?: string; eventRef?: string; reasonNote?: string; metadata?: string; previousHash?: string; integrityHash?: string;
  } = {}) => db.query<{ id: string }>(`
    INSERT INTO public.legacy_cutover_events (
      tenant_id, import_batch_id, rollback_id, sequence_no, phase, event_type, event_ref, client_action_id,
      source_occurred_at, actor_user_id, reason_code, reason_note, metadata, previous_hash, integrity_sha256
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '2027-01-08T00:00:00Z', $9, 'DRILL', $10, $11, $12, $13)
    RETURNING id
  `, [
    overrides.tenantId ?? tenantA, overrides.batchId ?? batchA, rollbackId,
    overrides.sequenceNo ?? 1, overrides.phase ?? "BEFORE_OPEN", overrides.eventType ?? "REQUESTED",
    overrides.eventRef ?? "fact_1", overrides.actionId ?? "action_1", actor, overrides.reasonNote ?? null,
    overrides.metadata ?? "{}", overrides.previousHash ?? null, overrides.integrityHash ?? "a".repeat(64),
  ]);

  await db.query("BEGIN");
  try {
    await db.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    const privileges = async () => (await db.query(`
      SELECT p.privilege,
        has_table_privilege($1, 'public.legacy_cutover_events', p.privilege) AS allowed
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'])
        WITH ORDINALITY AS p(privilege, position) ORDER BY p.position
    `, [role])).rows.map((row) => row.allowed);
    assert.deepEqual(await privileges(), [false, false, false, false, false, false, false]);
    // Espelha o DML concedido pelo bootstrap scripts/db-runtime-role.sh à tabela do ensaio.
    await db.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.legacy_cutover_events TO "${role}"`);
    assert.deepEqual(await privileges(), [true, true, true, true, false, false, false]);
    await db.query(`SET LOCAL ROLE "${role}"`);
    assert.deepEqual((await db.query(`
      SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `)).rows, [{ name: role, rolsuper: false, rolbypassrls: false }]);
    const selectIds = async () => (await db.query<{ id: string }>(`
      SELECT id FROM public.legacy_cutover_events ORDER BY sequence_no
    `)).rows.map(({ id }) => id);
    const tenant = (id: string) => db.query("SELECT set_config('app.current_tenant_id', $1, true)", [id]);

    assert.deepEqual(await selectIds(), []);
    await tenant(tenantB);
    const idB = (await insert({ tenantId: tenantB, batchId: batchB, phase: "AFTER_OPEN", eventType: "WRITES_FROZEN" })).rows[0].id;
    assert.deepEqual(await selectIds(), [idB]);
    await tenant("");
    assert.deepEqual(await selectIds(), []);
    await rejectedStatement(db, () => insert(), { code: "42501" });

    await tenant(tenantA);
    const idA = (await insert({ eventType: "PREOPEN_READY" })).rows[0].id;
    assert.deepEqual(await selectIds(), [idA]);
    await rejectedStatement(db, () => insert({ tenantId: tenantB, batchId: batchB, sequenceNo: 2, actionId: "other_org" }), { code: "42501" });
    await rejectedStatement(db, () => insert({ batchId: batchB, sequenceNo: 2, actionId: "other_batch" }),
      { code: "23503", constraint: "legacy_cutover_events_batch_fkey" });

    for (const [changes, constraint] of [
      [{ sequenceNo: 0 }, "sequence_chk"],
      [{ phase: "DURING_OPEN", eventType: "REQUESTED" }, "phase_chk"],
      [{ eventType: "UNKNOWN" }, "event_type_chk"],
      [{ eventType: "WRITES_FROZEN" }, "event_type_chk"],
      [{ eventRef: "bucket/key" }, "event_ref_chk"],
      [{ eventRef: "" }, "event_ref_chk"],
      [{ reasonNote: "a".repeat(501) }, "reason_note_chk"],
      [{ reasonNote: "linha\nextra" }, "reason_note_chk"],
      [{ metadata: "[]" }, "metadata_chk"],
      [{ integrityHash: "invalid" }, "integrity_chk"],
      [{ previousHash: "invalid" }, "previous_hash_chk"],
    ] as const) {
      await rejectedStatement(db, () => insert({ actionId: "invalid_check", ...changes }),
        { code: "23514", constraint: `legacy_cutover_events_${constraint}` });
    }

    await rejectedStatement(db, () => insert({ actionId: "different_action" }),
      { code: "23505", constraint: "legacy_cutover_events_rollback_seq_key" });
    await rejectedStatement(db, () => insert({ sequenceNo: 2 }),
      { code: "23505", constraint: "legacy_cutover_events_rollback_action_key" });
    const idA2 = (await insert({
      sequenceNo: 2, actionId: "action_2", eventType: "PREOPEN_EXECUTED", previousHash: "a".repeat(64),
    })).rows[0].id;

    const appendOnly = { code: "23001", message: "legacy_cutover_events is append-only" };
    const deleteEvent = () => db.query("DELETE FROM public.legacy_cutover_events WHERE id = $1", [idA]);
    await rejectedStatement(db, () => db.query(
      "UPDATE public.legacy_cutover_events SET reason_code = 'CHANGED' WHERE id = $1", [idA],
    ), appendOnly);
    await rejectedStatement(db, deleteEvent, appendOnly);
    assert.deepEqual(await selectIds(), [idA, idA2]);

    // M03: muda o predicado; o mesmo DELETE passa na fixture e o teste de rejeição fica vermelho.
    await db.query("RESET ROLE");
    const functionStatement = body.find(({ text }) => text.startsWith(`CREATE FUNCTION public."${guard}"`));
    const predicate = "IF TG_OP IN ('UPDATE', 'DELETE') THEN";
    assert.ok(functionStatement);
    assert.ok(functionStatement.text.includes(predicate));
    const mutated = functionStatement.text
      .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION")
      .replace(predicate, "IF TG_OP = 'UPDATE' THEN");
    await db.query(mutated);
    await db.query(`SET LOCAL ROLE "${role}"`);
    await assert.rejects(assert.rejects(deleteEvent, appendOnly), { code: "ERR_ASSERTION", message: /Missing expected rejection/ });
    assert.deepEqual(await selectIds(), [idA2], "o controle precisa ter removido a linha");
  } finally {
    // Reverte os dados sintéticos, o papel e a função mutada numa única transação.
    await db.query("ROLLBACK");
  }
}

async function rejectedStatement(db: Client, operation: () => Promise<unknown>, error: { code: string; constraint?: string; message?: string }): Promise<void> {
  await db.query("SAVEPOINT fixture");
  try {
    await assert.rejects(operation, error);
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT fixture");
    await db.query("RELEASE SAVEPOINT fixture");
  }
}

test("T-01/T-02/T-03/M03: prefix, catalog, runtime role, immutability and migration rollback", { timeout: 900_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const ordered = readdirSync(migrations, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const position = ordered.indexOf(migration);
  assert.ok(position > 0, "a migração deve ter um prefixo imediatamente anterior");

  const suffix = randomUUID().replaceAll("-", "");
  const database = `legacy_rollback_drill_${suffix}`;
  const role = `legacy_rollback_runtime_${suffix}`;
  const url = new URL(process.env.DATABASE_URL);
  const admin = new Client({ connectionString: url.toString() });
  url.pathname = `/${database}`;
  const db = new Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    try {
      await db.connect();
      await db.query("SET TIME ZONE 'UTC'");
      for (const prior of ordered.slice(0, position)) {
        await db.query(migrationSql(prior));
      }
      await assertAbsent(db);

      const tenantA = randomUUID();
      const tenantB = randomUUID();
      const batchA = randomUUID();
      const batchB = randomUUID();
      await db.query(`
        INSERT INTO public.tenants (id, name, slug) VALUES
          ($1, 'Drill A', 'rollback-a'), ($2, 'Drill B', 'rollback-b')
      `, [tenantA, tenantB]);
      await db.query(`
        INSERT INTO public.legacy_import_batches (
          id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, state
        ) VALUES
          ($1, $2, 'fixture-a', '1', '1', '1', 'archive', 'done'),
          ($3, $4, 'fixture-b', '1', '1', '1', 'archive', 'running')
      `, [batchA, tenantA, batchB, tenantB]);
      const snapshot = async () => (await db.query(`
        SELECT to_jsonb(b) AS batch FROM public.legacy_import_batches b WHERE id IN ($1, $2) ORDER BY id
      `, [batchA, batchB])).rows;
      const before = await snapshot();
      assert.equal(before.length, 2);

      for (let prefix = 1; prefix <= body.length; prefix++) {
        const partial = statements.slice(0, prefix + 1).map(({ text }) => text).join(";\n");
        try {
          await assert.rejects(db.query(`${partial};\nSELECT 1 / 0;`), { code: "22012" });
        } finally {
          await db.query("ROLLBACK");
        }
        await assertAbsent(db);
        assert.deepEqual(await snapshot(), before, `DDL revertido após instrução ${prefix}`);
      }

      await db.query(sql);
      await catalog(db);
      try {
        await assert.rejects(db.query(sql), { code: "42P07" });
      } finally {
        await db.query("ROLLBACK");
      }
      // A trava é adquirida na mesma base compartilhada que os demais drills.
      // As fixtures ficam em outra conexão e são revertidas antes de liberar a trava.
      const roleCatalog = createPrismaClient(process.env.DATABASE_URL);
      try {
        await withRoleCatalogLock(roleCatalog, () => fixtures(db, role, tenantA, batchA, tenantB, batchB));
      } finally {
        await roleCatalog.$disconnect();
      }
      await catalog(db);
      assert.deepEqual(await snapshot(), before);
      assert.equal((await db.query("SELECT count(*)::int AS count FROM public.legacy_cutover_events")).rows[0].count, 0);

      // A reversão manual é exercitada na base do ensaio, depois de reverter as fixtures.
      await db.query(`
        BEGIN;
        DROP TABLE public.legacy_cutover_events;
        DROP FUNCTION public.legacy_cutover_events_guard_mutation();
        COMMIT;
      `);
      await assertAbsent(db);
      assert.deepEqual(await snapshot(), before);
      await db.query(sql);
      await catalog(db);
      assert.deepEqual(await snapshot(), before);
      for (const later of ordered.slice(position + 1)) {
        await db.query(migrationSql(later));
      }
      await catalog(db);
    } finally {
      try {
        await db.end();
      } finally {
        await admin.query(`DROP DATABASE "${database}"`);
      }
    }
  } finally {
    await admin.end();
  }
});

async function assertAbsent(db: Client): Promise<void> {
  const objects = await db.query(`
    SELECT to_regclass('public.legacy_cutover_events') AS relation,
      to_regprocedure('public.legacy_cutover_events_guard_mutation()') AS guard
  `);
  assert.deepEqual(objects.rows, [{ relation: null, guard: null }]);
}
