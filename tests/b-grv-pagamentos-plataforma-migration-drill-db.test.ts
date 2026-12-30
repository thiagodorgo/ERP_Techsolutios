import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const connectionString = process.env.DATABASE_URL;
const MIGRATION = "20270117091000_patio_payment_request_digest";

const OLD_PROVIDERS = "'asaas', 'iugu', 'mercadopago', 'focusnfe', 'nfeio', 'plugnotas'";

test("CA-09 · a migração sobe por prefixo, desce e sobe de novo sem tocar as linhas", {
  skip: connectionString ? false : "Defina DATABASE_URL para a suíte -db.",
}, async () => {
  const sql = await readFile(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
  const statements = splitStatements(sql);
  assert.deepEqual(statements.map(({ code }) => code.split(" ", 1)[0]),
    ["BEGIN", "ALTER", "ALTER", "ALTER", "ALTER", "ALTER", "COMMIT"]);
  // A volta roda exatamente como está escrita no cabeçalho.
  const down = sql.split(/\r?\n/).filter(line => /^--   (BEGIN|ALTER|COMMIT)/.test(line)).map(line => line.slice(2)).join("\n");

  const admin = new Client({ connectionString });
  const name = `grv_pagamentos_${randomUUID().replaceAll("-", "")}`;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    try {
      const url = new URL(connectionString!);
      url.pathname = `/${name}`;
      const drill = new Client({ connectionString: url.toString() });
      await drill.connect();
      try {
        await drill.query(`
          CREATE TABLE impound_payment_intents (id int PRIMARY KEY);
          CREATE TABLE patio_charge_outbox (id int PRIMARY KEY);
          CREATE TABLE billing_provider_credentials (provider text NOT NULL,
            CONSTRAINT billing_provider_credentials_provider_check CHECK (provider IN (${OLD_PROVIDERS})));
          INSERT INTO impound_payment_intents VALUES (1);
          INSERT INTO patio_charge_outbox VALUES (1);
          INSERT INTO billing_provider_credentials VALUES ('asaas');
        `);
        const catalog = async () => (await drill.query(`
          SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS object
          FROM information_schema.columns WHERE table_schema = 'public'
          UNION ALL
          SELECT conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint
          WHERE connamespace = 'public'::regnamespace AND contype = 'c'
          ORDER BY 1
        `)).rows.map(row => row.object as string);
        const before = await catalog();
        const body = statements.slice(1, -1);
        for (let prefix = 1; prefix <= body.length; prefix++) {
          await drill.query("BEGIN");
          try {
            for (const statement of body.slice(0, prefix)) await drill.query(statement.text);
            await assert.rejects(drill.query("SELECT 1 / 0"), { code: "22012" });
          } finally {
            await drill.query("ROLLBACK");
          }
          assert.deepEqual(await catalog(), before, `catálogo depois do prefixo ${prefix}`);
        }

        await drill.query(sql);
        const after = await catalog();
        const added = after.filter(object => !before.includes(object));
        assert.equal(added.length, 4);
        assert.ok(added.includes("impound_payment_intents.request_digest text YES"));
        assert.ok(added.includes("patio_charge_outbox.first_attempt_at timestamp with time zone YES"));
        const providers = added.find(object => object.startsWith("billing_provider_credentials_provider_check"));
        for (const provider of [...OLD_PROVIDERS.matchAll(/'(\w+)'/g)].map(match => match[1]!).concat("stripe")) {
          assert.ok(providers?.includes(`'${provider}'`), provider);
        }

        assert.deepEqual((await drill.query("SELECT id, request_digest FROM impound_payment_intents")).rows, [{ id: 1, request_digest: null }]);
        await drill.query("INSERT INTO billing_provider_credentials VALUES ('stripe')");
        await assert.rejects(drill.query("INSERT INTO billing_provider_credentials VALUES ('outro')"), { code: "23514" });
        await assert.rejects(drill.query("INSERT INTO impound_payment_intents VALUES (2, 'ABC')"), { code: "23514" });
        await drill.query("INSERT INTO impound_payment_intents VALUES (2, repeat('a', 64))");

        await drill.query("DELETE FROM billing_provider_credentials WHERE provider = 'stripe'");
        await drill.query(down);
        assert.deepEqual(await catalog(), before, "a volta devolve o catálogo anterior");
        await drill.query(sql);
        assert.deepEqual(await catalog(), after, "a segunda subida é igual à primeira");
      } finally {
        await drill.end();
      }
    } finally {
      await admin.query(`DROP DATABASE "${name}"`);
    }
  } finally {
    await admin.end();
  }
});
