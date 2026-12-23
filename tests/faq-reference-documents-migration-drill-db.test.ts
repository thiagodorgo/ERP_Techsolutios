import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const MIGRATION_NAME = "20261201210000_add_faq_and_reference_documents";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);

test("B-LEG-M12-10 M1: migração é aditiva e transacional, cria as duas tabelas com RLS e concede as 4 permissões", async () => {
  const sql = (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  assert.equal(sql.includes('CREATE TABLE "faq_items"'), true);
  assert.equal(sql.includes('CREATE TABLE "reference_documents"'), true);
  assert.equal(sql.includes('ALTER TABLE "faq_items" ENABLE ROW LEVEL SECURITY'), true);
  assert.equal(sql.includes('ALTER TABLE "faq_items" FORCE ROW LEVEL SECURITY'), true);
  assert.equal(sql.includes('ALTER TABLE "reference_documents" ENABLE ROW LEVEL SECURITY'), true);
  assert.equal(sql.includes('ALTER TABLE "reference_documents" FORCE ROW LEVEL SECURITY'), true);
  assert.equal(sql.includes('CREATE POLICY "faq_items_tenant_isolation"'), true);
  assert.equal(sql.includes('CREATE POLICY "reference_documents_tenant_isolation"'), true);
  // Aditivo: nenhuma alteração de tabela existente (só ALTER nas duas tabelas novas).
  for (const match of sql.matchAll(/ALTER TABLE "([a-z_]+)"/g)) {
    assert.ok(["faq_items", "reference_documents"].includes(match[1]), `ALTER inesperado em ${match[1]}`);
  }
  // RBAC: as 4 permissões chegam por migração (produção não roda seed).
  for (const key of ["faq:read", "faq:manage", "screen:ajuda:duvidas", "screen:ajuda:manuais"]) {
    assert.equal(sql.includes(`('${key}', '`), true, `permissão ausente: ${key}`);
  }
  assert.equal(sql.includes("'faq:read', 'screen:ajuda:duvidas', 'screen:ajuda:manuais'"), true);
  assert.equal(sql.includes("'super_admin', 'tenant_admin', 'manager'"), true);
});

test("B-LEG-M12-10 M2: catálogo PostgreSQL aplicado tem as duas tabelas, RLS forçado e checks de tamanho", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const rels = await db.$queryRawUnsafe<Array<{ relname: string; rowsecurity: boolean; forcerowsecurity: boolean }>>(
      `SELECT c.relname, c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
         FROM pg_class c
        WHERE c.relname IN ('faq_items', 'reference_documents')
        ORDER BY c.relname`,
    );
    assert.deepEqual(
      rels.map((row) => [row.relname, row.rowsecurity, row.forcerowsecurity]),
      [
        ["faq_items", true, true],
        ["reference_documents", true, true],
      ],
    );

    const checks = await db.$queryRawUnsafe<Array<{ conname: string }>>(
      `SELECT conname
         FROM pg_constraint
        WHERE conrelid IN ('faq_items'::regclass, 'reference_documents'::regclass)
          AND contype = 'c'
        ORDER BY conname`,
    );
    const names = checks.map((row) => row.conname);
    for (const expected of [
      "faq_items_topic_chk",
      "faq_items_subject_chk",
      "faq_items_answer_chk",
      "reference_documents_title_chk",
      "reference_documents_version_chk",
      "reference_documents_archive_ref_chk",
    ]) {
      assert.equal(names.includes(expected), true, `check ausente: ${expected}`);
    }
  } finally {
    await db.$disconnect();
  }
});
