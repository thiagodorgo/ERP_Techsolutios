// B-LEG-M07-04 (04c-D7) — guarda falha-fechada do rito fiscal: documento fiscal VIVO (DRAFT, PROCESSING, UNKNOWN,
// CONFIRMED, CANCELLING) exige rito concluído antes de estornar, reabrir ou ajustar manualmente o ledger. D7 = opção
// A do dono: a tentativa falha fechada e NÃO grava nada; terminais (REJECTED/CANCELLED) passam. Um só predicado e um
// só texto de consulta D7 em `src`: a memória delega aqui por import dinâmico (P04C-16 — ciclo fiscal → charging).
import type { Prisma, PrismaClient } from "@prisma/client";

import { FISCAL_CTE_LIVE_STATUSES } from "./cte-cancel.repository.js";
import { FISCAL_DOCUMENT_LIVE_STATUSES, FiscalDocumentError } from "./fiscal-document.types.js";

/** Executor Prisma aceito pelo adaptador tx-bound (raiz ou transação aberta; nunca abre `withTenantRls` própria). */
export type FiscalRitoExecutor = PrismaClient | Prisma.TransactionClient;

/** Núcleo do predicado: `hasLive` verdadeiro lança o erro público estável 422 `fiscal_rito_required`. */
export function assertFiscalRitoBeforeReversal(hasLive: boolean): void {
  if (!hasLive) return;
  throw new FiscalDocumentError(
    422,
    "FISCAL_RITO_REQUIRED",
    "fiscal_rito_required",
    "A live fiscal document requires the fiscal rite to be concluded before this operation.",
  );
}

/** Adaptador Prisma, tx-bound: consulta única da D7, no executor da transação que grava (mesma tx ⇒ rollback único). */
export async function assertFiscalRitoInTx(executor: FiscalRitoExecutor, tenantId: string, processId: string): Promise<void> {
  const live = await executor.fiscalDocument.findFirst({
    where: {
      tenant_id: tenantId, // D7_TENANT_SCOPE
      process_id: processId,
      status: { in: [...FISCAL_DOCUMENT_LIVE_STATUSES] }, // D7_LIVE_ONLY
    },
    select: { id: true },
  });
  assertFiscalRitoBeforeReversal(live !== null);
  const liveCte = await executor.fiscalCteDocument.findFirst({
    where: { tenant_id: tenantId, process_id: processId, status: { in: [...FISCAL_CTE_LIVE_STATUSES] } },
    select: { id: true },
  }); // D7_CTE_LIVE
  assertFiscalRitoBeforeReversal(liveCte !== null);
}

/** Adaptador de memória: mesmo predicado, leitura por import dinâmico (evita o ciclo fiscal → charging de P04C-16). */
export async function assertMemoryFiscalRito(tenantId: string, processId: string): Promise<void> {
  const { getMemoryFiscalDocumentRepositoryForTests, memoryCteCancelRepository } = await import("./fiscal-document.service.js");
  const live = await getMemoryFiscalDocumentRepositoryForTests().listByProcessIds(tenantId, [processId]);
  assertFiscalRitoBeforeReversal(
    live.some((document) => (FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(document.status)),
  );
  const ctes = await memoryCteCancelRepository.listByProcessIds(tenantId, [processId]);
  assertFiscalRitoBeforeReversal(
    ctes.some((document) => (FISCAL_CTE_LIVE_STATUSES as readonly string[]).includes(document.status)),
  );
}

/** Dono único do predicado para composições que precisam de `this.fiscalRito` (release/revert Prisma). */
export class FiscalReversalGuard {
  constructor(private readonly executor: FiscalRitoExecutor) {}

  assertFiscalRitoBeforeReversal(tenantId: string, processId: string): Promise<void> {
    return assertFiscalRitoInTx(this.executor, tenantId, processId);
  }
}