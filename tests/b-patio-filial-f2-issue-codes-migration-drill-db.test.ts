// B-PATIO-FILIAL-OBRIGATORIA F2 — drill da recriação do CHECK com PATIO_FILIAL_DIVERGENTE
// (migração 20261226040100_add_patio_filial_issue_codes).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20261226040100_add_patio_filial_issue_codes";
const sql = readFileSync(path.join("prisma/migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const M05_PRESENTATION_MIGRATION = "20261230120000_add_m05_presentation_issue_codes";
const semComentarios = (text: string) => text.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
const separar = (text: string) => text.split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
  .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
const sentencas = (name: string) =>
  separar(semComentarios(readFileSync(path.join("prisma/migrations", name, "migration.sql"), "utf8").replaceAll("\r\n", "\n")));
const executable = semComentarios(sql);
const statements = separar(executable);
const codes = [...executable.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]!);
const previous = codes.filter((code) => code !== "PATIO_FILIAL_DIVERGENTE");
// B-LEG-M05-08b — seis códigos da projeção das apresentações antigas entram por último (migração 20261230120000).
const m05PresentationCodes = ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"];

test("T-F2-01 · CA-07/CA-08 · a migração aceita PATIO_FILIAL_DIVERGENTE e só a do M05-08b recria o CHECK depois dela", async () => {
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  assert.deepEqual([lines[0], lines.at(-1), statements.length], ["BEGIN;", "COMMIT;", 2]);
  assert.deepEqual([...codes, ...m05PresentationCodes], [...LEGACY_IMPORT_ISSUE_CODES]);
  assert.equal(codes.at(-1), "PATIO_FILIAL_DIVERGENTE");
  assert.deepEqual([codes.length, new Set(codes).size, previous.length], [43, 43, 42]);
  const recreations = readdirSync("prisma/migrations").sort().filter((name) => !name.endsWith(".toml") &&
    readFileSync(path.join("prisma/migrations", name, "migration.sql"), "utf8").split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("--")).join("\n")
      .includes('ADD CONSTRAINT "legacy_import_issues_issue_code_check"'));
  assert.deepEqual(recreations.slice(-2), [MIGRATION, M05_PRESENTATION_MIGRATION]);

  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "T-F2-01 exige DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
  const admin = createPrismaClient(sourceUrl);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const databaseName = `f2_codes_${suffix}`;
  const roleName = `f2_codes_role_${suffix}`;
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
      await tx.$executeRawUnsafe(`GRANT INSERT, SELECT ON legacy_import_issues TO "${roleName}"`);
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
         VALUES ($1::uuid, $2::uuid, 'synthetic', $3, $4, 'blocking', 'synthetic_reason')`,
        tenantId, batchId, randomUUID(), code,
      );
    });
    const definition = async () => (await drill.$queryRawUnsafe<Array<{ definition: string }>>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'legacy_import_issues_issue_code_check'",
    ))[0]!.definition;
    assert.deepEqual(await drill.$queryRawUnsafe(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", roleName,
    ), [{ rolsuper: false, rolbypassrls: false }]);

    const applied = await definition();
    await insert("PATIO_FILIAL_DIVERGENTE");
    await assert.rejects(insert("PATIO_F2_INEXISTENTE"), /23514|check constraint/);

    // Volta à definição anterior e injeta a falha depois da 1ª sentença: a anterior fica.
    await drill.$executeRawUnsafe("DELETE FROM legacy_import_issues");
    await drill.$transaction([
      drill.$executeRawUnsafe(statements[0]!),
      drill.$executeRawUnsafe(`ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK ("issue_code" IN (${previous.map((code) => `'${code}'`).join(", ")}))`),
    ]);
    const before = await definition();
    await assert.rejects(insert("PATIO_FILIAL_DIVERGENTE"), /23514|check constraint/);
    await assert.rejects(drill.$transaction([
      drill.$executeRawUnsafe(statements[0]!),
      drill.$executeRawUnsafe("SELECT * FROM f2_falha_injetada"),
    ]));
    assert.equal(await definition(), before);
    await drill.$transaction(statements.map((statement) => drill.$executeRawUnsafe(statement)));
    await insert("PATIO_FILIAL_DIVERGENTE");
    await assert.rejects(insert(m05PresentationCodes[0]!), /23514|check constraint/);
    // A recriação seguinte (B-LEG-M05-08b) por cima desta devolve a definição aplicada, byte a byte.
    await drill.$transaction(sentencas(M05_PRESENTATION_MIGRATION).map((statement) => drill.$executeRawUnsafe(statement)));
    assert.equal(await definition(), applied);

    // Drill por prefixo da vinculação (20261226040000_legacy_import_tenant_branch_binding): falha injetada depois
    // de cada corte dentro da transação não deixa tabela; o arquivo íntegro reaplica.
    const binding = readFileSync("prisma/migrations/20261226040000_legacy_import_tenant_branch_binding/migration.sql", "utf8")
      .replaceAll("\r\n", "\n");
    const exists = async () => (await drill.$queryRawUnsafe<Array<{ found: string | null }>>(
      "SELECT to_regclass('legacy_import_tenant_branch_bindings')::text AS found",
    ))[0]!.found !== null;
    const run = async (text: string) => {
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      try { await client.query(text); } finally { await client.end(); }
    };
    await drill.$executeRawUnsafe('DROP TABLE "legacy_import_tenant_branch_bindings"');
    for (const cut of ['ALTER TABLE "legacy_import_tenant_branch_bindings"\n', "-- Detector:", "COMMIT;\n"]) {
      const at = binding.lastIndexOf(cut);
      assert.ok(at > 0, cut);
      await assert.rejects(run(`${binding.slice(0, at)}SELECT * FROM f2_falha_injetada;\n${binding.slice(at)}`), /f2_falha_injetada/);
      assert.equal(await exists(), false, cut);
    }
    await run(binding);
    assert.equal(await exists(), true);
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`));
    await admin.$disconnect();
  }
});
