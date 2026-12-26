/** Adaptador estreito para o executor autenticado, sem conexão global nem leitura de segredos. */
import { readFile } from "node:fs/promises";

/** O recibo é opcional em pacotes antigos; sem recibo a projeção F6 recebe provas ausentes e para. */
export async function loadLegacySnapshot(service, actor, input, receiptPath) {
  if (!service || typeof service.run !== "function") throw new Error("legacy_load_service_required");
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

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}`) {
  throw new Error("legacy_load_direct_execution_forbidden:use_authenticated_service");
}
