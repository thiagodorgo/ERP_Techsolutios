import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o drill");
const migration = readFileSync(new URL("../prisma/migrations/20261229180000_commission_scope/migration.sql", import.meta.url), "utf8");
const conditionalIndexes = readFileSync(new URL("../prisma/conditional-indexes/20261229180000_commission_scope.sql", import.meta.url), "utf8");

test("migração F18 aplica e desfaz colunas e FK em tabelas temporárias", async () => {
  const db = createPrismaClient(url);
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("CREATE TEMP TABLE yards (tenant_id uuid NOT NULL, id uuid NOT NULL, UNIQUE (tenant_id,id)) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE commission_policies (tenant_id uuid NOT NULL, name text NOT NULL, status text NOT NULL) ON COMMIT DROP");
      await tx.$executeRawUnsafe("CREATE TEMP TABLE payout_recipients (tenant_id uuid NOT NULL, yard_id uuid NOT NULL, display_name text NOT NULL, status text NOT NULL) ON COMMIT DROP");
      const statements = migration.split(";").map((statement) => statement.trim()).filter(Boolean);
      assert.equal(statements.shift(), "BEGIN");
      assert.equal(statements.pop(), "COMMIT");
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
      for (const statement of conditionalIndexes.replace(/^--.*$/gm, "").split(";").map((item) => item.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
      const indexes = await tx.$queryRawUnsafe<Array<{ name: string; definition: string }>>("SELECT c.relname AS name, pg_get_indexdef(c.oid) AS definition FROM pg_class c WHERE c.relnamespace=pg_my_temp_schema() AND c.relname IN ('commission_policies_tenant_name_active_unique','payout_recipients_yard_name_active_unique') ORDER BY c.relname");
      assert.deepEqual(indexes.map((row) => [row.name, row.definition.replace(/ ON (?:pg_temp_\d+\.)?(commission_policies|payout_recipients) /, " ON pg_temp.$1 ").replace(/\s+/g, " ").trim()]), [
        ["commission_policies_tenant_name_active_unique", "CREATE UNIQUE INDEX commission_policies_tenant_name_active_unique ON pg_temp.commission_policies USING btree (tenant_id, name) WHERE (status <> 'archived'::text)"],
        ["payout_recipients_yard_name_active_unique", "CREATE UNIQUE INDEX payout_recipients_yard_name_active_unique ON pg_temp.payout_recipients USING btree (tenant_id, yard_id, display_name) WHERE (status <> 'INACTIVE'::text)"],
      ]);
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','active')");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_policy");
      await assert.rejects(tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','draft')"), /commission_policies_tenant_name_active_unique/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_policy");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.commission_policies (tenant_id,name,status) VALUES ('00000000-0000-4000-8000-000000000001','X','archived')");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','ACTIVE')");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_recipient");
      await assert.rejects(tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','PENDING_ACCOUNT')"), /payout_recipients_yard_name_active_unique/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_recipient");
      await tx.$executeRawUnsafe("INSERT INTO pg_temp.payout_recipients (tenant_id,yard_id,display_name,status) VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','X','INACTIVE')");
      const constraints = await tx.$queryRawUnsafe<Array<{ name: string; definition: string }>>("SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='pg_temp.commission_policies'::regclass AND conname='commission_policies_yard_fkey'");
      assert.deepEqual(constraints.map((item) => [item.name, item.definition.replace(/REFERENCES pg_temp_\d+\./, "REFERENCES ").replace(/\s+/g, " ").trim()]), [["commission_policies_yard_fkey", "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"]]);
      const columns = await tx.$queryRawUnsafe<Array<{ table_name: string; column_name: string }>>("SELECT c.relname AS table_name, a.attname AS column_name FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE ((c.oid='pg_temp.commission_policies'::regclass AND a.attname='yard_id') OR (c.oid='pg_temp.payout_recipients'::regclass AND a.attname='effective_from')) AND NOT a.attisdropped ORDER BY c.relname");
      assert.deepEqual(columns, [{ table_name: "commission_policies", column_name: "yard_id" }, { table_name: "payout_recipients", column_name: "effective_from" }]);
      await tx.$executeRawUnsafe("DROP INDEX pg_temp.commission_policies_tenant_name_active_unique");
      await tx.$executeRawUnsafe("DROP INDEX pg_temp.payout_recipients_yard_name_active_unique");
      const remainingIndexes = await tx.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM pg_class WHERE relnamespace=pg_my_temp_schema() AND relname IN ('commission_policies_tenant_name_active_unique','payout_recipients_yard_name_active_unique')");
      assert.equal(remainingIndexes[0]?.count, 0n);
      await tx.$executeRawUnsafe("ALTER TABLE pg_temp.commission_policies DROP CONSTRAINT commission_policies_yard_fkey, DROP COLUMN yard_id");
      await tx.$executeRawUnsafe("ALTER TABLE pg_temp.payout_recipients DROP COLUMN effective_from");
      const remaining = await tx.$queryRawUnsafe<Array<{ count: bigint }>>("SELECT count(*) AS count FROM pg_attribute WHERE ((attrelid='pg_temp.commission_policies'::regclass AND attname='yard_id') OR (attrelid='pg_temp.payout_recipients'::regclass AND attname='effective_from')) AND NOT attisdropped");
      assert.equal(remaining[0]?.count, 0n);
    });
  } finally {
    await db.$disconnect();
  }
});
