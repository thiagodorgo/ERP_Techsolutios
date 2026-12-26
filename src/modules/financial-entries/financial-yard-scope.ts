import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { accountNotLinkedToYardError, yardRequiredError, type AccountReach, type FinancialYardAccess } from "./financial-entry.repository.js";

// B-SEG-FINANCEIRO-PATIO (§4.1) — a regra única de pátio do dinheiro. Quem vê a organização inteira vê tudo; quem é
// restrito vê só a linha cujo pátio GRAVADO está entre os dele. Linha sem pátio não aparece a quem é restrito
// (D-DONO-2212-RODADA-5-FINANCEIRO, item 1). `undefined` só existe na memória, que não guarda pátio nem concessão.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O alcance de quem não é pessoa cadastrada: nada. */
export const NO_FINANCIAL_REACH: EffectiveUserAccessScope = {
  organizationWide: false, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
};

/** Recorte das listas, linhas e totais. `yardIds: []` não casa nada; ausente é a organização inteira. */
export function financialYardSlice(scope: EffectiveUserAccessScope | undefined): { readonly yardIds?: readonly string[] } {
  return scope === undefined || scope.organizationWide ? {} : { yardIds: [...scope.yardIds] };
}

export function canSeeFinancialRow(scope: EffectiveUserAccessScope | undefined, yardId: string | null | undefined): boolean {
  if (scope === undefined) return true;
  return canAccessRequiredYard(scope, yardId); // regra unica
}

/** A conta está ao alcance de quem vê a organização ou algum pátio dela. Conta sem pátio e conta inexistente: não está. */
export function canReachAccount(scope: EffectiveUserAccessScope, linkedYardIds: readonly string[]): boolean {
  return scope.organizationWide || linkedYardIds.some((yardId) => scope.yardIds.has(yardId));
}

/** Uma conta alcançável só é inteira quando todos os vínculos e lançamentos ativos estão no alcance. */
export function accountReachFromYards(
  links: ReadonlyArray<{ readonly account_id: string; readonly yard_id: string }>,
  entries: ReadonlyArray<{ readonly account_id: string; readonly yard_id: string | null }>,
  yardIds: ReadonlySet<string>,
): AccountReach {
  const byAccount = new Map<string, string[]>();
  for (const link of links) {
    const yards = byAccount.get(link.account_id) ?? [];
    yards.push(link.yard_id.toLowerCase());
    byAccount.set(link.account_id, yards);
  }
  const reachable = new Set<string>();
  const consolidated = new Set<string>();
  for (const [accountId, yards] of byAccount) {
    if (yards.some((yard) => yardIds.has(yard))) reachable.add(accountId);
    if (yards.every((yard) => yardIds.has(yard))) consolidated.add(accountId);
  }
  for (const entry of entries) {
    if (entry.yard_id === null || !yardIds.has(entry.yard_id.toLowerCase())) consolidated.delete(entry.account_id);
  }
  return { organizationWide: false, reachable, consolidated };
}

/**
 * O pátio do título pode mudar entre a leitura e a trava (marcação do legado e o desfazer dela). Com o título já travado,
 * vale a mesma regra de quem chega depois: `moneyYardId` foi decidido pelo pátio antigo e só segue se ainda serve.
 */
export function assertMoneyYardAfterLock(input: {
  readonly readTitleYardId: string | undefined;
  readonly lockedTitleYardId: string | undefined;
  readonly requestedYardId: string | undefined;
  readonly moneyYardId: string | undefined;
  readonly mismatchError: () => Error;
}): void {
  if (input.lockedTitleYardId === input.readTitleYardId) return;
  if (input.lockedTitleYardId === undefined) {
    if (input.requestedYardId === undefined) throw yardRequiredError(); // o pátio vinha do título, que ficou sem
    return;
  }
  if (input.requestedYardId !== undefined && input.requestedYardId !== input.lockedTitleYardId) throw input.mismatchError();
  if (input.moneyYardId !== input.lockedTitleYardId) throw accountNotLinkedToYardError(); // conta não serve ao pátio novo
}

/**
 * O pátio que o dinheiro novo carimba (lançamento e cheque): o pedido ou, na falta dele, o único pátio da conta. Conta de
 * vários pátios nunca decide sozinha. Conta que não serve a pátio nenhum não tem o que carimbar: só quem vê a organização
 * inteira lança nela (os demais não veriam o que gravaram).
 */
export async function resolveMoneyYard(
  access: FinancialYardAccess,
  actor: { readonly tenantId: string; readonly userId: string },
  accountId: string,
  requestedYardId: string | undefined,
): Promise<string | undefined> {
  const linked = await access.linkedYardIds(actor.tenantId, accountId);
  const yardId = (requestedYardId ?? (linked.length === 1 ? linked[0] : undefined))?.toLowerCase();
  if (yardId === undefined) {
    if (linked.length === 0 && (await access.resolveScope(actor)).organizationWide) return undefined; // conta sem patio
    throw yardRequiredError(); // dinheiro sem patio
  }
  await access.assertUsable(actor, yardId);
  if (!linked.includes(yardId)) throw accountNotLinkedToYardError();
  return yardId;
}
