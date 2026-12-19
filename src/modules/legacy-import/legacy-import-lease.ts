// B-GRV-LEGADO-IDEMPOTENCIA — contrato durável da lease tenant-scoped da importação legada.
// Uma carga inteira por organização: a lease tem PK `tenant_id`, dono (owner_token gerado no
// servidor, nunca do payload), geração e prazo no relógio do banco (`clock_timestamp()`).
// O dono vigente renova a cada heartbeat; o fence `lockAndAssertLegacyImportLease` é a PRIMEIRA
// instrução de cada escritor cercado e prende o FOR UPDATE até o commit (takeover espera).

import type { Prisma, PrismaClient } from "@prisma/client";

import { setTenantRlsContext } from "../../database/rls.js";
import type { LegacyImportLeaseIdentity } from "./legacy-import.types.js";

/** D1 — prazo da lease (s). Sem env/dependência nova. */
export const LEGACY_IMPORT_LEASE_SECONDS = 120;
/** D1 — intervalo de renovação (s). Sempre menor que o prazo. */
export const LEGACY_IMPORT_HEARTBEAT_SECONDS = 30;

/** D2 — segunda carga da mesma organização com lease vigente (ou lote diferente) é recusada.
 * Texto público sem UUID/tenant (a identidade aparece só no `reason` interno do chamador, nunca aqui). */
export class LegacyImportInProgressError extends Error {
  constructor() {
    super("Legacy import already in progress for this organization.");
    this.name = "LegacyImportInProgressError";
  }
}

/** D3/D4 — o dono perdeu a lease (expirou ou foi tomada por outro); falha fechado antes de escrever. */
export class LegacyImportLeaseLostError extends Error {
  constructor() {
    super("Legacy import lease was lost or expired.");
    this.name = "LegacyImportLeaseLostError";
  }
}

/** D3 — cerca do escritor: confirma dono + geração + prazo e prende FOR UPDATE até o commit.
 * Zero linhas = lease perdida/tomada; o escritor aborta antes de qualquer escrita de domínio. */
export async function lockAndAssertLegacyImportLease(
  tx: Prisma.TransactionClient,
  tenantId: string,
  lease: LegacyImportLeaseIdentity,
): Promise<void> {
  const rows = await tx.$queryRaw<ReadonlyArray<{ readonly locked: number }>>`
    SELECT 1 AS locked
    FROM legacy_import_tenant_leases
    WHERE tenant_id = ${tenantId}::uuid
      AND import_batch_id = ${lease.batchId}::uuid
      AND owner_token = ${lease.ownerToken}::uuid
      AND generation = ${lease.generation}
      AND expires_at > clock_timestamp()
    FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new LegacyImportLeaseLostError();
  }
}

export interface LegacyImportLeaseHeartbeatController {
  /** Reérgue a primeira falha de heartbeat (nenhuma quando tudo renovou). */
  assertHealthy(): void;
  /** Para o timer, aguarda a renovação em voo e reérgue a primeira falha (se houve). */
  stop(): Promise<void>;
}

/** D3 — controlador serializado: uma promise em voo por vez, nunca empilha, `unref()`,
 * preserva a primeira falha e limpa o timer em `stop`. */
export function startLegacyImportLeaseHeartbeat(
  heartbeat: () => Promise<void>,
  intervalMs: number,
): LegacyImportLeaseHeartbeatController {
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  let firstError: unknown = null;

  const tick = (): void => {
    if (stopped || inFlight !== null) return;
    inFlight = heartbeat()
      .catch((error: unknown) => {
        if (firstError === null) firstError = error;
      })
      .finally(() => {
        inFlight = null;
      });
  };

  timer = setInterval(tick, intervalMs);
  timer.unref();

  return {
    assertHealthy(): void {
      if (firstError !== null) throw firstError;
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight !== null) await inFlight;
      if (firstError !== null) throw firstError;
    },
  };
}