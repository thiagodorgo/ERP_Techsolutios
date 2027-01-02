import { auctionReferenceInstant, localDateStr } from "../../utils/local-calendar.js";
import { AuctionError } from "./auction.types.js";

export type AuctionSaleCalendar = {
  readonly timezone: string;
  readonly enteredAt?: Date;
  readonly sentAt?: Date;
  readonly previousSaleOn?: string;
  readonly eventDate?: string;
};

export function auctionDailyStop({ auctionOn, timezone }: { auctionOn: string; timezone: string }): Date {
  const lastSecond = auctionReferenceInstant(auctionOn, { hour: 23, minute: 59, second: 59 }, timezone);
  const candidate = new Date(lastSecond.getTime() + 999);
  if (localDateStr(candidate, timezone) === auctionOn
    && localDateStr(new Date(candidate.getTime() + 1), timezone) !== auctionOn) return candidate;

  // Uma transição à meia-noite pode repetir ou suprimir o último horário civil.
  // Partimos do meio-dia e procuramos a fronteira real no calendário do pátio.
  let before = auctionReferenceInstant(auctionOn, { hour: 12, minute: 0, second: 0 }, timezone).getTime();
  let after = before + 36 * 3_600_000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDateStr(new Date(middle), timezone) <= auctionOn) before = middle;
    else after = middle;
  }
  const end = new Date(before);
  if (localDateStr(end, timezone) !== auctionOn) {
    throw new AuctionError(422, "AUCTION_INVALID", "auction_date_invalid", "Esse dia não existe no calendário local do pátio.");
  }
  return end;
}

type DateProblem = "AUCTION_DATE_REQUIRED" | "AUCTION_DATE_INVALID" | "AUCTION_DATE_DIFFERS";

export function resolveAuctionOn({ fileDate, eventDate, acceptedDifference }: {
  fileDate?: string;
  eventDate?: string;
  acceptedDifference?: boolean;
}): { auctionOn: string } | { code: DateProblem } {
  const auctionOn = fileDate ?? eventDate;
  if (auctionOn === undefined) return { code: "AUCTION_DATE_REQUIRED" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(auctionOn)) return { code: "AUCTION_DATE_INVALID" };
  const date = new Date(`${auctionOn}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== auctionOn) {
    return { code: "AUCTION_DATE_INVALID" };
  }
  if (fileDate && eventDate && fileDate !== eventDate) {
    if (!acceptedDifference) return { code: "AUCTION_DATE_DIFFERS" };
  }
  return { auctionOn };
}

export function requireAuctionOn(calendar: AuctionSaleCalendar, fileDate: string | undefined, acceptedDifference: boolean | undefined, now: Date): string {
  const { timezone, eventDate, enteredAt, sentAt, previousSaleOn } = calendar;
  const result = resolveAuctionOn({ fileDate, eventDate, acceptedDifference });
  const candidate = "auctionOn" in result ? result.auctionOn : result.code === "AUCTION_DATE_DIFFERS" ? fileDate : undefined;
  if (candidate && previousSaleOn && candidate < previousSaleOn // LEIDIA:n5
  ) {
    throw new AuctionError(422, "AUCTION_INVALID", "auction_date_invalid", "A data do leilão não pode ser anterior à venda desfeita por falta de pagamento.");
  }
  if (candidate && (candidate > localDateStr(now, timezone)
    || (enteredAt && candidate < localDateStr(enteredAt, timezone))
    || (sentAt && candidate < localDateStr(sentAt, timezone)))) {
    throw new AuctionError(422, "AUCTION_INVALID", "auction_date_invalid", "A data do leilão não pode ser futura nem anterior à entrada ou ao envio.");
  }
  if ("code" in result) {
    const message = result.code === "AUCTION_DATE_DIFFERS"
      ? `Data informada: ${fileDate}; data do leilão: ${eventDate}. Confirme a data informada para continuar.`
      : result.code === "AUCTION_DATE_REQUIRED" ? "Informe a data do leilão." : "Informe uma data de leilão válida.";
    throw new AuctionError(422, "AUCTION_INVALID", result.code.toLowerCase(), message);
  }
  return result.auctionOn;
}

export function assertSameRecordedAuctionDay(recorded: string | undefined, requested: string): void {
  if (recorded && recorded !== requested) {
    throw new AuctionError(422, "AUCTION_INVALID", "auction_date_differs", "A data informada difere da data já gravada para esta venda.");
  }
}
