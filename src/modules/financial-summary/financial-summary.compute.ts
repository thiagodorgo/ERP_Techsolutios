import { FINANCIAL_ENTRY_PAYMENT_METHODS } from "../financial-entries/financial-entry.types.js";
import { withoutReversedPairs } from "../financial-entries/reversed-pairs.js";
import { deriveCompetencia, isTitleOverdue, roundMoney, titleOpenBalanceCents } from "../financial-titles/index.js";
import { FINANCIAL_TITLE_SOURCE_TYPES, type FinancialTitleSourceType } from "../financial-titles/financial-title.types.js";
import type { CashFlowPoint, DirectionSummary, FinancialSummary, FleetSummary, PaymentMethodSettlement, RecentTitle } from "./financial-summary.types.js";
import { CASH_FLOW_MONTHS, RECENT_TITLES_LIMIT } from "./financial-summary.types.js";

// B-LEG-M13-08 (08a) — rótulo técnico do bucket de meios fora do allowlist (dado legado); a UI o mostra como "Outro"
// e NÃO o torna clicável (P-R1850-1 parada). Não é um dos seis meios canônicos.
export const SETTLED_PAYMENT_METHOD_OTHER = "other";

// Projeções mínimas (o que o agregado precisa de cada fonte) — desacopla o compute PURO dos tipos completos
// dos módulos, para InMemory e Prisma alimentarem os mesmos cálculos.
export type TitleRow = {
  readonly id: string;
  readonly direction: string; // receivable|payable
  readonly status: string; // open|scheduled|partially_paid|paid|in_dispute|cancelled
  readonly amount: number;
  readonly paidAmount: number;
  // B-LEG-M04-03d — abatimento conta no saldo em aberto (P-SNAPSHOT-FECHAMENTO-ABATIMENTO-2112). Ausente = 0 (legado).
  readonly abatementAmount?: number;
  readonly dueDate: Date;
  readonly partyName?: string;
  readonly createdAt: Date;
  readonly sourceType?: string | null;
  readonly competencia?: string;
};
// B-LEG-M13-08 (08a) — `paymentMethod` é OPCIONAL: projeção antiga sem o campo cai em "Outro" (nunca quebra o resumo).
export type EntryRow = { readonly direction: string; readonly amount: number; readonly competencia: string; readonly paymentMethod?: string; readonly drawerSupply?: boolean; readonly id?: string; readonly reversalOf?: string | null };
export type ChequeRow = {
  readonly direction: string;
  readonly status: string;
  readonly amount: number;
  // B-SAN3-12a (§4.7) — título vinculado (ausente/null = cheque sem título).
  readonly titleId?: string | null;
};
export type AccountBalanceRow = { readonly openingBalance: number; readonly inflow: number; readonly outflow: number };

// Aberto = status ∉ {paid,cancelled}. openAmount = Σ(amount − paidAmount). Vencido = `isTitleOverdue`, a MESMA regra
// da lista de títulos: o dia civil do vencimento já passou em São Paulo. Quem vence hoje ainda não está vencido.
function isOpen(status: string): boolean {
  return status !== "paid" && status !== "cancelled";
}

// Saldo em aberto da linha, em centavos, pela MESMA função partilhada do recorte de títulos
// (titleOpenBalanceCents): valor − pago − abatimento. Um título quitado com abatimento
// (paid + abated == amount) fica 0 — nunca aparece como saldo em aberto no Dashboard.
function openBalanceCents(row: TitleRow): number {
  return titleOpenBalanceCents({ amount: row.amount, paidAmount: row.paidAmount, abatementAmount: row.abatementAmount ?? 0 });
}

function summarizeDirection(rows: readonly TitleRow[], now: Date): DirectionSummary {
  let openAmount = 0;
  let openCount = 0;
  let overdueAmount = 0;
  let overdueCount = 0;
  let inDisputeCount = 0;
  for (const row of rows) {
    if (row.status === "in_dispute") inDisputeCount += 1;
    if (!isOpen(row.status)) continue;
    const remaining = openBalanceCents(row) / 100;
    openAmount += remaining;
    openCount += 1;
    if (isTitleOverdue(row.status, row.dueDate, now)) {
      overdueAmount += remaining;
      overdueCount += 1;
    }
  }
  return {
    openAmount: roundMoney(openAmount),
    openCount,
    overdueAmount: roundMoney(overdueAmount),
    overdueCount,
    inDisputeCount,
  };
}

function summarizeFleet(rows: readonly TitleRow[], competencia: string): FleetSummary {
  const sources = new Map<string, { sourceType: FinancialTitleSourceType; monthCents: number; openCents: number }>(
    FINANCIAL_TITLE_SOURCE_TYPES.map((sourceType) => [sourceType, { sourceType, monthCents: 0, openCents: 0 }]),
  );
  for (const row of rows) {
    if (row.status === "cancelled") continue; // frota
    if (row.sourceType == null) continue;
    const source = sources.get(row.sourceType);
    if (source === undefined) continue;
    const amountCents = Math.round(row.amount * 100);
    if (row.competencia === competencia) source.monthCents += amountCents;
    if (isOpen(row.status)) source.openCents += openBalanceCents(row);
  }

  let monthCents = 0;
  let openCents = 0;
  const bySource = Array.from(sources.values(), (source) => {
    monthCents += source.monthCents;
    openCents += source.openCents;
    return { sourceType: source.sourceType, monthAmount: source.monthCents / 100, openAmount: source.openCents / 100 };
  });
  return { competencia, monthAmount: monthCents / 100, openAmount: openCents / 100, bySource };
}

// Aberto (não liquidado) primeiro, depois o mais RECENTE (createdAt desc), desempate por id — determinístico.
function compareRecent(left: TitleRow, right: TitleRow): number {
  const leftOpen = isOpen(left.status);
  const rightOpen = isOpen(right.status);
  if (leftOpen !== rightOpen) return leftOpen ? -1 : 1;
  return right.createdAt.getTime() - left.createdAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
}

function toRecentTitle(row: TitleRow, now: Date): RecentTitle {
  const open = isOpen(row.status);
  return {
    id: row.id,
    direction: row.direction,
    partyName: row.partyName ?? "",
    amount: roundMoney(row.amount),
    openAmount: roundMoney(open ? openBalanceCents(row) / 100 : 0),
    dueDate: row.dueDate,
    status: row.status,
    overdue: isTitleOverdue(row.status, row.dueDate, now),
  };
}

// Janela de N competências terminando na competência CORRENTE (ordem cronológica). A âncora é a competência de
// NEGÓCIO de `now` (deriveCompetencia, fuso America/Sao_Paulo) — NÃO o mês UTC — e o retrocesso é aritmética de
// calendário PURA sobre 'YYYY-MM' (fecha a ALTA da junta: numa virada de mês em horário BR o bucket terminal
// batia 1 mês à frente do settledThisMonth, inclusive virando o ano).
export function cashFlowCompetencias(now: Date, months: number): string[] {
  const [year, month] = deriveCompetencia(now).split("-").map(Number); // month ∈ 1..12
  const out: string[] = [];
  for (let back = months - 1; back >= 0; back -= 1) {
    const index = year * 12 + (month - 1) - back; // índice absoluto de mês (0-based no mês)
    const bucketYear = Math.floor(index / 12);
    const bucketMonth = (index % 12) + 1;
    out.push(`${bucketYear}-${String(bucketMonth).padStart(2, "0")}`);
  }
  return out;
}

function buildCashFlow(entries: readonly EntryRow[], competencias: readonly string[]): CashFlowPoint[] {
  const inflow = new Map<string, number>();
  const outflow = new Map<string, number>();
  for (const entry of entries) {
    const bucket = entry.direction === "in" ? inflow : outflow;
    bucket.set(entry.competencia, (bucket.get(entry.competencia) ?? 0) + entry.amount);
  }
  return competencias.map((competencia) => ({
    competencia,
    inflow: roundMoney(inflow.get(competencia) ?? 0),
    outflow: roundMoney(outflow.get(competencia) ?? 0),
  }));
}

// Cheque PENDENTE = ainda em jogo (registered|deposited) — nem compensado, nem devolvido, nem cancelado.
function isChequePending(status: string): boolean {
  return status === "registered" || status === "deposited";
}

const ALLOWLISTED_PAYMENT_METHODS = new Set<string>(FINANCIAL_ENTRY_PAYMENT_METHODS);

function toSettlement(method: string, acc: { inflow: number; outflow: number; count: number }): PaymentMethodSettlement {
  const inflow = roundMoney(acc.inflow);
  const outflow = roundMoney(acc.outflow);
  return { paymentMethod: method, inflow, outflow, net: roundMoney(inflow - outflow), entryCount: acc.count };
}

// B-LEG-M13-08 (08a) — liquidado por MEIO DE PAGAMENTO da competência CORRENTE. Soma NO BACKEND (o front nunca soma):
// agrupa in/out por meio, SEMPRE devolve os seis meios do allowlist (inclusive zerados, na ordem canônica) e, só quando
// houver token fora do allowlist (dado legado), acrescenta um item "Outro" no fim — sem inventar valor (R-1850.4).
export function summarizeByPaymentMethod(entries: readonly EntryRow[], competencia: string): PaymentMethodSettlement[] {
  const acc = new Map<string, { inflow: number; outflow: number; count: number }>();
  for (const entry of entries) {
    if (entry.competencia !== competencia) continue;
    const method = entry.paymentMethod !== undefined && ALLOWLISTED_PAYMENT_METHODS.has(entry.paymentMethod) ? entry.paymentMethod : SETTLED_PAYMENT_METHOD_OTHER;
    const bucket = acc.get(method) ?? { inflow: 0, outflow: 0, count: 0 };
    if (entry.direction === "in") bucket.inflow += entry.amount;
    else if (entry.direction === "out") bucket.outflow += entry.amount;
    bucket.count += 1;
    acc.set(method, bucket);
  }
  const out: PaymentMethodSettlement[] = FINANCIAL_ENTRY_PAYMENT_METHODS.map((method) =>
    toSettlement(method, acc.get(method) ?? { inflow: 0, outflow: 0, count: 0 }),
  );
  const other = acc.get(SETTLED_PAYMENT_METHOD_OTHER);
  if (other && other.count > 0) out.push(toSettlement(SETTLED_PAYMENT_METHOD_OTHER, other));
  return out;
}

// Monta o agregado completo a partir das projeções já carregadas (título/lançamento/cheque/saldos de conta).
export function computeFinancialSummary(input: {
  readonly titles: readonly TitleRow[];
  readonly entries: readonly EntryRow[];
  readonly cheques: readonly ChequeRow[];
  readonly accounts: readonly AccountBalanceRow[];
  readonly currency: string;
  readonly now: Date;
}): FinancialSummary {
  const entries = withoutReversedPairs(input.entries.filter((entry) => !entry.drawerSupply));
  const receivable = summarizeDirection(input.titles.filter((t) => t.direction === "receivable"), input.now);
  const payable = summarizeDirection(input.titles.filter((t) => t.direction === "payable"), input.now);

  const competencia = deriveCompetencia(input.now);
  let monthInflow = 0;
  let monthOutflow = 0;
  for (const entry of entries) {
    if (entry.competencia !== competencia) continue;
    if (entry.direction === "in") monthInflow += entry.amount;
    else if (entry.direction === "out") monthOutflow += entry.amount;
  }

  // Arredonda cada componente ANTES de agregar (paridade com balance() do Ω4-6 → reconcilia com o extrato
  // por-conta sem drift de centavo em cenários float-adversariais).
  const totalBalance = input.accounts.reduce(
    (total, a) => total + (roundMoney(a.openingBalance) + roundMoney(a.inflow) - roundMoney(a.outflow)),
    0,
  );

  const chequePending = { pendingReceivedCount: 0, pendingReceivedAmount: 0, pendingIssuedCount: 0, pendingIssuedAmount: 0 };
  let linkedPendingCount = 0;
  let linkedPendingAmount = 0;
  for (const cheque of input.cheques) {
    if (!isChequePending(cheque.status)) continue;
    if (cheque.titleId != null) {
      linkedPendingCount += 1;
      linkedPendingAmount += cheque.amount;
    }
    if (cheque.direction === "received") {
      chequePending.pendingReceivedCount += 1;
      chequePending.pendingReceivedAmount += cheque.amount;
    } else if (cheque.direction === "issued") {
      chequePending.pendingIssuedCount += 1;
      chequePending.pendingIssuedAmount += cheque.amount;
    }
  }

  const recentTitles = [...input.titles].sort(compareRecent).slice(0, RECENT_TITLES_LIMIT).map((row) => toRecentTitle(row, input.now));

  return {
    receivable,
    payable,
    fleet: summarizeFleet(input.titles, competencia),
    settledThisMonth: { competencia, inflow: roundMoney(monthInflow), outflow: roundMoney(monthOutflow) },
    // `consolidated: false` quem acrescenta é o repositório, que sabe se alguma conta ficou de fora do caixa
    // (B-SEG-FINANCEIRO-PATIO, §4.4-2): esta função só enxerga as contas JÁ filtradas.
    cash: { totalBalance: roundMoney(totalBalance), accountCount: input.accounts.length, currency: input.currency },
    cheques: {
      pendingReceivedCount: chequePending.pendingReceivedCount,
      pendingReceivedAmount: roundMoney(chequePending.pendingReceivedAmount),
      pendingIssuedCount: chequePending.pendingIssuedCount,
      pendingIssuedAmount: roundMoney(chequePending.pendingIssuedAmount),
      linkedPendingCount,
      linkedPendingAmount: roundMoney(linkedPendingAmount),
    },
    cashFlow: buildCashFlow(entries, cashFlowCompetencias(input.now, CASH_FLOW_MONTHS)),
    recentTitles,
    settledByPaymentMethod: summarizeByPaymentMethod(entries, competencia),
  };
}
