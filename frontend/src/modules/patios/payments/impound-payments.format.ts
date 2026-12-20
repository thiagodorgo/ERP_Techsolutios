export function formatCents(cents: number): string {
  const safeCents = Number.isSafeInteger(cents) ? cents : 0;
  const absolute = Math.abs(safeCents);
  const reais = Math.floor(absolute / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${safeCents < 0 ? "-" : ""}R$ ${reais},${fraction}`;
}

