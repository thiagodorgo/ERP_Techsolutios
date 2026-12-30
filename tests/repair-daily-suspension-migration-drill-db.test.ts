import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const url = process.env.DATABASE_URL?.trim();
const folder = new URL("../prisma/migrations/20270117070000_allow_repair_daily_suspension/", import.meta.url);
const up = readFileSync(new URL("migration.sql", folder), "utf8");
const down = readFileSync(new URL("rollback.sql", folder), "utf8");
const oldIndex = "impound_daily_suspensions_open_idem_key";
const repairIndex = "impound_daily_suspensions_open_repair_key";
const tenant = "00000000-0000-4000-8000-000000000001";
const processId = "00000000-0000-4000-8000-000000000002";
const repairPredicate = `"ended_at" IS NULL AND "reason" = 'REPAIR_EXIT'`;
const mutatedPredicate = repairPredicate.replace("IS NULL", "IS NOT NULL");
const mutatedUp = up.replace(repairPredicate, mutatedPredicate);
const mutatedStatements = mutatedUp.replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");

test("M-J1-1b-INDEX · a mutação muda apenas o predicado de reparo e usa a transação do teste", () => {
  assert.equal(up.split(repairPredicate).length, 2);
  assert.notEqual(mutatedUp, up);
  assert.equal(mutatedUp.replace(mutatedPredicate, repairPredicate), up);
  assert.doesNotMatch(mutatedStatements, /^(?:BEGIN|COMMIT);/m);
  assert.match(mutatedStatements, /DROP INDEX "impound_daily_suspensions_open_idem_key";/);
});

test("J1-1b · subida e volta dos índices de suspensão preservam os intervalos e cada limite aberto", {
  skip: url ? false : "O job backend-postgres fornece DATABASE_URL.",
}, async () => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    async function indexes(schema: string) {
      const { rows } = await client.query<{ indexname: string; indexdef: string }>(
        "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'impound_daily_suspensions' AND indexname = ANY($2::text[]) ORDER BY indexname",
        [schema, [oldIndex, repairIndex, "impound_daily_suspensions_open_other_key", "impound_daily_suspensions_open_all_rollback_key"]],
      );
      return Object.fromEntries(rows.map(({ indexname, indexdef }) => [indexname, indexdef.replaceAll('"', "").replace(/\s+/g, " ").trim()]));
    }
    function definition(schema: string, name: string, condition: string) {
      return `CREATE UNIQUE INDEX ${name} ON ${schema}.impound_daily_suspensions USING btree (tenant_id, process_id) WHERE ${condition}`;
    }
    function expectedUp(schema: string) {
      return {
        [repairIndex]: definition(schema, repairIndex, "((ended_at IS NULL) AND (reason = 'REPAIR_EXIT'::text))"),
        [oldIndex]: definition(schema, oldIndex, "((ended_at IS NULL) AND (reason <> 'REPAIR_EXIT'::text))"),
      };
    }
    assert.deepEqual(await indexes("public"), expectedUp("public"));
    await client.query("CREATE TEMP TABLE impound_daily_suspensions (LIKE public.impound_daily_suspensions INCLUDING DEFAULTS INCLUDING CONSTRAINTS)");
    const { rows: [namespace] } = await client.query<{ schema: string }>(
      "SELECT nspname AS schema FROM pg_namespace WHERE oid = pg_my_temp_schema()",
    );
    const schema = namespace!.schema;
    // O pg_get_indexdef renderiza o esquema temporário da sessão pelo alias estável "pg_temp",
    // nunca pelo nome real (pg_temp_N) — medido no CI (backend-postgres, PG16). O esperado se
    // monta com o alias; o filtro pg_indexes.schemaname segue com o nome real.
    const alias = "pg_temp";
    const oldDefinition = { [oldIndex]: definition(alias, oldIndex, "(ended_at IS NULL)") };
    await client.query(`CREATE UNIQUE INDEX ${oldIndex} ON impound_daily_suspensions (tenant_id, process_id) WHERE ended_at IS NULL`);

    const insert = (reason: string, from: string, to?: string) => client.query(
      "INSERT INTO impound_daily_suspensions (tenant_id, process_id, reason, started_at, ended_at) VALUES ($1, $2, $3, $4, $5)",
      [tenant, processId, reason, from, to ?? null],
    );
    const history = async () => (await client.query(
      "SELECT id, reason, started_at, ended_at FROM impound_daily_suspensions ORDER BY started_at",
    )).rows;
    await insert("AUCTION", "2026-12-02T00:00:00Z", "2026-12-04T00:00:00Z");
    await insert("LEGACY_FREEZE", "2026-12-05T00:00:00Z");
    const original = await history();
    await client.query(up);
    assert.deepEqual(await indexes(schema), expectedUp(alias));
    assert.deepEqual(await history(), original);
    await insert("REPAIR_EXIT", "2026-12-06T00:00:00Z");
    await assert.rejects(insert("REPAIR_EXIT", "2026-12-07T00:00:00Z"), { code: "23505", constraint: repairIndex });
    await assert.rejects(insert("AUCTION", "2026-12-07T00:00:00Z"), { code: "23505", constraint: oldIndex });
    assert.equal((await history()).length, 3);
    await assert.rejects(client.query(down), { code: "23505" });
    await client.query("ROLLBACK");
    assert.deepEqual(await indexes(schema), expectedUp(alias));
    await client.query("UPDATE impound_daily_suspensions SET ended_at = '2026-12-08T00:00:00Z' WHERE reason = 'REPAIR_EXIT'");
    const cleared = await history();
    await client.query(down);
    assert.deepEqual(await indexes(schema), oldDefinition);
    assert.deepEqual(await history(), cleared);
    await assert.rejects(insert("REPAIR_EXIT", "2026-12-09T00:00:00Z"), { code: "23505", constraint: oldIndex });

    // M-J1-1b-INDEX: a mesma duplicata que o índice correto recusou acima
    // passa se o predicado considerar os períodos encerrados, em vez dos abertos.
    await client.query("BEGIN");
    try {
      await client.query(mutatedStatements);
      await insert("REPAIR_EXIT", "2026-12-06T00:00:00Z");
      await insert("REPAIR_EXIT", "2026-12-07T00:00:00Z");
      const { rows: [open] } = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM impound_daily_suspensions WHERE reason = 'REPAIR_EXIT' AND ended_at IS NULL",
      );
      assert.equal(open?.count, 2);
    } finally {
      await client.query("ROLLBACK");
    }
    assert.deepEqual(await indexes(schema), oldDefinition);
    assert.deepEqual(await history(), cleared);
  } finally {
    await client.end();
  }
});
