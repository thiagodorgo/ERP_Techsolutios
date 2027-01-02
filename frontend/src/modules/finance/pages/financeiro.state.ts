import { useRef } from "react";

import { SETTLED_PAYMENT_METHOD_OTHER } from "../dashboard/financial-summary.types";

import { paymentMethodLabel } from "../entries/useFinanceActions";
import type { EntriesAggregate, FinancialEntriesFilters } from "../entries/financial-entries.types";
import type { FinancialTitle } from "../titles/financial-titles.types";

// B-SAN3-12b (§6.3 do plano) — o ESTADO NAVEGÁVEL do Financeiro na querystring: `?aba=rec|pag|ext|conc&conta=<id>&filtro=<alvo>`.
// Os redirecionamentos de /finance/charges e /finance/payments apontam para `?aba=rec` e `?aba=pag` (F13). O "alvo" é o
// filtro que um indicador ou bloco clicável aplica (D-PADRAO-BLOCOS-CLICAVEIS): visível acima da lista e removível com um
// clique. Filtro desconhecido na URL é ignorado (nunca vira filtro inventado). O filtro do EXTRATO vai ao servidor
// (`entriesFiltersFor`); o dos TÍTULOS separa linhas já carregadas por campos que o servidor deu (`overdue`, vencimento,
// situação) — contagem e seleção, nunca soma de dinheiro (F8).

export type FinanceTab = "rec" | "pag" | "ext" | "conc";

export type FinanceState = {
  readonly tab: FinanceTab;
  readonly accountId: string | null;
  readonly target: string | null;
  // B-LEG-M12-08bc — o link do cadastro (`?classification=…&classification_id=…`) e o bloco "Sem centro de custo".
  readonly classification?: { readonly type: string; readonly id: string } | null;
  readonly withoutCostCenter?: boolean;
  /** Cartão "Frota": contas a pagar que nasceram na Frota. */
  readonly fleet?: boolean;
};

export type ClassificationFilterKind = "costCenter" | "origin" | "history" | "invalid";

/** O que o endereço pede. Endereço incompleto, tipo desconhecido ou identificador malformado é "invalid". */
export function classificationKind(classification: FinanceState["classification"]): ClassificationFilterKind | null {
  if (!classification) return null;
  const { type, id } = classification;
  if ((type === "costCenter" || type === "origin" || type === "history") && UUID.test(id)) return type;
  return "invalid";
}

const TABS: readonly FinanceTab[] = ["rec", "pag", "ext", "conc"];
// B-LEG-M13-08 (08a, P-R1850-1) — `meio:<token>` filtra o extrato, incluindo "other" para meios legados.
const TARGET = /^(venc|hoje|sem7|parcial|titulo:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|dir:(in|out)|mes:\d{4}-(0[1-9]|1[0-2])(:(in|out))?|dia:\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])|idade:(0-2|3-7|8-15|16\+)|conc:(pendente|conciliado|valor|data)|meio:(cash|pix|boleto|card|transfer|check|counter_received|other))$/;
// B-LEG-M04-10 — `titulo:<UUID>` foca UM título (o recebimento que a quitação do pátio criou). Só vale nas abas de títulos
// (`rec`/`pag`); no extrato e na conciliação é ignorado (errata E4). O id nunca vira filtro do servidor: a página lê o título
// pela rota de detalhe (que exige `financial_titles:read` e resolve a organização pelo ator) e a lista mostra só ele.
const TITLE_FOCUS_PREFIX = "titulo:";
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export function isFinanceTarget(value: string | null | undefined): value is string {
  return typeof value === "string" && TARGET.test(value);
}

export function readFinanceState(search: string): FinanceState {
  const params = new URLSearchParams(search);
  const rawTab = params.get("aba");
  const tab = TABS.includes(rawTab as FinanceTab) ? (rawTab as FinanceTab) : "rec";
  const conta = params.get("conta");
  const filtro = params.get("filtro");
  const target = isFinanceTarget(filtro) && (!isTitleFocusTarget(filtro) || tab === "rec" || tab === "pag") ? filtro : null;
  const type = params.get("classification");
  const classificationId = params.get("classification_id");
  return {
    tab,
    accountId: conta && conta.trim() !== "" ? conta : null,
    target,
    ...(type !== null || classificationId !== null ? { classification: { type: type ?? "", id: classificationId ?? "" } } : {}),
    ...(params.get("sem_centro") === "1" ? { withoutCostCenter: true } : {}),
    ...(params.get("origem") === "frota" ? { fleet: true } : {}),
  };
}

/** O alvo foca um título só (`titulo:<UUID>`)? */
export function isTitleFocusTarget(target: string | null | undefined): boolean {
  return typeof target === "string" && target.startsWith(TITLE_FOCUS_PREFIX) && UUID.test(target.slice(TITLE_FOCUS_PREFIX.length));
}

/** O id do título focado pelo estado, só nas abas de títulos; senão `null`. */
export function focusedTitleId(state: FinanceState): string | null {
  const target = state.target;
  if ((state.tab !== "rec" && state.tab !== "pag") || target === null || !isTitleFocusTarget(target)) return null;
  return target.slice(TITLE_FOCUS_PREFIX.length);
}

/** O endereço que abre o Financeiro na aba A receber, reduzida ao título indicado. Id que não é UUID não vira link. */
export function titleFocusHref(titleId: string | null | undefined): string | null {
  if (typeof titleId !== "string" || !UUID.test(titleId)) return null;
  return `/finance?aba=rec&filtro=${TITLE_FOCUS_PREFIX}${encodeURIComponent(titleId)}`;
}

/** O endereço que abre o extrato de uma conta em um dia ("2026-12-22"). Sem conta, ou com dia fora do formato, não vira link. */
export function accountDayHref(accountId: string | null | undefined, day: string | null | undefined, entryId?: string | null): string | null {
  const target = `dia:${day ?? ""}`;
  if (!accountId || !isFinanceTarget(target)) return null;
  const params = new URLSearchParams(financeStateSearch({ tab: "ext", accountId, target }));
  if (entryId && UUID.test(entryId)) params.set("lancamento", entryId);
  return `/finance?${params}`;
}

export function focusedStatementEntryId(state: FinanceState, search: string): string | null {
  if (state.tab !== "ext" || !state.accountId || !state.target?.startsWith("dia:")) return null;
  const entryId = new URLSearchParams(search).get("lancamento");
  return entryId && UUID.test(entryId) ? entryId.toLowerCase() : null;
}

/** Contagem somada no servidor: resposta recebida e vazia é zero; `null` (falha ou ainda sem resposta) é "não se sabe". */
export function aggregateCount(aggregate: EntriesAggregate | null | undefined): number | null {
  if (!aggregate || aggregate.items.length > 1) return null;
  return aggregate.items[0]?.count ?? 0;
}

export function financeStateSearch(state: FinanceState): string {
  const params = new URLSearchParams({ aba: state.tab });
  if (state.accountId) params.set("conta", state.accountId);
  if (state.target) params.set("filtro", state.target);
  if (state.classification) params.set("classification", state.classification.type);
  if (state.classification) params.set("classification_id", state.classification.id);
  if (state.withoutCostCenter) params.set("sem_centro", "1");
  if (state.fleet) params.set("origem", "frota");
  return `?${params}`;
}

/** "2026-10" → "outubro"; valor fora do formato volta como veio. */
export function monthName(competencia: string): string {
  const month = Number(competencia.split("-")[1]);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? MONTHS[month - 1] : competencia;
}

export function targetLabel(target: string): string {
  if (target === "venc") return "Vencidos";
  if (target === "hoje") return "Vencem hoje";
  if (target === "sem7") return "Vencem nos próximos 7 dias";
  if (target === "parcial") return "Recebidos ou pagos em parte";
  if (isTitleFocusTarget(target)) return "Título indicado";
  if (target === "dir:in") return "Entradas";
  if (target === "dir:out") return "Saídas";
  if (target.startsWith("meio:")) {
    const method = target.slice(5);
    return method === SETTLED_PAYMENT_METHOD_OTHER ? "Outro" : paymentMethodLabel(method);
  }
  if (target.startsWith("dia:")) return `Lançamentos de ${target.slice(4).split("-").reverse().join("/")}`;
  if (target.startsWith("idade:")) {
    const age = target.slice(6);
    const label = age === "0-2" ? "até 2 dias" : age === "3-7" ? "3 a 7 dias" : age === "8-15" ? "8 a 15 dias" : "mais de 15 dias";
    return `A conciliar há ${label}`;
  }
  const [kind, value, direction] = target.split(":");
  if (kind === "mes") return `${direction === "in" ? "Entradas de " : direction === "out" ? "Saídas de " : "Lançamentos de "}${monthName(value)} de ${value.slice(0, 4)}`;
  if (kind === "conc") return { pendente: "A conciliar", conciliado: "Conciliados", valor: "Com ressalva de valor", data: "Com ressalva de data" }[value] ?? target;
  return target;
}

function lastDayOfMonth(competencia: string): string {
  const [year, month] = competencia.split("-").map(Number);
  const day = new Date(year, month, 0).getDate();
  return `${competencia}-${String(day).padStart(2, "0")}`;
}

/** Janela civil inclusiva dos seis meses que terminam no mês da data informada. */
export function sixMonthRange(date: Date = new Date()): { readonly from: string; readonly to: string } {
  const first = new Date(date.getFullYear(), date.getMonth() - 5, 1);
  const competencia = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  return {
    from: `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}-01`,
    to: lastDayOfMonth(competencia),
  };
}

function civilDate(date: Date, delta: number): string {
  return localIsoDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta));
}

/** Janela civil inclusiva dos 14 dias que terminam hoje; não usa calendário UTC. */
export function fourteenDayRange(date: Date = new Date()): { readonly from: string; readonly to: string } {
  return { from: civilDate(date, -13), to: civilDate(date, 0) };
}

/** As 14 datas civis da janela, para a grade mostrar o dia sem bucket como ausência (nunca como zero). */
export function fourteenDayDates(date: Date = new Date()): readonly string[] {
  return Array.from({ length: 14 }, (_, index) => civilDate(date, index - 13));
}

/** As 6 competências da janela de `sixMonthRange`, da mais antiga para a atual. */
export function sixMonthCompetencias(date: Date = new Date()): readonly string[] {
  return Array.from({ length: 6 }, (_, index) => {
    const month = new Date(date.getFullYear(), date.getMonth() + index - 5, 1);
    return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`;
  });
}

export type PendingAgeKey = "0-2" | "3-7" | "8-15" | "16+";

/** Faixas disjuntas da idade de pendências, por data civil inclusiva. */
export function pendingAgeRange(key: PendingAgeKey, date: Date = new Date()): { readonly from?: string; readonly to: string } {
  if (key === "0-2") return { from: civilDate(date, -2), to: civilDate(date, 0) };
  if (key === "3-7") return { from: civilDate(date, -7), to: civilDate(date, -3) };
  if (key === "8-15") return { from: civilDate(date, -15), to: civilDate(date, -8) };
  return { to: civilDate(date, -16) };
}

/** Filtros do GET /financial-entries para o estado da tela — aplicados no SERVIDOR. */
export function entriesFiltersFor(state: FinanceState): FinancialEntriesFilters {
  const filters: { -readonly [K in keyof FinancialEntriesFilters]: FinancialEntriesFilters[K] } = {};
  if (state.accountId && (state.tab === "ext" || state.tab === "conc")) filters.accountId = state.accountId;
  const target = state.tab === "ext" || state.tab === "conc" ? state.target : null;
  if (target?.startsWith("mes:")) {
    const [, competencia, direction] = target.split(":");
    filters.from = `${competencia}-01`;
    filters.to = lastDayOfMonth(competencia);
    if (direction === "in" || direction === "out") filters.direction = direction;
  } else if (target?.startsWith("dia:")) {
    filters.from = target.slice(4);
    filters.to = target.slice(4);
  } else if (target?.startsWith("idade:")) {
    const range = pendingAgeRange(target.slice(6) as PendingAgeKey);
    filters.from = range.from;
    filters.to = range.to;
    filters.reconciled = false;
  } else if (target?.startsWith("meio:")) {
    filters.paymentMethod = target.slice(5);
  } else if (target === "dir:in" || target === "dir:out") {
    filters.direction = target === "dir:in" ? "in" : "out";
  } else if (target === "conc:pendente") {
    filters.reconciled = false;
  } else if (target === "conc:conciliado") {
    filters.reconciled = true;
  } else if (target === "conc:valor" || target === "conc:data") {
    filters.reconciled = true;
    filters.divergenceType = target === "conc:valor" ? "value" : "date";
  }
  return filters;
}

export function localIsoDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Dias entre hoje e o vencimento (negativo = vencido), por data civil. */
export function daysUntil(dueDate: string, today: string = localIsoDate()): number {
  const toUtc = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(dueDate) - toUtc(today)) / 86_400_000);
}

export function isOpenTitle(title: Pick<FinancialTitle, "status">): boolean {
  return title.status !== "paid" && title.status !== "cancelled";
}

export function titleMatchesTarget(title: FinancialTitle, target: string | null, today: string = localIsoDate()): boolean {
  if (!target) return true;
  if (target === "venc") return title.overdue;
  if (target === "hoje") return daysUntil(title.dueDate, today) === 0;
  if (target === "sem7") {
    const days = daysUntil(title.dueDate, today);
    return days > 0 && days <= 7;
  }
  if (target === "parcial") return title.status === "partially_paid";
  if (target.startsWith(TITLE_FOCUS_PREFIX)) return title.id.toLowerCase() === target.slice(TITLE_FOCUS_PREFIX.length).toLowerCase();
  return true;
}

/**
 * Último valor BOM visto (estado §7 "dados desatualizados"): quando a atualização em 2º plano falha e já houve dado bom,
 * a tela continua mostrando o dado bom e `stale` liga. Antes do primeiro dado bom, devolve o valor atual (que é o erro).
 */
export function useLastGood<T>(value: T, good: boolean, scope = ""): { readonly value: T; readonly stale: boolean } {
  const last = useRef<{ value: T; scope: string } | null>(null);
  if (good) last.current = { value, scope };
  if (!good && last.current && last.current.scope === scope) return { value: last.current.value, stale: true };
  return { value, stale: false };
}

/** Nomes das consultas de agregado que o `FinanceiroPage` pede (chaves do `aggregates`). */
export const AGGREGATE_KEYS = {
  pending: "pendente",
  reconciled: "conciliado",
  value: "valor",
  date: "data",
  account: (accountId: string) => `conta:${accountId}`,
  accountReconciled: (accountId: string) => `conta:${accountId}:conciliado`,
  accountValue: (accountId: string) => `conta:${accountId}:valor`,
  accountDate: (accountId: string) => `conta:${accountId}:data`,
  accountMonths: (accountId: string) => `conta:${accountId}:meses`,
  routineDays: (accountId: string | null) => `rotina:dias:${accountId ?? "organizacao"}`,
  routineDaysPending: (accountId: string | null) => `rotina:dias-pendentes:${accountId ?? "organizacao"}`,
  routineAge: (key: string, accountId: string | null) => `rotina:idade:${key}:${accountId ?? "organizacao"}`,
} as const;
