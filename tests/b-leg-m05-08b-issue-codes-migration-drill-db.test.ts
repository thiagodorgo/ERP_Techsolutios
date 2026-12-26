// B-LEG-M05-08b — drill da recriação do CHECK com os seis códigos de espera da projeção das apresentações antigas
// (migração 20261230120000_add_m05_presentation_issue_codes). T-BD04: a constraint viva tem o texto inteiro
// aprovado (pg_get_constraintdef normalizado), nunca some(regex). Sessão NOSUPERUSER NOBYPASSRLS.
// NÃO MEDIDO localmente nesta rodada (sem Postgres próprio no braço); medido pelo backend-postgres do CI.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20261230120000_add_m05_presentation_issue_codes";
const PREVIOUS_MIGRATION = "20261226040100_add_patio_filial_issue_codes";
const NEW_CODES = ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"] as const;
const sql = readFileSync(path.join("prisma/migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
const statements = executable.split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
  .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
const codes = [...executable.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]!);
const previous = codes.filter((code) => !(NEW_CODES as readonly string[]).includes(code));

test("M05-08b T-BD04: constraint de issue codes tem texto inteiro aprovado", async () => {
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  assert.deepEqual([lines[0], lines.at(-1), statements.length], ["BEGIN;", "COMMIT;", 2]);
  assert.match(sql, /-- Rollback,/);
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME|DELETE)\b/i.test(executable), false);
  assert.deepEqual(codes, [...LEGACY_IMPORT_ISSUE_CODES], "a migração lista o catálogo inteiro, na ordem do catálogo");
  assert.deepEqual(codes.slice(-6), [...NEW_CODES], "os seis códigos novos entram por último");
  assert.deepEqual([codes.length, new Set(codes).size, previous.length], [49, 49, 43]);
  const recreations = readdirSync("prisma/migrations").sort().filter((name) => !name.endsWith(".toml") &&
    readFileSync(path.join("prisma/migrations", name, "migration.sql"), "utf8").split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("--")).join("\n")
      .includes('ADD CONSTRAINT "legacy_import_issues_issue_code_check"'));
  assert.equal(recreations.at(-1), MIGRATION);

  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "T-BD04 exige DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
  const admin = createPrismaClient(sourceUrl);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const databaseName = `m05_08b_codes_${suffix}`;
  const roleName = `m05_08b_codes_role_${suffix}`;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
    const url = new URL(sourceUrl);
    url.pathname = `/${databaseName}`;
    execFileSync(process.execPath, [createRequire(path.resolve("package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe", timeout: 900_000,
    });
    const drill = createPrismaClient(url.toString());
    db = drill;
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS`));
    await withRoleCatalogLock(drill, async (tx) => {
      await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
      await tx.$executeRawUnsafe(`GRANT INSERT, SELECT, UPDATE, DELETE ON legacy_import_issues TO "${roleName}"`);
    });
    const tenantId = (await drill.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", databaseName,
    ))[0]!.id;
    const batchId = (await drill.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantId,
    ))[0]!.id;
    const insert = (code: string) => drill.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
      await tx.$queryRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantId);
      await tx.$executeRawUnsafe(
        `INSERT INTO legacy_import_issues (tenant_id, import_batch_id, source_table, source_key_ref, issue_code, severity, reason)
         VALUES ($1::uuid, $2::uuid, 'veiculos_apresentar', $3, $4, 'blocking', 'synthetic_reason')`,
        tenantId, batchId, randomUUID(), code,
      );
    });
    const definition = async () => (await drill.$queryRawUnsafe<Array<{ definition: string }>>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'legacy_import_issues_issue_code_check'",
    ))[0]!.definition.replace(/\s+/g, " ").trim();
    const expectedDefinition = async (list: readonly string[]) => drill.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE m05_08b_expected (issue_code text CONSTRAINT legacy_import_issues_issue_code_check CHECK ("issue_code" IN (${list.map((code) => `'${code}'`).join(", ")}))) ON COMMIT DROP`,
      );
      const rows = await tx.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='m05_08b_expected' AND c.conname='legacy_import_issues_issue_code_check'`,
      );
      assert.equal(rows.length, 1);
      return rows[0]!.definition.replace(/\s+/g, " ").trim();
    });
    assert.deepEqual(await drill.$queryRawUnsafe(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", roleName,
    ), [{ rolsuper: false, rolbypassrls: false }]);

    const applied = await definition();
    assert.equal(applied, await expectedDefinition([...LEGACY_IMPORT_ISSUE_CODES]), "texto inteiro da constraint viva == catálogo de 49");
    for (const code of NEW_CODES) await insert(code);
    await assert.rejects(insert("M05_E14_NAO_EXISTE"), /23514|check constraint/);

    // Prefixo anterior (estado 20261226040100, 43 códigos): volta à definição anterior e os seis novos são recusados.
    await drill.$executeRawUnsafe("DELETE FROM legacy_import_issues");
    await drill.$transaction([
      drill.$executeRawUnsafe(statements[0]!),
      drill.$executeRawUnsafe(`ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (${previous.map((code) => `'${code}'`).join(", ")}))`),
    ]);
    const before = await definition();
    assert.equal(before, await expectedDefinition(previous), "texto inteiro do prefixo anterior == 43 códigos");
    for (const code of NEW_CODES) await assert.rejects(insert(code), /23514|check constraint/);

    // O arquivo íntegro reaplica (idempotente por recriação) e devolve o texto de 49.
    await drill.$transaction(statements.map((statement) => drill.$executeRawUnsafe(statement)));
    assert.equal(await definition(), applied);
    for (const code of NEW_CODES) await insert(code);
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`));
    await admin.$disconnect();
  }
});
