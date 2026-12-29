import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

/**
 * As portas fecham sobre o executor autenticado, a origem aprovada e o
 * reconciliador M14. Este adaptador só produz a evidência privada do app.
 */
export async function buildM10CutoverArtifact(services, measurements) {
  return (await buildRehearsal(services, measurements)).evidence;
}

/**
 * O executor fornece as portas autenticadas dos dois bancos descartaveis.
 * O resultado inclui os artefatos privados e a equivalencia.
 */
export async function compareM10CutoverRehearsals(first, second) {
  assertServices(first?.services);
  assertServices(second?.services);
  const { hashM10CutoverEvidence } = await import("../../src/modules/legacy-import/contracts/m10-cutover-contract.js");
  const a = await buildRehearsal(first.services, first.measurements);
  const b = await buildRehearsal(second.services, second.measurements);
  const firstContent = rehearsalContent(a);
  const secondContent = rehearsalContent(b);
  const contentSha256 = {
    first: hashM10CutoverEvidence(firstContent),
    second: hashM10CutoverEvidence(secondContent),
  };
  const equivalent = a.evidence.ready && b.evidence.ready &&
    a.evidence.batchRef !== b.evidence.batchRef && a.evidence.drill.runId !== b.evidence.drill.runId &&
    a.sourceSnapshot === b.sourceSnapshot && isDeepStrictEqual(firstContent, secondContent) &&
    contentSha256.first === contentSha256.second;
  return { first: a.evidence, second: b.evidence, contentSha256, equivalent };
}

function rehearsalContent({ evidence, reconciliation }) {
  const { batchRef, integritySha256, legacyReconciliation, drill, ...stable } = evidence;
  const { runId, startedAt, finishedAt, ...drillContent } = drill;
  const { batchId, integritySha256: reportHash, ...reportContent } = reconciliation;
  return { ...stable, drill: drillContent, legacyReconciliation: reportContent };
}

async function buildRehearsal(services, measurements) {
  assertServices(services);

  const { buildM10CutoverEvidence, measureM10PrintParity } = await import("../../src/modules/legacy-import/contracts/m10-cutover-contract.js");
  const { printPairs = [], prints: _declaredPrints, ...receiptMeasurements } = measurements;
  const prints = measureM10PrintParity(printPairs);
  const batch = await services.load();
  if (typeof batch?.id !== "string" || !batch.id || batch.state !== "done") {
    throw new Error("m10_cutover_load_incomplete");
  }
  const sourceSnapshot = batch.source_snapshot;
  if (typeof sourceSnapshot !== "string" || sourceSnapshot.trim().length === 0) {
    throw new Error("m10_cutover_load_source_required");
  }
  const reconciliation = await services.reconcile(batch);
  if (reconciliation?.batchId !== batch.id) {
    throw new Error("m10_cutover_reconciliation_batch_mismatch");
  }

  const { version, integritySha256, status } = reconciliation;
  const batchRef = `sha256:${createHash("sha256").update(batch.id).digest("hex")}`;
  const evidence = buildM10CutoverEvidence({
    ...receiptMeasurements,
    prints,
    batchRef,
    legacyReconciliation: { version, integritySha256, status },
  });
  return { evidence, reconciliation, sourceSnapshot };
}

function assertServices(services) {
  if (typeof services?.load !== "function" || typeof services?.reconcile !== "function") {
    throw new Error("m10_cutover_services_required");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("m10_cutover_services_required");
}
