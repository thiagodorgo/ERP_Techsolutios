import { pathToFileURL } from "node:url";

const STATUSES = new Set(["stored", "missing", "quarantine", "scan_failed", "pending_ingestion"]);

/**
 * Resume referências e objetos sem confundir as duas grandezas.
 * Uma mesma chave pode aparecer em várias colunas: conta N referências e um objeto distinto.
 * Os status base (stored/missing/quarantine) estão sempre no sumário; scan_failed/pending_ingestion
 * só entram quando há referência com esse status, preservando o contrato dos consumidores antigos.
 * @param {readonly { status: string; object_ref?: string | null }[]} entries
 */
export function summarizeLegacyMediaManifest(entries) {
  const referencesByStatus = { stored: 0, missing: 0, quarantine: 0 };
  const storedObjects = new Set();
  const quarantinedObjects = new Set();
  const distinctObjects = new Set();

  for (const entry of entries) {
    if (!STATUSES.has(entry.status)) throw new Error(`legacy_media_manifest_invalid_status:${entry.status}`);
    if (!(entry.status in referencesByStatus)) referencesByStatus[entry.status] = 0;
    referencesByStatus[entry.status] += 1;
    if (entry.status === "missing") continue;
    const objectRef = entry.object_ref?.trim();
    if (!objectRef) throw new Error("legacy_media_manifest_object_ref_required");
    distinctObjects.add(objectRef);
    if (entry.status === "stored") storedObjects.add(objectRef);
    else if (entry.status === "quarantine") quarantinedObjects.add(objectRef);
  }

  const references = entries.length;
  const classifiedReferences = Object.values(referencesByStatus).reduce((total, count) => total + count, 0);
  if (references !== classifiedReferences) throw new Error("legacy_media_manifest_reference_total_mismatch");

  return Object.freeze({
    references,
    references_by_status: Object.freeze(referencesByStatus),
    objects_distinct: distinctObjects.size,
    objects_by_status: Object.freeze({ stored: storedObjects.size, quarantine: quarantinedObjects.size }),
  });
}

async function main() {
  const input = process.argv[2];
  if (!input) throw new Error("uso: node scripts/legacy-import/media-manifest.mjs <manifesto.json>");
  const { readFile } = await import("node:fs/promises");
  const parsed = JSON.parse(await readFile(input, "utf8"));
  if (!Array.isArray(parsed)) throw new Error("legacy_media_manifest_array_required");
  process.stdout.write(`${JSON.stringify(summarizeLegacyMediaManifest(parsed), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}