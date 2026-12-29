import { ApiError, apiData } from "../../../services/api/client";

// Conferência de tarifas do provedor de pagamento (rotas `/platform/billing/reconciliations`): só leitura e parecer.
// Nada aqui calcula dinheiro; a diferença vem pronta do servidor, em centavos.

export type Reconciliation = {
  readonly id: string;
  readonly tenantId: string;
  readonly expectedFeeCents: number;
  readonly actualFeeCents: number | null;
  readonly differenceCents: number | null;
  readonly evidence: "review" | "linked" | "legacy";
  readonly open: boolean;
  readonly openedAt: string;
  readonly closedAt: string | null;
};

export type ReconciliationFilter = "open" | "different" | "closed";

const cents = (raw: unknown): number | null => (typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null);
const text = (raw: unknown): string => (typeof raw === "string" ? raw : "");

export function parseReconciliation(raw: unknown): Reconciliation {
  const row = (raw ?? {}) as Record<string, unknown>;
  const expected = cents(row.expectedProviderFeeCents);
  if (!text(row.id) || expected === null) throw new Error("Resposta incompleta da conferência de tarifas.");
  return {
    id: text(row.id),
    tenantId: text(row.tenantId),
    expectedFeeCents: expected,
    actualFeeCents: cents(row.actualProviderFeeCents),
    differenceCents: cents(row.differenceCents),
    evidence: row.evidenceStatus === "review" ? "review" : row.evidenceStatus === "linked" ? "linked" : "legacy",
    open: row.status !== "CLOSED",
    openedAt: text(row.openedAt),
    closedAt: text(row.closedAt) || null,
  };
}

export const EVIDENCE_LABEL: Readonly<Record<Reconciliation["evidence"], string>> = {
  review: "Comprovantes divergentes: revisar antes do parecer",
  linked: "Ligada à cobrança",
  legacy: "Registro antigo, sem vínculo com a cobrança",
};

export function matchesReconciliation(row: Reconciliation, filter: ReconciliationFilter): boolean {
  if (filter === "closed") return !row.open;
  if (filter === "different") return row.open && row.differenceCents !== null && row.differenceCents !== 0;
  return row.open;
}

export async function listReconciliations(): Promise<readonly Reconciliation[]> {
  const data = await apiData<readonly unknown[]>("/platform/billing/reconciliations", {});
  return data.map(parseReconciliation);
}

export async function decideReconciliation(id: string, note: string): Promise<Reconciliation> {
  return parseReconciliation(await apiData<unknown>(`/platform/billing/reconciliations/${encodeURIComponent(id)}/decision`, { method: "POST", body: { note }, retryOnUnauthorized: false }));
}

export function reconciliationRefusal(error: unknown): string {
  if (error instanceof ApiError && error.reason === "reconciliation_already_closed") return "Esta conferência já recebeu parecer. A lista foi relida.";
  if (error instanceof ApiError && error.status === 403) return "Seu perfil não pode registrar o parecer.";
  if (error instanceof ApiError && error.status === 404) return "Esta conferência não está mais disponível.";
  return "Não foi possível registrar o parecer. Nada foi alterado.";
}
