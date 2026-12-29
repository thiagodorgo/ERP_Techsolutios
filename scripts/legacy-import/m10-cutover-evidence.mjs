import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

/**
 * As portas fecham sobre o executor autenticado, a origem aprovada e o
 * reconciliador M14. Este adaptador só produz a evidência privada do app.
 */
export async function buildM10CutoverArtifact(services, measurements) {
  if (typeof services?.load !== "function" || typeof services?.reconcile !== "function") {
    throw new Error("m10_cutover_services_required");
  }

  const { buildM10CutoverEvidence } = await import("../../src/modules/legacy-import/contracts/m10-cutover-contract.js");
  const batch = await services.load();
  if (typeof batch?.id !== "string" || !batch.id || batch.state !== "done") {
    throw new Error("m10_cutover_load_incomplete");
  }
  const reconciliation = await services.reconcile(batch);
  if (reconciliation?.batchId !== batch.id) {
    throw new Error("m10_cutover_reconciliation_batch_mismatch");
  }

  const { version, integritySha256, status } = reconciliation;
  const batchRef = `sha256:${createHash("sha256").update(batch.id).digest("hex")}`;
  return buildM10CutoverEvidence({
    ...measurements,
    batchRef,
    legacyReconciliation: { version, integritySha256, status },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("m10_cutover_services_required");
}
