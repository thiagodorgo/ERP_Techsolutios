// B-LEG-M07-02a — worker de despacho NFS-e (plano §2): a chamada externa acontece FORA da transação de
// reserva, com lease, chave estável e consulta ao provedor ANTES de qualquer reenvio. Timeout/erro ambíguo
// depois do intento gravado ⇒ UNKNOWN (nunca erro definitivo com despacho já enviado — perda de dado grave).
// Emissor padrão FECHADO em produção: nada sai do servidor até regra/credencial aprovadas (P3: despacho parado).
import { runCutoverWork, type CutoverAdmission } from "../legacy-import/cutover-work.js";
import type { FiscalDocumentRepository } from "./fiscal-document.repository.js";
import { assertPrivateNfseDocumentBinding, isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";
import { PrivateNfseFailure } from "./providers/private/private-nfse.contract.js";
import {
  ClosedNfseIssuer,
  NfseDispatchClosedError,
  type AssertNfseChannelOpen,
  type NfseIssueRequest,
  type NfseIssuerPort,
  type NfseNationalConfirmation,
  type NfseNationalLookupResult,
  type NfseProviderStamp,
} from "./nfse-issuer.port.js";
import { readMunicipalServiceCode, stableNfseDispatchKey, type FiscalDocument } from "./fiscal-document.types.js";
import { hasNationalDpsIdentity, isValidAccessKey } from "./providers/national/national-nfse.contract.js";

export const NFSE_DISPATCH_LEASE_MS = 30_000;

function privateProviderRetryAt(error: unknown): Date | undefined {
  if (!(error instanceof PrivateNfseFailure) || error.code !== "private_provider_rate_limited") return undefined;
  const delay = Number.isSafeInteger(error.retryAfterMs) && error.retryAfterMs! >= 0 ? error.retryAfterMs! : 60_000;
  return new Date(Date.now() + Math.max(1_000, delay));
}

export type NfseDispatchDependencies = {
  readonly admission?: CutoverAdmission;
  readonly repository: FiscalDocumentRepository;
  readonly issuer: NfseIssuerPort;
  readonly buildRequest: (document: FiscalDocument) => Promise<NfseIssueRequest>;
};

export type NfseDispatchOptions = {
  readonly now?: Date;
  readonly leaseMs?: number;
  readonly providerCode?: "NATIONAL";
  readonly assertChannelOpen?: AssertNfseChannelOpen;
};

export type NfseDispatchOutcome =
  | "idle"
  | "accepted"
  | "confirmed"
  | "rejected"
  | "unknown"
  | "closed"
  | "resolved-by-lookup"
  | "rejected-by-lookup"
  | "already_resolved";

export type NfseDispatchRunResult = {
  readonly documentId?: string;
  readonly outcome: NfseDispatchOutcome;
};

export function dispatchNextPendingNfse(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  return runCutoverWork(tenantId, "dispatch", () => dispatchNextPendingNfseAdmitted(tenantId, dependencies, options),
    ({ outcome }) => outcome !== "unknown" && outcome !== "already_resolved", dependencies.admission);
}

async function dispatchNextPendingNfseAdmitted(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? NFSE_DISPATCH_LEASE_MS;
  const leased = await dependencies.repository.leaseNextPending(tenantId, now, leaseMs, options.providerCode);
  if (!leased) return { outcome: "idle" };
  const outcome = await runDispatch(leased, tenantId, dependencies, now, leaseMs, options.assertChannelOpen);
  return { documentId: leased.id, outcome };
}

// Resolução de despacho parado (SENT com lease expirado, ou UNKNOWN): consulta pela DPS no emissor nacional.
// Os demais emissores consultam pela chave estável antes de um possível reenvio.
export function resolveStalledNfseDispatch(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  return runCutoverWork(tenantId, "dispatch", () => resolveStalledNfseDispatchAdmitted(tenantId, dependencies, options),
    ({ outcome }) => outcome !== "unknown" && outcome !== "already_resolved", dependencies.admission);
}

async function resolveStalledNfseDispatchAdmitted(
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  options: NfseDispatchOptions = {},
): Promise<NfseDispatchRunResult> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? NFSE_DISPATCH_LEASE_MS;
  const leased = await dependencies.repository.leaseForResolution(tenantId, now, leaseMs, options.providerCode);
  if (!leased) return { outcome: "idle" };
  const generation = leased.dispatchGeneration!;
  const { issuer } = dependencies;
  const national = isNationalNfse(leased);
  let lookup: NfseNationalLookupResult = { found: false };
  try {
    if (national) {
      if (typeof issuer.lookupNationalDps !== "function") throw new NfseDispatchClosedError();
      if (hasNationalDpsIdentity(leased)) {
        if (options.assertChannelOpen) await options.assertChannelOpen();
        lookup = await issuer.lookupNationalDps(leased.dpsId, leased, options.assertChannelOpen);
      }
    } else {
      const stamp = await readProviderStamp(dependencies.repository, leased);
      const selection = isPrivateNfseProvider(leased.providerCode)
        ? (await dependencies.buildRequest(leased)).providerSelection : undefined;
      if (selection) {
        assertPrivateNfseDocumentBinding(leased, selection);
        if (!issuer.assertReady) throw new NfseDispatchClosedError();
        await issuer.assertReady(selection);
      }
      if (!stamp && !selection) throw new NfseDispatchClosedError();
      lookup = await issuer.lookup(stableNfseDispatchKey(leased.id), stamp, selection);
    }
    if ("kind" in lookup && lookup.kind === "confirmed") {
      const outcome = await confirmNational(dependencies.repository, tenantId, leased, generation, lookup);
      if (outcome) return { documentId: leased.id, outcome };
    }
  } catch (error) {
    const changed = await dependencies.repository.markUnknown(tenantId, leased.id, new Date(), generation, privateProviderRetryAt(error));
    if (!changed) return { documentId: leased.id, outcome: "already_resolved" };
    return { documentId: leased.id, outcome: error instanceof NfseDispatchClosedError ? "closed" : "unknown" };
  }
  if ("found" in lookup && lookup.found) {
    if (lookup.rejected) {
      const changed = await dependencies.repository.markRejected(tenantId, leased.id, lookup.code ?? "provider_rejected", new Date(), generation);
      return { documentId: leased.id, outcome: changed ? "rejected-by-lookup" : "already_resolved" };
    }
    if (!national && lookup.externalId) {
      const changed = await dependencies.repository.markProcessing(tenantId, leased.id, lookup.externalId, new Date(), generation);
      return { documentId: leased.id, outcome: changed ? "resolved-by-lookup" : "already_resolved" };
    }
  }
  const confirmedAbsent = national
    ? "kind" in lookup && lookup.kind === "not_found" && lookup.dpsId === leased.dpsId
    : "found" in lookup && !lookup.found;
  if (confirmedAbsent && readMunicipalServiceCode(leased.serviceSnapshot)) {
    const outcome = await runDispatch(leased, tenantId, dependencies, now, leaseMs, options.assertChannelOpen);
    return { documentId: leased.id, outcome };
  }
  const changed = await dependencies.repository.markUnknown(tenantId, leased.id, new Date(), generation);
  return { documentId: leased.id, outcome: changed ? "unknown" : "already_resolved" };
}

function isNationalNfse(document: FiscalDocument): boolean {
  return document.providerCode === "NATIONAL" || hasNationalDpsIdentity(document);
}

export async function readProviderStamp(
  repository: Pick<FiscalDocumentRepository, "readProviderStamp"> | undefined,
  document: FiscalDocument,
): Promise<NfseProviderStamp | undefined> {
  if (isNationalNfse(document) || !document.providerConnectionId) return undefined;
  if (document.dpsId != null) throw new NfseDispatchClosedError();
  const stamp = await repository?.readProviderStamp?.(document);
  if (!stamp || stamp.connectionId !== document.providerConnectionId || stamp.provider !== document.provider) {
    throw new NfseDispatchClosedError();
  }
  return stamp;
}

async function confirmNational(
  repository: FiscalDocumentRepository,
  tenantId: string,
  leased: FiscalDocument,
  generation: number,
  { dpsId, accessKey, number, xml }: NfseNationalConfirmation,
): Promise<"confirmed" | "already_resolved" | undefined> {
  const expectedDpsId = leased.dpsId;
  // O emissor valida o conteúdo fiscal. O worker confere a completude e o vínculo com a reserva.
  if (!hasNationalDpsIdentity(leased) || dpsId !== expectedDpsId ||
      !isValidAccessKey(accessKey) || typeof number !== "string" || !number.trim() ||
      typeof xml !== "string" || !xml.trim()) {
    return undefined;
  }
  const changed = await repository.markNationalConfirmed(tenantId, leased.id, {
    expectedGeneration: generation, expectedDpsId, accessKey, number, xml, at: new Date(),
  });
  return changed ? "confirmed" : "already_resolved";
}

async function runDispatch(
  document: FiscalDocument,
  tenantId: string,
  dependencies: NfseDispatchDependencies,
  now: Date,
  leaseMs: number,
  assertChannelOpen?: AssertNfseChannelOpen,
): Promise<NfseDispatchOutcome> {
  const generation = document.dispatchGeneration!;
  const national = isNationalNfse(document);
  if (national ? !hasNationalDpsIdentity(document) : !document.providerConnectionId && !isPrivateNfseProvider(document.providerCode)) {
    const changed = await dependencies.repository.markUnknown(tenantId, document.id, now, generation);
    return changed ? "closed" : "already_resolved";
  }
  if (national && typeof dependencies.issuer.lookupNationalDps !== "function") {
    if (dependencies.issuer instanceof ClosedNfseIssuer) {
      // O portão de implantação fecha antes de qualquer tentativa de envio.
      await dependencies.repository.releaseLease(tenantId, document.id, generation, true);
      return "closed";
    }
    const changed = await dependencies.repository.markUnknown(tenantId, document.id, new Date(), generation);
    return changed ? "closed" : "already_resolved";
  }
  let request: NfseIssueRequest;
  try {
    request = await dependencies.buildRequest(document);
    if (isPrivateNfseProvider(document.providerCode)) {
      assertPrivateNfseDocumentBinding(document, request.providerSelection);
      if (!dependencies.issuer.assertReady) throw new NfseDispatchClosedError();
      await dependencies.issuer.assertReady(request.providerSelection);
    }
    if (!national) {
      const stamp = await readProviderStamp(dependencies.repository, document);
      if (stamp) request = { ...request, providerStamp: stamp };
    }
    if (assertChannelOpen) await assertChannelOpen();
  } catch (error) {
    await dependencies.repository.releaseLease(tenantId, document.id, generation, true);
    if (error instanceof NfseDispatchClosedError) return "closed";
    throw error;
  }
  // Intento durável ANTES da chamada: crash aqui deixa SENT, resolvido por lookup — nunca reenvio cego.
  const sent = await dependencies.repository.markSent(tenantId, document.id, now, leaseMs, generation);
  if (!sent) return "already_resolved";
  try {
    if (assertChannelOpen) await assertChannelOpen();
    const result = national
      ? await dependencies.issuer.issue(request, document, assertChannelOpen)
      : await dependencies.issuer.issue(request, document, assertChannelOpen);
    if (result.kind === "confirmed") {
      const outcome = await confirmNational(dependencies.repository, tenantId, document, generation, result);
      if (outcome) return outcome;
    }
    if (result.kind === "accepted" && !national) {
      const changed = await dependencies.repository.markProcessing(tenantId, document.id, result.externalId, new Date(), generation);
      return changed ? "accepted" : "already_resolved";
    }
    if (result.kind === "rejected") {
      const changed = await dependencies.repository.markRejected(tenantId, document.id, result.code, new Date(), generation);
      return changed ? "rejected" : "already_resolved";
    }
    const changed = await dependencies.repository.markUnknown(tenantId, document.id, new Date(), generation);
    return changed ? "unknown" : "already_resolved";
  } catch (error) {
    if (error instanceof NfseDispatchClosedError) {
      await dependencies.repository.releaseLease(tenantId, document.id, generation, true);
      return "closed";
    }
    const retryAt = privateProviderRetryAt(error);
    if (retryAt) {
      await dependencies.repository.releaseLease(tenantId, document.id, generation, true, retryAt);
      return "unknown";
    }
    const changed = await dependencies.repository.markUnknown(tenantId, document.id, new Date(), generation);
    return changed ? "unknown" : "already_resolved";
  }
}
