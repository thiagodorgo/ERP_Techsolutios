import type { FiscalDocumentRepository } from "./fiscal-document.repository.js";
import { assertPrivateNfseDocumentBinding, isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";
import { readProviderStamp } from "./nfse-dispatch.jobs.js";
import type { FiscalDocumentActionRepository } from "./fiscal-document-action.repository.js";
import { fiscalStatusTarget } from "./fiscal-document.types.js";
import { NfseDispatchClosedError, type AssertNfseChannelOpen, type NfseCancelOutcome, type NfseIssuerPort } from "./nfse-issuer.port.js";
import type { FiscalService } from "./fiscal.service.js";

export type FiscalCancelJobResult = {
  readonly documentId?: string;
  readonly outcome: "idle" | "resolved" | "pending" | "closed" | "superseded";
};

export type FiscalCancelJobOptions = {
  readonly now?: Date;
  readonly leaseMs?: number;
  readonly providerCode?: "NATIONAL";
  readonly assertChannelOpen?: AssertNfseChannelOpen;
};

export async function resolveStalledNfseCancel(
  tenantId: string,
  dependencies: { readonly actions: FiscalDocumentActionRepository; readonly fiscal: FiscalService; readonly issuer: NfseIssuerPort; readonly documents?: Pick<FiscalDocumentRepository, "readProviderStamp"> },
  options: FiscalCancelJobOptions = {},
): Promise<FiscalCancelJobResult> {
  const now = options.now ?? new Date();
  const claimed = await dependencies.actions.claimNextStalledCancel(
    tenantId, now, options.leaseMs ?? 30_000, options.providerCode,
  );
  if (!claimed) return { outcome: "idle" };
  const { action, document } = claimed;
  const national = document.providerCode === "NATIONAL";
  const finish = async (result: NfseCancelOutcome): Promise<FiscalCancelJobResult> => {
    const updated = await dependencies.actions.completeAction({ tenantId, actionId: action.id,
      generation: action.generation, outcome: result.kind,
      code: result.kind === "rejected" ? result.code : undefined,
      providerEventId: result.kind === "accepted" ? result.providerEventId : undefined, now });
    if (!updated) return { documentId: document.id, outcome: "superseded" };
    const pending = result.kind === "unknown" || updated.cancelDispatchState === "UNKNOWN";
    return { documentId: document.id, outcome: pending ? "pending" : "resolved" };
  };
  try {
    const context = await dependencies.fiscal.resolveDocumentIssuer(tenantId, document.issuerSettingId);
    if (!dependencies.issuer.lookupCancel) throw new NfseDispatchClosedError();
    const target = fiscalStatusTarget(document);
    if (options.assertChannelOpen) await options.assertChannelOpen();
    const providerStamp = national ? undefined : await readProviderStamp(dependencies.documents, document);
    const issuerContext = providerStamp ? { ...context, providerStamp } : context;
    const configuredPrivate = isPrivateNfseProvider(document.providerCode);
    if (configuredPrivate) assertPrivateNfseDocumentBinding(document, issuerContext.providerSelection);
    const lookup = national
      ? await dependencies.issuer.lookupCancel({ ...context, tenantId }, action.stableKey!, target, options.assertChannelOpen)
      : configuredPrivate ? await dependencies.issuer.lookupCancel({ ...issuerContext, tenantId }, action.stableKey!, target, options.assertChannelOpen)
        : await dependencies.issuer.lookupCancel(issuerContext, action.stableKey!);
    if (lookup.found) return finish(lookup.outcome === "accepted"
      ? { kind: "accepted", providerEventId: lookup.providerEventId } : { kind: "rejected", code: lookup.code ?? "cancel_refused" });
    if (national || options.providerCode === "NATIONAL" || !dependencies.issuer.cancelIdempotent || !dependencies.issuer.cancel) {
      return finish({ kind: "unknown" });
    }
    const result = await dependencies.issuer.cancel({ issuer: issuerContext,
      target,
      stableKey: action.stableKey!, reason: action.reason! });
    return finish(result);
  } catch (error) {
    await finish({ kind: "unknown" });
    if (error instanceof NfseDispatchClosedError) return { documentId: document.id, outcome: "closed" };
    return { documentId: document.id, outcome: "pending" };
  }
}
