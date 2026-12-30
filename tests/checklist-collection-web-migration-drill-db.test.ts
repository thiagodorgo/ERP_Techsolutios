import assert from "node:assert/strict";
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
