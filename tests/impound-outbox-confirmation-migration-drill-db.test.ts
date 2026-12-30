import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Client } from "pg";

const migration = "20270113130500_add_impound_outbox_confirmed_at";
const sql = readFileSync(new URL("../prisma/migrations/" + migration + "/migration.sql", import.meta.url), "utf8");

test("T-19 · a migração preserva a prova desconhecida e exige horário na nova transição", async () => {
  assert.ok(process.env.DATABASE_URL, "O drill roda no PostgreSQL descartável do CI");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    // Aplique a migração real com o mesmo nome de relação em uma tabela de sessão.
    await db.query("CREATE TEMP TABLE impound_outbox_events (id integer PRIMARY KEY, status text NOT NULL)");
    await db.query("INSERT INTO pg_temp.impound_outbox_events VALUES (1, 'SENT'), (2, 'PENDING')");
    await db.query(sql.replaceAll("public.", "pg_temp."));

    const rows = () => db.query("SELECT id, status, confirmed_at FROM pg_temp.impound_outbox_events ORDER BY id");
    const before = [
      { id: 1, status: "SENT", confirmed_at: null },
      { id: 2, status: "PENDING", confirmed_at: null },
    ];
    assert.deepEqual((await rows()).rows, before);
    const { rows: definitions } = await db.query(
      "SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint " +
      "WHERE conrelid = 'pg_temp.impound_outbox_events'::regclass AND conname = 'impound_outbox_events_confirmed_at_chk'",
    );
    assert.deepEqual(definitions, [{
      conname: "impound_outbox_events_confirmed_at_chk",
      definition: "CHECK (((confirmed_at IS NULL) OR ((status = 'SENT'::text) AND isfinite(confirmed_at))))",
    }]);
    const confirmedAt = new Date("2027-01-01T03:42:15.271Z");
    await assert.rejects(() => db.query("INSERT INTO pg_temp.impound_outbox_events (id, status) VALUES (3, 'SENT')"),
      { code: "23514" });
    await assert.rejects(() => db.query("UPDATE pg_temp.impound_outbox_events SET status = 'SENT' WHERE id = 2"),
      { code: "23514" });
    await assert.rejects(() => db.query("UPDATE pg_temp.impound_outbox_events SET confirmed_at = $1 WHERE id = 1", [confirmedAt]),
      { code: "23001" });
    assert.deepEqual((await rows()).rows, before);
    await db.query("UPDATE pg_temp.impound_outbox_events SET status = 'SENT', confirmed_at = $1 WHERE id = 2", [confirmedAt]);
    await assert.rejects(() => db.query("UPDATE pg_temp.impound_outbox_events SET confirmed_at = NULL WHERE id = 2"),
      { code: "23001" });
    assert.deepEqual((await rows()).rows, [before[0], { id: 2, status: "SENT", confirmed_at: confirmedAt }]);
  } finally {
    await db.end();
  }
});
