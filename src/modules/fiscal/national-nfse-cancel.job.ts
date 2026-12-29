import type { FiscalCancelJobResult } from "./fiscal-cancel.jobs.js";

export const NATIONAL_NFSE_CANCEL_JOB_NAME = "fiscal.nfse-cancel";
export const NATIONAL_NFSE_CANCEL_INTERVAL_MS = 60_000;
export const NATIONAL_NFSE_CANCEL_CYCLE_LIMIT = 50;

export type NationalNfseCancelPorts = {
  readonly channelEnabled: () => boolean | Promise<boolean>;
  readonly listActiveOrganizations: () => Promise<readonly string[]>;
  /**
   * Seleciona apenas NFS-e do provedor NATIONAL antes de obter o lease.
   * A operação unitária cuida da geração e da transição, sem repetir POST em ambiguidade.
   */
  readonly reconcileNextNationalCancel: (tenantId: string) => Promise<FiscalCancelJobResult>;
  readonly reconcileStalledCteCancel?: (
    tenantId: string, limit: number,
  ) => Promise<{ processed: number; pending: number }>;
  /** Enfileira o próximo tick de NATIONAL_NFSE_CANCEL_JOB_NAME. */
  readonly scheduleNextCycle: (options: { readonly delayMs: number }) => Promise<void> | void;
};

export type NationalNfseCancelCycleOptions = {
  readonly cycleLimit?: number;
  readonly intervalMs?: number;
};

export type NationalNfseCancelCycleSummary = {
  readonly enabled: boolean;
  readonly organizations: number;
  readonly processed: number;
  readonly pending: number;
  readonly failedOrganizations: number;
  readonly budgetExhausted: boolean;
  readonly scheduled: boolean;
};

const OFF_SUMMARY: NationalNfseCancelCycleSummary = Object.freeze({
  enabled: false,
  organizations: 0,
  processed: 0,
  pending: 0,
  failedOrganizations: 0,
  budgetExhausted: false,
  scheduled: false,
});

export async function runNationalNfseCancelCycle(
  ports: NationalNfseCancelPorts,
  options: NationalNfseCancelCycleOptions = {},
): Promise<NationalNfseCancelCycleSummary> {
  if (!(await ports.channelEnabled())) return OFF_SUMMARY;

  const requestedLimit = options.cycleLimit ?? NATIONAL_NFSE_CANCEL_CYCLE_LIMIT;
  const limit = Number.isSafeInteger(requestedLimit)
    ? Math.max(0, Math.min(requestedLimit, NATIONAL_NFSE_CANCEL_CYCLE_LIMIT))
    : NATIONAL_NFSE_CANCEL_CYCLE_LIMIT;
  let organizations = 0;
  let processed = 0;
  let pending = 0;
  let failedOrganizations = 0;
  let failedAttempts = 0;
  let scheduled = false;

  try {
    const tenantIds = await ports.listActiveOrganizations();
    organizations = tenantIds.length;

    for (const tenantId of tenantIds) {
      if (processed + failedAttempts >= limit) break;

      let cteFailed = false;
      if (ports.reconcileStalledCteCancel) {
        try {
          const cteLimit = Math.min(20, limit - processed - failedOrganizations);
          const cte = await ports.reconcileStalledCteCancel(tenantId, cteLimit);
          processed += cte.processed;
          pending += cte.pending;
        } catch {
          cteFailed = true;
          failedAttempts += 1;
          failedOrganizations += 1;
        }
      }

      try {
        while (processed + failedAttempts < limit) {
          const { outcome } = await ports.reconcileNextNationalCancel(tenantId);
          if (outcome === "idle") break;
          processed += 1;
          if (outcome === "pending") pending += 1;
        }
      } catch {
        // A operação pode ter adquirido o lease antes de falhar, então consome uma vaga.
        failedAttempts += 1;
        if (!cteFailed) failedOrganizations += 1;
      }
    }
  } finally {
    if (await ports.channelEnabled()) {
      await ports.scheduleNextCycle({ delayMs: options.intervalMs ?? NATIONAL_NFSE_CANCEL_INTERVAL_MS });
      scheduled = true;
    }
  }

  return {
    enabled: true,
    organizations,
    processed,
    pending,
    failedOrganizations,
    budgetExhausted: processed + failedAttempts >= limit,
    scheduled,
  };
}

export function createNationalNfseCancelJobHandler(
  ports: NationalNfseCancelPorts,
  options: NationalNfseCancelCycleOptions = {},
): () => Promise<NationalNfseCancelCycleSummary> {
  return () => runNationalNfseCancelCycle(ports, options);
}