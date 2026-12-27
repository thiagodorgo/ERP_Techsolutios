// B-ASS-03 — UPSERT por (tenant_id, date). Usuários e espaço guardam os picos do dia.
// O espaço vem de uma única amostra. Os demais campos seguem a última medição (R-F / R-MED-5).

import type { TenantUsageDaily, TenantUsageUpsert, UsagePeakMetadata } from "./metering.types.js";

export type TenantUsageDailyRepository = {
  upsert(input: TenantUsageUpsert): Promise<TenantUsageDaily>;
};

type StorageSample = Pick<TenantUsageDaily, "dbBytesEstimated" | "filesBytes" | "filesWithoutSize">;

export function selectUsageSample<T extends StorageSample>(current: T, next: T): T {
  const complete = (sample: T) => sample.dbBytesEstimated !== null && sample.filesBytes !== null;
  const value = ({ dbBytesEstimated, filesBytes }: T) =>
    dbBytesEstimated !== null && filesBytes !== null ? dbBytesEstimated + filesBytes : dbBytesEstimated ?? filesBytes;

  if (complete(current) !== complete(next)) return complete(next) ? next : current;
  const currentValue = value(current);
  const nextValue = value(next);
  return currentValue === null || (nextValue !== null && nextValue >= currentValue) ? next : current;
}

export function usagePeakForSample(sample: StorageSample & { measuredAt: Date }): UsagePeakMetadata {
  const measuredAt = sample.measuredAt.toISOString();
  return {
    selectedAt: measuredAt,
    kind: sample.dbBytesEstimated !== null && sample.filesBytes !== null ? "complete" : "lower-bound",
    dbMax: sample.dbBytesEstimated === null ? null : { bytes: sample.dbBytesEstimated.toString(), measuredAt },
    filesMax: sample.filesBytes === null ? null : { bytes: sample.filesBytes.toString(), measuredAt },
  };
}

function observedMaximum(previous: UsagePeakMetadata["dbMax"], next: UsagePeakMetadata["dbMax"]) {
  return next && (!previous || BigInt(next.bytes) >= BigInt(previous.bytes)) ? next : previous;
}

export class InMemoryTenantUsageDailyRepository implements TenantUsageDailyRepository {
  private readonly rows = new Map<string, TenantUsageDaily>();

  async upsert(input: TenantUsageUpsert): Promise<TenantUsageDaily> {
    const key = `${input.tenantId}|${input.date}`;
    const existing = this.rows.get(key);
    const selected = existing ? selectUsageSample(existing, input) : input;
    const nextPeak = usagePeakForSample(input);
    let usagePeak = nextPeak;
    if (existing) {
      const previousPeak = existing.metadata.usagePeak ?? usagePeakForSample(existing);
      usagePeak = {
        ...(selected === input ? nextPeak : previousPeak),
        dbMax: observedMaximum(previousPeak.dbMax, nextPeak.dbMax),
        filesMax: observedMaximum(previousPeak.filesMax, nextPeak.filesMax),
      };
    }

    const row: TenantUsageDaily = {
      ...input,
      activeUsers: existing?.activeUsers == null ? input.activeUsers : Math.max(existing.activeUsers, input.activeUsers),
      dbBytesEstimated: selected.dbBytesEstimated,
      filesBytes: selected.filesBytes,
      filesWithoutSize: selected.filesWithoutSize,
      metadata: { ...input.metadata, usagePeak },
    };
    this.rows.set(key, row);
    return row;
  }

  list(): readonly TenantUsageDaily[] {
    return [...this.rows.values()];
  }

  get(tenantId: string, date: string): TenantUsageDaily | undefined {
    return this.rows.get(`${tenantId}|${date}`);
  }

  reset(): void {
    this.rows.clear();
  }
}
