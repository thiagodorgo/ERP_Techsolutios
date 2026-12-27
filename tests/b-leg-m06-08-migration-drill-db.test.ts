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
import { toCustodyEventDto } from "../src/modules/impound/impound.dto.js";
import { CUSTODY_EVENT_TYPES, type CustodyEvent } from "../src/modules/impound/impound.types.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261214120000_add_auction_legacy_import_issue_codes";
const auctionCodes = [
  "AUC_EVENT_SEM_ORGANIZACAO",
  "AUC_EVENT_SEM_DATA",
  "AUC_CLASSIFICACAO_SEM_MAPA",
  "AUC_LOTE_SEM_EVENTO",
  "AUC_LOTE_SEM_PROCESSO",
  "AUC_DATA_DIVERGENTE",
  "AUC_IDENTIDADE_LEILOEIRO_DIVERGE",
  "AUC_BLOQUEIO_SEM_FUNDAMENTO",
  "AUC_LEILAO_DE_OUTRA_ORGANIZACAO",
] as const;
const oldCodes = [
  "DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE", "MISSING_MEDIA",
  "ORPHAN_PARENT", "UNKNOWN_CODE", "DUPLICATE_PERSON", "CREDENTIAL_REMOVED", "MONEY_UNEXPLAINED",
  "FIS_STATUS_UNKNOWN", "FIS_PROCESS_UNLINKED",
  "DOCUMENTO_INVALIDO", "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "PROCURADOR_SEM_DADOS",
  "CONDUTOR_PAPEL_AMBIGUO", "EMAIL_INVALIDO", "FONE_COM_TEXTO", "CONTA_BANCARIA_A_CONFIRMAR",
  "PESSOA_SEM_NOME", "TABELA_SEM_USO_NO_CODIGO", "MEDICAO_MISTURADA",
  "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06",
  "GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_EXTRA_UF", "GEOGRAPHIC_NAME_MISMATCH",
] as const;
// B-LEG-M05-05 F2 — o M05_E07 entra por último na mesma trava (migração 20261218010000).
const m05E07Codes = ["M05_E07"];
// B-CADASTROS-COMPLETOS (F12) — "falta dado obrigatório" entra por último (migração 20261225233000).
const f12Codes = ["hold_missing_criteria"];
// B-PATIO-FILIAL-OBRIGATORIA F2 — entra depois do M05_E07 (migração 20261226040100_add_patio_filial_issue_codes).
const patioFilialCodes = ["PATIO_FILIAL_DIVERGENTE"];
// B-LEG-M05-08b — seis códigos da projeção das apresentações antigas entram por último (migração 20261230120000).
const m05PresentationCodes = ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"];

function migrationSource(): string {
  const file = path.join(ROOT, "prisma/migrations", MIGRATION, "migration.sql");
  return existsSync(file) ? readFileSync(file, "utf8").replaceAll("\r\n", "\n") : "";
}

function migrationStatements(sql: string): string[] {
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  return executable.split(/;\s*\n/).map((part) => part.replace(/;\s*$/, "").trim())
    .filter((part) => part && !/^(BEGIN|COMMIT)$/i.test(part));
}

const checkSql = (codes: readonly string[]) =>
  `CHECK ("issue_code" IN (${codes.map((code) => `'${code}'`).join(", ")}))`;

test("T-01a catálogo TS contém os nove AUC_* e LEGACY_IMPORT com rótulo PT-BR", () => {
  assert.deepEqual([...LEGACY_IMPORT_ISSUE_CODES], [...oldCodes, ...auctionCodes, ...m05E07Codes, ...f12Codes, ...patioFilialCodes, ...m05PresentationCodes]);
  assert.equal(LEGACY_IMPORT_ISSUE_CODES.length, 49);
  assert.equal(CUSTODY_EVENT_TYPES.includes("LEGACY_IMPORT" as never), true);
  const now = new Date("2026-12-14T12:00:00.000Z");
  const dto = toCustodyEventDto({
    id: randomUUID(), tenantId: randomUUID(), processId: randomUUID(), seq: 1,
    type: "LEGACY_IMPORT", payload: {}, occurredAt: now, prevHash: "0", hash: "1", createdAt: now,
  } as unknown as CustodyEvent);
  assert.equal(dto.typeLabel, "Importação do legado");
});

test("T-01b migração é transacional, superset integral e documenta rollback", async () => {
  const sql = migrationSource();
  assert.ok(sql.length > 0, `migração ${MIGRATION} ausente`);
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  const statements = migrationStatements(sql);
  assert.equal(lines[0], "BEGIN;");
  assert.equal(lines.at(-1), "COMMIT;");
  assert.equal(statements.length, 2);
  assert.match(sql, /-- Rollback,/);
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME|DELETE)\b/i.test(executable), false);
  const migrationCodes = [...executable.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!);
  assert.deepEqual(migrationCodes, [...oldCodes, ...auctionCodes]);
  assert.equal(new Set(migrationCodes).size, 40);
  // Depois do deploy inteiro, a última migração que recria o CHECK é a do M05_E07 (20261218010000).
  assert.equal(await definition(), await expectedDefinition([...oldCodes, ...auctionCodes, ...m05E07Codes, ...f12Codes, ...patioFilialCodes, ...m05PresentationCodes]));
});

test("T-01c rollback volta a 31 códigos e reaplicação aceita os nove AUC_* sob papel sem bypass", async () => {
  const statements = migrationStatements(migrationSource());
  await db.$transaction([
    db.$executeRawUnsafe(statements[0]!),
    db.$executeRawUnsafe(`ALTER TABLE "legacy_import_issues" ADD CONSTRAINT "legacy_import_issues_issue_code_check" ${checkSql(oldCodes)}`),
  ]);
  assert.equal(await definition(), await expectedDefinition(oldCodes));
  await assert.rejects(insert(auctionCodes[0]), /check|23514/i);

  const oldDefinition = await definition();
  for (const prefix of [1, 2]) {
    await assert.rejects(db.$transaction([
      ...statements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
      db.$executeRawUnsafe(`SELECT * FROM d0608a_prefix_failure_${prefix}`),
    ]));
    assert.equal(await definition(), oldDefinition);
  }

  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
  for (const code of auctionCodes) await insert(code);
  await assert.rejects(insert("AUC_CODIGO_ESTRANHO"), /check|23514/i);
  assert.equal(await definition(), await expectedDefinition([...oldCodes, ...auctionCodes]));
});

test("T-01d segunda execução do deploy não aplica linha nova", () => {
  const output = execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, encoding: "utf8", timeout: 900_000,
  });
  assert.match(output, /No pending migrations to apply/i);
});

const sourceUrl = process.env.DATABASE_URL;
assert.ok(sourceUrl, "T-01 exige DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
let admin: ReturnType<typeof createPrismaClient>;
let db: ReturnType<typeof createPrismaClient>;
let role: EphemeralRole | undefined;
let databaseName: string;
let tenantId: string;
let batchId: string;
let drillUrl: string;
const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

before(async () => {
  admin = createPrismaClient(sourceUrl);
  databaseName = `d0608a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  drillUrl = url.toString();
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

async function definition() {
  const found = await db.$queryRawUnsafe<Array<{ definition: string }>>(
    `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
     WHERE t.relname='legacy_import_issues' AND c.conname='legacy_import_issues_issue_code_check'`,
  );
  assert.equal(found.length, 1);
  return found[0]!.definition.replace(/\s+/g, " ").trim();
}

async function expectedDefinition(codes: readonly string[]): Promise<string> {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE d0608a_expected (issue_code text CONSTRAINT legacy_import_issues_issue_code_check ${checkSql(codes)}) ON COMMIT DROP`,
    );
    const rows = await tx.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
       WHERE t.relname='d0608a_expected' AND c.conname='legacy_import_issues_issue_code_check'`,
    );
    assert.equal(rows.length, 1);
    return rows[0]!.definition.replace(/\s+/g, " ").trim();
  });
}
