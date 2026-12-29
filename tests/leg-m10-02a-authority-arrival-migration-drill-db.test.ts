import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

import { PORTAL_ACTIONS } from "../src/modules/portal-shared/portal-access-log.types.js";

const migrations = new URL("../prisma/migrations/", import.meta.url);
const sql = readFileSync(new URL("20270110135500_leg_m10_02a_authority_arrival_confirmation/migration.sql", migrations), "utf8");
const previousActions = readFileSync(new URL("20270108085700_m03_07_owner_payment_actions/migration.sql", migrations), "utf8")
  .match(/ADD CONSTRAINT "portal_access_logs_action_chk" CHECK [^;]+;/)?.[0];
const listActionSql = readFileSync(new URL("20270110141001_leg_m10_02a_removal_calls_listed/migration.sql", migrations), "utf8");
const databaseUrl = process.env.DATABASE_URL;

const PAIR = "CHECK (((authority_arrival_confirmed_at IS NULL) = (authority_arrival_confirmed_by IS NULL)))";
const CONFIRMER = "FOREIGN KEY (tenant_id, authority_arrival_confirmed_by) REFERENCES authority_credentials(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT";
const ACTIONS = `CHECK ((action = ANY (ARRAY[${PORTAL_ACTIONS.map((action) => `'${action}'::text`).join(", ")}])))`;
const NAMES = ["authority_removal_requests_arrival_confirmation_pair_chk", "authority_removal_requests_arrival_confirmer_fk", "portal_access_logs_action_chk"];

test("T-02A-18 CHECK dos chamados mantém todas as ações, em transação", () => {
  assert.deepEqual(listActionSql.match(/^(?:BEGIN|COMMIT);$/gm), ["BEGIN;", "COMMIT;"]);
  assert.deepEqual(listActionSql.match(/'[A-Z_]+'/g)?.map((value) => value.slice(1, -1)), PORTAL_ACTIONS);
});

test("T-02A-12/13 a migração entra inteira ou não entra, preserva os pedidos antigos e fecha o par e a organização",
  { skip: !databaseUrl }, async () => {
    assert.deepEqual(sql.match(/^\s*(?:BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK)\b[^;]*;/gim)?.map((command) => command.trim()), ["BEGIN;", "COMMIT;"]);
    assert.ok(sql.trimStart().startsWith("BEGIN;") && sql.trimEnd().endsWith("COMMIT;"));
    assert.ok(previousActions);
    const prefix = sql.slice(0, sql.lastIndexOf("COMMIT;"));

    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    const constraints = async (schema: string) => (await db.query<{ name: string; definition: string; validated: boolean }>(`
      SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition, c.convalidated AS validated
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = ANY($1) AND n.nspname ${schema === "public" ? "= 'public'" : "LIKE 'pg_temp%' AND n.oid = pg_my_temp_schema()"}
       ORDER BY c.conname`, [NAMES])).rows.map((row) => ({ ...row, definition: row.definition.replace(/\s+/g, " ").trim() }));
    try {
      // O banco migrado tem os três objetos com o texto inteiro esperado.
      assert.deepEqual(await constraints("public"), [
        { name: NAMES[0], definition: PAIR, validated: true },
        { name: NAMES[1], definition: CONFIRMER, validated: true },
        { name: NAMES[2], definition: ACTIONS, validated: true },
      ]);

      // Tabelas temporárias com o formato anterior: o DDL sob teste não toca o catálogo compartilhado.
      const [organization, foreign, credential, foreignCredential, call] = Array.from({ length: 5 }, () => randomUUID());
      const setup = async () => {
        await db.query("CREATE TEMP TABLE authority_credentials (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id, id))");
        await db.query("CREATE TEMP TABLE authority_removal_requests (tenant_id uuid NOT NULL, id uuid NOT NULL, status text NOT NULL)");
        await db.query("CREATE TEMP TABLE portal_access_logs (action text NOT NULL)");
        await db.query(`ALTER TABLE pg_temp.portal_access_logs ${previousActions}`);
        await db.query("INSERT INTO pg_temp.authority_credentials VALUES ($1, $2), ($3, $4)", [organization, credential, foreign, foreignCredential]);
        await db.query("INSERT INTO pg_temp.authority_removal_requests VALUES ($1, $2, 'DISPATCHED')", [organization, call]);
      };
      const teardown = () => db.query("DROP TABLE pg_temp.authority_removal_requests, pg_temp.authority_credentials, pg_temp.portal_access_logs");
      const write = (confirmedAt: string | null, confirmedBy: string | null) =>
        db.query("UPDATE pg_temp.authority_removal_requests SET authority_arrival_confirmed_at = $1, authority_arrival_confirmed_by = $2 WHERE id = $3", [confirmedAt, confirmedBy, call]);
      const now = "2026-12-28T12:20:00Z";
      const pair = { code: "23514", constraint: NAMES[0] };

      await setup();
      const before = await constraints("temp");
      assert.deepEqual(before.map((row) => row.name), [NAMES[2]]);
      await db.query(prefix);
      assert.equal((await constraints("temp")).length, 3);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");
      assert.deepEqual(await constraints("temp"), before);
      await assert.rejects(write(null, null), { code: "42703" });

      await db.query(sql);
      const stored = await db.query("SELECT * FROM pg_temp.authority_removal_requests");
      assert.deepEqual(stored.rows, [{ tenant_id: organization, id: call, status: "DISPATCHED", authority_arrival_confirmed_at: null, authority_arrival_confirmed_by: null }]);
      await assert.rejects(write(now, null), pair);
      await assert.rejects(write(null, credential), pair);
      await assert.rejects(write(now, foreignCredential), { code: "23503", constraint: NAMES[1] });
      await write(now, credential);
      await assert.rejects(db.query("DELETE FROM pg_temp.authority_credentials WHERE id = $1", [credential]), { code: "23503" });
      await db.query("INSERT INTO pg_temp.portal_access_logs VALUES ('REMOVAL_ARRIVAL_CONFIRMED')");
      await assert.rejects(db.query("INSERT INTO pg_temp.portal_access_logs VALUES ('ACAO_DESCONHECIDA')"), { code: "23514", constraint: NAMES[2] });

      const priorCheck = (await constraints("temp")).find((row) => row.name === NAMES[2]);
      await assert.rejects(db.query("INSERT INTO pg_temp.portal_access_logs VALUES ('REMOVAL_CALLS_LISTED')"), { code: "23514", constraint: NAMES[2] });
      await db.query(listActionSql.slice(0, listActionSql.lastIndexOf("COMMIT;")));
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");
      assert.deepEqual((await constraints("temp")).find((row) => row.name === NAMES[2]), priorCheck);
      await db.query(listActionSql);
      assert.deepEqual((await constraints("temp")).find((row) => row.name === NAMES[2]), {
        name: NAMES[2], definition: ACTIONS, validated: true,
      });
      await db.query("INSERT INTO pg_temp.portal_access_logs VALUES ('REMOVAL_CALLS_LISTED')");
      assert.deepEqual((await db.query("SELECT action FROM pg_temp.portal_access_logs ORDER BY action")).rows, [
        { action: "REMOVAL_ARRIVAL_CONFIRMED" }, { action: "REMOVAL_CALLS_LISTED" },
      ]);
      await assert.rejects(db.query("INSERT INTO pg_temp.portal_access_logs VALUES ('ACAO_DESCONHECIDA')"), { code: "23514", constraint: NAMES[2] });

      // Controle do predicado (M8): com OR no lugar de "=", a meia dupla passaria.
      await teardown();
      await setup();
      const loosened = sql.replace('("authority_arrival_confirmed_at" IS NULL) = (', '("authority_arrival_confirmed_at" IS NULL) OR (');
      assert.notEqual(loosened, sql);
      await db.query(loosened);
      await write(null, credential);
    } finally {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    }
  });
