import { parseNotificationEdictFilters } from '../reports/report.validators.js';

export function parseNotificationEdictMonth(value: unknown): { month: string; previousMonth: string } {
  const { month } = parseNotificationEdictFilters({ month: value });
  const [year, number] = month.split('-').map(Number);
  const previousYear = number === 1 ? year! - 1 : year!;
  const previousNumber = number === 1 ? 12 : number! - 1;
  return { month, previousMonth: `${String(previousYear).padStart(4, '0')}-${String(previousNumber).padStart(2, '0')}` };
}
