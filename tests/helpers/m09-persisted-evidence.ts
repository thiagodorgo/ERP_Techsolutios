import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CutoverIdentity } from "../../src/modules/legacy-import/cutover-origins.js";
import type { M09CutoverReadinessInput } from "../../src/modules/legacy-import/m09-cutover-readiness.js";
import { m09OrganizationRef, persistedM09SampleChains } from "../../src/modules/legacy-import/m09-persisted-readiness.js";
import { reconcileLegacySnapshot } from "../../src/modules/legacy-import/reconciliation.engine.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
const shared = ["veiculos.ve_motivo_chamado", "veiculos.ve_cid_origem", "veiculos.ve_cid_destino",
  "veiculos.ve_uf_origem", "veiculos.ve_uf_destino", "veiculos_autorizados.va_placa_reboque"];

/** Apenas dados sintéticos: o avaliador, a reconciliação e o portão usados nos testes são os do produto. */
export function m09PersistedFixture(tenantId: string, batchId: string, cutover: CutoverIdentity) {
  const batch = {
    id: batchId, tenantId, sourceSnapshot: cutover.snapshot_sha256, scope: "archive", state: "done", dryRun: false,
    extractorVersion: "extractor@1", transformerVersion: cutover.transformer_version,
    dictionaryVersion: "dictionary@1", mappingVersion: "mapping@1",
  };
  const originalId = "44444444-4444-4444-8444-444444444444";
  const processId = "55555555-5555-4555-8555-555555555555";
  const snapshot = {
    batch,
    originals: [{ id: originalId, sourceSystem: "synthetic", sourceTable: "veiculos", sourceKey: "1", integritySha256: digest("original") }],
    maps: [
      { id: "66666666-6666-4666-8666-666666666666", sourceSystem: "synthetic", sourceTable: "veiculos", sourceKey: "1", targetModel: "HistoricalRecord", targetId: originalId },
      { id: "77777777-7777-4777-8777-777777777777", sourceSystem: "synthetic", sourceTable: "veiculos", sourceKey: "1", targetModel: "ImpoundProcess", targetId: processId },
    ],
    processes: [{ id: processId }],
  };
  const identity = {
    organizationRef: m09OrganizationRef(tenantId), snapshotSha256: batch.sourceSnapshot, scopeSha256: digest(batch.scope),
    approvedHead: cutover.approved_head, extractorVersion: batch.extractorVersion, transformerVersion: batch.transformerVersion,
    dictionaryVersion: batch.dictionaryVersion, mappingVersion: batch.mappingVersion,
  };
  const inventory = read("docs/migracao-legado/inventario-esquema-m09.csv").map((line) => line.split(";")[0]!);
  const rows = read("docs/migracao-legado/m09/rastreabilidade.csv").map((line) => line.split(";"));
  const traceability = rows.flatMap(([marker, owner]) => {
    const ids = marker!.endsWith(".*") ? [...inventory, ...shared].filter((id) => id.startsWith(marker!.slice(0, -1))) : [marker!];
    return ids.map((id) => ({ id, owner: owner!, status: "closed" as const, evidenceKey: digest(["projection", id]),
      ...(shared.includes(id) ? { archiveEvidenceKey: digest(["archive", id]) } : {}) }));
  });
  const evidence = traceability.flatMap(({ id, owner, evidenceKey, archiveEvidenceKey }) => [
    { key: evidenceKey, itemId: id, owner, approvedHead: identity.approvedHead },
    ...(archiveEvidenceKey ? [{ key: archiveEvidenceKey, itemId: id, owner: "B-LEG-M08", approvedHead: identity.approvedHead }] : []),
  ]);
  const tables = rows.filter(([marker]) => marker!.endsWith(".*")).map(([marker]) => ({ sourceTable: marker!.slice(0, -2),
    sourceKeys: ["1"], preservedKeys: ["1"], heldKeys: [], structureOnlyKeys: [] }));
  const partitions = tables.map(({ sourceTable }) => ({ organizationRef: identity.organizationRef, table: sourceTable,
    state: "source", read: 1, preserved: 1, held: 0, structureOnly: 0, unexpected: 0, live: sourceTable === "veiculos" ? 1 : 0 }));
  const secondBatchId = "88888888-8888-4888-8888-888888888888";
  const input = {
    identity, traceability, evidence,
    rehearsals: [batchId, secondBatchId].map((id) => ({ batchId: id, executionRef: digest(id), identity,
      outcomeSha256: digest("same outcome"), partitions })),
    reconciliation: reconcileLegacySnapshot({ batchId, tables, money: [], fiscal: [], media: [], parity: [] }),
    sampleChains: persistedM09SampleChains(snapshot),
    endToEnd: { batchId, callRef: digest("call"), custodyRef: digest("custody"), releaseRef: digest("release"), withoutReentry: true, reversalAppendOnly: true },
    pending: [],
  } satisfies M09CutoverReadinessInput;
  return { snapshot, input };
}
