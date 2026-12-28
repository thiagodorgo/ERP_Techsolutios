import { withoutResultAmounts } from "./auction-result-compare.js";

// Dinheiro do leilão (arremate, dívida congelada, custos, saldos) fora do corpo de quem não vê valores.
// Um ponto só: o sendResult de auction.routes.ts. A chave SOME: nem zero nem null, que a tela leria como R$ 0,00.
// A decisão de quem vê é canReadNonDebtMoney (core-saas/permissions/money-visibility.ts), nunca daqui.

// Somem sempre, mesmo sem valor: a presença da chave já diria que há (ou não há) saldo.
const AUCTION_MONEY_KEYS: ReadonlySet<string> = new Set([
  "soldAmount", "debtSnapshotAmount", "debt_snapshot_amount", "saldo_devedor_residual",
  "hammerAmount", "auctionCostAmount", "removalStorageClaim", "ownerBalanceAmount", "shortfallAmount",
  "amount", "claimAmount",
]);

// Têm permissão própria, já conferida em quem monta o corpo: avaliação sigilosa (auction:appraise) e saldo projetado
// do lote (charging:project), além da venda na relação de retiradas (reports:money:read).
const OWN_PERMISSION_KEYS: ReadonlySet<string> = new Set(["appraisalAmount", "minBidAmount", "balance", "balance_snapshot", "sold_amount", "total_sold_amount"]);

// Rede para campo novo que ninguém listou: nome de dinheiro com valor numérico ("custo", nunca "custody").
const MONEY_NAME = /(amount|price|value|valor|debt|divida|hammer|arremat|balance|saldo|claim|shortfall|cost|custo(?!d)|revenue)/i;

function isNumeric(value: unknown): boolean {
  return typeof value === "number" || (typeof value === "string" && /^-?\d+([.,]\d+)?$/.test(value.trim()));
}

export function withoutAuctionMoney(body: unknown): unknown {
  // Mede o que de fato sairia no JSON: Decimal e Date já viram texto aqui.
  return body === undefined ? undefined : strip(JSON.parse(JSON.stringify(body)));
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value === "string") return withoutResultAmounts(value);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, item]) => !AUCTION_MONEY_KEYS.has(key) && (OWN_PERMISSION_KEYS.has(key) || !(MONEY_NAME.test(key) && isNumeric(item))))
      .map(([key, item]) => [key, strip(item)]),
  );
}
