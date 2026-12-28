import { auctionReferenceInstant, localDateStr } from "../../src/utils/local-calendar.js";

const TIMEZONE = "America/Sao_Paulo";
const DAY_MS = 86_400_000;

export function auctionSaleFixture(daysInCustody: number, asOf = new Date()) {
  const auctionOn = localDateStr(asOf, TIMEZONE);
  // Shift the date label before interpreting midnight in the yard's time zone.
  const utcDate = Date.parse(auctionOn) - daysInCustody * DAY_MS;
  const entryDay = new Date(utcDate).toISOString().slice(0, 10);
  const enteredAt = auctionReferenceInstant(entryDay, { hour: 0, minute: 0, second: 0 }, TIMEZONE);
  return { enteredAt, auctionOn, asOf };
}
