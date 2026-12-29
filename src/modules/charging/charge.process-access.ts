import type { Prisma } from "@prisma/client";

import { canAccessScopedResource, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { ImpoundError, type ImpoundActorContext } from "../impound/impound.types.js";
import { ChargeError, type ChargeActorContext, type ChargeLockedYardScope } from "./charge.types.js";

// B-LEG-M03-03r — recorte de pátio em toda rota de cobrança. Duas peças, um só predicado canônico:
// (1) o portão antes da unidade (`assertChargeProcessInScope`): lê o processo pelo `ImpoundService.get`, que aplica
//     `getWithScope` → `canAccessScopedResource` com o leitor canônico; é rejeição antecipada, não autoriza o ato;
// (2) a guarda dentro da transação que grava ou lê dinheiro (`assertChargeProcessInScopeInTx`): depois da trava do
//     processo, trava o pátio e a linha do ator, relê as concessões NESSA transação e decide com o mesmo predicado.
// Fora do recorte, a resposta é a de processo de id desconhecido (404 uniforme).

export type ChargeProcessReader = (actor: ImpoundActorContext, processId: string) => Promise<unknown>;

export type ChargeScopeLockedProcess = {
  readonly yard_id: string | null;
  readonly profile_id: string;
};

/** Ganchos de teste (interleaving determinístico da R3). Ausentes no produto: nenhuma espera, nenhum desvio. */
export type ChargeScopeTestHooks = {
  /** Envolve o leitor do portão (afterPreGateBeforeUnit): o teste segura o ato depois do portão e antes da unidade. */
  readonly processReader?: ChargeProcessReader;
  /** Depois da guarda na transação (trava do ator já tomada), antes de qualquer escrita. */
  readonly afterScopeLockInTx?: (actor: ChargeActorContext, locked: ChargeScopeLockedProcess) => Promise<void>;
  /** No perdedor da chave duplicada, depois do erro de duplicidade e antes de reler o vencedor. */
  readonly beforeDuplicateReplay?: (operation: "removal" | "settle", actor: ChargeActorContext, processId: string) => Promise<void>;
};

let testHooks: ChargeScopeTestHooks = {};

export function setChargeScopeHooksForTests(hooks: ChargeScopeTestHooks = {}): void {
  testHooks = hooks;
}

export function chargeScopeTestHooks(): ChargeScopeTestHooks {
  return testHooks;
}

export function chargeProcessNotFoundError(): ChargeError {
  return new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

/** O leitor do impound (o mesmo das rotas de custódia): processo fora do recorte do ator = 404 `IMPOUND_NOT_FOUND`. */
export const impoundChargeProcessReader: ChargeProcessReader = async (actor, processId) => {
  const { createDefaultImpoundService } = await import("../impound/impound.service.js");
  return (await createDefaultImpoundService()).get(actor, processId);
};

/** Leitor padrão das rotas de cobrança: o do impound, ou o envoltório que o teste injetou. */
export const defaultChargeProcessReader: ChargeProcessReader = (actor, processId) =>
  (testHooks.processReader ?? impoundChargeProcessReader)(actor, processId);

export async function assertChargeProcessInScope(
  actor: ChargeActorContext,
  processId: string,
  getProcess: ChargeProcessReader,
  notFound: () => ChargeError = chargeProcessNotFoundError,
): Promise<unknown> {
  try {
    return await getProcess(actor, processId); // recorte-patio-03r gate
  } catch (error) {
    if (error instanceof ImpoundError && error.statusCode === 404 && error.code === "IMPOUND_NOT_FOUND") {
      throw notFound(); // recorte-patio-03r uniform
    }
    throw error;
  }
}

const anyUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ordem única das travas (R3): processo (já travado pelo chamador) → pátio FOR SHARE → ator FOR SHARE → releitura
// canônica das concessões na MESMA transação → predicado. O `replace` das concessões trava a mesma linha do ator
// (FOR NO KEY UPDATE) antes de apagar: ou a revogação confirma antes e esta leitura já a vê, ou ela espera o ato.
export async function assertChargeProcessInScopeInTx(
  tx: Prisma.TransactionClient,
  actor: ChargeActorContext,
  locked: ChargeScopeLockedProcess,
  notFound: () => ChargeError = chargeProcessNotFoundError,
): Promise<ChargeLockedYardScope> {
  const yards = await assertChargeProcessesInScopeInTx(tx, actor, [locked], notFound);
  return { yardFinancialAccountId: locked.yard_id ? yards.get(locked.yard_id) ?? null : null };
}

export async function assertChargeProcessesInScopeInTx(
  tx: Prisma.TransactionClient,
  actor: ChargeActorContext,
  processes: readonly ChargeScopeLockedProcess[],
  notFound: () => ChargeError,
): Promise<ReadonlyMap<string, string | null>> {
  if (!anyUuid.test(actor.userId)) throw notFound();
  // B-GRV-PATIO-INTEGRACOES — a conta cadastrada do pátio vem desta MESMA linha travada (nunca de uma segunda
  // leitura solta): a troca concorrente de `financial_account_id` espera o commit desta transação.
  const yardIds = [...new Set(processes.flatMap((process) => process.yard_id ? [process.yard_id] : []))];
  const yards = yardIds.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string; financial_account_id: string | null }>>`
    SELECT id, financial_account_id FROM yards
    WHERE tenant_id = ${actor.tenantId}::uuid AND id = ANY(${yardIds}::uuid[])
    ORDER BY id FOR SHARE
  `;
  const users = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid FOR SHARE
  `;
  if (users.length === 0) throw notFound();
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
    actor,
  );
  for (const locked of processes) {
    if (!canAccessScopedResource(scope, { yardId: locked.yard_id, authorityId: locked.profile_id })) throw notFound();
    if (testHooks.afterScopeLockInTx) await testHooks.afterScopeLockInTx(actor, locked);
  }
  return new Map(yards.map((row) => [row.id, row.financial_account_id]));
}
