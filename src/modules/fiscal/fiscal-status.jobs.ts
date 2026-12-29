import type { AssertNfseChannelOpen } from "./nfse-issuer.port.js";
import type { FiscalDocumentRepository } from "./fiscal-document.repository.js";
import { FiscalDocumentError, type FiscalDocument } from "./fiscal-document.types.js";

export type FiscalStatusDependencies = {
  readonly repository: FiscalDocumentRepository;
  readonly refreshClaimed: (document: FiscalDocument) => Promise<FiscalDocument>;
};

export type FiscalStatusJobResult = {
  readonly documentId?: string;
  readonly outcome: "idle" | "refreshed" | "closed";
};

export type FiscalStatusJobOptions = {
  readonly now?: Date;
  readonly leaseMs?: number;
  readonly providerCode?: "NATIONAL";
  readonly assertChannelOpen?: AssertNfseChannelOpen;
};

// A seleção e a posse são uma operação atômica no repositório. A chamada externa ocorre depois do commit.
export async function refreshNextFiscalDocument(
  tenantId: string,
  dependencies: FiscalStatusDependencies,
  options: FiscalStatusJobOptions = {},
): Promise<FiscalStatusJobResult> {
  const claimed = await dependencies.repository.claimNextDueRefresh(
    tenantId, options.now ?? new Date(), options.leaseMs ?? 30_000, options.providerCode,
  );
  if (!claimed) return { outcome: "idle" };
  try {
    await dependencies.refreshClaimed(claimed);
    return { documentId: claimed.id, outcome: "refreshed" };
  } catch (error) {
    if (error instanceof FiscalDocumentError && error.reason === "nfse_dispatch_closed") {
      return { documentId: claimed.id, outcome: "closed" };
    }
    throw error;
  }
}
