/** Adaptador estreito para o executor autenticado, sem conexão global nem leitura de segredos. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Com rehearsal, devolve somente o diagnóstico agregado da extração.
 * O M02 integral recebe data civil e cópia privada normalizada, vinculadas ao pacote aprovado.
 * No corte, o recibo é opcional em pacotes antigos; sem ele a projeção F6 recebe provas ausentes e para.
 */
export async function loadLegacySnapshot(service, actor, input, receiptPath, { rehearsal = false, m02 } = {}) {
  if (!service || typeof service.run !== "function") throw new Error("legacy_load_service_required");

  const archiveProjection = input.m03Projection;
  if (rehearsal || archiveProjection) {
    const { assertLegacyImportAuthorized } = await import("../../src/modules/legacy-import/legacy-import.service.js");
    assertLegacyImportAuthorized(actor, input.tenantId);
    if (!archiveProjection) return { blocksExtractionAcceptance: false, counts: [] };

    const { diagnoseM03JsonMoneyNumbers } = await import("../../src/modules/legacy-import/importers/m03.import.js");
    const diagnosis = diagnoseM03JsonMoneyNumbers(archiveProjection);
    if (rehearsal) return diagnosis;
    if (diagnosis.blocksExtractionAcceptance) throw new Error("legacy_m03_json_money_numbers");
  }

  if (m02) {
    // As 27 tabelas genericas continuam no input; as seis vistorias vêm do snapshot aprovado.
    const { assertLegacyImportAuthorized } = await import("../../src/modules/legacy-import/legacy-import.service.js");
    assertLegacyImportAuthorized(actor, input.tenantId);
    if (m02.tenantId !== input.tenantId || m02.sourceSnapshot !== input.sourceSnapshot) {
      throw new Error("legacy_m02_cutover_source_mismatch");
    }
    if (typeof m02.snapshotDate !== "string") throw new Error("legacy_m02_snapshot_date_invalid");
    if (input.m02Projection) throw new Error("legacy_m02_projection_input_ambiguous");
    const { LEGACY_M02_TABLE_SPECS } = await import("../../src/modules/legacy-import/importers/m02.js");
    if (!Array.isArray(m02.tables) || !m02.manifest || typeof m02.manifest !== "object") {
      throw new Error("legacy_m02_manifest_invalid");
    }
    const tables = LEGACY_M02_TABLE_SPECS.map(({ name }) => {
      const matches = m02.tables.filter((table) => table.name === name);
      if (matches.length !== 1) throw new Error(`legacy_m02_manifest_table_required:${name}`);
      const [table] = matches;
      if (!Number.isSafeInteger(m02.manifest[name]) || table.rows.length !== m02.manifest[name]) {
        throw new Error(`legacy_m02_manifest_count_mismatch:${name}`);
      }
      return { name, rows: table.rows };
    });
    input = {
      ...input,
      m02SnapshotDate: m02.snapshotDate,
      m02Projection: { snapshotDate: m02.snapshotDate, tables },
      m02Media: m02.media,
    };
  }

  if (!input.m03ConferenceProjection) return service.run(actor, input);
  let receipt;
  if (receiptPath) {
    try { receipt = JSON.parse(await readFile(receiptPath, "utf8")); } catch { receipt = undefined; }
  }
  const proofFor = (entry) => {
    const matches = Array.isArray(receipt?.tables) ? receipt.tables.filter((table) => table?.name === entry.source) : [];
    const { completeness: ignored, ...withoutProof } = entry;
    void ignored;
    if (matches.length !== 1) return withoutProof;
    return { ...withoutProof, completeness: {
      source: entry.source,
      packageSha256: receipt?.summary?.batch_sha256,
      fileSha256: matches[0].sha256,
      declaredRows: matches[0].rows,
    } };
  };
  const projection = input.m03ConferenceProjection;
  return service.run(actor, { ...input, m03ConferenceProjection: {
    ...projection,
    sources: (projection.sources ?? []).map(proofFor),
    ...(projection.priceSources ? { priceSources: projection.priceSources.map(proofFor) } : {}),
  } });
}

/** Entrada da virada com cliente e cópia privada fornecidos pelo operador autorizado. */
export async function loadLegacyCutover(client, actor, input, receiptPath, { m02, readCutoverDate } = {}) {
  if (!m02 || input.targetYardLegacyId != null) throw new Error("legacy_m02_cutover_source_required");
  const { LegacyImportService, assertLegacyImportAuthorized } = await import("../../src/modules/legacy-import/legacy-import.service.js");
  assertLegacyImportAuthorized(actor, input.tenantId);
  const { LegacyImportBatchRunner } = await import("../../src/modules/legacy-import/import-batch.runner.js");
  const { createPrismaLegacyImportRepositoryWithYards } = await import("../../src/modules/legacy-import/importers/yard-persistence.js");
  const repository = createPrismaLegacyImportRepositoryWithYards(client);
  return loadLegacySnapshot(new LegacyImportService(new LegacyImportBatchRunner(repository, readCutoverDate)),
    actor, input, receiptPath, { m02 });
}

/**
 * Entrada da carga financeira (M04), que roda em lote próprio. O cadastro de formas de pagamento vem do mesmo retrato:
 * sem ele nenhuma baixa se comprova, e a carga para antes de abrir lote.
 */
export async function loadLegacyFinance(client, actor, input, documentTypes) {
  const { LegacyImportService, assertLegacyImportAuthorized } = await import("../../src/modules/legacy-import/legacy-import.service.js");
  assertLegacyImportAuthorized(actor, input.tenantId);
  if (!input.m04Projection) throw new Error("legacy_m04_projection_required");
  if (!Array.isArray(documentTypes?.rows) || !documentTypes.rows.length) throw new Error("legacy_m04_document_types_required");
  if (documentTypes.sourceSnapshot !== input.sourceSnapshot) throw new Error("legacy_m04_document_types_snapshot_mismatch");
  const { LegacyImportBatchRunner } = await import("../../src/modules/legacy-import/import-batch.runner.js");
  const { createPrismaLegacyImportRepositoryWithYards } = await import("../../src/modules/legacy-import/importers/yard-persistence.js");
  const { createLegacyM04SourceProver } = await import("../../src/modules/legacy-import/importers/m04-source-proof.js");
  const prove = createLegacyM04SourceProver({
    accounts: (input.m04Projection.rows.bancos ?? []).map(({ row }) => row), documentTypes: documentTypes.rows,
  });
  const repository = createPrismaLegacyImportRepositoryWithYards(client, undefined, undefined, prove);
  return loadLegacySnapshot(new LegacyImportService(new LegacyImportBatchRunner(repository)), actor, input);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("legacy_load_direct_execution_forbidden:use_authenticated_service");
}
