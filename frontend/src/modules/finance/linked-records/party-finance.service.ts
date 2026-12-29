import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";
import { adaptFinancialTitlesResponse } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";

// B-LEG-M04-07 (07e) — títulos em aberto de uma pessoa do cadastro. O servidor filtra pela pessoa e soma o recorte inteiro.

export type OpenTitle = { readonly id: string; readonly document: string | null; readonly dueDate: string; readonly balance: number };
export type OpenTitles = { readonly items: readonly OpenTitle[]; readonly count: number; readonly balance: number };

export const PARTY_TITLES_SHOWN = 5;

export async function listOpenTitlesOf(context: FinanceApiContext, side: "receivable" | "payable", partyId: string, offset = 0): Promise<OpenTitles> {
  if (isMockMode()) return { items: [], count: 0, balance: 0 };
  const query = new URLSearchParams({ view: `${side}_open`, party_id: partyId, limit: String(PARTY_TITLES_SHOWN), offset: String(offset) });
  const response = await apiRequest<{ items?: unknown; aggregate?: { count?: unknown; balanceCents?: unknown } }>(`/financial-titles?${query}`, context);
  const { count, balanceCents } = response?.aggregate ?? {};
  // Sem a lista, o total ou o saldo do servidor é erro: a tela não calcula no lugar dele.
  if (typeof count !== "number" || !Array.isArray(response.items)) throw invalid();
  return { items: response.items.map(openTitle), count, balance: reais(balanceCents) };
}

/** Todos os títulos da pessoa, em qualquer situação. Linha de outra pessoa ou lista incompleta é erro, nunca é mostrada. */
export async function listAllTitlesOf(context: FinanceApiContext, side: "receivable" | "payable", partyId: string, offset = 0): Promise<{ readonly items: readonly FinancialTitle[]; readonly count: number }> {
  if (isMockMode()) return { items: [], count: 0 };
  const query = new URLSearchParams({ direction: side, party_id: partyId, limit: String(PARTY_TITLES_SHOWN), offset: String(offset) });
  const response = await apiRequest<{ items?: unknown; pagination?: { total?: unknown } }>(`/financial-titles?${query}`, context);
  const count = response?.pagination?.total;
  if (typeof count !== "number" || !Array.isArray(response.items)) throw invalid();
  const { items } = adaptFinancialTitlesResponse(response);
  if (items.length !== response.items.length || items.some((title) => title.partyId !== partyId)) throw invalid();
  return { items, count };
}

const invalid = () => new Error("invalid_open_titles_response");

function reais(cents: unknown): number {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) throw invalid();
  return cents / 100;
}

function openTitle(value: unknown): OpenTitle {
  const { id, document, dueDate, openBalanceCents } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || typeof dueDate !== "string") throw invalid();
  return { id, document: typeof document === "string" ? document : null, dueDate, balance: reais(openBalanceCents) };
}
