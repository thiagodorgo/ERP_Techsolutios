import { chargePaidCents, isExigibleCharge, summarizeOpenCharges } from "./charge.repository.js";
import { overCapDailyIds, type ChargeDueContext } from "./charge.settlement-core.js";
import type { ProcessCharge } from "./charge.types.js";

export { overCapDailyIds, type ChargeDueContext } from "./charge.settlement-core.js";

export function summarizeCappedCharges(ctx: ChargeDueContext | undefined, lines: readonly ProcessCharge[], now: Date = new Date(), limit?: number) {
  const excluded = overCapDailyIds(ctx, lines, now, limit);
  const summary = summarizeOpenCharges(lines, excluded);
  const paidCents = lines.filter(isExigibleCharge).reduce((sum, line) => sum + chargePaidCents(line, lines), 0);
  return { ...summary, totalCents: paidCents + summary.dueCents };
}
