import { BUSINESS_TIMEZONE, deriveBusinessDate } from "../../config/business-time.js";
import { ReportError, type CashFlowProjectionItem, type CashFlowProjectionItemsQuery, type CashFlowProjectionItemsResult, type CashFlowProjectionQuery, type CashFlowProjectionRepositoryResult, type CashFlowProjectionResult, type ProjectionAccount, type ProjectionData, type ProjectionTitle, type ProjectionYard } from "./report.types.js";

// Centavos BigInt: nunca há conversão de dinheiro por Number nem soma de ponto flutuante.
export function projectionCents(value: string): bigint {
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("invalid_projection_money");
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const cents = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -cents : cents;
}
export function projectionMoney(value: bigint): string {
  const sign = value < 0n ? "-" : ""; const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}
// Saldo em aberto da projeção em centavos exatos (BigInt): valor − pago − abatimento. Espelho, para a projeção,
// da MESMA conta de titleOpenBalanceCents (recorte de títulos) — um título quitado com abatimento fica 0, nunca abre.
export function projectionTitleOpenCents(title: Pick<ProjectionTitle, "amount" | "paidAmount" | "abatementAmount">): bigint {
  return projectionCents(title.amount) - projectionCents(title.paidAmount) - projectionCents(title.abatementAmount ?? "0.00");
}
function forbidden(): never { throw new ReportError(403, "FORBIDDEN", "scope_forbidden", "Acesso não permitido."); }
function mismatch(): never { throw new ReportError(409, "REPORT_CURRENCY_MISMATCH", "currency_mismatch", "Moedas incompatíveis no relatório."); }

export function projectionAccess(input: CashFlowProjectionQuery, yards: readonly ProjectionYard[], accounts: readonly ProjectionAccount[]) {
  const allowed = new Set(yards.filter((yard) => input.organizationWide || input.allowedYardIds.includes(yard.id) || (yard.branchId !== null && input.allowedBranchIds.includes(yard.branchId))).map((yard) => yard.id));
  if (input.yardId && !allowed.has(input.yardId)) forbidden();
  if (input.branchId && !input.organizationWide && !input.allowedBranchIds.includes(input.branchId)) forbidden();
  const selected = new Set(yards.filter((yard) => allowed.has(yard.id) && (!input.yardId || yard.id === input.yardId) && (!input.branchId || yard.branchId === input.branchId)).map((yard) => yard.id));
  const includeUnscoped = input.organizationWide && !input.branchId && !input.yardId;
  const candidates = accounts.filter((account) => account.yardIds.some((yard) => yard !== null && selected.has(yard)) || includeUnscoped);
  // O saldo só vale quando a conta inteira cabe no recorte pedido; conta que serve a outro pátio não se reparte.
  const consolidated = candidates.every((account) => includeUnscoped || account.yardIds.every((yard) => yard !== null && selected.has(yard)));
  return { selected, includeUnscoped, candidates, consolidated };
}

// Só retorna movimentos de pátios autorizados; a conta parcialmente visível nunca compõe um saldo.
export function projectionFromMemory(input: CashFlowProjectionQuery, data: ProjectionData): CashFlowProjectionRepositoryResult {
  const accounts = data.accounts.map((account) => ({ ...account, yardIds: [...new Set([...account.yardIds, ...data.entries.filter((entry) => entry.accountId === account.id).map((entry) => entry.yardId)])] }));
  const access = projectionAccess(input, data.yards, accounts);
  const visible = (yard: string | null) => yard === null ? access.includeUnscoped : access.selected.has(yard);
  const titles = data.titles.filter((title) => visible(title.yardId) && title.status !== "paid" && title.status !== "cancelled" && title.dueDate <= input.to && projectionTitleOpenCents(title) > 0n);
  const activeAccounts = new Set(accounts.map((account) => account.id));
  const entries = data.entries.filter((entry) => activeAccounts.has(entry.accountId) && visible(entry.yardId) && deriveBusinessDate(entry.occurredAt) === input.today && input.from === input.today);
  if ([...titles, ...entries, ...access.candidates].some((row) => row.currency !== input.currency)) mismatch();
  let balance = 0n;
  if (access.consolidated) {
    for (const account of access.candidates) {
      balance += projectionCents(account.openingBalance);
      for (const entry of data.entries.filter((row) => row.accountId === account.id)) {
        if (entry.currency !== input.currency) mismatch();
        if (entry.direction !== "in" && entry.direction !== "out") throw new Error("invalid_entry_direction");
        balance += (entry.direction === "in" ? 1n : -1n) * projectionCents(entry.amount);
      }
    }
  }
  return { consolidated: access.consolidated, openingConfirmedBalance: access.consolidated ? projectionMoney(balance) : null, titles, entries };
}

function nextDate(value: string): string { const date = new Date(`${value}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); }
type Bucket = { confirmedIn: bigint; confirmedOut: bigint; forecastIn: bigint; forecastOut: bigint };
function emptyBucket(): Bucket { return { confirmedIn: 0n, confirmedOut: 0n, forecastIn: 0n, forecastOut: 0n }; }
function serialize(bucket: Bucket) { return { confirmedIn: projectionMoney(bucket.confirmedIn), confirmedOut: projectionMoney(bucket.confirmedOut), forecastIn: projectionMoney(bucket.forecastIn), forecastOut: projectionMoney(bucket.forecastOut) }; }
export function buildCashFlowProjection(input: CashFlowProjectionQuery, source: CashFlowProjectionRepositoryResult): CashFlowProjectionResult {
  const buckets = new Map<string, Bucket>();
  const get = (date: string) => { const existing = buckets.get(date); if (existing) return existing; const created = emptyBucket(); buckets.set(date, created); return created; };
  let receivable = 0n; let payable = 0n; let count = 0;
  for (const title of source.titles) {
    const amount = projectionTitleOpenCents(title);
    if (amount <= 0n) continue;
    if (title.dueDate < input.today) {
      if (title.direction === "receivable") receivable += amount; else if (title.direction === "payable") payable += amount; else throw new Error("invalid_title_direction");
      count += title.count ?? 1;
    } else if (title.dueDate <= input.to) {
      const bucket = get(title.dueDate);
      if (title.direction === "receivable") bucket.forecastIn += amount; else if (title.direction === "payable") bucket.forecastOut += amount; else throw new Error("invalid_title_direction");
    }
  }
  for (const entry of source.entries) {
    const date = deriveBusinessDate(entry.occurredAt);
    if (date !== input.today || date < input.from || date > input.to) continue;
    const bucket = get(date); const amount = projectionCents(entry.amount);
    if (entry.direction === "in") bucket.confirmedIn += amount; else if (entry.direction === "out") bucket.confirmedOut += amount; else throw new Error("invalid_entry_direction");
  }
  const totals = emptyBucket(); const days: CashFlowProjectionResult["days"][number][] = [];
  let projected = source.openingConfirmedBalance === null ? null : projectionCents(source.openingConfirmedBalance);
  // Movimento entre hoje e o início exibido participa do saldo sem percorrer todos os dias vazios.
  for (const [date, bucket] of buckets) {
    if (date >= input.today && date < input.from && projected !== null) projected += bucket.forecastIn - bucket.forecastOut;
  }
  for (let date = input.from; date <= input.to; date = nextDate(date)) {
    const bucket = get(date);
    if (projected !== null) projected += bucket.forecastIn - bucket.forecastOut;
    totals.confirmedIn += bucket.confirmedIn; totals.confirmedOut += bucket.confirmedOut;
    totals.forecastIn += bucket.forecastIn; totals.forecastOut += bucket.forecastOut;
    days.push({ date, ...serialize(bucket), confirmedBalance: date === input.today ? source.openingConfirmedBalance : null, projectedBalance: projected === null ? null : projectionMoney(projected) });
    if (date === input.to) break;
  }
  return { period: { from: input.from, to: input.to, timezone: BUSINESS_TIMEZONE }, currency: input.currency, consolidated: source.consolidated, openingConfirmedBalance: source.openingConfirmedBalance, totals: serialize(totals), overdueOpen: { receivable: projectionMoney(receivable), payable: projectionMoney(payable), count }, days };
}

// ---------------------------------------------------------------------------
// B-LEG-M04-06 (06a, corte dos itens) — detalhe paginado que explica a série.
// Recebe as linhas JÁ recortadas pelo predicado canônico da série (mesmo acesso, mesma transação/RLS)
// e aplica SOMENTE a janela [from, to], a ordenação determinística (date ASC, kind ASC — confirmado
// antes de previsto —, sourceId ASC) e a paginação, depois dos filtros. `total` e `totalAmount` valem
// para o conjunto filtrado inteiro, inclusive em página vazia; soma em centavos BigInt, nunca Number.
// Vencidos anteriores à data-base não viram item: permanecem só no agregado `overdueOpen` da série.
// ---------------------------------------------------------------------------
function titleItemDirection(direction: string): "in" | "out" {
  if (direction === "receivable") return "in";
  if (direction === "payable") return "out";
  throw new Error("invalid_title_direction");
}
function entryItemDirection(direction: string): "in" | "out" {
  if (direction === "in" || direction === "out") return direction;
  throw new Error("invalid_entry_direction");
}
function compareItems(left: CashFlowProjectionItem, right: CashFlowProjectionItem): number {
  if (left.date !== right.date) return left.date < right.date ? -1 : 1;
  if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1; // "confirmed" < "forecast"
  if (left.sourceId !== right.sourceId) return left.sourceId < right.sourceId ? -1 : 1;
  return 0;
}

export function projectionItemsFromRows(input: CashFlowProjectionItemsQuery, source: Pick<CashFlowProjectionRepositoryResult, "titles" | "entries">): CashFlowProjectionItemsResult {
  const items: CashFlowProjectionItem[] = [];
  let totalAmount = 0n;
  for (const title of source.titles) {
    if (title.dueDate < input.from || title.dueDate > input.to) continue;
    const remaining = projectionTitleOpenCents(title); // âncora M-PROJ-ITENS-01
    if (remaining <= 0n) continue;
    items.push({ source: "title", sourceId: title.id, date: title.dueDate, direction: titleItemDirection(title.direction), kind: "forecast", amount: projectionMoney(remaining), currency: title.currency, description: title.description ?? null, partyName: title.partyName ?? null });
    totalAmount += remaining;
  }
  for (const entry of source.entries) {
    const date = deriveBusinessDate(entry.occurredAt);
    if (date !== input.today || date < input.from || date > input.to) continue;
    const amount = projectionCents(entry.amount);
    items.push({ source: "entry", sourceId: entry.id, date, direction: entryItemDirection(entry.direction), kind: "confirmed", amount: projectionMoney(amount), currency: entry.currency, description: entry.description ?? null, partyName: null });
    totalAmount += amount;
  }
  items.sort(compareItems);
  return { items: items.slice(input.offset, input.offset + input.limit), total: items.length, totalAmount: projectionMoney(totalAmount), limit: input.limit, offset: input.offset };
}

export function projectionItemsFromMemory(input: CashFlowProjectionItemsQuery, data: ProjectionData): CashFlowProjectionItemsResult {
  const { titles, entries } = projectionFromMemory(input, data);
  return projectionItemsFromRows(input, { titles, entries });
}
