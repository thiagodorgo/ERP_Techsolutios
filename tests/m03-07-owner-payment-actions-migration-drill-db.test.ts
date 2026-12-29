import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

import { PORTAL_ACTIONS as CURRENT_ACTIONS } from "../src/modules/portal-shared/portal-access-log.types.js";

// O drill para nesta migração; a confirmação de chegada entrou depois, em 20270110135500.
const PORTAL_ACTIONS = CURRENT_ACTIONS.filter((action) => action !== "REMOVAL_ARRIVAL_CONFIRMED" && action !== "REMOVAL_CALLS_LISTED");

const migrations = new URL("../prisma/migrations/", import.meta.url);
const migration = "20270108085700_m03_07_owner_payment_actions";
const predecessor = "20270105110000_portal_log_external";
const sql = readFileSync(new URL(`${migration}/migration.sql`, migrations), "utf8");
const previousSql = readFileSync(new URL(`${predecessor}/migration.sql`, migrations), "utf8");
const databaseUrl = process.env.DATABASE_URL;

test("T-R1-D04: o prefixo da migração incorpora as novas ações e uma falha antes do COMMIT restaura o CHECK anterior",
  { skip: !databaseUrl }, async () => {
    const transactionCommands = sql.match(/^\s*(?:BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK)\b[^;]*;/gim);
    assert.deepEqual(transactionCommands?.map((command) => command.trim()), ["BEGIN;", "COMMIT;"]);
    assert.match(sql.trimStart(), /^BEGIN;/);
    assert.ok(sql.trimEnd().endsWith("COMMIT;"));
    const prefix = sql.slice(0, sql.lastIndexOf("COMMIT;"));
    const previousCheck = previousSql.match(/ADD CONSTRAINT "portal_access_logs_action_chk" CHECK [^;]+;/)?.[0];
    assert.ok(previousCheck);

    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      // A cópia traz os CHECKs vigentes. A tabela e a linha inicial ficam fora da transação sob teste.
      await db.query("CREATE TEMP TABLE portal_access_logs (LIKE public.portal_access_logs INCLUDING DEFAULTS INCLUDING CONSTRAINTS)");
      await db.query('ALTER TABLE pg_temp.portal_access_logs DROP CONSTRAINT "portal_access_logs_action_chk"');
      await db.query(`ALTER TABLE pg_temp.portal_access_logs ${previousCheck}`);

      const actionCheck = async () => {
        const result = await db.query<{ definition: string; validated: boolean }>(`
          SELECT pg_get_constraintdef(oid) AS definition, convalidated AS validated
          FROM pg_constraint
          WHERE conrelid = 'pg_temp.portal_access_logs'::regclass AND conname = 'portal_access_logs_action_chk'
        `);
        assert.equal(result.rows.length, 1);
        const [check] = result.rows;
        assert.equal(check.validated, true);
        return check.definition.replace(/\s+/g, " ").trim();
      };
      const insert = (action: string) => db.query(`
        INSERT INTO pg_temp.portal_access_logs (tenant_id, portal, action, outcome, process_id, ip_hash, occurred_at)
        VALUES (gen_random_uuid(), 'OWNER', $1, 'AUTHORIZED', gen_random_uuid(), repeat('a', 64), now())
      `, [action]);

      const before = await actionCheck();
      const requery = "PAYMENT_REQUERY_REQUESTED";
      const checkViolation = { code: "23514", constraint: "portal_access_logs_action_chk" };
      await insert("LOOKUP");
      await assert.rejects(insert(requery), checkViolation);

      await db.query(prefix);
      await insert(requery);
      assert.notEqual(await actionCheck(), before);
      await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
      await db.query("ROLLBACK");

      assert.equal(await actionCheck(), before);
      assert.deepEqual((await db.query("SELECT action FROM pg_temp.portal_access_logs")).rows, [{ action: "LOOKUP" }]);
      await assert.rejects(insert(requery), checkViolation);

      await db.query(sql);
      for (const action of PORTAL_ACTIONS) {
        await insert(action);
      }
      await assert.rejects(insert("UNKNOWN_OWNER_PAYMENT_ACTION"), checkViolation);
      const values = PORTAL_ACTIONS.map((action) => `'${action}'::text`).join(", ");
      assert.equal(await actionCheck(), `CHECK ((action = ANY (ARRAY[${values}])))`);
    } finally {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    }
  },
);
