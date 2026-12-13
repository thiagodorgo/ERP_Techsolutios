import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261213120000_add_financial_entry_history_category";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

test("T-10 migração do histórico bancário é aditiva, transacional e sem tocar em linhas antigas", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  assert.match(sql, /ALTER TABLE "financial_entries" ADD COLUMN "financial_category_id" uuid;/);
  assert.match(sql, /ADD CONSTRAINT "financial_entries_financial_category_id_fkey"\s+FOREIGN KEY \("financial_category_id"\) REFERENCES "financial_categories"\("id"\) ON DELETE RESTRICT ON UPDATE CASCADE;/);
  assert.match(sql, /CREATE INDEX "financial_entries_tenant_id_financial_category_id_idx"\s+ON "financial_entries" \("tenant_id", "financial_category_id"\);/);
  assert.doesNotMatch(sql, /NOT NULL/i, "coluna nova não pode obrigar valor nas linhas antigas");
  assert.doesNotMatch(sql, /\bDROP\b/i);
  assert.doesNotMatch(sql, /\bALTER COLUMN\b/i);
  assert.doesNotMatch(sql, /(?<!ON\s)\bUPDATE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  for (const name of ["T-11", "T-12", "T-13", "T-14"]) {
    test(`${name} exige DATABASE_URL e um banco migrado`, { skip: "Defina DATABASE_URL para a parte -db." }, () => {});
  }
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const withAdmin = async (run: (admin: Awaited<ReturnType<typeof createAdmin>>) => Promise<void>) => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    try {
      await run(admin);
    } finally {
      await admin.$disconnect();
    }
  };
  async function createAdmin() {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    return createPrismaClient(connectionString);
  }

  test("T-11 drill por prefixo aplica a migração e confirma coluna anulável", async () => {
    await withAdmin(async (admin) => {
      const migration = await admin.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
        MIGRATION,
      );
      assert.equal(migration[0]?.n, 1, "a migração nova precisa constar como finalizada");
      const columns = await admin.$queryRawUnsafe<{ data_type: string; is_nullable: string }[]>(
        `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'financial_entries' AND column_name = 'financial_category_id'`,
      );
      assert.deepEqual(columns, [{ data_type: "uuid", is_nullable: "YES" }]);
    });
  });

  test("T-12 pg_constraint: nome exato e definição RESTRICT normalizada", async () => {
    await withAdmin(async (admin) => {
      const rows = await admin.$queryRawUnsafe<{ conname: string; contype: string; def: string }[]>(
        `SELECT conname, contype::text AS contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'financial_entries_financial_category_id_fkey'`,
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].conname, "financial_entries_financial_category_id_fkey");
      assert.equal(rows[0].contype, "f");
      assert.equal(
        normalize(rows[0].def),
        "FOREIGN KEY (financial_category_id) REFERENCES financial_categories(id) ON UPDATE CASCADE ON DELETE RESTRICT",
      );
    });
  });

  test("T-13 pg_indexes: nome exato e indexdef integral normalizado", async () => {
    await withAdmin(async (admin) => {
      const rows = await admin.$queryRawUnsafe<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'financial_entries_tenant_id_financial_category_id_idx'`,
      );
      assert.equal(rows.length, 1);
      assert.equal(
        normalize(rows[0].indexdef),
        "CREATE INDEX financial_entries_tenant_id_financial_category_id_idx ON public.financial_entries USING btree (tenant_id, financial_category_id)",
      );
    });
  });

  test("T-14 linhas antigas sobrevivem e são lidas com financial_category_id null", async () => {
    await withAdmin(async (admin) => {
      const { withTenantRls } = await import("../src/database/rls.js");
      const marca = randomUUID().slice(0, 8);
      const tenant = await admin.tenant.create({ data: { name: `M12-08H ${marca}`, slug: `m12-08h-${marca}` } });
      try {
        await withTenantRls(admin, tenant.id, async (tx) => {
          const account = await tx.financialAccount.create({
            data: { tenant_id: tenant.id, name: `Conta ${marca}`, kind: "cash", currency: "BRL", is_active: true },
          });
          await tx.financialEntry.create({
            data: {
              tenant_id: tenant.id,
              account_id: account.id,
              direction: "in",
              amount: 1,
              currency: "BRL",
              payment_method: "pix",
              occurred_at: new Date(),
              competencia: "2026-12",
            },
          });
        });
        await withTenantRls(admin, tenant.id, async (tx) => {
          const entries = await tx.financialEntry.findMany({ where: { tenant_id: tenant.id } });
          assert.equal(entries.length, 1);
          assert.equal(entries[0].financial_category_id, null);
        });
      } finally {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM financial_entries WHERE tenant_id = $1::uuid", tenant.id);
          await tx.$executeRawUnsafe("DELETE FROM financial_accounts WHERE tenant_id = $1::uuid", tenant.id);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenant.id);
        });
      }
    });
  });
}
