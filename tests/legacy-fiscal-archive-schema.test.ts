// B-LEG-M07-08 — o arquivo fiscal entra no registro do M14 sem mexer no censo fechado dele, exige a chave
// financeira na leitura e ganha os códigos de espera FIS_* na mesma trava de domínio do banco.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  assertLegacyArchiveProjection,
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LegacyArchiveProjectionError,
  payloadSchemaVersion,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FINANCIAL_LEGACY_SOURCES, parseLegacyArchiveFilters } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { compileLegacyFiscalColumnPlan, LEGACY_FISCAL_ARCHIVE_TABLES } from "../src/modules/legacy-import/importers/fiscal-documents.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { FakeLegacyArchiveRepository, TENANT_A, USER_FINANCE, memoryApprovalService } from "./legacy-archive-test-support.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261204140000_add_fiscal_archive_issue_codes";
const migrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const partyMigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261205152000_add_party_import_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const m05MigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261211090000_add_m05_legacy_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const geoMigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261213130000_add_m12_geographic_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const aucMigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261214120000_add_auction_legacy_import_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const f12MigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261225233000_add_cadastros_completos_f12", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const m05E07MigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261219224711_add_m05_e07_missing_payout_profile", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const patioFilialMigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261226040100_add_patio_filial_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const m05PresentationMigrationSql = readFileSync(path.join(ROOT, "prisma", "migrations", "20261230120000_add_m05_presentation_issue_codes", "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const expectedSchema = readFileSync(path.join(ROOT, "docs", "migracao-legado", "esquema-esperado.csv"), "utf8").replaceAll("\r\n", "\n").trim().split("\n").slice(1);

test("B-LEG-M07-08 E1: as três tabelas fiscais têm versão própria e cobrem exatamente as colunas do esquema esperado", () => {
  for (const table of LEGACY_FISCAL_ARCHIVE_TABLES) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
    assert.equal(schema.version, `${table}@1`);
    assert.equal(payloadSchemaVersion(table), `${table}@1`);
    const expected = expectedSchema.filter((line) => line.startsWith(`${table};`)).map((line) => line.split(";")[1]!).sort();
    const classified = [...schema.payloadFields, ...schema.attachmentFields, ...schema.redactedFields, ...schema.structureFields].sort();
    assert.deepEqual(classified, expected, `colunas de ${table}`);
    assert.equal(new Set(classified).size, classified.length, "nenhuma coluna classificada duas vezes");
  }
  assert.equal(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.tabela_servicos.structureOnly, true);
  assert.equal(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.documentos_fiscais.structureOnly, false);
});

test("B-LEG-M07-08 E2: o censo fechado do M14 continua com 330 colunas em 27 tabelas", () => {
  const inventory: readonly LegacyColumnInventoryRow[] = readFileSync(path.join(ROOT, "docs", "migracao-legado", "inventario-esquema-m14.csv"), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
  const plan = compileLegacyColumnPlan(inventory);
  assert.equal(plan.length, 330);
  assert.equal(new Set(plan.map((item) => item.table)).size, 27);
  for (const table of LEGACY_FISCAL_ARCHIVE_TABLES) {
    assert.equal(plan.some((item) => item.table === table), false, `${table} não pertence ao censo do M14`);
  }
  // O registro cresce com outros módulos; o censo fechado do M14 é definido pelo próprio
  // inventário M14, não por uma lista manual de tudo que deve ser excluído dele.
  const m14Tables = new Set(plan.map((item) => item.table));
  const m14Schemas = Object.entries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS).filter(([table]) => m14Tables.has(table));
  assert.equal(m14Schemas.length, 27);
});

test("B-LEG-M07-08 E3: a correspondência do plano fiscal é a do inventário canônico (df_id, df_id_veic, empresa, setor, pátio, uop, nome)", () => {
  const plan = compileLegacyFiscalColumnPlan();
  const correspondence = plan.filter((item) => item.destination === "record_map").map((item) => item.itemId).sort();
  assert.deepEqual(correspondence, [
    "documentos_fiscais.df_empresa",
    "documentos_fiscais.df_id",
    "documentos_fiscais.df_id_veic",
    "documentos_fiscais.df_nome",
    "documentos_fiscais.df_patio",
    "documentos_fiscais.df_setor",
    "documentos_fiscais.df_uop",
  ]);
  assert.equal(plan.find((item) => item.itemId === "documentos_fiscais.df_json")!.destination, "historical_record");
  assert.equal(plan.find((item) => item.itemId === "documentos_fiscais.df_delegacia")!.destination, "historical_record");
  assert.equal(plan.find((item) => item.itemId === "unid_fed.uf_aliqinterna")!.destination, "historical_record");
});

test("B-LEG-M07-08 P1: leitura do arquivo fiscal exige legacy_archive:read_financial", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const operator: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["operator"], permissions: ROLE_PERMISSIONS.operator, explicitPermissions: false };
  for (const sourceTable of LEGACY_FISCAL_ARCHIVE_TABLES) {
    assert.ok(FINANCIAL_LEGACY_SOURCES.includes(sourceTable));
    await assert.rejects(
      service.list(operator, { screen: "yard", sourceTable, limit: 50 }),
      (error: unknown) => error instanceof LegacyArchiveError && error.reason === "financial_permission_required",
    );
  }
  assert.deepEqual(repository.calls, []);
  assert.ok(ROLE_PERMISSIONS.manager.includes("legacy_archive:read_financial"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("legacy_archive:read_financial"));
});

test("B-LEG-M07-08 P2: a tela do arquivo aceita as três fontes no recorte do pátio e recusa fora dele", () => {
  for (const sourceTable of LEGACY_FISCAL_ARCHIVE_TABLES) {
    const filters = parseLegacyArchiveFilters({ screen: "yard", source_table: sourceTable });
    assert.equal(filters.sourceTable, sourceTable);
  }
  const reason = (expected: string) => (error: unknown) => (error as { reason?: string }).reason === expected;
  assert.throws(() => parseLegacyArchiveFilters({ screen: "people", source_table: "documentos_fiscais" }), reason("source_not_allowed_for_screen"));
  assert.throws(() => parseLegacyArchiveFilters({ screen: "yard", source_table: "nao_existe" }), reason("source_table_invalid"));
});

test("B-LEG-M07-08 E4: a projeção do arquivo fiscal recusa credencial e base64 em qualquer nível", () => {
  assert.doesNotThrow(() => assertLegacyArchiveProjection("documentos_fiscais", { df_id: 1, df_status: "Confirmada", df_json: "{\"numero\":\"100\"}" }));
  assert.throws(() => assertLegacyArchiveProjection("documentos_fiscais", { df_json: "{\"token\":\"segredo-sintetico\"}" }), LegacyArchiveProjectionError);
  assert.throws(
    () => assertLegacyArchiveProjection("documentos_fiscais", { df_json: "/9j/4AAQSkZJRgABQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB" }),
    LegacyArchiveProjectionError,
  );
  assert.throws(() => assertLegacyArchiveProjection("documentos_fiscais", { df_inexistente: "1" }), LegacyArchiveProjectionError);
});

test("B-LEG-M07-08 E5: espera fiscal FIS_* entra no catálogo e na trava do banco sem tirar código nenhum", () => {
  assert.ok(LEGACY_IMPORT_ISSUE_CODES.includes("FIS_STATUS_UNKNOWN"));
  assert.ok(LEGACY_IMPORT_ISSUE_CODES.includes("FIS_PROCESS_UNLINKED"));
  const executable = migrationSql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  const body = executable.join("\n");
  const list = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(body);
  assert.ok(list, "o CHECK de códigos é recriado com a lista explícita");
  const codes = [...list![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.deepEqual(codes, [
    "DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE", "MISSING_MEDIA",
    "ORPHAN_PARENT", "UNKNOWN_CODE", "DUPLICATE_PERSON", "CREDENTIAL_REMOVED", "MONEY_UNEXPLAINED",
    "FIS_STATUS_UNKNOWN", "FIS_PROCESS_UNLINKED",
  ].sort(), "os 10 códigos do M14 continuam aceitos e os 2 FIS_* entram");
  const partyExecutable = partyMigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const partyList = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(partyExecutable);
  assert.ok(partyList, "a migração M08 recria o CHECK com lista completa");
  const allCodes = [...partyList![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  const newCodes = allCodes.filter((code) => !codes.includes(code));
  assert.deepEqual(newCodes, [
    "DOCUMENTO_INVALIDO", "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "PROCURADOR_SEM_DADOS",
    "CONDUTOR_PAPEL_AMBIGUO", "EMAIL_INVALIDO", "FONE_COM_TEXTO", "CONTA_BANCARIA_A_CONFIRMAR",
    "PESSOA_SEM_NOME", "TABELA_SEM_USO_NO_CODIGO", "MEDICAO_MISTURADA",
  ].sort(), "a migração M08 acrescenta exatamente dez códigos");
  const m05Executable = m05MigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const m05Lines = m05Executable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(m05Lines[0], "BEGIN;");
  assert.equal(m05Lines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(m05Executable), false);
  const m05List = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(m05Executable);
  assert.ok(m05List, "a migração M05 recria o CHECK com lista completa");
  const m05Codes = [...m05List![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(m05Codes.length, 28);
  assert.equal(new Set(m05Codes).size, 28);
  assert.deepEqual(m05Codes.filter((code) => !allCodes.includes(code)), [
    "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06",
  ]);
  assert.deepEqual(allCodes.filter((code) => !m05Codes.includes(code)), []);
  const geoExecutable = geoMigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const geoLines = geoExecutable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(geoLines[0], "BEGIN;");
  assert.equal(geoLines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(geoExecutable), false);
  const geoList = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(geoExecutable);
  assert.ok(geoList, "a migração M12-01a0 recria o CHECK com lista completa");
  const geoCodes = [...geoList![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(geoCodes.length, 31);
  assert.equal(new Set(geoCodes).size, 31);
  assert.deepEqual(geoCodes.filter((code) => !m05Codes.includes(code)), [
    "GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_EXTRA_UF", "GEOGRAPHIC_NAME_MISMATCH",
  ]);
  assert.deepEqual(m05Codes.filter((code) => !geoCodes.includes(code)), []);
  const aucExecutable = aucMigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const aucLines = aucExecutable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(aucLines[0], "BEGIN;");
  assert.equal(aucLines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(aucExecutable), false);
  const aucList = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(aucExecutable);
  assert.ok(aucList, "a migração 08a recria o CHECK com lista completa");
  const aucCodes = [...aucList![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(aucCodes.length, 40);
  assert.equal(new Set(aucCodes).size, 40);
  assert.deepEqual(aucCodes.filter((code) => !geoCodes.includes(code)), [
    "AUC_BLOQUEIO_SEM_FUNDAMENTO", "AUC_CLASSIFICACAO_SEM_MAPA", "AUC_DATA_DIVERGENTE",
    "AUC_EVENT_SEM_DATA", "AUC_EVENT_SEM_ORGANIZACAO", "AUC_IDENTIDADE_LEILOEIRO_DIVERGE",
    "AUC_LEILAO_DE_OUTRA_ORGANIZACAO", "AUC_LOTE_SEM_EVENTO", "AUC_LOTE_SEM_PROCESSO",
  ], "a migração 08a acrescenta exatamente nove códigos de leilão");
  assert.deepEqual(geoCodes.filter((code) => !aucCodes.includes(code)), []);
  const m05E07Executable = m05E07MigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const m05E07Lines = m05E07Executable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(m05E07Lines[0], "BEGIN;");
  assert.equal(m05E07Lines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(m05E07Executable), false);
  const m05E07List = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(m05E07Executable);
  assert.ok(m05E07List, "a migração 20261218010000 recria o CHECK com lista completa");
  const m05E07Codes = [...m05E07List![1]!.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(m05E07Codes.length, 41);
  assert.equal(new Set(m05E07Codes).size, 41);
  assert.deepEqual(m05E07Codes.filter((code) => !aucCodes.includes(code)), ["M05_E07"], "a migração M05_E07 acrescenta exatamente um código de perfil de repasse ausente");
  assert.deepEqual(aucCodes.filter((code) => !m05E07Codes.includes(code)), []);
  const f12List = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(
    f12MigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n"),
  );
  assert.ok(f12List, "a migração 20261225233000 recria o CHECK com lista completa");
  const f12Codes = [...f12List![1]!.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.deepEqual(f12Codes.filter((code) => !m05E07Codes.includes(code)), ["hold_missing_criteria"]);
  assert.deepEqual(m05E07Codes.filter((code) => !f12Codes.includes(code)), []);
  const patioFilialExecutable = patioFilialMigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const patioFilialLines = patioFilialExecutable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(patioFilialLines[0], "BEGIN;");
  assert.equal(patioFilialLines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(patioFilialExecutable), false);
  const patioFilialList = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(patioFilialExecutable);
  assert.ok(patioFilialList, "a migração do pátio recria o CHECK com lista completa");
  const patioFilialCodes = [...patioFilialList![1]!.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(patioFilialCodes.length, 43);
  assert.equal(new Set(patioFilialCodes).size, 43);
  assert.deepEqual(patioFilialCodes.filter((code) => !f12Codes.includes(code)), ["PATIO_FILIAL_DIVERGENTE"]);
  assert.deepEqual(f12Codes.filter((code) => !patioFilialCodes.includes(code)), []);
  const m05PresentationExecutable = m05PresentationMigrationSql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  const m05PresentationLines = m05PresentationExecutable.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(m05PresentationLines[0], "BEGIN;");
  assert.equal(m05PresentationLines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(m05PresentationExecutable), false);
  const m05PresentationList = /ADD CONSTRAINT "legacy_import_issues_issue_code_check" CHECK \("issue_code" IN \(([^)]*)\)\)/.exec(m05PresentationExecutable);
  assert.ok(m05PresentationList, "a migração 20261230120000 recria o CHECK com lista completa");
  const m05PresentationCodes = [...m05PresentationList![1]!.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]!).sort();
  assert.equal(m05PresentationCodes.length, 49);
  assert.equal(new Set(m05PresentationCodes).size, 49);
  assert.deepEqual(
    m05PresentationCodes.filter((code) => !patioFilialCodes.includes(code)),
    ["M05_E08", "M05_E09", "M05_E10", "M05_E11", "M05_E12", "M05_E13"],
    "a migração 08b acrescenta exatamente os seis códigos de espera da projeção das apresentações",
  );
  assert.deepEqual(patioFilialCodes.filter((code) => !m05PresentationCodes.includes(code)), []);
  assert.deepEqual([...LEGACY_IMPORT_ISSUE_CODES].sort(), m05PresentationCodes, "o catálogo equivale à união cumulativa das migrações");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(migrationSql), false);
  assert.match(migrationSql, /ADD CONSTRAINT "legacy_import_issues_issue_code_check"/);
});
