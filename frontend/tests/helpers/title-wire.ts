/** O saldo em aberto que o servidor manda em todo título (`openBalanceCents`): acrescenta onde a resposta de teste não traz. */
export function withOpenBalance(body: unknown): unknown {
  if (Array.isArray(body)) return body.map(withOpenBalance);
  if (typeof body !== "object" || body === null) return body;
  const record = Object.fromEntries(Object.entries(body).map(([key, value]) => [key, withOpenBalance(value)]));
  const { amount, paidAmount, abatementAmount, partyName } = record;
  if (typeof amount !== "number" || typeof paidAmount !== "number" || typeof partyName !== "string" || "openBalanceCents" in record) return record;
  return { ...record, openBalanceCents: Math.round((amount - paidAmount - (typeof abatementAmount === "number" ? abatementAmount : 0)) * 100) };
}
