import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptFinancialTitleHistory, adaptFinancialTitleResponse, adaptFinancialTitlesResponse, adaptInstallmentPreview } from "./financial-titles.adapter";
import type {
  ClassificationSuggestion,
  ClassifyFinancialTitlePayload,
  CreateFinancialTitlePayload,
  CreateInstallmentsPayload,
  FinancialTitle,
  FinancialTitleDirection,
  FinancialTitleHistoryItem,
  FinancialTitlesApiContext,
  FinancialTitlesData,
  FinancialTitlesFilters,
  InstallmentPreview,
  PatchFinancialTitlePayload,
  PayFinancialTitlePayload,
  PreviewInstallmentsPayload,
} from "./financial-titles.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
// A leitura tolera lista vazia como resultado legítimo (não é erro): sem títulos, a tela mostra o vazio
// honesto e KPIs zerados (o front nunca inventa número).
export async function listFinancialTitlesFromApi(
  context: FinancialTitlesApiContext,
  filters: FinancialTitlesFilters,
): Promise<FinancialTitlesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/financial-titles${buildQuery(filters)}`, context);
    return adaptFinancialTitlesResponse(response, "api");
  } catch (error) {
    return {
      directionForbidden: error instanceof ApiError && error.status === 403 && error.reason === "direction_forbidden",
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason:
        filters.direction === "receivable"
          ? "Não foi possível consultar as cobranças."
          : "Não foi possível consultar os pagamentos.",
    };
  }
}

// B-SAN3-12b — releitura de UM título (GET /financial-titles/:id): depois de qualquer não-sucesso da baixa a tela relê
// antes de falar (F3). O erro propaga (a tela decide o que dizer).
export async function getFinancialTitle(context: FinancialTitlesApiContext, titleId: string): Promise<FinancialTitle> {
  const title = adaptFinancialTitleResponse(await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}`, context));
  if (!title) throw new Error("invalid_financial_title_response");
  return title;
}

// B-LEG-M04-07 — o histórico do título, do mais novo para o mais antigo. O erro propaga: a tela diz que não conseguiu ler.
export async function getFinancialTitleHistory(context: FinancialTitlesApiContext, titleId: string): Promise<FinancialTitleHistoryItem[]> {
  return adaptFinancialTitleHistory(await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}/history`, context));
}

// B-LEG-M04-07 (07c) — nova conta a pagar. Os erros propagam: a tela decide pela razão. A divisão em parcelas é só do
// servidor: a prévia devolve a grade, e o lançamento envia a mesma grade de volta.
export async function createFinancialTitle(context: FinancialTitlesApiContext, payload: CreateFinancialTitlePayload): Promise<void> {
  await apiRequest<unknown>("/financial-titles", { ...context, method: "POST", body: payload });
}

export async function previewTitleInstallments(context: FinancialTitlesApiContext, payload: PreviewInstallmentsPayload): Promise<InstallmentPreview> {
  return adaptInstallmentPreview(await apiRequest<unknown>("/financial-titles/installments/preview", { ...context, method: "POST", body: payload }));
}

export async function createTitleInstallments(context: FinancialTitlesApiContext, payload: CreateInstallmentsPayload): Promise<void> {
  await apiRequest<unknown>("/financial-titles/installments", { ...context, method: "POST", body: payload });
}

/** Sugestão do próximo número de documento (não reserva nada). */
export async function getNextTitleDocument(context: FinancialTitlesApiContext, direction: FinancialTitleDirection): Promise<string | null> {
  if (isMockMode()) return null;
  const response = await apiRequest<{ data?: { suggestion?: unknown } }>(`/financial-titles/next-document?direction=${direction}`, context);
  const suggestion = response?.data?.suggestion;
  return typeof suggestion === "string" && suggestion ? suggestion : null;
}

// B-SAN3-12b — a BAIXA (F1): POST /financial-titles/:id/pay. O ERRO do backend NÃO é engolido: a razão (422/409/400)
// decide a mensagem, o bloco do cheque pendente e a releitura.
export async function payFinancialTitle(context: FinancialTitlesApiContext, titleId: string, payload: PayFinancialTitlePayload): Promise<FinancialTitle | null> {
  const response = await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}/pay`, { ...context, method: "POST", body: payload });
  return adaptFinancialTitleResponse(response);
}

// B-LEG-M12-08bc — grava centro de custo e origem. O erro propaga (a tela preserva o formulário).
export async function classifyFinancialTitle(context: FinancialTitlesApiContext, titleId: string, payload: ClassifyFinancialTitlePayload): Promise<void> {
  await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}/classification`, { ...context, method: "POST", body: payload });
}

// B-LEG-M12-08bc — a classificação mais usada com a mesma pessoa. Só leitura: quem grava é o usuário.
export async function getClassificationSuggestion(context: FinancialTitlesApiContext, title: Pick<FinancialTitle, "partyType" | "partyId" | "direction">): Promise<ClassificationSuggestion | null> {
  if (isMockMode() || !title.partyId || title.partyType === "other") return null;
  const query = new URLSearchParams({ party_type: title.partyType, party_id: title.partyId, direction: title.direction });
  const response = await apiRequest<{ data?: Partial<ClassificationSuggestion> }>(`/financial-categories/suggestion?${query}`, context);
  return { costCenter: response?.data?.costCenter ?? null, originCategory: response?.data?.originCategory ?? null };
}

// B-J4-FINANCEIRO-DIA — edição de título ABERTO (PATCH /financial-titles/:id): o patch só leva os campos editáveis
// (M-05). Título pago/abatido → o servidor devolve 422; amount com baixa ativa ou cheque pendente → 422
// `title_has_active_abatement` / `title_has_pending_cheque`. O erro propaga (a tela decide o que dizer).

/** Campos que o patch NUNCA envia (imutáveis, regra do servidor). O payload leva só os 7 editáveis. */
const TITLE_PATCH_IMMUTABLE_FIELDS = new Set(["status", "paid_amount", "competencia", "direction", "party_type"]);

/** B-J4-FINANCEIRO-DIA (M-05) — filtro de imutáveis: devolve SÓ os campos editáveis do título, descartando
 *  `status/paid_amount/competencia/direction/party_type` mesmo que o chamador os passe. T-05 importa esta função. */
export function buildPatchFinancialTitlePayload(input: unknown): PatchFinancialTitlePayload {
  const sanitized: Record<string, unknown> = {};
  if (input && typeof input === "object") {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (value !== undefined && !TITLE_PATCH_IMMUTABLE_FIELDS.has(key)) sanitized[key] = value;
    }
  }
  return sanitized as unknown as PatchFinancialTitlePayload;
}

export async function updateFinancialTitle(
  context: FinancialTitlesApiContext,
  titleId: string,
  patch: PatchFinancialTitlePayload,
): Promise<FinancialTitle> {
  const body = buildPatchFinancialTitlePayload(patch);
  const title = adaptFinancialTitleResponse(
    await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}`, { ...context, method: "PATCH", body }),
  );
  if (!title) throw new Error("invalid_financial_title_response");
  return title;
}

// B-J4-FINANCEIRO-DIA — exclusão de título (DELETE /financial-titles/:id). Título com baixa ativa (422
// title_has_active_abatement) ou cheque pendente (422 title_has_pending_cheque) é recusado pelo servidor.
export async function deleteFinancialTitle(context: FinancialTitlesApiContext, titleId: string): Promise<void> {
  await apiRequest<unknown>(`/financial-titles/${encodeURIComponent(titleId)}`, { ...context, method: "DELETE" });
}

function buildQuery(filters: FinancialTitlesFilters): string {
  const query = new URLSearchParams();
  query.set("direction", filters.direction);
  if (filters.status) query.set("status", filters.status);
  if (filters.search) query.set("search", filters.search);
  if (filters.partyType) query.set("party_type", filters.partyType);
  if (filters.overdue) query.set("overdue", "true");
  if (filters.costCenterId) query.set("cost_center_id", filters.costCenterId);
  if (filters.originCategoryId) query.set("origin_category_id", filters.originCategoryId);
  if (filters.withoutCostCenter) query.set("without_cost_center", "true");
  if (filters.sourceGroup) query.set("source_group", filters.sourceGroup);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.limit) query.set("limit", String(filters.limit));
  if (filters.offset !== undefined) query.set("offset", String(filters.offset));
  return `?${query.toString()}`;
}
