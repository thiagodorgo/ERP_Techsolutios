export type FineSummary = {
 readonly count: number; readonly totalValor: string; readonly dueSoonCount: number;
 readonly byStatus: readonly {status: string; count: number}[];
 readonly byAgency: readonly {key: string; label: string; amount: string}[];
};
type Row = {valor: unknown; status: string; orgao: string; prazo_recurso?: Date | null; prazo_pagamento?: Date | null};
// Soma exata em BigInt, sem pacote: o teste da tela usa esta função e só tem os pacotes do frontend.
const SCALE = 20;
function toUnits(value: string): bigint {
 const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
 const fraction = match?.[3] ?? "";
 if (!match || fraction.length > SCALE) throw new Error("INVALID_FINE_AMOUNT");
 const units = BigInt(match[2] + fraction.padEnd(SCALE, "0"));
 return match[1] ? -units : units;
}
/** Duas casas, com a metade para longe do zero (o arredondamento do Decimal do banco). */
function toMoney(units: bigint): string {
 const cent = 10n ** BigInt(SCALE - 2);
 const cents = ((units < 0n ? -units : units) + cent / 2n) / cent;
 return `${units < 0n ? "-" : ""}${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}
/** Uma leitura anterior à paginação. Decimal do banco nunca passa por Number. */
export function summarizeFines(rows: readonly Row[], now = new Date()): FineSummary {
 let amount = 0n, dueSoonCount = 0;
 const statuses = new Map<string, number>();
 const agencies = new Map<string, {label: string; amount: bigint}>();
 const until = Math.floor(now.getTime()/86400000) + 7;
 for (const row of rows) {
  const value = toUnits(String(row.valor)); amount += value;
  statuses.set(row.status, (statuses.get(row.status) ?? 0)+1);
  const label = row.orgao.trim() || "Órgão não informado";
  const key = row.orgao.trim().toLocaleLowerCase("pt-BR") || "sem-orgao";
  const group = agencies.get(key) ?? {label, amount: 0n};
  group.amount += value; agencies.set(key,group);
  if (!["deferida","paga","cancelada"].includes(row.status) && [row.prazo_recurso,row.prazo_pagamento].some(date => date && Math.floor(date.getTime()/86400000)<=until)) dueSoonCount++;
 }
 return {count: rows.length, totalValor: toMoney(amount), dueSoonCount,
  byStatus: [...statuses].map(([status,count])=>({status,count})),
  byAgency: [...agencies].sort((a,b)=>a[1].amount === b[1].amount ? 0 : b[1].amount > a[1].amount ? 1 : -1).map(([key,g])=>({key,label:g.label,amount:toMoney(g.amount)}))};
}
