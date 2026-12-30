// B-LEG-M05-03 — ensaio da migração que encerra o estorno recusado e devolve o valor retido ao saldo.
//
//   sem banco — transação única, só funções e gatilhos: nenhuma linha gravada é lida para mudar ou apagada;
//   com banco — base DESCARTÁVEL com o histórico real até a migração anterior: cada prefixo interrompido não deixa
//     função nem gatilho pela metade; inteira, instala os dois gatilhos e preserva os que já existiam.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20270114060001_payout_confirmed_refusal";
const NEW_FUNCTIONS = ["payout_check_refusal_dispatch", "payout_restore_refused_refund"];
const NEW_TRIGGERS = ["payout_check_refusal_dispatch_trigger", "payout_restore_refused_refund_trigger"];
const REPLACED_FUNCTIONS = [
  "payout_charge_assert_balance", "payout_hold_draw_cap", "payout_preserve_ledger_history", "payout_refund_part_cap",
];
const directory = new URL("../prisma/migrations/", import.meta.url);
const connectionString = process.env.DATABASE_URL?.trim();
const readMigration = (name: string) => readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");

test("recusa do estorno: migração transacional que só troca funções e cria dois gatilhos", () => {
  const statements = splitStatements(readMigration(MIGRATION));
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code], ["BEGIN", "COMMIT"]);
  const body = statements.slice(1, -1).map(({ text }) => text.trim());
  assert.equal(body.length, REPLACED_FUNCTIONS.length + NEW_FUNCTIONS.length + NEW_TRIGGERS.length);
  for (const text of body) assert.match(text, /^CREATE (OR REPLACE FUNCTION|FUNCTION|TRIGGER)\b/);
});

test("recusa do estorno: prefixo não deixa nada pela metade e a migração inteira só acrescenta os gatilhos", {
  skip: connectionString ? false : "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio.",
  timeout: 900_000,
}, async () => {
  assert.ok(connectionString);
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
  const position = names.indexOf(MIGRATION);
  assert.ok(position > 0, "a migração está no histórico");

  const database = `estorno_recusado_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  const admin = new Client({ connectionString });
  const db = new Client({ connectionString: target.toString() });
  const lock = createPrismaClient(connectionString);
  await admin.connect();
  try {
    await withRoleCatalogLock(lock, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      await db.query("SET TIME ZONE 'UTC'");
      for (const name of names.slice(0, position)) {
        try {
          await db.query(readMigration(name));
        } catch (cause) {
          throw new Error(`Falha ao aplicar o histórico em ${name}`, { cause });
        }
      }

      const state = async () => ({
        functions: (await db.query<{ name: string; body: string }>(
          `SELECT p.proname AS name, md5(p.prosrc) AS body FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'payout%' ORDER BY p.proname, 2`)).rows,
        triggers: (await db.query<{ name: string; definition: string }>(
          `SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           WHERE NOT t.tgisinternal AND c.relname LIKE 'payout%' ORDER BY t.tgname, 2`)).rows,
      });

      const before = await state();
      assert.ok(!before.functions.some(({ name }) => NEW_FUNCTIONS.includes(name)), "as funções novas ainda não existem");
      assert.ok(!before.triggers.some(({ name }) => NEW_TRIGGERS.includes(name)), "os gatilhos novos ainda não existem");

      const sql = readMigration(MIGRATION);
      const body = splitStatements(sql).slice(1, -1);
      for (let k = 1; k <= body.length; k++) {
        await db.query("BEGIN");
        try {
          for (const { text } of body.slice(0, k)) await db.query(text);
          await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" }, `falha injetada após ${k} sentenças`);
        } finally {
          await db.query("ROLLBACK");
        }
        assert.deepEqual(await state(), before, `nada gravado após o prefixo ${k}`);
      }

      await db.query(sql);
      const after = await state();
      assert.deepEqual(after.triggers.filter(({ name }) => !NEW_TRIGGERS.includes(name)), before.triggers, "os gatilhos antigos ficam iguais");
      assert.deepEqual(after.triggers.map(({ name }) => name).filter((name) => NEW_TRIGGERS.includes(name)).sort(), NEW_TRIGGERS);
      const untouched = (rows: typeof before.functions) =>
        rows.filter(({ name }) => !NEW_FUNCTIONS.includes(name) && !REPLACED_FUNCTIONS.includes(name));
      assert.deepEqual(untouched(after.functions), untouched(before.functions), "as demais funções do repasse ficam iguais");
      assert.deepEqual(after.functions.map(({ name }) => name).filter((name) => NEW_FUNCTIONS.includes(name)).sort(), NEW_FUNCTIONS);
    } finally {
      await db.end().catch(() => undefined);
      await withRoleCatalogLock(lock, () => admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
    }
  } finally {
    await Promise.all([admin.end(), lock.$disconnect()]);
  }
});
