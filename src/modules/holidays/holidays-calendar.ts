// B-LEG-M12-02 — motor PURO de materialização de feriados por ano (zero I/O). O M03 (cálculo de
// prazo/diária) importa daqui SEM acoplar ao service — mesma disciplina de jurisdiction.defaults.
// A recorrência DD/MM do velho vira datas concretas "YYYY-MM-DD"; 29/02 só materializa em ano
// bissexto (regra do bloco). Funções puras e determinísticas, testáveis por DI.

export type HolidayRecurrence = {
  readonly month: number; // 1-based
  readonly day: number; // 1-based
};

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// Nº de dias do mês num ano concreto (fevereiro depende do bissexto).
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// Recorrência válida? month 1..12; day 1..31 e compatível com o mês. 29/02 é VÁLIDO (só materializa
// em ano bissexto); 30/02 e 31/04 são inválidos (nunca materializam).
export function isValidMonthDay(month: number, day: number): boolean {
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(day) || day < 1 || day > 31) return false;
  // Fevereiro aceita até 29 (o dia 29 só existe em ano bissexto — tratado na materialização).
  const maxDay = month === 2 ? 29 : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day <= maxDay;
}

// Data concreta "YYYY-MM-DD" da recorrência no ano, ou null quando a data não existe naquele ano
// (caso único: 29/02 em ano não bissexto).
export function materializeRecurrence(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1 || year > 9999) return null;
  if (!isValidMonthDay(month, day)) return null;
  if (month === 2 && day === 29 && !isLeapYear(year)) return null;
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${mm}-${dd}`;
}

// Todas as datas concretas do ano, ordenadas e sem repetição.
export function materializeYear(year: number, recurrences: readonly HolidayRecurrence[]): string[] {
  const dates = new Set<string>();
  for (const recurrence of recurrences) {
    const date = materializeRecurrence(year, recurrence.month, recurrence.day);
    if (date) dates.add(date);
  }
  return [...dates].sort();
}

// Uma data "YYYY-MM-DD" é feriado? Casa a recorrência com o ano da própria data (29/02 cai fora em
// ano não bissexto — nunca falso-positivo).
export function isHolidayDate(dateStr: string, recurrences: readonly HolidayRecurrence[]): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidMonthDay(month, day)) return false;
  return recurrences.some((recurrence) => recurrence.month === month && recurrence.day === day);
}

export function toHolidayRecurrence(input: { readonly month: number; readonly day: number }): HolidayRecurrence {
  return { month: input.month, day: input.day };
}