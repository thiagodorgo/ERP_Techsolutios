// B-NFSE-NACIONAL (F5 · plano §4.4 item 2, CA-05) — ciclo do job `fiscal.nfse-refresh`: consulta as notas
// não terminais das organizações ativas em lote limitado. Módulo SEM efeitos na importação: a política de
// habilitação do canal, a enumeração de organizações, o `refreshNextDue` e o reenvio pela fila chegam por
// portas explícitas e injetadas. Canal desligado ⇒ encerra ANTES de ler organizações ou enfileirar
// (fail-closed, CA-05). A unidade de rede é a do serviço existente (FiscalDocumentService.refreshNextDue,
// fiscal-document.service.ts) e o lease é conservado exatamente como ele o obteve — o ciclo não reivindica,
// não libera e não segura transação durante rede. O próximo ciclo é programado no `finally`, segundo o
// molde de comissões (commission.jobs.ts). O registro em job.registry.ts e o nome em JOB_NAMES pertencem à
// fatia de wiring; nada aqui toca registry, env ou fila padrão.

import type { FiscalStatusJobResult } from "./fiscal-status.jobs.js";

/** Nome do job na fila (referência do ciclo; o registro no registry é da fatia de wiring). */
export const NATIONAL_NFSE_REFRESH_JOB_NAME = "fiscal.nfse-refresh";

/** Molde de comissões: ciclo recorrente a cada 60 s enquanto o canal estiver habilitado. */
export const NATIONAL_NFSE_REFRESH_INTERVAL_MS = 60_000;

/** Lote limitado por ciclo (plano §4.4): soma de notas processadas entre todas as organizações. */
export const NATIONAL_NFSE_REFRESH_CYCLE_LIMIT = 50;

export type NationalNfseRefreshPorts = {
  /** Política de habilitação do canal nacional (produção: NFSE_NATIONAL_ENABLED + worker + Prisma). */
  readonly channelEnabled: () => boolean | Promise<boolean>;
  /** Organizações ativas pelo padrão existente (tenants com status "active"), como ids. */
  readonly listActiveOrganizations: () => Promise<readonly string[]>;
  /** Uma nota por chamada; "idle" = fila vazia da organização. Rede e lease pertencem ao serviço. */
  readonly refreshNextDue: (tenantId: string) => Promise<FiscalStatusJobResult>;
  /** Reenvio pela fila: produção enfileira NATIONAL_NFSE_REFRESH_JOB_NAME com o delayMs recebido. */
  readonly scheduleNextCycle: (options: { readonly delayMs: number }) => Promise<void> | void;
};

export type NationalNfseRefreshCycleOptions = {
  readonly cycleLimit?: number;
  readonly intervalMs?: number;
};

export type NationalNfseRefreshCycleSummary = {
  readonly enabled: boolean;
  readonly organizations: number;
  readonly refreshed: number;
  readonly closed: number;
  readonly failedOrganizations: number;
  readonly budgetExhausted: boolean;
  readonly scheduled: boolean;
};

const OFF_SUMMARY: NationalNfseRefreshCycleSummary = {
  enabled: false,
  organizations: 0,
  refreshed: 0,
  closed: 0,
  failedOrganizations: 0,
  budgetExhausted: false,
  scheduled: false,
};

export async function runNationalNfseRefreshCycle(
  ports: NationalNfseRefreshPorts,
  options: NationalNfseRefreshCycleOptions = {},
): Promise<NationalNfseRefreshCycleSummary> {
  // Fail-closed: sem canal habilitado não se enumera organização, não se consulta nota e não se enfileira.
  if (!(await ports.channelEnabled())) return OFF_SUMMARY;
  const limit = options.cycleLimit ?? NATIONAL_NFSE_REFRESH_CYCLE_LIMIT;
  let organizations = 0;
  let refreshed = 0;
  let closed = 0;
  let failedOrganizations = 0;
  let budgetExhausted = false;
  let scheduled = false;
  try {
    const tenantIds = await ports.listActiveOrganizations();
    organizations = tenantIds.length;
    organizationsLoop: for (const tenantId of tenantIds) {
      if (refreshed + closed >= limit) { budgetExhausted = true; break; }
      try {
        // Por organização: até o limite do ciclo ou a fila vaziar ("idle"). O lease já obtido por
        // refreshNextDue é conservado — nada aqui reivindica ou libera posse de nota.
        for (;;) {
          if (!(await ports.channelEnabled())) break organizationsLoop;
          const result = await ports.refreshNextDue(tenantId);
          if (result.outcome === "idle") break;
          if (result.outcome === "closed") closed += 1; else refreshed += 1;
          if (refreshed + closed >= limit) { budgetExhausted = true; break; }
        }
      } catch {
        // Molde de comissões: a falha de uma organização é contabilizada e o ciclo segue para a próxima.
        failedOrganizations += 1;
      }
    }
  } finally {
    if (await ports.channelEnabled()) {
      await ports.scheduleNextCycle({ delayMs: options.intervalMs ?? NATIONAL_NFSE_REFRESH_INTERVAL_MS });
      scheduled = true;
    }
  }
  return { enabled: true, organizations, refreshed, closed, failedOrganizations, budgetExhausted, scheduled };
}

/** Handler injetável do job: um ciclo por chamada (o registry/worker vem na fatia de wiring). */
export function createNationalNfseRefreshJobHandler(
  ports: NationalNfseRefreshPorts,
  options: NationalNfseRefreshCycleOptions = {},
): () => Promise<NationalNfseRefreshCycleSummary> {
  return () => runNationalNfseRefreshCycle(ports, options);
}
