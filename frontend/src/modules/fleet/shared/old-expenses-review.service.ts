import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";

// B-FROTA-INTERLIGADA f7 — conferência dos gastos anteriores à ligação com o Financeiro. O servidor lista o que
// ficou sem conta; a pessoa escolhe e confirma; o POST devolve o mesmo retrato conferido (o servidor recusa se mudou).

export type ReviewSource = "fuel-logs" | "maintenance-orders" | "fines";
export type ReviewContext = { readonly token?: string; readonly tenantId?: string; readonly branchId?: string; readonly role?: string; readonly permissions?: string[] };

/** Gasto pronto para virar conta: o retrato inteiro volta no POST, sem a tela recalcular nada. */
export type ReadyExpense = {
  readonly id: string;
  readonly sourceType: string;
  readonly amountCents: number;
  readonly incurredAt: string;
  readonly dueDate: string;
  readonly partyName: string;
  readonly description: string;
};

export type ExpenseSummary = Pick<ReadyExpense, "id" | "sourceType" | "amountCents" | "incurredAt">;

export type ReviewGroups = {
  readonly ready: readonly ReadyExpense[];
  readonly needsDueDate: readonly ExpenseSummary[];
  readonly paidNow: readonly ExpenseSummary[];
  readonly inactive: readonly ExpenseSummary[];
  /** Onde continuar quando a leitura parou no teto de páginas; `null` = acabou. */
  readonly nextOffset: number | null;
};

export type ReviewData =
  | { readonly status: "ready"; readonly groups: ReviewGroups }
  | { readonly status: "forbidden"; readonly message: string }
  | { readonly status: "error" }
  | { readonly status: "mock" };

export const REVIEW_BATCH_LIMIT = 100;
const MAX_PAGES = 20;

export const emptyGroups: ReviewGroups = { ready: [], needsDueDate: [], paidNow: [], inactive: [], nextOffset: null };

export type ReviewOperations = {
  readonly list: (context: ReviewContext, offset: number) => Promise<unknown>;
  readonly confirm: (context: ReviewContext, items: readonly ReadyExpense[]) => Promise<unknown>;
};

export const finesReviewOperations: ReviewOperations = {
  list: (context, offset) => apiRequest(`/fines/payable-review?limit=${REVIEW_BATCH_LIMIT}&offset=${offset}`, context),
  confirm: (context, items) => apiRequest("/fines/payable-review", { ...context, method: "POST", body: { items } }),
};

export const fuelReviewOperations: ReviewOperations = {
  list: (context, offset) => apiRequest(`/fuel-logs/payable-review?limit=${REVIEW_BATCH_LIMIT}&offset=${offset}`, context),
  confirm: (context, items) => apiRequest("/fuel-logs/payable-review", { ...context, method: "POST", body: { items } }),
};

export const maintenanceReviewOperations: ReviewOperations = {
  list: (context, offset) => apiRequest(`/maintenance-orders/payable-review?limit=${REVIEW_BATCH_LIMIT}&offset=${offset}`, context),
  confirm: (context, items) => apiRequest("/maintenance-orders/payable-review", { ...context, method: "POST", body: { items } }),
};

export async function loadReview(context: ReviewContext, operations: ReviewOperations, from: ReviewGroups = emptyGroups): Promise<ReviewData> {
  if (isMockMode()) return { status: "mock" };
  try {
    let groups = from;
    let offset: number | null = from.nextOffset ?? 0;
    // Uma página pode voltar vazia e ainda ter próxima (o filtro é depois da leitura): segue até o fim ou o teto.
    for (let page = 0; offset !== null && page < MAX_PAGES; page += 1) {
      const raw: unknown = await operations.list(context, offset);
      const body = asRecord(raw);
      if (!body || !Array.isArray(body.items)) return { status: "error" };
      offset = typeof body.nextOffset === "number" ? body.nextOffset : null;
      groups = {
        ready: [...groups.ready, ...body.items.flatMap(adaptReady)],
        needsDueDate: [...groups.needsDueDate, ...adaptSummaries(body.needsDueDate)],
        paidNow: [...groups.paidNow, ...adaptSummaries(body.needsSettlementReview)],
        inactive: [...groups.inactive, ...adaptSummaries(body.inactiveWithPayable)],
        nextOffset: offset,
      };
    }
    return { status: "ready", groups };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { status: "forbidden", message: reviewErrorMessage(error) };
    return { status: "error" };
  }
}

export async function confirmReview(context: ReviewContext, operations: ReviewOperations, items: readonly ReadyExpense[]): Promise<number> {
  const raw = await operations.confirm(context, items);
  const data = asRecord(raw)?.data;
  return Array.isArray(data) ? data.length : items.length;
}

export function reviewErrorMessage(error: unknown): string {
  const reason = error instanceof ApiError ? error.reason : undefined;
  if (reason === "module_not_enabled") return "O Financeiro não está habilitado nesta organização.";
  if (reason === "area_needs_whole_company") return "Esta conferência exige acesso à organização inteira, sem restrição de pátio.";
  if (reason === "period_closed") return "O mês de um dos gastos está fechado no Financeiro. Nenhuma conta foi lançada.";
  if (reason?.endsWith("_review_changed")) return "Um gasto mudou desde a conferência. A lista foi atualizada: confira e selecione de novo.";
  if (error instanceof ApiError && error.status === 403) return "Seu perfil não faz esta conferência.";
  return "Não foi possível concluir. Atualize a lista antes de tentar de novo.";
}

function adaptReady(raw: unknown): ReadyExpense[] {
  const row = asRecord(raw);
  const summary = adaptSummaries([raw])[0];
  if (!row || !summary || typeof row.dueDate !== "string" || typeof row.partyName !== "string" || typeof row.description !== "string") return [];
  return [{ ...summary, dueDate: row.dueDate, partyName: row.partyName, description: row.description }];
}

// Linha sem identidade, valor ou data é descartada: a tela não inventa gasto.
function adaptSummaries(raw: unknown): ExpenseSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const row = asRecord(entry);
    return row && typeof row.id === "string" && typeof row.sourceType === "string" && typeof row.amountCents === "number" && typeof row.incurredAt === "string"
      ? [{ id: row.id, sourceType: row.sourceType, amountCents: row.amountCents, incurredAt: row.incurredAt }]
      : [];
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
