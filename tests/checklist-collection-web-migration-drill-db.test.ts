import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

const connection = process.env.DATABASE_URL;
const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");

test("T-07: CHECK, trigger, função e grants globais da justificativa", { skip: !connection }, async () => {
  const db = new Client({ connectionString: connection });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL search_path = pg_catalog");
    // O mesmo descompilador do Postgres formata os dois CHECKs. A comparação preserva os parênteses e operadores.
    await db.query(`
      CREATE TEMP TABLE expected_collection_justification (
        collection_justification text,
        collection_justified_by uuid,
        collection_justified_at timestamptz,
        CONSTRAINT expected_collection_justification_chk CHECK (
          (collection_justification IS NULL AND collection_justified_by IS NULL AND collection_justified_at IS NULL)
          OR (collection_justification IS NOT NULL AND collection_justified_by IS NOT NULL
              AND collection_justified_at IS NOT NULL AND btrim(collection_justification) <> '')
        )
      )
    `);
    const { rows: checks } = await db.query<{ name: string; definition: string; valid: boolean }>(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS valid
      FROM pg_constraint
      WHERE (conrelid = 'public.checklist_runs'::regclass
        AND conname = 'checklist_runs_collection_justification_chk')
        OR (conrelid = 'pg_temp.expected_collection_justification'::regclass
        AND conname = 'expected_collection_justification_chk')
      ORDER BY conname
    `);
    assert.deepEqual(checks.map(({ name, valid }) => [name, valid]), [
      ["checklist_runs_collection_justification_chk", true],
      ["expected_collection_justification_chk", true],
    ]);
    assert.equal(normalize(checks[0]!.definition), normalize(checks[1]!.definition));

    const { rows: triggers } = await db.query<{ definition: string; enabled: string; body: string }>(`
      SELECT pg_get_triggerdef(t.oid) AS definition, t.tgenabled AS enabled, p.prosrc AS body
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'public.checklist_runs'::regclass
        AND t.tgname = 'checklist_runs_collection_justification_trg' AND NOT t.tgisinternal
    `);
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0]!.enabled, "O");
    assert.equal(normalize(triggers[0]!.definition), normalize(`
      CREATE TRIGGER checklist_runs_collection_justification_trg BEFORE UPDATE ON public.checklist_runs
      FOR EACH ROW EXECUTE FUNCTION public.checklist_runs_collection_justification_immutable()
    `));
    assert.equal(normalize(triggers[0]!.body), normalize(`
      BEGIN
        IF OLD."collection_justified_at" IS NOT NULL THEN
          IF NEW."collection_justification" IS DISTINCT FROM OLD."collection_justification"
             OR NEW."collection_justified_by" IS DISTINCT FROM OLD."collection_justified_by"
             OR NEW."collection_justified_at" IS DISTINCT FROM OLD."collection_justified_at" THEN
            RAISE EXCEPTION 'checklist_runs.collection_justification is immutable once recorded'
              USING ERRCODE = '23001';
          END IF;
        END IF;
        RETURN NEW;
      END;
    `));

    const { rows: grants } = await db.query<{ key: string }>(`
      SELECT r.key FROM public.roles r
      JOIN public.role_permissions rp ON rp.role_id = r.id
      JOIN public.permissions p ON p.id = rp.permission_id
      WHERE r.tenant_id IS NULL AND p.key = 'checklist_runs:execute_collection_exception'
      ORDER BY r.key
    `);
    assert.deepEqual(grants.map(({ key }) => key), ["legacy_unit_manager", "manager", "super_admin", "tenant_admin"]);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("J1-1A · o CHECK de instrumentos aceita todas as fases de coleta do servidor", { skip: !connection }, async () => {
  const db = new Client({ connectionString: connection });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL search_path = pg_catalog");
    await db.query(`
      CREATE TEMP TABLE expected_collection_instruments (
        role text,
        execution_template_type text,
        collection_odometer_km integer,
        collection_fuel_level text,
        collection_odometer_action_id text,
        collection_fuel_action_id text,
        CONSTRAINT expected_collection_instruments_chk CHECK (
          (collection_odometer_km IS NULL AND collection_fuel_level IS NULL
            AND collection_odometer_action_id IS NULL AND collection_fuel_action_id IS NULL)
          OR COALESCE(
            role = 'collection'
            OR ((role IS NULL OR role = 'generic') AND execution_template_type = 'towing_collection'),
            FALSE
          )
        )
      )
    `);
    const { rows } = await db.query<{ name: string; definition: string; valid: boolean }>(`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS valid
      FROM pg_constraint
      WHERE (conrelid = 'public.checklist_runs'::regclass AND conname = 'checklist_runs_collection_instruments_role_check')
        OR (conrelid = 'pg_temp.expected_collection_instruments'::regclass AND conname = 'expected_collection_instruments_chk')
      ORDER BY conname
    `);
    assert.deepEqual(rows.map(({ name, valid }) => [name, valid]), [
      ["checklist_runs_collection_instruments_role_check", true],
      ["expected_collection_instruments_chk", true],
    ]);
    assert.equal(normalize(rows[0]!.definition), normalize(rows[1]!.definition));
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("T-07 · CA-07: só retira a nova chave dos papéis locais e a segunda execução é neutra", { skip: !connection }, async () => {
  const original = await readFile(new URL(
    "../prisma/migrations/20270111040000_checklist_collection_web/migration.sql", import.meta.url,
  ), "utf8");
  const repair = await readFile(new URL(
    "../prisma/migrations/20270114060000_globalize_collection_exception_grant/migration.sql", import.meta.url,
  ), "utf8");
  const seed = original.indexOf("INSERT INTO permissions (key, description)");
  assert.ok(seed >= 0, "a semeadura publicada precisa estar no drill");

  const db = new Client({ connectionString: connection });
  await db.connect();
  try {
    // Usa as colunas e índices do esquema migrado, com dados descartáveis da sessão.
    await db.query(`
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
      CREATE TEMP TABLE user_permission_grants (LIKE public.user_permission_grants INCLUDING ALL);

      INSERT INTO roles (key, name, scope, tenant_id) VALUES
        ('manager', 'Gestor global', 'system', NULL),
        ('manager', 'Gestor local', 'tenant', gen_random_uuid()),
        ('super_admin', 'Administrador geral local', 'tenant', gen_random_uuid()),
        ('tenant_admin', 'Administrador da organização local', 'tenant', gen_random_uuid()),
        ('legacy_unit_manager', 'Gestor de unidade local', 'tenant', gen_random_uuid());
      INSERT INTO permissions (key, description) VALUES ('checklist_runs:read', 'Consultar');
      INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
        WHERE r.tenant_id IS NOT NULL AND r.key = 'manager' AND p.key = 'checklist_runs:read';
    `);
    await db.query(`BEGIN; ${original.slice(seed)}`);
    await db.query(`
      INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, reason, created_by, updated_by)
      SELECT r.tenant_id, actor.id, p.id, 'allow', 'Concessão individual do teste', actor.id, actor.id
      FROM roles r CROSS JOIN permissions p CROSS JOIN (SELECT gen_random_uuid() AS id) actor
      WHERE r.tenant_id IS NOT NULL AND r.key = 'manager' AND p.key = 'checklist_runs:execute_collection_exception';
    `);

    const grants = async () => (await db.query(`
      SELECT r.tenant_id IS NULL AS is_global, r.key AS role, p.key FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      ORDER BY is_global DESC, r.key, p.key
    `)).rows;
    const snapshot = async (table: "roles" | "permissions" | "user_permission_grants") =>
      (await db.query(`SELECT * FROM pg_temp.${table} ORDER BY id`)).rows;
    const before = await grants();
    assert.deepEqual(before, [
      { is_global: true, role: "manager", key: "checklist_runs:execute_collection_exception" },
      { is_global: false, role: "legacy_unit_manager", key: "checklist_runs:execute_collection_exception" },
      { is_global: false, role: "manager", key: "checklist_runs:execute_collection_exception" },
      { is_global: false, role: "manager", key: "checklist_runs:read" },
      { is_global: false, role: "super_admin", key: "checklist_runs:execute_collection_exception" },
      { is_global: false, role: "tenant_admin", key: "checklist_runs:execute_collection_exception" },
    ]);
    const individual = await snapshot("user_permission_grants");
    assert.equal(individual.length, 1);
    const roles = await snapshot("roles");
    const permissions = await snapshot("permissions");
    const expected = [before[0], before[3]];

    await db.query(`
      WITH outside_role AS (
        INSERT INTO roles (key, name, scope, tenant_id)
        VALUES ('local_custom', 'Papel personalizado', 'tenant', gen_random_uuid()) RETURNING id
      )
      INSERT INTO role_permissions (role_id, permission_id)
      SELECT outside_role.id, p.id FROM outside_role CROSS JOIN permissions p
      WHERE p.key = 'checklist_runs:execute_collection_exception';
    `);
    const unexpected = await grants();
    await assert.rejects(db.query(repair), {
      code: "23514",
      message: "Unexpected local role grant for checklist_runs:execute_collection_exception",
    });
    await db.query("ROLLBACK");
    assert.deepEqual(await grants(), unexpected);
    await db.query(`
      DELETE FROM role_permissions USING roles
      WHERE role_permissions.role_id = roles.id AND roles.key = 'local_custom';
      DELETE FROM roles WHERE key = 'local_custom';
    `);

    for (const removed of [4, 0]) {
      const results = await db.query(repair) as unknown as import("pg").QueryResult[];
      const deletion = results.find(({ command }) => command === "DELETE");
      assert.equal(deletion?.rowCount, removed);
      assert.deepEqual(await grants(), expected);
      assert.deepEqual(await snapshot("user_permission_grants"), individual);
      assert.deepEqual(await snapshot("roles"), roles);
      assert.deepEqual(await snapshot("permissions"), permissions);
    }
  } finally {
    await db.end();
  }
});
