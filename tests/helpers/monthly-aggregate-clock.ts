import { deriveCompetencia } from "../../src/config/business-time.js";

export const monthlyAggregateInstants = [
  "2027-01-01T02:00:00.000Z", // Ainda 31/12 em São Paulo.
  "2027-01-01T02:59:59.999Z",
  "2027-01-01T03:00:00.000Z", // Primeira hora do mês e do ano.
  "2027-01-01T03:30:00.000Z",
  "2027-02-01T03:00:00.000Z", // Virada mensal sem virada anual.
] as const;

export function monthlyAggregateRows(now: Date) {
  const competencia = deriveCompetencia(now);
  const [year, month] = competencia.split("-").map(Number);
  const previous = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
  return [
    { acc: 0, direction: "in", amount: 10.1, at: `${previous}-28T23:30:00-03:00` },
    { acc: 1, direction: "in", amount: 0.2, at: now.toISOString() },
    { acc: 0, direction: "out", amount: 3.3, at: now.toISOString() },
  ] as const;
}
