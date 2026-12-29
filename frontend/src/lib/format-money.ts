// §2.8 — dinheiro sempre Decimal→BRL PT-BR (nunca float cru). value é a string canônica "0.00" do ledger; um
// ADJUSTMENT de redução vem negativo ("-50.00") e é formatado como -R$ 50,00.
export function formatMoney(value: string | null | undefined, currency = "BRL"): string {
  if (value == null || value.trim() === "") return "—";
  const decimal = currency === "BRL" ? /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim()) : null;
  if (decimal) {
    const [, sign, whole, fraction = ""] = decimal;
    const units = BigInt(whole);
    const signedUnits = sign ? (units === 0n ? -0 : -units) : units;
    const formatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency });
    return formatter.formatToParts(signedUnits)
      .map((part) => part.type === "fraction" ? fraction.padEnd(2, "0") : part.value)
      .join("");
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount);
  } catch {
    // Moeda não-ISO improvável (ledger é BRL); cai num formato numérico seguro sem quebrar a tela.
    return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  }
}
