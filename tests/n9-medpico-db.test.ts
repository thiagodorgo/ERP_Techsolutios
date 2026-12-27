import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withTenantRlsBudget } from "../src/database/rls.js";
import { PrismaTenantUsageDailyRepository } from "../src/modules/subscription-billing/metering/metering-prisma.repository.js";
import type { TenantUsageDaily, TenantUsageUpsert } from "../src/modules/subscription-billing/metering/metering.types.js";
import { InMemoryTenantUsageDailyRepository } from "../src/modules/subscription-billing/metering/tenant-usage.repository.js";
import { BYTES_PER_GB, computeStatement } from "../src/modules/subscription-billing/statements/statement.engine.js";
import { monthMeasurements } from "../src/modules/subscription-billing/statements/statement.inputs.js";
import { PrismaUsageSource } from "../src/modules/subscription-billing/statements/statement.prisma-runtime.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

type Bytes = readonly [db: bigint | null, files: bigint | null];
type Case = {
  readonly name: string;
  readonly first: Bytes;
  readonly next: Bytes;
  readonly winner: "first" | "next";
  readonly nextDay?: true;
};

const cases: readonly Case[] = [
  { name: "(a) 100 seguido de 10", first: [10n, 90n], next: [2n, 8n], winner: "first" },
  { name: "(b) colunas de horários diferentes não somam 140", first: [10n, 90n], next: [50n, 20n], winner: "first" },
  { name: "(c) a maior completa chega por último", first: [50n, 20n], next: [10n, 90n], winner: "next" },
  { name: "(d) timeout com arquivos estáveis", first: [10n, 90n], next: [null, 90n], winner: "first" },
  { name: "(e) dia seguinte", first: [10n, 90n], next: [1n, 2n], winner: "next", nextDay: true },
  { name: "(g) timeout com arquivos crescentes", first: [10n, 90n], next: [null, 120n], winner: "first" },
  { name: "(g) timeout na primeira medição", first: [null, 120n], next: [10n, 90n], winner: "next" },
  { name: "(h) só arquivos crescentes", first: [null, 90n], next: [null, 120n], winner: "next" },
  { name: "(h) parciais complementares", first: [50n, null], next: [null, 120n], winner: "next" },
  { name: "(h) parciais complementares em ordem inversa", first: [null, 120n], next: [50n, null], winner: "first" },
  { name: "empate completo", first: [10n, 90n], next: [50n, 50n], winner: "next" },
  { name: "dois zeros são uma amostra completa", first: [0n, 0n], next: [null, 120n], winner: "first" },
  { name: "zero observado é uma parcela válida", first: [null, 0n], next: [null, null], winner: "first" },
  { name: "acima do limite inteiro de Number", first: [9_007_199_254_740_993n, null], next: [9_007_199_254_740_992n, null], winner: "first" },
];

function sample(tenantId: string, date: string, [db, files]: Bytes, hour: number): TenantUsageUpsert {
  return {
    tenantId,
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

function assertSample(actual: TenantUsageDaily, expected: TenantUsageUpsert) {
  assert.deepEqual(
    [actual.dbBytesEstimated, actual.filesBytes, actual.filesWithoutSize],
    [expected.dbBytesEstimated, expected.filesBytes, expected.filesWithoutSize],
  );
  assert.equal(actual.metadata.usagePeak?.selectedAt, expected.measuredAt.toISOString());
}

test("(f) UPSERT real e memória aplicam a mesma seleção em duas organizações", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatório");
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const tenantIds: string[] = [];

  try {
    const role = await createEphemeralRole(admin, connectionString);
    try {
      for (let i = 0; i < 2; i++) {
        const slug = `n9-${randomUUID()}`;
        const rows = await admin.$queryRaw<Array<{ id: string }>>`
          INSERT INTO tenants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`;
        tenantIds.push(rows[0]!.id);
      }

      const budget = { maxWait: 5_000, timeout: 60_000, lockTimeoutMs: 5_000, statementTimeoutMs: 30_000 };
      const save = (input: TenantUsageUpsert) =>
        withTenantRlsBudget(role.client, input.tenantId, budget, (tx) => new PrismaTenantUsageDailyRepository(tx).upsert(input));
      const memory = new InMemoryTenantUsageDailyRepository();
      const saveAndCompare = async (input: TenantUsageUpsert) => {
        const expected = await memory.upsert(input);
        const actual = await save(input);
        assert.deepEqual(actual, expected);
        return actual;
      };

      for (const [index, spec] of cases.entries()) {
        await t.test(spec.name, async () => {
          const tenantId = tenantIds[index % 2]!;
          const day = 1 + 2 * Math.floor(index / 2);
          const date = `2026-12-${String(day).padStart(2, "0")}`;
          const nextDate = spec.nextDay ? `2026-12-${String(day + 1).padStart(2, "0")}` : date;
          const first = sample(tenantId, date, spec.first, 12);
          const next = sample(tenantId, nextDate, spec.next, 23);
          await saveAndCompare(first);
          const actual = await saveAndCompare(next);
          assertSample(actual, spec.winner === "first" ? first : next);
          assert.equal(actual.activeUsers, spec.nextDay ? 2 : 3);
        });
      }

      await t.test("(i) o par retornado pelo UPSERT fornece o excedente do mês", async () => {
        const tenantId = tenantIds[0]!;
        const complete = sample(tenantId, "2026-12-27", [10n * BYTES_PER_GB, 90n * BYTES_PER_GB + 1n], 12);
        const partial = sample(tenantId, "2026-12-27", [null, 120n * BYTES_PER_GB], 23);
        await saveAndCompare(complete);
        const peak = await saveAndCompare(partial);
        const otherDay = await saveAndCompare(sample(tenantId, "2026-12-28", [BYTES_PER_GB, 2n * BYTES_PER_GB], 12));
        const measurements = monthMeasurements("2026-12", [peak, otherDay], []);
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
        assertSample(peak, complete);
        assert.equal(peak.metadata.usagePeak?.dbMax?.bytes, String(complete.dbBytesEstimated));
        assert.equal(peak.metadata.usagePeak?.filesMax?.bytes, String(partial.filesBytes));
      });

      const seedLegacy = async (input: TenantUsageUpsert, metadata: object = input.metadata) => {
        await saveAndCompare(input);
        await admin.$executeRaw`
          UPDATE tenant_usage_daily SET metadata = ${JSON.stringify(metadata)}::jsonb
          WHERE tenant_id = ${input.tenantId}::uuid AND date = ${input.date}::date`;
      };

      await t.test("G-01: timeout legado não infla o excedente da primeira amostra completa", async () => {
        const tenantId = tenantIds[0]!;
        const date = "2026-12-23";
        const gb = BYTES_PER_GB;
        const legacy = sample(tenantId, date, [10n * gb, 120n * gb], 18);
        await seedLegacy(
          { ...legacy, methodVersion: 2, activeUsers: 1, trackedVehicles: 0 },
          { tablesTimedOut: ["users"] },
        );

        const next = sample(tenantId, date, [20n * gb, 90n * gb], 23);
        const saved = await save(next);
        const days = await new PrismaUsageSource(role.client).listUsageDays(tenantId, date, date);
        const measurements = monthMeasurements("2026-12", days, []);
        const statement = computeStatement({
          daysInMonth: 31,
          segments: [],
          terms: { includedUsers: 1, includedStorageMilliGb: 80_000, extraUserPriceCents: 0, extraGbPriceCents: 1_000 },
          measurements,
          perVehiclePriceCents: null,
          adjustmentsCents: 0,
          creditsAppliedCents: 0,
        });

        assert.equal(statement.storageExtraCents, 30_000);
        assert.equal(measurements.storagePeakMilliGb, 110_000);
        assertSample(saved, next);
        assert.equal(saved.metadata.usagePeak?.kind, "complete");
        assert.equal(saved.metadata.usagePeak?.dbMax?.bytes, String(next.dbBytesEstimated));
        assert.equal(saved.metadata.usagePeak?.filesMax?.bytes, String(legacy.filesBytes));
      });

      await t.test("G-01: sem nova completa, a linha legada conserva só a maior parcela", async () => {
        const tenantId = tenantIds[1]!;
        const date = "2026-12-24";
        const legacy = sample(tenantId, date, [10n, 120n], 18);
        await seedLegacy({ ...legacy, metadata: { tablesTimedOut: ["users"] } });

        const partial = await save(sample(tenantId, date, [null, 90n], 20));
        assertSample(partial, { ...legacy, dbBytesEstimated: null });
        assert.equal(partial.metadata.usagePeak?.kind, "lower-bound");
        assert.equal(partial.metadata.usagePeak?.dbMax?.bytes, "10");
        assert.equal(partial.metadata.usagePeak?.filesMax?.bytes, "120");

        const next = sample(tenantId, date, [20n, 90n], 23);
        const saved = await save(next);
        assertSample(saved, next);
        assert.equal(saved.metadata.usagePeak?.filesMax?.bytes, "120");
      });

      await t.test("G-01: sem prova do horário, banco maior permanece como limite inferior", async () => {
        const tenantId = tenantIds[0]!;
        const date = "2026-12-25";
        const legacy = sample(tenantId, date, [120n, 10n], 18);
        await seedLegacy(legacy, {});
        const partial = await save(sample(tenantId, date, [null, 90n], 23));
        assertSample(partial, { ...legacy, filesBytes: null });
        assert.equal(partial.metadata.usagePeak?.kind, "lower-bound");
        assert.equal(partial.metadata.usagePeak?.dbMax?.bytes, "120");
        assert.equal(partial.metadata.usagePeak?.filesMax?.bytes, "90");
      });

      await t.test("linha anterior ao metadado usa a amostra e o horário gravados", async () => {
        const tenantId = tenantIds[1]!;
        const first = sample(tenantId, "2026-12-27", [10n, 90n], 12);
        const next = sample(tenantId, "2026-12-27", [null, 120n], 23);
        await seedLegacy(first);
        assertSample(await saveAndCompare(next), first);
      });
    } finally {
      try {
        for (const id of tenantIds) {
          await admin.$executeRaw`DELETE FROM tenant_usage_daily WHERE tenant_id = ${id}::uuid`;
          await admin.$executeRaw`DELETE FROM tenants WHERE id = ${id}::uuid`;
        }
      } finally {
        await role.drop();
      }
    }
  } finally {
    await admin.$disconnect();
  }
});
