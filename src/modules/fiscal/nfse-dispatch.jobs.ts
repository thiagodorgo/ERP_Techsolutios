// B-LEG-M07-02a — worker de despacho NFS-e (plano §2): a chamada externa acontece FORA da transação de
// reserva, com lease, chave estável e consulta ao provedor ANTES de qualquer reenvio. Timeout/erro ambíguo
// depois do intento gravado ⇒ UNKNOWN (nunca erro definitivo com despacho já enviado — perda de dado grave).
// Emissor padrão FECHADO em produção: nada sai do servidor até regra/credencial aprovadas (P3: despacho parado).
import type { FiscalDocumentRepository } from "./fiscal-document.repository.js";
import {
  NfseDispatchClosedError,
  type NfseIssueRequest,
  type NfseIssuerPort,
} from "./nfse-issuer.port.js";
import { stableNfseDispatchKey, type FiscalDocument } from "./fiscal-document.types.js";

export const NFSE_DISPATCH_LEASE_MS = 30_000;

export type NfseDispatchDependencies = {
  readonly repository: FiscalDocumentRepository;
  readonly issuer: NfseIssuerPort;
  readonly buildRequest: (document: FiscalDocument) => Promise<NfseIssueRequest>;
};

export type NfseDispatchOptions = {
  readonly now?: Date;
  readonly leaseMs?: number;
};

export type NfseDispatchOutcome =
  | "idle"
  | "accepted"
  | "rejected"
  | "unknown"
  | "closed"
  | "resolved-by-lookup"
  | "rejected-by-lookup";

export type NfseDispatchRunResult = {
  readonly documentId?: string;
  readonly outcome: NfseDispatchOutcome;
};

export async function dispatchNextPendingNfse(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? NFSE_DISPATCH_LEASE_MS;
  const leased = await dependencies.repository.leaseNextPending(tenantId, now, leaseMs);
  if (!leased) return { outcome: "idle" };
  const outcome = await runDispatch(leased, tenantId, dependencies, now, leaseMs);
  return { documentId: leased.id, outcome };
}

// Resolução de despacho parado (SENT com lease expirado, ou UNKNOWN): consulta o provedor pela chave estável
// ANTES de reenviar. Achou ⇒ reconcilia sem reenvio; não achou ⇒ reenvio com a MESMA chave (dedupe no provedor).
export async function resolveStalledNfseDispatch(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? NFSE_DISPATCH_LEASE_MS;
  const leased = await dependencies.repository.leaseForResolution(tenantId, now, leaseMs);
  if (!leased) return { outcome: "idle" };
  const stableKey = stableNfseDispatchKey(leased.id);
  let lookup;
  try {
    lookup = await dependencies.issuer.lookup(stableKey);
  } catch (error) {
    if (error instanceof NfseDispatchClosedError) {
      await dependencies.repository.releaseLease(tenantId, leased.id);
      return { documentId: leased.id, outcome: "closed" };
    }
    await dependencies.repository.markUnknown(tenantId, leased.id, new Date());
    return { documentId: leased.id, outcome: "unknown" };
  }
  if (lookup.found) {
    if (lookup.rejected) {
      await dependencies.repository.markRejected(tenantId, leased.id, lookup.code ?? "provider_rejected", new Date());
      return { documentId: leased.id, outcome: "rejected-by-lookup" };
    }
    if (lookup.externalId) {
      await dependencies.repository.markProcessing(tenantId, leased.id, lookup.externalId, new Date());
      return { documentId: leased.id, outcome: "resolved-by-lookup" };
    }
    await dependencies.repository.markUnknown(tenantId, leased.id, new Date());
    return { documentId: leased.id, outcome: "unknown" };
  }
  const outcome = await runDispatch(leased, tenantId, dependencies, now, leaseMs);
  return { documentId: leased.id, outcome };
}

async function runDispatch(
  document: FiscalDocument,
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  now: Date,
  leaseMs: number,
): Promise<NfseDispatchOutcome> {
  const request = await dependencies.buildRequest(document);
  // Intento durável ANTES da chamada: crash aqui deixa SENT, resolvido por lookup — nunca reenvio cego.
  await dependencies.repository.markSent(tenantId, document.id, now, leaseMs);
  try {
    const result = await dependencies.issuer.issue(request);
    if (result.kind === "accepted") {
      await dependencies.repository.markProcessing(tenantId, document.id, result.externalId, new Date());
      return "accepted";
    }
    if (result.kind === "rejected") {
      await dependencies.repository.markRejected(tenantId, document.id, result.code, new Date());
      return "rejected";
    }
    await dependencies.repository.markUnknown(tenantId, document.id, new Date());
    return "unknown";
  } catch (error) {
    if (error instanceof NfseDispatchClosedError) {
      await dependencies.repository.releaseLease(tenantId, document.id);
      return "closed";
    }
    await dependencies.repository.markUnknown(tenantId, document.id, new Date());
    return "unknown";
  }
}
