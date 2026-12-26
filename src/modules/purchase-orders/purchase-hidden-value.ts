/**
 * Pedido e cotação de compra, rascunho alterado por quem NÃO vê o valor (`costsVisible: false`): o valor já gravado nunca
 * é apagado, zerado nem trocado. O item recebido é casado com o gravado pelo id; sem id, pela posição e descrição iguais e,
 * por fim, só pela descrição (o item mudou de posição). O que não casa é item novo e leva o valor digitado.
 */
export type StoredPurchaseItem = { readonly id: string; readonly description: string; readonly unit_value: string };
export type HiddenValuePurchaseItem = { readonly id: string | null; readonly description: string; readonly unitValue: string | null };

/** Como cada módulo recusa, com o seu tipo de erro. */
export type HiddenValueRefusals = {
  /** 403: chegou um valor diferente do gravado. */
  readonly valueForbidden: (index: number) => Error;
  /** 409: o id não é de um item do rascunho, ou veio repetido. */
  readonly itemNotInDraft: (index: number) => Error;
  /** 422: item novo sem valor, como na criação. */
  readonly valueRequired: (index: number) => Error;
};

export function keepHiddenUnitValues<T extends HiddenValuePurchaseItem>(
  stored: readonly StoredPurchaseItem[],
  requested: readonly T[],
  refuse: HiddenValueRefusals,
): Array<Omit<T, "id" | "unitValue"> & { readonly unitValue: string }> {
  const free = new Set(stored);
  const matches = new Map<number, StoredPurchaseItem>();
  const claim = (index: number, item: StoredPurchaseItem | undefined): boolean => {
    if (!item || !free.delete(item)) return false;
    matches.set(index, item);
    return true;
  };
  requested.forEach((item, index) => {
    if (item.id !== null && !claim(index, stored.find((candidate) => candidate.id === item.id))) throw refuse.itemNotInDraft(index);
  });
  requested.forEach((item, index) => {
    if (item.id === null && stored[index]?.description === item.description) claim(index, stored[index]);
  });
  requested.forEach((item, index) => {
    if (item.id === null && !matches.has(index)) claim(index, [...free].find((candidate) => candidate.description === item.description));
  });
  return requested.map(({ id: _id, unitValue, ...rest }, index) => {
    const match = matches.get(index);
    if (match && unitValue !== null && unitValue !== match.unit_value) throw refuse.valueForbidden(index);
    const kept = match?.unit_value ?? unitValue;
    if (kept === null) throw refuse.valueRequired(index);
    return { ...rest, unitValue: kept };
  });
}
