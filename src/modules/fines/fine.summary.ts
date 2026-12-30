import { Prisma } from "@prisma/client";

export type FineSummary = {
 readonly count: number; readonly totalValor: string; readonly dueSoonCount: number;
 readonly byStatus: readonly {status: string; count: number}[];
 readonly byAgency: readonly {key: string; label: string; amount: string}[];
};
type Row = {valor: unknown; status: string; orgao: string; prazo_recurso?: Date | null; prazo_pagamento?: Date | null};
/** Uma leitura anterior à paginação. Decimal do banco nunca passa por Number. */
export function summarizeFines(rows: readonly Row[], now = new Date()): FineSummary {
 let amount = new Prisma.Decimal(0), dueSoonCount = 0;
 const statuses = new Map<string, number>();
 const agencies = new Map<string, {label: string; amount: Prisma.Decimal}>();
 const until = Math.floor(now.getTime()/86400000) + 7;
 for (const row of rows) {
  const value = new Prisma.Decimal(String(row.valor)); amount = amount.add(value);
  statuses.set(row.status, (statuses.get(row.status) ?? 0)+1);
  const label = row.orgao.trim() || "Órgão não informado";
  const key = row.orgao.trim().toLocaleLowerCase("pt-BR") || "sem-orgao";
  const group = agencies.get(key) ?? {label, amount: new Prisma.Decimal(0)};
  group.amount = group.amount.add(value); agencies.set(key,group);
  if (!["deferida","paga","cancelada"].includes(row.status) && [row.prazo_recurso,row.prazo_pagamento].some(date => date && Math.floor(date.getTime()/86400000)<=until)) dueSoonCount++;
 }
 return {count: rows.length, totalValor: amount.toFixed(2), dueSoonCount,
  byStatus: [...statuses].map(([status,count])=>({status,count})),
  byAgency: [...agencies].sort((a,b)=>b[1].amount.comparedTo(a[1].amount)).map(([key,g])=>({key,label:g.label,amount:g.amount.toFixed(2)}))};
}
