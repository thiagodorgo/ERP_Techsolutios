import type { CutoverAdmission } from "../legacy-import/cutover-work.js";
import { CutoverInProgress, runCutoverWork } from "../legacy-import/cutover-work.js";

/** Mesma resposta com ou sem sessão válida: o portal não revela por que está pausado nem se a sessão existe. */
export const PORTAL_PAUSED = {
  status: 503,
  body: { error: { code: "SERVICE_PAUSED", message: "Serviço em atualização. Tente novamente em alguns minutos." } },
} as const;

/**
 * Escrita vinda de portal público: passa pela admissão da virada antes de tocar em qualquer dado.
 * Resposta 5xx não prova o que ficou gravado: o recibo permanece e o dreno espera conferência.
 */
export async function runPortalWrite<T>(
  tenantId: string, work: () => Promise<T>, paused: () => T,
  known: (result: T) => boolean, admission?: CutoverAdmission,
): Promise<T> {
  try {
    // Portal sem organização configurada não resolve nenhum dado; o próprio serviço recusa.
    return tenantId ? await runCutoverWork(tenantId, "http", work, known, admission) : await work();
  } catch (error) {
    if (!(error instanceof CutoverInProgress)) throw error;
    return paused();
  }
}
