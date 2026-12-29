import { ApiError, apiRequest } from "../../../services/api/client";
import type { YardsApiContext } from "./yards.types";

// B-LEG-M05-01 — perfil fiscal municipal do repasse do pátio. Leitura fechada (resposta fora do formato é erro, nunca
// lista vazia) e rascunho: aprovação e vigência ficam no fluxo fiscal. A alíquota é texto: a tela não faz conta.

export type YardTaxRule = {
  readonly id: string;
  readonly inherited: boolean;
  readonly taxCode: string;
  readonly ratePercent: string;
  readonly regime: string;
  readonly source: string | null;
  readonly municipalityCode: string | null;
  readonly status: "DRAFT" | "ACTIVE" | "RETIRED";
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly needsCompletion: boolean;
};

export type YardTaxDraftPayload = {
  readonly taxCode: string;
  readonly ratePercent: string;
  readonly regime: string;
  readonly source: string;
  readonly incidenceMunicipalityCode?: string;
  readonly supersedesRuleId?: string;
};

const path = (yardId: string) => `/payouts/yards/${encodeURIComponent(yardId)}/tax-profile`;
const STATUSES = ["DRAFT", "ACTIVE", "RETIRED"] as const;

function invalid(): never {
  throw new Error("tax_profile_contract_invalid");
}

const text = (value: unknown): string => (typeof value === "string" && value.trim() ? value : invalid());
const optional = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export function adaptTaxProfile(response: unknown): readonly YardTaxRule[] {
  const items = (response as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return invalid();
  return items.map((input) => {
    const item = (input ?? {}) as Record<string, unknown>;
    const status = STATUSES.find((candidate) => candidate === item.status) ?? invalid();
    if (item.scopeType !== "YARD" && item.scopeType !== "GROUP") return invalid();
    return {
      id: text(item.id), inherited: item.scopeType === "GROUP", taxCode: text(item.taxCode), ratePercent: text(item.ratePercent),
      regime: text(item.regime), source: optional(item.source), municipalityCode: optional(item.incidenceMunicipalityCode), status,
      effectiveFrom: optional(item.effectiveFrom), effectiveTo: optional(item.effectiveTo), needsCompletion: item.needsCompletion === true,
    };
  });
}

export async function listYardTaxProfile(context: YardsApiContext, yardId: string): Promise<readonly YardTaxRule[]> {
  return adaptTaxProfile(await apiRequest<unknown>(path(yardId), context));
}

export async function createYardTaxDraft(context: YardsApiContext, yardId: string, payload: YardTaxDraftPayload): Promise<void> {
  await apiRequest<unknown>(path(yardId), { ...context, method: "POST", body: payload });
}

export function taxDraftErrorText(error: unknown): string {
  const reason = error instanceof ApiError ? error.reason ?? "" : "";
  if (reason === "invalid_rate" || reason === "invalid_percentage") return "A alíquota não foi aceita. Use um número de 0 a 100.";
  if (reason === "invalid_incidenceMunicipalityCode") return "O código do município precisa ter 7 dígitos.";
  if (error instanceof ApiError && error.status === 403) return "O seu acesso não permite criar rascunhos fiscais deste pátio.";
  if (error instanceof ApiError && error.status === 404) return "Pátio ou rascunho não encontrado. Atualize a página.";
  return "Não foi possível gravar o rascunho. O que você preencheu continua aqui.";
}
