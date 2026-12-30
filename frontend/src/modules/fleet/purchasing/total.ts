/** Soma quantidade × valor unitário a partir dos textos decimais do servidor, sem ponto flutuante. Sem algum valor, não há total. */
export function orderTotalLabel(items: readonly { quantity: string; unitValue: string | null }[]): string {
  const scaled = (value: string, places: number) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(`${whole}${fraction.padEnd(places, "0").slice(0, places)}`);
  };
  if (items.some((item) => item.unitValue === null)) return "—";
  const total = items.reduce((sum, item) => sum + scaled(item.quantity, 3) * scaled(item.unitValue!, 2), BigInt(0));
  return moneyLabel(String((total + BigInt(500)) / BigInt(1000)).padStart(3, "0").replace(/(\d\d)$/, ".$1"));
}

export function moneyLabel(value: string | null): string {
  if (value === null) return "—";
  const [whole, fraction = ""] = value.split(".");
  return `R$ ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction.padEnd(2, "0").slice(0, 2)}`;
}

export function purchaseDecimal(value: string, places: 2 | 3): string | null {
  const pattern = places === 2 ? /^(\d{1,10})(?:[,.](\d{1,2}))?$/ : /^(\d{1,7})(?:[,.](\d{1,3}))?$/;
  const match = pattern.exec(value.trim());
  if (!match) return null;
  return `${BigInt(match[1]!)}.${(match[2] ?? "").padEnd(places, "0")}`;
}
