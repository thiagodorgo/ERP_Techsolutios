import { saoPauloDay } from "../../../lib/sao-paulo-day";

export type SettlementPeriod = { readonly key: string; readonly label: string; readonly phrase: string; readonly from: string; readonly to: string };

const civil = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** Os quatro períodos dos indicadores, em datas civis de São Paulo (o calendário que o servidor usa no filtro). */
export function settlementPeriods(now: Date = new Date()): readonly SettlementPeriod[] {
  const today = saoPauloDay(now.toISOString())!;
  const [year, month, day] = today.split("-").map(Number);
  return [
    { key: "hoje", label: "Hoje", phrase: "hoje", from: today, to: today },
    { key: "sete-dias", label: "Últimos 7 dias", phrase: "nos últimos 7 dias", from: civil(year, month - 1, day - 6), to: today },
    { key: "mes", label: "Este mês", phrase: "neste mês", from: civil(year, month - 1, 1), to: civil(year, month, 0) },
    { key: "mes-passado", label: "Mês passado", phrase: "no mês passado", from: civil(year, month - 2, 1), to: civil(year, month - 1, 0) },
  ];
}
