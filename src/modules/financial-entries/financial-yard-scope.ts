import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// B-SEG-FINANCEIRO-PATIO (§4.1) — os DOIS predicados de pátio do Financeiro. Nenhum outro predicado de
// pátio nasce no Financeiro: todo braço que recorta usa estas funções, para a leitura e a escrita
// responderem exatamente igual (o mesmo recorte do lançamento, do título e do cheque).

/** Recorte de lista: sem concessão ou organização inteira → `{}` (sem filtro); senão, os pátios do ator. */
export function financialYardSlice(scope: EffectiveUserAccessScope | undefined): { readonly yardIds?: readonly string[] } {
  return scope === undefined || scope.organizationWide ? {} : { yardIds: [...scope.yardIds] };
}

/** Uma linha de dinheiro só é visível a quem vê a organização inteira ou a um pátio que a alcança. */
export function canSeeFinancialRow(scope: EffectiveUserAccessScope | undefined, yardId: string | null | undefined): boolean {
  if (scope === undefined) return true;
  return canAccessRequiredYard(scope, yardId); // regra unica
}