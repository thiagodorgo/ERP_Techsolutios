import assert from "node:assert/strict";
import test from "node:test";

import type { TenantUsageUpsert } from "../src/modules/subscription-billing/metering/metering.types.js";
import { InMemoryTenantUsageDailyRepository } from "../src/modules/subscription-billing/metering/tenant-usage.repository.js";
import { BYTES_PER_GB, computeStatement } from "../src/modules/subscription-billing/statements/statement.engine.js";
import { monthMeasurements } from "../src/modules/subscription-billing/statements/statement.inputs.js";

const DAY = "2026-12-27";

function sample(db: bigint | null, files: bigint | null, hour: number, date = DAY): TenantUsageUpsert {
  return {
    tenantId: "tenant-a",
    date,
    activeUsers: hour === 12 ? 3 : 2,
    dbBytesEstimated: db,
    filesBytes: files,
    filesWithoutSize: hour,
    trackedVehicles: hour,
    methodVersion: hour === 12 ? 2 : 3,
    measuredAt: new Date(`${date}T${hour}:00:00Z`),
    metadata: { tablesTimedOut: db === null ? ["users"] : [] },
  };
}

test("(a) a medição 100 é preservada após a medição 10 no mesmo dia", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  const first = sample(10n, 90n, 12);
  const next = sample(2n, 8n, 23);
  await repository.upsert(first);
  const result = await repository.upsert(next);

  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [10n, 90n, 12]);
  assert.equal(result.activeUsers, first.activeUsers);
  assert.equal(result.trackedVehicles, next.trackedVehicles);
  assert.equal(result.methodVersion, next.methodVersion);
  assert.deepEqual(result.measuredAt, next.measuredAt);
});

test("(b) máximos de horas distintas não formam um total de 140", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(10n, 90n, 12));
  const result = await repository.upsert(sample(50n, 20n, 23));
  assert.equal((result.dbBytesEstimated ?? 0n) + (result.filesBytes ?? 0n), 100n);
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [10n, 90n, 12]);
});

test("(c) a segunda amostra completa maior substitui a primeira inteira", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(50n, 20n, 12));
  const result = await repository.upsert(sample(10n, 90n, 23));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [10n, 90n, 23]);
});

test("(d) timeout do banco mantém o pico e informa a falta na última medição", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(10n, 90n, 12));
  const result = await repository.upsert(sample(null, 90n, 23));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [10n, 90n, 12]);
  assert.deepEqual(result.metadata.tablesTimedOut, ["users"]);
});

test("(e) o dia seguinte começa com sua própria amostra", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(10n, 90n, 12));
  const result = await repository.upsert(sample(1n, 2n, 12, "2026-12-28"));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [1n, 2n, 12]);
  assert.equal(repository.get("tenant-a", DAY)?.filesBytes, 90n);
});

test("(g) amostra completa vence timeout com arquivos crescentes nas duas ordens", async () => {
  for (const completeFirst of [true, false]) {
    const complete = sample(10n, 90n, completeFirst ? 12 : 23);
    const timeout = sample(null, 120n, completeFirst ? 23 : 12);
    const [first, next] = completeFirst ? [complete, timeout] : [timeout, complete];
    const repository = new InMemoryTenantUsageDailyRepository();
    await repository.upsert(first);
    const result = await repository.upsert(next);

    assert.equal((result.dbBytesEstimated ?? 0n) + (result.filesBytes ?? 0n), 100n);
    assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [10n, 90n, complete.filesWithoutSize]);
    assert.deepEqual(result.metadata.usagePeak, {
      selectedAt: complete.measuredAt.toISOString(),
      kind: "complete",
      dbMax: { bytes: "10", measuredAt: complete.measuredAt.toISOString() },
      filesMax: { bytes: "120", measuredAt: timeout.measuredAt.toISOString() },
    });
  }
});

test("(h) somente arquivos: guarda o maior valor medido como limite inferior", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(null, 90n, 12));
  const result = await repository.upsert(sample(null, 120n, 23));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [null, 120n, 23]);
  assert.equal(result.metadata.usagePeak?.kind, "lower-bound");
  assert.equal(result.metadata.usagePeak?.dbMax, null);
});

test("(h) parciais complementares preservam as origens sem somar as parcelas", async () => {
  for (const [first, next] of [
    [sample(50n, null, 12), sample(null, 120n, 23)],
    [sample(null, 120n, 12), sample(50n, null, 23)],
  ] as const) {
    const repository = new InMemoryTenantUsageDailyRepository();
    await repository.upsert(first);
    const result = await repository.upsert(next);
    const files = first.filesBytes === null ? next : first;
    const db = first.dbBytesEstimated === null ? next : first;
    assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [null, 120n, files.filesWithoutSize]);
    assert.deepEqual(result.metadata.usagePeak, {
      selectedAt: files.measuredAt.toISOString(),
      kind: "lower-bound",
      dbMax: { bytes: "50", measuredAt: db.measuredAt.toISOString() },
      filesMax: { bytes: "120", measuredAt: files.measuredAt.toISOString() },
    });
  }
});

test("(i) o pico mensal converte o par observado em milésimos e calcula o excedente", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  const complete = sample(10n * BYTES_PER_GB, 90n * BYTES_PER_GB + 1n, 12);
  await repository.upsert(complete);
  await repository.upsert(sample(null, 120n * BYTES_PER_GB, 23));
  await repository.upsert(sample(1n * BYTES_PER_GB, 2n * BYTES_PER_GB, 12, "2026-12-28"));
  const measurements = monthMeasurements("2026-12", repository.list(), []);
  const statement = computeStatement({
    daysInMonth: 31,
    segments: [],
    terms: { includedUsers: 3, includedStorageMilliGb: 80_000, extraUserPriceCents: 0, extraGbPriceCents: 1_000 },
    measurements,
    perVehiclePriceCents: null,
    adjustmentsCents: 0,
    creditsAppliedCents: 0,
  });

  assert.equal(measurements.storagePeakMilliGb, 100_001);
  assert.equal(statement.storageExtraMilliGb, 20_001);
  assert.equal(statement.storageExtraCents, 20_001);
  const peak = repository.get("tenant-a", DAY)?.metadata.usagePeak;
  assert.equal(peak?.selectedAt, complete.measuredAt.toISOString());
  assert.equal(peak?.dbMax?.bytes, String(complete.dbBytesEstimated));
  assert.equal(peak?.filesMax?.bytes, String(120n * BYTES_PER_GB));
});

test("empate entre amostras completas escolhe todos os campos da nova", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(10n, 90n, 12));
  const result = await repository.upsert(sample(50n, 50n, 23));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [50n, 50n, 23]);
  assert.equal(result.metadata.usagePeak?.selectedAt, result.measuredAt.toISOString());
});

test("zero é medição completa e vence uma parcial", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(0n, 0n, 12));
  const result = await repository.upsert(sample(null, 120n, 23));
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes, result.filesWithoutSize], [0n, 0n, 12]);
  assert.equal(result.metadata.usagePeak?.kind, "complete");
});

test("duas colunas ausentes preservam a lacuna, e zero observado prevalece nas duas ordens", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  const noValues = await repository.upsert(sample(null, null, 12));
  assert.deepEqual([noValues.dbBytesEstimated, noValues.filesBytes], [null, null]);
  assert.deepEqual(noValues.metadata.usagePeak, {
    selectedAt: noValues.measuredAt.toISOString(),
    kind: "lower-bound",
    dbMax: null,
    filesMax: null,
  });
  await repository.upsert(sample(null, 0n, 23));
  const result = await repository.upsert({
    ...sample(null, null, 23),
    measuredAt: new Date(`${DAY}T23:30:00Z`),
  });
  assert.deepEqual([result.dbBytesEstimated, result.filesBytes], [null, 0n]);
  assert.equal(result.metadata.usagePeak?.selectedAt, `${DAY}T23:00:00.000Z`);
});

test("máximos isolados mantêm a precisão acima do limite inteiro de Number", async () => {
  const repository = new InMemoryTenantUsageDailyRepository();
  await repository.upsert(sample(9_007_199_254_740_993n, null, 12));
  const result = await repository.upsert(sample(9_007_199_254_740_992n, null, 23));
  assert.equal(result.dbBytesEstimated, 9_007_199_254_740_993n);
  assert.equal(result.metadata.usagePeak?.dbMax?.bytes, "9007199254740993");
});
