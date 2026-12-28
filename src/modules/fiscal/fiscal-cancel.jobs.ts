import type { FiscalDocumentActionRepository } from "./fiscal-document-action.repository.js";
import { stableNfseDispatchKey } from "./fiscal-document.types.js";
import { NfseDispatchClosedError, type NfseCancelOutcome, type NfseIssuerPort } from "./nfse-issuer.port.js";
import type { FiscalService } from "./fiscal.service.js";

export type FiscalCancelJobResult = {
  readonly documentId?: string;
  readonly outcome: "idle" | "resolved" | "pending" | "closed" | "superseded";
};

export type FiscalCancelJobOptions = {
  readonly now?: Date;
  readonly leaseMs?: number;
  readonly providerCode?: "NATIONAL";
};

export async function resolveStalledNfseCancel(
  tenantId: string,
  dependencies: { readonly actions: FiscalDocumentActionRepository; readonly fiscal: FiscalService; readonly issuer: NfseIssuerPort },
  options: FiscalCancelJobOptions = {},
): Promise<FiscalCancelJobResult> {
  const now = options.now ?? new Date();
  const claimed = await dependencies.actions.claimNextStalledCancel(
    tenantId, now, options.leaseMs ?? 30_000, options.providerCode,
  );
  if (!claimed) return { outcome: "idle" };
  const { action, document } = claimed;
  const finish = async (result: NfseCancelOutcome): Promise<FiscalCancelJobResult> => {
    const updated = await dependencies.actions.completeAction({ tenantId, actionId: action.id,
      generation: action.generation, outcome: result.kind,
      code: result.kind === "rejected" ? result.code : undefined, now });
    return { documentId: document.id, outcome: updated ? result.kind === "unknown" ? "pending" : "resolved" : "superseded" };
  };
  try {
    const context = await dependencies.fiscal.resolveDocumentIssuer(tenantId, document.issuerSettingId);
    if (!dependencies.issuer.lookupCancel) throw new NfseDispatchClosedError();
    const lookup = await dependencies.issuer.lookupCancel(context, action.stableKey!);
    if (lookup.found) return finish(lookup.outcome === "accepted"
      ? { kind: "accepted" } : { kind: "rejected", code: lookup.code ?? "cancel_refused" });
    if (options.providerCode === "NATIONAL" || !dependencies.issuer.cancelIdempotent || !dependencies.issuer.cancel) {
      return finish({ kind: "unknown" });
    }
    const result = await dependencies.issuer.cancel({ issuer: context,
      target: document.externalId ? { externalId: document.externalId } : { stableKey: stableNfseDispatchKey(document.id) },
      stableKey: action.stableKey!, reason: action.reason! });
    return finish(result);
  } catch (error) {
    await finish({ kind: "unknown" });
    if (error instanceof NfseDispatchClosedError) return { documentId: document.id, outcome: "closed" };
    return { documentId: document.id, outcome: "pending" };
  }
}
