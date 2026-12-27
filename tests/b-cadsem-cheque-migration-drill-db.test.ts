import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";

const url = process.env.DATABASE_URL;
const migration = readFileSync("prisma/migrations/20270101100000_cheque_sight_flag/migration.sql", "utf8");

async function withLegacyCheques(run: (client: pg.Client, seed: (number: string, deleted: boolean) => Promise<string>) => Promise<void>) {
  assert.ok(url, "DATABASE_URL é obrigatório");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`CREATE TEMP TABLE cheques (id uuid primary key, tenant_id uuid not null, account_id uuid not null, cheque_number text not null, created_at timestamptz not null default now(), deleted_at timestamptz, due_date date)`);
    const tenant = randomUUID(), account = randomUUID();
    const seed = async (number: string, deleted: boolean) => {
      const id = randomUUID();
      await client.query(`INSERT INTO cheques (id, tenant_id, account_id, cheque_number, deleted_at)
        VALUES ($1, $2, $3, $4, $5)`, [id, tenant, account, number, deleted ? new Date("2024-01-01") : null]);
      return id;
    };
    await run(client, seed);
  } finally {
    await client.end();
  }
}

test("índice de cheque reserva o número de um documento excluído", async () => {
  await withLegacyCheques(async (client, seed) => {
    await seed("42", true);
    await client.query(migration);
    await assert.rejects(() => seed("42", false), { code: "23505" });
    const def = await client.query(`SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
      WHERE indrelid = 'pg_temp.cheques'::regclass AND indexrelid = 'pg_temp.cheques_account_number_key'::regclass`);
    const actual = def.rows[0].def.replace(/pg_temp_\d+\./g, "pg_temp.").replace(/\s+/g, " ");
    assert.equal(actual, "CREATE UNIQUE INDEX cheques_account_number_key ON pg_temp.cheques USING btree (tenant_id, account_id, cheque_number)");
  });
});

test("migração preserva cada cheque legado quando há duplicata histórica", async () => {
  await withLegacyCheques(async (client, seed) => {
    const live = await seed("42", false);
    const deleted = await seed("42", true);
    const legacyRows = (await client.query(`SELECT * FROM cheques ORDER BY id`)).rows;
    const notices: string[] = [];
    client.on("notice", (notice) => notices.push(notice.message));
    await client.query(migration);
    assert.deepEqual((await client.query(`SELECT * FROM cheques ORDER BY id`)).rows,
      legacyRows.map((row) => ({ ...row, is_sight: null })));
    const indexes = await client.query(`SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
      WHERE indrelid = 'pg_temp.cheques'::regclass AND indexrelid <> 'pg_temp.cheques_pkey'::regclass`);
    assert.deepEqual(indexes.rows.map(({ def }) => def.replace(/pg_temp_\d+\./g, "pg_temp.")), [
      "CREATE INDEX cheques_account_number_lookup_idx ON pg_temp.cheques USING btree (tenant_id, account_id, cheque_number)",
    ]);
    assert.ok(notices.includes("Cheques duplicados: 1 grupo(s); unicidade aplicada pelo serviço."));
    const duplicateIds = (await client.query(`SELECT id FROM (
      SELECT id, count(*) OVER (PARTITION BY tenant_id, account_id, cheque_number) AS total
      FROM cheques
    ) AS historical WHERE total > 1 ORDER BY id`)).rows.map(({ id }) => id);
    assert.deepEqual(duplicateIds, [live, deleted].sort());
  });
});
