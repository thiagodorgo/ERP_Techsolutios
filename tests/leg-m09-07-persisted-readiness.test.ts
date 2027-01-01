import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runCutoverTransition } from "../scripts/legacy-import/cutover-transition.js";
import { readyCutoverPackage } from "./helpers/cutover-package-evidence.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";
import { m09PersistedFixture } from "./helpers/m09-persisted-evidence.js";
import { readPersistedM09Readiness, persistedM09SampleChains } from "../src/modules/legacy-import/m09-persisted-readiness.js";
import { M09ReadinessRepository } from "../src/modules/legacy-import/m09-readiness.repository.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const identity = {
  batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const t0 = "2027-01-03T00:00:00.000Z";
const now = new Date("2027-01-03T12:00:00.000Z");
const { pkg, pin } = readyCutoverPackage({ organization_ref: "organization-a", ...identity });
const authorization = {
  identity: pin.identity, package_integrity_sha256: pin.integrity_sha256, valid_until_utc: "2027-01-04T00:00:00.000Z",
  used_at: null, unanimous_joint: true, owner_order: true,
};

test("T-M09-PERSIST-01 abertura exige prova M09 persistida mesmo com pacote e financeiro prontos", async () => {
  const writes: unknown[] = [];
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw(sql: TemplateStringsArray) {
      if (sql.join("").includes("legacy_cutover_admissions")) return [{ active: 0n }];
      return [{ ...identity, import_batch_id: batchId, operational_mode: "FROZEN_FOR_LOAD", phase: "BEFORE_OPEN",
        t0, prepared_at: new Date(0), observed_at: new Date(1), policy_version: 2 }];
    },
    legacyImportBatch: { findFirst: async () => ({ id: batchId, dry_run: false, transformer_version: "v2" }) },
    legacyCutoverState: {
      findFirst: async () => ({ import_batch_id: batchId }),
      async updateMany({ data }: { data: unknown }) { writes.push(data); return { count: 1 }; },
    },
    legacyReconciliationResult: { findFirst: async () => ({ id: "resultado" }) },
    auditLog: { async create({ data }: { data: unknown }) { writes.push(data); } },
  };
  const client = { $transaction: (work: (tx: unknown) => unknown) => work(tx) } as never;
  await assert.rejects(runCutoverTransition(client, "open", {
    tenantId, batchId, actorUserId, identity, t0,
    opening: { financial: finalEvidenceFor(identity, batchId), pkg, pin, authorization },
  }, { apply: true, covered: true, now: () => now,
    readActor: async () => ({ platformOperator: true, finance: false, groupManager: false, identityId: null }) }),
  /cutover_opening_blocked/);
  assert.deepEqual(writes, [], "a recusa preserva modo, versão e auditoria");
});

test("T-M09-PERSIST-02 retrato completo alimenta o avaliador em uma única leitura na transação recebida", async () => {
  const { snapshot, input } = m09PersistedFixture(tenantId, batchId, identity);
  let reads = 0;
  const tx = { async $queryRaw(sql: TemplateStringsArray, ...values: unknown[]) {
    reads++;
    const statement = sql.join("?");
    for (const table of ["legacy_import_batches", "legacy_record_maps", "historical_records", "impound_processes"]) {
      assert.ok(statement.includes(table), table);
    }
    assert.equal(values.at(-1), batchId);
    assert.ok(values.slice(0, -1).every((value) => value === tenantId));
    return [{ snapshot }];
  } } as never;
  const result = await readPersistedM09Readiness(tx, tenantId, batchId, identity, input);
  assert.equal(reads, 1);
  assert.equal(result?.status, "ready");
  assert.equal(result.sampleChainsClosed, 1);
  const replay = await readPersistedM09Readiness(tx, tenantId, batchId, identity, input);
  assert.deepEqual(replay, result);
  assert.deepEqual(Object.keys(result).sort(), ["status", "version", "traceability", "rehearsals", "reconciliationSha256",
    "sampleChainsClosed", "endToEndClosed", "blockerCodes", "integritySha256"].sort());
  assert.equal(JSON.stringify(result).includes(snapshot.processes[0]!.id), false);
});

test("T-M09-PERSIST-03 mapa histórico usa a chave de origem do importador real", () => {
  const { snapshot } = m09PersistedFixture(tenantId, batchId, identity);
  snapshot.maps[0]!.sourceTable = "veiculos.ve_id";
  assert.equal(persistedM09SampleChains(snapshot).length, 1);
});

test("T-M09-PERSIST-04 lote incompleto ou identidade divergente não fornece prontidão", async () => {
  const base = m09PersistedFixture(tenantId, batchId, identity);
  for (const [field, value] of Object.entries({ id: actorUserId, tenantId: actorUserId, sourceSnapshot: "d".repeat(64),
    scope: "people", extractorVersion: "other", transformerVersion: "other", dictionaryVersion: "other", mappingVersion: "other",
    state: "running", dryRun: true })) {
    const snapshot = { ...base.snapshot, batch: { ...base.snapshot.batch, [field]: value } };
    const tx = { $queryRaw: async () => [{ snapshot }] } as never;
    assert.equal(await readPersistedM09Readiness(tx, tenantId, batchId, identity, base.input), undefined, field);
  }
  const tx = { $queryRaw: async () => [] } as never;
  assert.equal(await readPersistedM09Readiness(tx, tenantId, batchId, identity, base.input), undefined);
  const unavailable = { $queryRaw: async () => { throw new Error("unavailable"); } } as never;
  assert.equal(await readPersistedM09Readiness(unavailable, tenantId, batchId, identity, base.input), undefined);
  for (const received of [undefined, null, {}, { status: "ready" }, { ...base.input, identity: { ...base.input.identity, approvedHead: "d".repeat(40) } }]) {
    assert.equal(await readPersistedM09Readiness(tx, tenantId, batchId, identity, received), undefined);
  }
});

test("T-M09-PERSIST-05 cada elo ausente ou trocado bloqueia a amostra inteira", async () => {
  const base = m09PersistedFixture(tenantId, batchId, identity);
  const variants = [
    { ...base.snapshot, originals: [] }, { ...base.snapshot, maps: [] }, { ...base.snapshot, processes: [] },
    { ...base.snapshot, maps: base.snapshot.maps.slice(0, 1) }, { ...base.snapshot, maps: base.snapshot.maps.slice(1) },
    { ...base.snapshot, originals: base.snapshot.originals.map((row) => ({ ...row, integritySha256: "d".repeat(64) })) },
    { ...base.snapshot, maps: base.snapshot.maps.map((row) => ({ ...row, sourceSystem: "different" })) },
    { ...base.snapshot, maps: base.snapshot.maps.map((row) => ({ ...row, sourceKey: "different" })) },
    { ...base.snapshot, maps: base.snapshot.maps.map((row) => row.targetModel === "HistoricalRecord" ? { ...row, targetId: actorUserId } : row) },
    { ...base.snapshot, maps: [...base.snapshot.maps, { ...base.snapshot.maps[1]!, id: actorUserId }] },
  ];
  for (const [index, snapshot] of variants.entries()) {
    const tx = { $queryRaw: async () => [{ snapshot }] } as never;
    const result = await readPersistedM09Readiness(tx, tenantId, batchId, identity, base.input);
    assert.equal(result?.status, "blocked", String(index));
    assert.ok(result.blockerCodes.includes("sample_chains_invalid"), String(index));
  }
  const tx = { $queryRaw: async () => [{ snapshot: base.snapshot }] } as never;
  const forged = { ...base.input.sampleChains[0]!, targetRef: "d".repeat(64) };
  const result = await readPersistedM09Readiness(tx, tenantId, batchId, identity,
    { ...base.input, sampleChains: [...base.input.sampleChains, forged] });
  assert.equal(result?.status, "blocked", "não aproveitar só a amostra que fechou");
  assert.equal(result.sampleChainsClosed, 0);
});

test("T-M09-PERSIST-06 repositório devolve ausência do lote sem inventar retrato", async () => {
  const tx = { $queryRaw: async () => [] } as never;
  assert.equal(await new M09ReadinessRepository().readSnapshot(tx, tenantId, batchId), undefined);
});

test("T-M09-PERSIST-07 cadeia não relê todos os mapas para cada original da carga", (t) => {
  const { snapshot } = m09PersistedFixture(tenantId, batchId, identity);
  let reads = 0;
  const maps = snapshot.maps.map((row) => new Proxy(row, { get(target, property, receiver) {
    if (property === "sourceSystem") reads++;
    return Reflect.get(target, property, receiver);
  } }));
  const originals = Array.from({ length: 64 }, (_, index) => ({ ...snapshot.originals[0]!, sourceKey: String(index + 1),
    id: index === 0 ? snapshot.originals[0]!.id : `99999999-9999-4999-8999-${String(index).padStart(12, "0")}` }));
  assert.equal(persistedM09SampleChains({ ...snapshot, originals, maps }).length, 1);
  assert.ok(reads < originals.length, `fontes dos mapas lidas ${reads} vezes para ${originals.length} originais`);
  t.diagnostic(`fontes dos mapas lidas: ${reads}`);
});

test("T-M09-PERSIST-08 censo versionado governa a prontidão mesmo com os elos persistidos completos", async (t) => {
  const { snapshot, input } = m09PersistedFixture(tenantId, batchId, identity);
  const sourceRows = readFileSync(new URL("../docs/migracao-legado/m09/rastreabilidade.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => line.split(";"));
  const pendingIds = input.traceability.filter(({ id }) => sourceRows.some(([marker, , , , , status]) =>
    status !== "comprovado" && (marker!.endsWith(".*") ? id.startsWith(marker!.slice(0, -1)) : id === marker)))
    .map(({ id }) => id).sort();
  const pending = new Set(pendingIds);
  const tx = { $queryRaw: async () => [{ snapshot }] } as never;
  // A fixture positiva fecha o censo artificialmente para testar as outras dimensões.
  // O recibo do checkout deve usar o estado versionado, inclusive as pendências.
  const measured = await readPersistedM09Readiness(tx, tenantId, batchId, identity, {
    ...input,
    traceability: input.traceability.map((item) => ({ ...item, status: pending.has(item.id) ? "pending" : "closed" })),
  });
  assert.ok(measured);
  assert.equal(measured.traceability.total, 151);
  assert.equal(measured.traceability.closed, 151 - pending.size);
  assert.equal(measured.status, pending.size === 0 ? "ready" : "blocked");
  assert.deepEqual(measured.blockerCodes, pending.size === 0 ? [] : ["traceability_evidence_invalid"]);
  assert.equal(measured.endToEndClosed, true);
  assert.equal(measured.sampleChainsClosed, 1);
  t.diagnostic(JSON.stringify({ version: "m09_versioned_readiness@1", pendingIds, receipt: measured }));
});
