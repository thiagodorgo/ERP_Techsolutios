import type { FiscalDocument } from "../../fiscal-document.types.js";
import { assertPrivateNfseDocumentBinding } from "./private-nfse.selection.js";
import type { NfseWebhookRequest, NfseWebhookResult, PrivateNfseBinding } from "./private-nfse.contract.js";

/** O retorno só dispara consulta autenticada; nunca aplica estado ou tenant vindos do corpo. */
export async function handlePrivateNfseWebhook(
  selection: PrivateNfseBinding,
  input: NfseWebhookRequest,
  deps: {
    readonly verify: (request: NfseWebhookRequest) => Promise<NfseWebhookResult>;
    readonly find: (tenantId: string, id: string) => Promise<FiscalDocument | undefined>;
    readonly claim: (tenantId: string, id: string) => Promise<FiscalDocument | undefined>;
    readonly refresh: (tenantId: string, claimed: FiscalDocument) => Promise<void>;
  },
): Promise<"unauthorized" | "ignored" | "accepted" | "deferred"> {
  const verified = await deps.verify({ ...input, providerSelection: selection });
  if (!verified.ok) return "unauthorized";
  const id = /^nfse-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(verified.externalRef)?.[1];
  if (!id) return "ignored";
  const document = await deps.find(selection.tenantId, id);
  if (!document || document.archivedAt || document.status === "CANCELLED" || document.status === "REJECTED") return "ignored";
  try { assertPrivateNfseDocumentBinding(document, selection); } catch { return "ignored"; }
  if (document.status === "CONFIRMED" && !verified.cancelled) return "ignored";
  if (document.status === "DRAFT" || ["PENDING", "LEASED", "SENT"].includes(document.dispatchState)) return "deferred";
  const claimed = await deps.claim(selection.tenantId, document.id);
  if (!claimed) return "deferred";
  try {
    await deps.refresh(selection.tenantId, claimed);
    return "accepted";
  } catch { return "deferred"; }
}
