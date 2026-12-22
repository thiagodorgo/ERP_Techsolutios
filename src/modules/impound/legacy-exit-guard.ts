import type { Prisma } from "@prisma/client";

import { ImpoundError } from "./impound.types.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F1, CA-16) — trava única de saída: veículo vindo do sistema antigo não sai por outro
// destino nem por ordem judicial enquanto a conferência do que o antigo cobrou não estiver "conferido" com resposta.
// A liberação tem a mesma trava em release-legacy-billed-period.ts, e o leilão recusa pelo erro ao fechar as diárias.

// Roda SOB a trava do processo, antes de qualquer escrita: conferência "divergente" gravada enquanto a saída esperava a
// trava também recusa. Usa a base da diária, e não o leitor da liberação: processo comum e veículo SÓ promovido do
// arquivo antigo (P2 aberta: não há como conferi-lo) devolvem null e saem como hoje, inclusive por ordem judicial.
export async function assertLegacyConferenceBeforeExitTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<void> {
  const { readLegacyChargeBasisTx } = await import("../release/release-legacy-billed-period.js");
  const basis = await readLegacyChargeBasisTx(tx, tenantId, processId);
  if (basis?.hold) throw legacyConferencePendingError();
}

// Fecha as diárias do veículo do sistema antigo até o instante da saída (processo comum: não faz nada).
export type LegacyExitDailiesCloser = (
  tenantId: string,
  processId: string,
  exitAt: Date,
  actorId?: string,
) => Promise<{ readonly hold: boolean; readonly errors: number }>;

export const closeLegacyDailiesByDefault: LegacyExitDailiesCloser = async (tenantId, processId, exitAt, actorId) => {
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  return (await createDefaultChargeService()).closeLegacyDailiesForExit(tenantId, processId, exitAt, actorId);
};

export function legacyConferencePendingError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "legacy_billed_period_unconfirmed",
    "O veículo veio do sistema antigo e o período já cobrado ainda não foi conferido. Registre a conferência antes da saída.",
  );
}

export function legacyDailiesUnpostableError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "legacy_daily_charges_unpostable",
    "Não foi possível lançar as diárias até a saída: falta tarifa vigente na data de entrada do veículo.",
  );
}
