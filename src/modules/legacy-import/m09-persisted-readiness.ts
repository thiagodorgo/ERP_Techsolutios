import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { CutoverIdentity } from "./cutover-origins.js";
import { evaluateM09CutoverReadiness, type M09CutoverReadinessInput } from "./m09-cutover-readiness.js";
import { M09ReadinessRepository, type M09ReadinessSnapshot } from "./m09-readiness.repository.js";
import { LEGACY_M09_KEY_COLUMNS } from "./importers/m09.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const m09OrganizationRef = (tenantId: string) => digest(["m09-organization", tenantId]);
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const repository = new M09ReadinessRepository();
const originKeys: Readonly<Record<string, string>> = { ...LEGACY_M09_KEY_COLUMNS, veiculos: "ve_id", veiculos_autorizados: "va_id" };

/** Referências opacas calculadas dos elos gravados, nunca do parecer recebido. Não devolve payload nem id original. */
export function persistedM09SampleChains(snapshot: M09ReadinessSnapshot): M09CutoverReadinessInput["sampleChains"] {
  const processes = new Set(snapshot.processes.map(({ id }) => id));
  const byOrigin = new Map<string, M09ReadinessSnapshot["maps"][number][]>();
  const origin = (system: string, table: string, key: string) => JSON.stringify([system, table, key]);
  for (const map of snapshot.maps) {
    const table = map.sourceTable.split(".")[0]!;
    const keyColumn = originKeys[table];
    if (!keyColumn || (map.sourceTable !== table && map.sourceTable !== `${table}.${keyColumn}`)) continue;
    const key = origin(map.sourceSystem, table, map.sourceKey);
    const maps = byOrigin.get(key) ?? [];
    maps.push(map);
    byOrigin.set(key, maps);
  }
  return snapshot.originals.flatMap((original) => {
    const keyColumn = originKeys[original.sourceTable];
    if (!keyColumn || !isDigest(original.integritySha256)) return [];
    const maps = byOrigin.get(origin(original.sourceSystem, original.sourceTable, original.sourceKey)) ?? [];
    const history = maps.filter((map) => map.targetModel === "HistoricalRecord" && map.targetId === original.id &&
      (map.sourceTable === original.sourceTable || map.sourceTable === `${original.sourceTable}.${keyColumn}`));
    const targets = maps.filter((map) => map.targetModel === "ImpoundProcess" && map.sourceTable === original.sourceTable);
    if (history.length !== 1 || targets.length !== 1 || !processes.has(targets[0]!.targetId)) return [];
    const target = targets[0]!;
    return [{
      batchId: snapshot.batch.id,
      originalRef: digest(["original", snapshot.batch.sourceSnapshot, original.sourceSystem,
        original.sourceTable, original.sourceKey, original.integritySha256]),
      mapRef: digest(["map", target.id, target.sourceSystem, target.sourceTable, target.sourceKey, target.targetModel, target.targetId]),
      targetRef: digest(["target", target.targetId]),
      historyRef: digest(["history", original.id, history[0]!.id, original.integritySha256]),
    }];
  }).sort((a, b) => a.originalRef.localeCompare(b.originalRef));
}

/** Só a prova privada atravessa esta porta. O resultado é recalculado e ligado ao lote da abertura. */
export async function readPersistedM09Readiness(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">, tenantId: string, batchId: string,
  cutover: CutoverIdentity, received: unknown,
) {
  try {
    if (!received || typeof received !== "object") return;
    const input = received as M09CutoverReadinessInput;
    const identity = input.identity;
    if (!identity || identity.organizationRef !== m09OrganizationRef(tenantId) ||
        identity.snapshotSha256 !== cutover.snapshot_sha256 || identity.approvedHead !== cutover.approved_head ||
        identity.transformerVersion !== cutover.transformer_version || cutover.batch_ref !== batchId ||
        input.reconciliation?.batchId !== batchId) return;
    const snapshot = await repository.readSnapshot(tx, tenantId, batchId);
    const batch = snapshot?.batch;
    if (!snapshot || !batch || batch.tenantId !== tenantId || batch.id !== batchId || batch.state !== "done" || batch.dryRun ||
        batch.sourceSnapshot !== identity.snapshotSha256 || digest(batch.scope) !== identity.scopeSha256 ||
        batch.extractorVersion !== identity.extractorVersion || batch.transformerVersion !== identity.transformerVersion ||
        batch.dictionaryVersion !== identity.dictionaryVersion || batch.mappingVersion !== identity.mappingVersion) return;

    const stored = new Set(persistedM09SampleChains(snapshot).map((sample) => JSON.stringify([
      sample.batchId, sample.originalRef, sample.mapRef, sample.targetRef, sample.historyRef,
    ])));
    const samplesValid = input.sampleChains.length > 0 && input.sampleChains.every((sample) => stored.has(JSON.stringify([
      sample.batchId, sample.originalRef, sample.mapRef, sample.targetRef, sample.historyRef,
    ])));
    // Uma amostra sem elo não é descartada para aproveitar as outras: o conjunto inteiro fica bloqueado.
    return evaluateM09CutoverReadiness({ ...input, sampleChains: samplesValid ? input.sampleChains : [] });
  } catch {
    // Formato inválido ou fonte indisponível nunca vira prova de prontidão.
    return;
  }
}
