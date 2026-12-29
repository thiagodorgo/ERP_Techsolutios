import { apiRequest } from "../../../services/api/client";
import type { PurchaseOrderContext } from "./purchase-orders.service";

export type QuoteLinkStatus = "active" | "used" | "revoked" | "expired";
export type PurchaseQuoteRow = {
  id: string; title: string; supplierName: string | null; status: string; total: string | null;
  items: readonly { id: string; description: string; quantity: string; unitValue: string | null }[];
  shareLink?: { status: QuoteLinkStatus; expiresAt: string } | null;
  /** Quem não vê o custo não pode emitir o link (o servidor recusa). */
  costsVisible?: boolean;
};

const unwrap = <T>(payload: unknown): T => ((payload as { data?: T }).data ?? payload) as T;
const quotePath = (id: string, suffix = "") => `/purchase-quotes/${encodeURIComponent(id)}${suffix}`;

export async function listPurchaseQuotes(context: PurchaseOrderContext): Promise<PurchaseQuoteRow[]> {
  return unwrap<{ items?: PurchaseQuoteRow[] }>(await apiRequest<unknown>("/purchase-quotes?limit=100", context)).items ?? [];
}

export async function getPurchaseQuote(context: PurchaseOrderContext, id: string): Promise<PurchaseQuoteRow> {
  return unwrap<PurchaseQuoteRow>(await apiRequest<unknown>(quotePath(id), context));
}

/** O código do link só vem nesta resposta: não dá para ler de novo depois. */
export async function issueQuoteLink(context: PurchaseOrderContext, id: string): Promise<string> {
  const { token } = unwrap<{ token: string }>(await apiRequest<unknown>(quotePath(id, "/share"), { ...context, method: "POST" }));
  return `${window.location.origin}/api/v1/purchase-quotes/shared/${token}`;
}

export async function revokeQuoteLink(context: PurchaseOrderContext, id: string): Promise<void> {
  await apiRequest<unknown>(quotePath(id, "/share/revoke"), { ...context, method: "POST" });
}
