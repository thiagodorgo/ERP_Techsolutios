import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { after } from "node:test";
import { Client } from "pg";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const connectionString = process.env.DATABASE_URL;
const migrationPath = new URL("../prisma/migrations/20261219224713_m05_11_stripe_ledger_outbox/migration.sql", import.meta.url);
const RLS_MIGRATION = "20270108033200_provider_reconciliation_tenant_rls";

if (!connectionString) {
  test("B-LEG-M05-11 migration-drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  let clientPromise: Promise<import("@prisma/client").PrismaClient> | undefined;
  const client = () => (clientPromise ??= import("@prisma/client")
    .then((prisma) => new prisma.PrismaClient({ adapter: createPgAdapter(connectionString) })));
  after(async () => { if (clientPromise) await (await clientPromise).$disconnect(); });

  test("T-TAR-05 migration drill cria objetos integrais, tarifa global sem RLS, tenants com FORCE e zero seed", async () => {
    const sql = await readFile(migrationPath, "utf8");
    assert.match(sql, /^--[\s\S]*\nBEGIN;/);
    assert.match(sql, /\nCOMMIT;\s*$/);
    assert.equal(/INSERT INTO\s+"billing_provider_tariffs"/i.test(sql), false, "migração não semeia preço");
    assert.equal((sql.match(/"percentage_rate_micros" < 100000000/g) ?? []).length, 1, "o CHECK nominal mantém taxa estritamente menor que 100%");
    assert.match(sql, /UNIQUE INDEX "billing_provider_reconciliations_ledger_id_key" ON "billing_provider_reconciliations"\("ledger_id"\)/);
    // O prefixo histórico cria a fila sem política. O catálogo abaixo já inclui F3.
    assert.doesNotMatch(sql, /(?:ALTER TABLE\s+(?:public\.)?"?billing_provider_reconciliations"?\s+(?:ENABLE|FORCE) ROW LEVEL SECURITY|CREATE POLICY[^;]+ON\s+(?:public\.)?"?billing_provider_reconciliations"?\b)/i);
    const db = await client();
    const ddl = sql.match(/CREATE TABLE "billing_provider_reconciliations" [\s\S]*?\n\);/)?.[0];
    assert.ok(ddl);
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("CREATE TEMP TABLE impound_payment_ledgers (id uuid PRIMARY KEY) ON COMMIT DROP");
      await tx.$executeRawUnsafe(ddl.replace("CREATE TABLE", "CREATE TEMP TABLE").replace(/;$/, " ON COMMIT DROP"));
      const historical = await tx.$queryRaw`
        SELECT relrowsecurity, relforcerowsecurity,
          ARRAY(SELECT polname::text FROM pg_policy WHERE polrelid = pg_class.oid) AS policies
        FROM pg_class WHERE oid = 'pg_temp.billing_provider_reconciliations'::regclass
      `;
      assert.deepEqual(historical, [{ relrowsecurity: false, relforcerowsecurity: false, policies: [] }]);
    });
    const tables = await db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ANY(ARRAY['billing_provider_tariffs','billing_provider_reconciliations','impound_payment_ledgers','impound_payment_ledger_parts','patio_charge_outbox']) ORDER BY relname`,
    );
    assert.deepEqual(tables.map((row) => [row.relname, row.relrowsecurity, row.relforcerowsecurity]), [
      ["billing_provider_reconciliations", true, true],
      ["billing_provider_tariffs", false, false],
      ["impound_payment_ledger_parts", true, true],
      ["impound_payment_ledgers", true, true],
      ["patio_charge_outbox", true, true],
    ]);
    const definitions = await db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      `SELECT conname name, pg_get_constraintdef(oid) definition FROM pg_constraint
       WHERE conname = ANY(ARRAY[
         'billing_provider_tariffs_percentage_rate_check',
         'billing_provider_reconciliations_tenant_id_ledger_id_fkey',
         'billing_provider_reconciliations_ledger_id_fkey',
         'impound_payment_ledger_parts_tenant_id_ledger_id_fkey'
       ]) ORDER BY conname`,
    );
    const byName = Object.fromEntries(definitions.map(({ name, definition }) => [name, definition]));
    assert.equal(Object.hasOwn(byName, "billing_provider_reconciliations_ledger_id_fkey"), false);
    assert.equal(definitions.length, 3);
    assert.match(byName.billing_provider_tariffs_percentage_rate_check!, /percentage_rate_micros.*< 100000000/);
    assert.equal(
      byName.billing_provider_reconciliations_tenant_id_ledger_id_fkey,
      "FOREIGN KEY (tenant_id, ledger_id) REFERENCES impound_payment_ledgers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    );
    assert.match(byName.impound_payment_ledger_parts_tenant_id_ledger_id_fkey!, /FOREIGN KEY \(tenant_id, ledger_id\).*ON DELETE RESTRICT/);
  });

  test("T-F3 · rollback de cada prefixo da migração da conciliação", async () => {
    const sql = await readFile(new URL(`../prisma/migrations/${RLS_MIGRATION}/migration.sql`, import.meta.url), "utf8");
    const statements = splitStatements(sql);
    assert.deepEqual(statements.map(({ code }) => code.split(" ", 1)[0]),
      ["BEGIN", "ALTER", "ALTER", "CREATE", "ALTER", "ALTER", "CREATE", "COMMIT"]);

    const admin = new Client({ connectionString });
    const name = `trem_w_reconciliation_${randomUUID().replaceAll("-", "")}`;
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
      try {
        const url = new URL(connectionString);
        url.pathname = `/${name}`;
        const drill = new Client({ connectionString: url.toString() });
        await drill.connect();
        try {
          await drill.query(`
            CREATE TABLE billing_provider_reconciliations (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
            CREATE TABLE billing_provider_reconciliation_decisions (
              reconciliation_id uuid REFERENCES billing_provider_reconciliations(id)
            );
            CREATE FUNCTION app_current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
          `);
          const catalog = async () => (await drill.query(`
            SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                   ARRAY(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid ORDER BY p.polname) AS policies
            FROM pg_class c
            WHERE c.oid IN ('billing_provider_reconciliations'::regclass, 'billing_provider_reconciliation_decisions'::regclass)
            ORDER BY c.relname::text COLLATE "C"
          `)).rows;
          const tables = ["billing_provider_reconciliation_decisions", "billing_provider_reconciliations"];
          const before = tables.map((name) => ({ name, enabled: false, forced: false, policies: [] }));
          assert.deepEqual(await catalog(), before);
          const body = statements.slice(1, -1);
          for (let prefix = 1; prefix <= body.length; prefix++) {
            await drill.query("BEGIN");
            try {
              for (const statement of body.slice(0, prefix)) await drill.query(statement.text);
              await assert.rejects(drill.query("SELECT 1 / 0"), { code: "22012" });
            } finally {
              await drill.query("ROLLBACK");
            }
            assert.deepEqual(await catalog(), before, `catálogo após prefixo ${prefix}`);
          }
          await drill.query(sql);
          assert.deepEqual(await catalog(), tables.map((name) => ({
            name, enabled: true, forced: true, policies: [`${name}_tenant_isolation`],
          })));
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
}
