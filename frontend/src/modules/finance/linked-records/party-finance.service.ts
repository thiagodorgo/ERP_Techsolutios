import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";
import { adaptFinancialTitlesResponse } from "../titles/financial-titles.adapter";
import type { FinancialTitle } from "../titles/financial-titles.types";

// B-LEG-M04-07 (07e) — títulos em aberto de uma pessoa do cadastro. O servidor filtra pela pessoa e soma o recorte inteiro.

export type OpenTitles = { readonly items: readonly FinancialTitle[]; readonly count: number; readonly balance: number };

export const PARTY_TITLES_SHOWN = 5;

export async function listOpenTitlesOf(context: FinanceApiContext, side: "receivable" | "payable", partyId: string): Promise<OpenTitles> {
  if (isMockMode()) return { items: [], count: 0, balance: 0 };
  const query = new URLSearchParams({ view: `${side}_open`, party_id: partyId, limit: String(PARTY_TITLES_SHOWN), offset: "0" });
  const response = await apiRequest<{ aggregate?: { count?: unknown; balanceCents?: unknown } }>(`/financial-titles?${query}`, context);
  const { count, balanceCents } = response?.aggregate ?? {};
  // Sem o total do servidor é erro: a tela não soma a página no lugar dele.
  if (typeof count !== "number" || typeof balanceCents !== "number" || !Number.isSafeInteger(balanceCents)) throw new Error("invalid_open_titles_response");
  return { items: adaptFinancialTitlesResponse(response).items, count, balance: balanceCents / 100 };
}
