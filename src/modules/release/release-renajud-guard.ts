import type { Prisma } from "@prisma/client";

import { hasActiveRenajudTx } from "../impound/impound-renajud.js";
import { ReleaseError } from "./release.types.js";

// B-FECHA-PATIO-RENAJUD — abrir a liberação e montar o dossiê de reparo ainda não tiram o veículo, mas o dono mandou
// recusar já aqui. A saída em si é recusada por `assertPhysicalExitAllowedTx` e pelo banco.
export const RELEASE_RENAJUD_ACTIVE_REASON = "release_renajud_active";
export type RenajudGateGesture = "start" | "repair_dossier";

export function renajudActiveError(): ReleaseError {
  return new ReleaseError(
    409,
    "RELEASE_GUARD_FAILED",
    RELEASE_RENAJUD_ACTIVE_REASON,
    "An active Renajud restriction blocks the release of this vehicle.",
  );
}

export async function assertNoActiveRenajudTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  _gesture: RenajudGateGesture,
): Promise<void> {
  if (await hasActiveRenajudTx(tx, tenantId, processId)) throw renajudActiveError();
}
