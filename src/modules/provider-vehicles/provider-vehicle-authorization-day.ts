import { deriveBusinessDate } from "../../config/business-time.js";

const UTC_DAY_MS = 86_400_000;
const AUTHORIZATION_END_OF_DAY = "T23:59:59.999-03:00";

// A validade da autorização é um DIA. Meia-noite UTC exata é data pura (tela antiga e carga do legado): vale o dia UTC.
// Qualquer outro instante: o dia no fuso de negócio. Nunca comparar os instantes.
export function authorizationDayOf(until: Date): string {
  if (until.getTime() % UTC_DAY_MS === 0) return until.toISOString().slice(0, 10);
  return deriveBusinessDate(until);
}

// O dia corrente no fuso de quem pergunta: o do pátio na liberação, o de negócio na lista de reboques.
export function authorizationToday(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// A única comparação de validade do sistema: o último dia vale inteiro.
export function isAuthorizationExpired(until: Date, now: Date, timezone: string): boolean {
  return authorizationDayOf(until) < authorizationToday(now, timezone);
}

// Texto público: fim do dia da validade com o fuso explícito; os 10 primeiros caracteres são o dia.
export function authorizationUntilIso(until: Date): string {
  return `${authorizationDayOf(until)}${AUTHORIZATION_END_OF_DAY}`;
}
