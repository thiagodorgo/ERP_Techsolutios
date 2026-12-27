import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261213130000_add_m12_geographic_issue_codes";
const geographicCodes = ["GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_EXTRA_UF", "GEOGRAPHIC_NAME_MISMATCH"];
const auctionCodes = ["AUC_EVENT_SEM_ORGANIZACAO", "AUC_EVENT_SEM_DATA", "AUC_CLASSIFICACAO_SEM_MAPA", "AUC_LOTE_SEM_EVENTO", "AUC_LOTE_SEM_PROCESSO", "AUC_DATA_DIVERGENTE", "AUC_IDENTIDADE_LEILOEIRO_DIVERGE", "AUC_BLOQUEIO_SEM_FUNDAMENTO", "AUC_LEILAO_DE_OUTRA_ORGANIZACAO"];
// B-LEG-M05-05 F2 — o M05_E07 entra depois da migração de leilão; a trava da migração geográfica
// (31 códigos) não o conhece. `preAuctionCodes` exclui ambos para representar a lista da época.
const m05E07Codes = ["M05_E07"];
// B-CADASTROS-COMPLETOS (F12) — "falta dado obrigatório" entra por último (migração 20261225233000).
const f12Codes = ["hold_missing_criteria"];
// B-PATIO-FILIAL-OBRIGATORIA F2 — entra depois do M05_E07 (migração 20261226040100_add_patio_filial_issue_codes).
const patioFilialCodes = ["PATIO_FILIAL_DIVERGENTE"];
// B-LEG-M05-08b — seis códigos da projeção das apresentações antigas entram por último (migração 20261230120000).
const m05PresentationCodes = ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"];
const preAuctionCodes = LEGACY_IMPORT_ISSUE_CODES.filter((code) => !auctionCodes.includes(code) && !m05E07Codes.includes(code) && !f12Codes.includes(code) && !patioFilialCodes.includes(code) && !m05PresentationCodes.includes(code));

function migrationSource(): string {
  const file = path.join(ROOT, "prisma/migrations", MIGRATION, "migration.sql");
  return existsSync(file) ? readFileSync(file, "utf8").replaceAll("\r\n", "\n") : "";
}

const checkSql = (codes: readonly string[]) => `CHECK ("issue_code" IN (${codes.map((code) => `'${code}'`).join(", ")}))`;

test("T-R1854-G1-01 migração transacional recria o CHECK com nome exato e os 31 códigos integrais", async () => {
  const sql = migrationSource();
  assert.equal(await definition(), await expectedDefinition([...LEGACY_IMPORT_ISSUE_CODES]));
  assert.ok(sql.length > 0, `migração ${MIGRATION} ausente`);
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const statements = executable.split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
    .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(lines[0], "BEGIN;");
  assert.equal(lines.at(-1), "COMMIT;");
  assert.equal(statements.length, 2);
  assert.match(sql, /-- Rollback,/);
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME|DELETE)\b/i.test(executable), false);
  assert.ok(statements.some((statement) => statement.includes('DROP CONSTRAINT "legacy_import_issues_issue_code_check"')), "a migração remove a trava atual");
  assert.ok(statements.some((statement) => statement.includes('ADD CONSTRAINT "legacy_import_issues_issue_code_check"')), "a migração recria a trava");
  const migrationCodes = [...executable.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!);
  assert.deepEqual(migrationCodes, [...preAuctionCodes]);
  assert.equal(new Set(migrationCodes).size, 31);
  assert.equal(LEGACY_IMPORT_ISSUE_CODES.length, 49);

  const oldDefinition = await definition();
  for (const prefix of [1, 2]) {
    await assert.rejects(db.$transaction([
      ...statements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
      db.$executeRawUnsafe(`SELECT * FROM d1201_geographic_prefix_failure_${prefix}`),
    ]));
    assert.equal(await definition(), oldDefinition, `o prefixo ${prefix} não pode deixar a trava semirrepostas`);
  }
  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
  assert.equal(await definition(), await expectedDefinition([...preAuctionCodes]));
});

test("T-R1854-G1-02 os três códigos geográficos inserem sob papel efêmero e código fora da lista recebe 23514", async () => {
  for (const code of geographicCodes) await insert(code);
  const rows = await db.$queryRawUnsafe<Array<{ count: bigint }>>(
    `SELECT count(*) AS count FROM legacy_import_issues WHERE tenant_id=$1::uuid AND issue_code = ANY($2::text[])`,
    tenantId, geographicCodes,
  );
  assert.equal(Number(rows[0]!.count), geographicCodes.length);
  await assert.rejects(insert("GEOGRAPHIC_NAME_UNKNOWN"), /check|23514/i);
});

const sourceUrl = process.env.DATABASE_URL;
assert.ok(sourceUrl, "T-R1854-G1-01/02 exigem DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
let admin: ReturnType<typeof createPrismaClient>;
let db: ReturnType<typeof createPrismaClient>;
let role: EphemeralRole | undefined;
let databaseName: string;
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
  databaseName = `d1201a0_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  const drillUrl = url.toString();
  const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000,
  });
  db = createPrismaClient(drillUrl);
  role = await createEphemeralRole(db, drillUrl);
  const tenants = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, databaseName,
  );
  tenantId = tenants[0]!.id;
  const batches = await db.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
     VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'organization') RETURNING id`, tenantId,
  );
  batchId = batches[0]!.id;
});

after(async () => {
  try {
    await role?.drop();
  } finally {
    try {
      await db?.$disconnect();
      if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE "${databaseName}"`);
    } finally {
      await admin?.$disconnect();
    }
  }
});

async function insert(code: string) {
  assert.ok(role, "papel efêmero ausente");
  await role.client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, tenantId);
    await tx.$executeRawUnsafe(
      `INSERT INTO legacy_import_issues (tenant_id, import_batch_id, source_table, source_key_ref, issue_code, severity, reason)
       VALUES ($1::uuid, $2::uuid, 'synthetic', $3, $4, 'blocking', 'synthetic_reason')`,
      tenantId, batchId, randomUUID(), code,
    );
  });
}

async function expectedDefinition(codes: readonly string[]): Promise<string> {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE d1201a0_expected (issue_code text CONSTRAINT legacy_import_issues_issue_code_check ${checkSql(codes)}) ON COMMIT DROP`);
    const rows = await tx.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname='d1201a0_expected' AND c.conname='legacy_import_issues_issue_code_check'`,
    );
    assert.equal(rows.length, 1);
    return rows[0]!.definition.replace(/\s+/g, " ").trim();
  });
}
