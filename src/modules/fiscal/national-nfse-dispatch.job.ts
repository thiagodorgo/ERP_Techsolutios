import type { NfseDispatchRunResult } from "./nfse-dispatch.jobs.js";

export const NATIONAL_NFSE_DISPATCH_JOB_NAME = "fiscal.nfse-dispatch";
export const NATIONAL_NFSE_DISPATCH_INTERVAL_MS = 60_000;
export const NATIONAL_NFSE_DISPATCH_CYCLE_LIMIT = 50;

export type NationalNfseDispatchPorts = {
  readonly channelEnabled: () => boolean | Promise<boolean>;
  readonly listActiveOrganizations: () => Promise<readonly string[]>;
  // As duas operações selecionam e reservam exclusivamente documentos nacionais.
  // A recuperação mantém o lookup por DPS e o lease do serviço unitário.
  readonly dispatchNextPendingNationalNfse: (tenantId: string) => Promise<NfseDispatchRunResult>;
  readonly resolveStalledNationalNfseDispatch: (tenantId: string) => Promise<NfseDispatchRunResult>;
  readonly scheduleNextCycle: (options: { readonly delayMs: number }) => Promise<void> | void;
};

export function createNationalNfseDispatchJobHandler(ports: NationalNfseDispatchPorts): () => Promise<void> {
  return async () => {
    if (!(await ports.channelEnabled())) return;

    let remaining = NATIONAL_NFSE_DISPATCH_CYCLE_LIMIT;
    let failures = 0;
    try {
      const tenantIds = await ports.listActiveOrganizations();
      let queues = tenantIds.flatMap((tenantId) => [
        () => ports.resolveStalledNationalNfseDispatch(tenantId),
        () => ports.dispatchNextPendingNationalNfse(tenantId),
      ]);

      // Uma operação por fila em cada rodada, compartilhando o orçamento entre organizações.
      while (remaining > 0 && queues.length > 0) {
        const nextRound: typeof queues = [];
        for (const runNext of queues) {
          if (remaining === 0) break;
          try {
            const { outcome } = await runNext();
            if (outcome === "idle") continue;
            remaining -= 1;
            // "closed" pode devolver o mesmo documento à fila; deixe-o para outro tick.
            if (outcome !== "closed") nextRound.push(runNext);
          } catch {
            // A chamada pode ter reservado um documento antes de falhar.
            remaining -= 1;
            failures += 1;
          }
        }
        queues = nextRound;
      }

      if (failures > 0) throw new Error("nfse_dispatch_cycle_failed");
    } finally {
      if (await ports.channelEnabled()) {
        await ports.scheduleNextCycle({ delayMs: NATIONAL_NFSE_DISPATCH_INTERVAL_MS });
      }
    }
  };
}
