/** Adaptador estreito para o executor autenticado, sem conexão global nem leitura de segredos. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Com rehearsal, devolve somente o diagnóstico agregado da extração.
 * No corte, o recibo é opcional em pacotes antigos; sem ele a projeção F6 recebe provas ausentes e para.
 */
export async function loadLegacySnapshot(service, actor, input, receiptPath, { rehearsal = false } = {}) {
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("legacy_load_direct_execution_forbidden:use_authenticated_service");
}
