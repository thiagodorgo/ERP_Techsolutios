import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { discoverPostgresSuites } from "../scripts/discover-postgres-suites.mjs";
import { grantStatements } from "./helpers/migration-grant-statements.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const MIGRATION_NAME = "20261202000000_add_financial_institutions";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const SCHEMA_URL = new URL("../prisma/schema.prisma", import.meta.url);
const READ_KEYS = ["financial_institutions:read", "financial_institutions:manage"];

test("B-LEG-M12-07 M1: migração é transacional e concede as chaves aos papéis do bloco", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  for (const key of READ_KEYS) {
    assert.equal(sql.includes(`('${key}'`), true, `migração deve conter ${key}`);
  }
  assert.match(sql, /r\.key IN \('tenant_admin', 'manager', 'operator', 'field_dispatcher', 'technician', 'viewer', 'auditor', 'field_technician'\)/);
  assert.match(sql, /r\.key IN \('tenant_admin', 'manager', 'operator', 'field_dispatcher'\)/);
  for (const role of ["super_admin", "platform_admin", "finance", "inventory", "support"]) {
    assert.equal(sql.includes(`'${role}'`), false, `${role} não deve receber grant nesta migração`);
  }
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  // B-LEG-M12-07 — a unicidade sem diferenciar caixa é ATÔMICA no banco: índice único funcional lower(name)
  // com COALESCE(tenant_id) (o catálogo global NULL cai numa chave fixa). O precheck em APP dá o 409 amigável.
  assert.match(sql, /financial_institutions_tenant_id_name_key/);
  assert.match(sql, /lower\("name"\)/);
  assert.match(sql, /COALESCE\("tenant_id", '00000000-0000-0000-0000-000000000000'::uuid\)/);
  assert.match(
    sql,
    /CREATE INDEX "financial_institutions_tenant_id_name_idx"\s+ON "financial_institutions"\("tenant_id", "name"\)/,
    "a migração deve materializar o @@index([tenant_id, name]) do schema",
  );
  // B-LEG-M12-07 — vínculo do veículo financiado: coluna + FK composta tenant-first em impound_processes.
  assert.match(sql, /ALTER TABLE "impound_processes" ADD COLUMN "financial_institution_id" UUID/);
  assert.match(sql, /CONSTRAINT "impound_processes_tenant_id_financial_institution_id_fkey"/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "financial_institution_id"\)\s*\n\s*REFERENCES "financial_institutions"\("tenant_id", "id"\)/);
  assert.doesNotMatch(
    sql,
    /CREATE INDEX "impound_processes_tenant_id_financial_institution_id_idx"/,
    "a migração não deve criar índice ausente do schema canônico",
  );
  const schema = (await readFile(SCHEMA_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(
    schema,
    /financial_institution\s+FinancialInstitution\?\s+@relation\(fields: \[tenant_id, financial_institution_id\], references: \[tenant_id, id\], onDelete: Restrict\)/,
    "o schema canônico deve preservar a mesma FK tenant-first da migração",
  );
  assert.match(sql, /\nCOMMIT;\s*$/);
});

test("B-LEG-M12-07 M3: o drill de migração roda no job backend-postgres", () => {
  const selection = discoverPostgresSuites();
  assert.ok(selection.byDestination.postgres.includes("tests/financial-institutions-migration-drill-db.test.ts"));
});

test("B-LEG-M12-07 M2: catálogo PostgreSQL aplicado preserva a matriz de grants", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    // Os papéis globais do grant não existem no job `backend` (só `prisma migrate deploy`, sem seed); a
    // re-aplicação do corpo de grant da migração (INSERT ... SELECT FROM roles) precisa deles. Mesma trava
    // consultiva do provisionamento; idempotente. O DDL da mesma migração não é re-executado.
    for (const key of ["tenant_admin", "manager", "operator", "field_dispatcher", "technician", "viewer", "auditor", "field_technician"]) {
      await ensureSharedGlobalRole(db, { key });
    }
    await db.$transaction(grantStatements(MIGRATION_NAME).map((statement) => db.$executeRawUnsafe(statement)));

    const rows = await db.$queryRawUnsafe<Array<{ role: string; permission: string }>>(
      `SELECT r.key AS role, p.key AS permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL ORDER BY 1,2`,
      [...READ_KEYS],
    );
    const actual = new Set(rows.map((row) => `${row.role}:${row.permission}`));
    assert.equal(actual.has("manager:financial_institutions:read"), true);
    assert.equal(actual.has("operator:financial_institutions:manage"), true);
    assert.equal(actual.has("field_dispatcher:financial_institutions:manage"), true);
    assert.equal(actual.has("technician:financial_institutions:read"), true);
    assert.equal(actual.has("technician:financial_institutions:manage"), false);
    assert.equal(actual.has("finance:financial_institutions:read"), false);
  } finally {
    await db.$disconnect();
  }
});
