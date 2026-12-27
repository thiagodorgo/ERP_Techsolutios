// PATCH parcial: só o que a pessoa mudou em relação ao registro aberto — um formulário antigo não devolve ao
// servidor o valor velho de um campo em que ninguém tocou.
export function changedFields<T extends Record<string, unknown>>(before: T, after: T): Partial<T> {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key])) as Partial<T>;
}
