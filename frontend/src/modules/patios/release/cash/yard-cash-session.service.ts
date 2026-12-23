import { isMockMode } from "../../../../config/env";
import { apiRequest } from "../../../../services/api/client";
import type { ReleaseApiContext } from "../release.types";
import { adaptYardCashBoard, adaptYardCashDetail } from "./yard-cash-session.adapter";
import type { YardCashDetail, YardCashLine } from "./yard-cash-session.types";

// Contrato da C1a (`charging:settle` + `screen:impound_settlement` nas quatro rotas).

const cashPath = (cashSessionId: string) => `/yard-cash-sessions/${encodeURIComponent(cashSessionId)}`;

export async function getYardCashBoard(context: ReleaseApiContext): Promise<YardCashLine[]> {
  if (isMockMode()) return [];
  return adaptYardCashBoard(await apiRequest<unknown>("/yard-cash-sessions", context));
}

export async function getYardCashDetail(context: ReleaseApiContext, cashSessionId: string, limit: number): Promise<YardCashDetail> {
  return adaptYardCashDetail(await apiRequest<unknown>(`${cashPath(cashSessionId)}?limit=${limit}`, context));
}

/** Os dois atos respondem com o caixa sem nomes: a tela relê o detalhe para mostrar quem abriu e quem fechou. */
export async function openYardCash(context: ReleaseApiContext, yardId: string, openingAmount: string): Promise<string | null> {
  const response = await apiRequest<{ data?: { id?: unknown } }>("/yard-cash-sessions/open", {
    ...context,
    method: "POST",
    body: { yard_id: yardId, opening_amount: openingAmount },
  });
  return typeof response?.data?.id === "string" ? response.data.id : null;
}

export async function closeYardCash(context: ReleaseApiContext, cashSessionId: string, countedAmount: string, justification: string): Promise<void> {
  await apiRequest<unknown>(`${cashPath(cashSessionId)}/close`, {
    ...context,
    method: "POST",
    body: { counted_amount: countedAmount, ...(justification ? { difference_justification: justification } : {}) },
  });
}
