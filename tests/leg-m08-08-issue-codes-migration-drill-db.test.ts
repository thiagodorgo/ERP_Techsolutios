import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = readFileSync(path.join(ROOT, "prisma/migrations/20261205152000_add_party_import_issue_codes/migration.sql"), "utf8").replaceAll("\r\n", "\n");
const oldCodes = [
  "DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE", "MISSING_MEDIA",
  "ORPHAN_PARENT", "UNKNOWN_CODE", "DUPLICATE_PERSON", "CREDENTIAL_REMOVED", "MONEY_UNEXPLAINED",
  "FIS_STATUS_UNKNOWN", "FIS_PROCESS_UNLINKED",
];
const newCodes = [
  "DOCUMENTO_INVALIDO", "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "PROCURADOR_SEM_DADOS",
  "CONDUTOR_PAPEL_AMBIGUO", "EMAIL_INVALIDO", "FONE_COM_TEXTO",
  "CONTA_BANCARIA_A_CONFIRMAR", "PESSOA_SEM_NOME", "TABELA_SEM_USO_NO_CODIGO", "MEDICAO_MISTURADA",
];
const laterCodes = ["M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06"];
// B-LEG-M05-05 F2 — o M05_E07 entra por último na mesma trava (migração 20261218010000).
const m05E07Codes = ["M05_E07"];
// B-CADASTROS-COMPLETOS (F12) — "falta dado obrigatório" entra por último (migração 20261225233000).
const f12Codes = ["hold_missing_criteria"];
// B-PATIO-FILIAL-OBRIGATORIA F2 — entra depois do M05_E07 (migração 20261226040100_add_patio_filial_issue_codes).
const patioFilialCodes = ["PATIO_FILIAL_DIVERGENTE"];
// B-LEG-M05-08b — seis códigos da projeção das apresentações antigas entram por último (migração 20261230120000).
const m05PresentationCodes = ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"];
const geographicIssueCodes = ["GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_EXTRA_UF", "GEOGRAPHIC_NAME_MISMATCH"];
const auctionIssueCodes = ["AUC_EVENT_SEM_ORGANIZACAO", "AUC_EVENT_SEM_DATA", "AUC_CLASSIFICACAO_SEM_MAPA", "AUC_LOTE_SEM_EVENTO", "AUC_LOTE_SEM_PROCESSO", "AUC_DATA_DIVERGENTE", "AUC_IDENTIDADE_LEILOEIRO_DIVERGE", "AUC_BLOQUEIO_SEM_FUNDAMENTO", "AUC_LEILAO_DE_OUTRA_ORGANIZACAO"];
const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
const statements = executable.split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
  .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
const checkSql = (codes: readonly string[]) => `CHECK ("issue_code" IN (${codes.map((code) => `'${code}'`).join(", ")}))`;

test("T-M1 migração tem duas sentenças em BEGIN/COMMIT e rollback escrito", () => {
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(lines[0], "BEGIN;");
  assert.equal(lines.at(-1), "COMMIT;");
  assert.equal(statements.length, 2);
  assert.match(sql, /-- Rollback,/);
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME|DELETE)\b/i.test(executable), false);
  assert.equal(LEGACY_IMPORT_ISSUE_CODES.length, 49);
});

const sourceUrl = process.env.DATABASE_URL;
assert.ok(sourceUrl, "T-M2..T-M5 exigem DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
let admin: ReturnType<typeof createPrismaClient>;
let db: ReturnType<typeof createPrismaClient>;
let databaseName: string;
let roleName: string;
let tenantId: string;
let batchId: string;

async function definition() {
  const found = await db.$queryRawUnsafe<Array<{ definition: string }>>(
    `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='legacy_import_issues' AND c.conname='legacy_import_issues_issue_code_check'`,
  );
  assert.equal(found.length, 1);
  return found[0]!.definition.replace(/\s+/g, " ").trim();
}

before(async () => {
  admin = createPrismaClient(sourceUrl);
  databaseName = `d0808f1_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  const drillUrl = url.toString();
  const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000,
  });
  db = createPrismaClient(drillUrl);
  roleName = `d0808f1_role_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS`));
  await withRoleCatalogLock(db, async (tx) => {
    await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
    await tx.$executeRawUnsafe(`GRANT INSERT, SELECT ON legacy_import_issues TO "${roleName}"`);
  });
  const tenants = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, databaseName,
  );
  tenantId = tenants[0]!.id;
  const batches = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantId,
  );
  batchId = batches[0]!.id;
  await db.$transaction(statements.map((statement, index) => db.$executeRawUnsafe(
    index === 0 ? statement : `ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" ${checkSql(oldCodes)}`,
  )));
});

after(async () => {
  try {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE "${databaseName}"`);
  } finally {
    if (admin && roleName) {
      await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE "${roleName}"`));
    }
    await admin?.$disconnect();
  }
});

async function insert(code: string) {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
    await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, tenantId);
    await tx.$executeRawUnsafe(
      `INSERT INTO legacy_import_issues (tenant_id, import_batch_id, source_table, source_key_ref, issue_code, severity, reason)
       VALUES ($1::uuid, $2::uuid, 'synthetic', $3, $4, 'blocking', 'synthetic_reason')`,
      tenantId, batchId, randomUUID(), code,
    );
  });
}

test("T-M2 drill por prefixo preserva 12 códigos e aceita 10 novos por INSERT real", async () => {
  const oldDefinition = await definition();
  for (const code of oldCodes) await insert(code);
  await assert.rejects(insert(newCodes[0]!));
  for (const prefix of [1, 2]) {
    await assert.rejects(db.$transaction([
      ...statements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
      db.$executeRawUnsafe(`SELECT * FROM d0808f1_prefix_failure_${prefix}`),
    ]));
    assert.equal(await definition(), oldDefinition);
  }
  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
  for (const code of newCodes) await insert(code);
  const rows = await db.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*) AS count FROM legacy_import_issues WHERE tenant_id=$1::uuid`, tenantId);
  assert.equal(Number(rows[0]!.count), 22);
});

test("T-M3 pg_get_constraintdef coincide com o texto inteiro da lista de 28 códigos", async () => {
  assert.deepEqual([...LEGACY_IMPORT_ISSUE_CODES], [...oldCodes, ...newCodes, ...laterCodes, ...geographicIssueCodes, ...auctionIssueCodes, ...m05E07Codes, ...f12Codes, ...patioFilialCodes, ...m05PresentationCodes]);
  const actual = await definition();
  const expected = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE d0808f1_expected (issue_code text CONSTRAINT legacy_import_issues_issue_code_check ${checkSql([...oldCodes, ...newCodes])}) ON COMMIT DROP`);
    const rows = await tx.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='d0808f1_expected' AND c.conname='legacy_import_issues_issue_code_check'`,
    );
    assert.equal(rows.length, 1);
    return rows[0]!.definition.replace(/\s+/g, " ").trim();
  });
  assert.equal(actual, expected);
});

test("T-M5 RLS FORCE política e índices permanecem pelo nome", async () => {
  const role = await db.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1`, roleName,
  );
  assert.deepEqual(role, [{ rolsuper: false, rolbypassrls: false }]);
  const rows = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
    `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname='legacy_import_issues'`,
  );
  assert.deepEqual(rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
  const policies = await db.$queryRawUnsafe<Array<{ polname: string }>>(
    `SELECT polname FROM pg_policy WHERE polrelid='legacy_import_issues'::regclass`,
  );
  assert.deepEqual(policies.map((row) => row.polname), ["legacy_import_issues_tenant_isolation"]);
  const indexes = await db.$queryRawUnsafe<Array<{ indexname: string }>>(
    `SELECT indexname FROM pg_indexes WHERE tablename='legacy_import_issues' ORDER BY indexname`,
  );
  assert.deepEqual(indexes.map((row) => row.indexname), [
    "legacy_import_issues_origin_code_key", "legacy_import_issues_pkey",
    "legacy_import_issues_tenant_batch_state_idx", "legacy_import_issues_tenant_code_created_idx",
    "legacy_import_issues_tenant_id_id_key", "legacy_import_issues_tenant_severity_state_idx",
  ]);
  const visible = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
    await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, tenantId);
    return tx.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*) AS count FROM legacy_import_issues`);
  });
  assert.equal(Number(visible[0]!.count), 22);
  const hidden = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
    await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, randomUUID());
    return tx.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*) AS count FROM legacy_import_issues`);
  });
  assert.equal(Number(hidden[0]!.count), 0);
});

test("T-M4 rollback devolve 12 códigos sem perder linha antiga", async () => {
  await db.$executeRawUnsafe(`DELETE FROM legacy_import_issues WHERE issue_code = ANY($1::text[])`, newCodes);
  const beforeRows = await db.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*) AS count FROM legacy_import_issues`);
  await db.$transaction([
    db.$executeRawUnsafe(statements[0]!),
    db.$executeRawUnsafe(`ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" ${checkSql(oldCodes)}`),
  ]);
  const afterRows = await db.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*) AS count FROM legacy_import_issues`);
  assert.equal(afterRows[0]!.count, beforeRows[0]!.count);
  assert.equal(Number(afterRows[0]!.count), 12);
  await assert.rejects(insert(newCodes[0]!));
});
