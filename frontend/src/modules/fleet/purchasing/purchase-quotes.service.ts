import { readAllApiPages } from "../../../services/api/read-all-api-pages";
import { apiRequest } from "../../../services/api/client";
import type { DraftPurchase, PurchaseDraftPayload } from "./purchase-draft.types";
import type { PurchaseOrderContext } from "./purchase-orders.service";

export type QuoteLinkStatus = "active" | "used" | "revoked" | "expired";
export type PurchaseQuoteRow = DraftPurchase & {
  status: string;
  total: string | null;
  canDecide?: boolean;
  shareLink?: { status: QuoteLinkStatus; expiresAt: string } | null;
  /** Quem não vê o custo não pode emitir o link (o servidor recusa). */
  costsVisible?: boolean;
};

const unwrap = <T>(payload: unknown): T => ((payload as { data?: T }).data ?? payload) as T;
const quotePath = (id: string, suffix = "") => `/purchase-quotes/${encodeURIComponent(id)}${suffix}`;

export async function listPurchaseQuotes(context: PurchaseOrderContext): Promise<PurchaseQuoteRow[]> {
  return unwrap<{ items?: PurchaseQuoteRow[] }>(await readAllApiPages<unknown>("/purchase-quotes?limit=100", context)).items ?? [];
}

export async function getPurchaseQuote(context: PurchaseOrderContext, id: string): Promise<PurchaseQuoteRow> {
  return unwrap<PurchaseQuoteRow>(await apiRequest<unknown>(quotePath(id), context));
}

export async function savePurchaseQuote(context: PurchaseOrderContext, body: PurchaseDraftPayload, id?: string): Promise<PurchaseQuoteRow> {
  const response = id
    ? await apiRequest<unknown>(quotePath(id), { ...context, method: "PATCH", body })
    : await apiRequest<unknown>("/purchase-quotes", { ...context, method: "POST", body });
  return unwrap<PurchaseQuoteRow>(response);
}

export async function setPurchaseQuoteStatus(context: PurchaseOrderContext, id: string, status: "submitted" | "void"): Promise<void> {
  await apiRequest(quotePath(id), { ...context, method: "PATCH", body: { status } });
}

export async function decidePurchaseQuote(context: PurchaseOrderContext, id: string, decision: "approve" | "reject", reason?: string): Promise<void> {
  const request = { ...context, method: "POST" as const, body: reason ? { reason } : {} };
  if (decision === "approve") await apiRequest(quotePath(id, "/approve"), request);
  else await apiRequest(quotePath(id, "/reject"), request);
}


/** O código do link só vem nesta resposta: não dá para ler de novo depois. */
export async function issueQuoteLink(context: PurchaseOrderContext, id: string): Promise<string> {
  const { token } = unwrap<{ token: string }>(await apiRequest<unknown>(quotePath(id, "/share"), { ...context, method: "POST" }));
  return `${window.location.origin}/cotacao#t=${token}`;
}

export async function revokeQuoteLink(context: PurchaseOrderContext, id: string): Promise<void> {
  await apiRequest<unknown>(quotePath(id, "/share/revoke"), { ...context, method: "POST" });
}
