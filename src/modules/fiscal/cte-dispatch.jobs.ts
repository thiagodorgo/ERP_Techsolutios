import { runCutoverWork, type CutoverAdmission } from "../legacy-import/cutover-work.js";
import type { CTeIssuerPort, CTeIssueOutcome } from "./cte-issuer.port.js";

export const CTE_DISPATCH_LEASE_MS = 30_000;

export type CteDispatchClaim = {
  readonly tenantId: string;
  readonly documentId: string;
  readonly processId: string;
  readonly generation: number;
};

export interface CteDispatchRepository {
  claimPending(tenantId: string, now: Date, leaseUntil: Date): Promise<CteDispatchClaim | null>;
  claimStalled(tenantId: string, now: Date, leaseUntil: Date): Promise<CteDispatchClaim | null>;
  markSent(claim: CteDispatchClaim): Promise<boolean>;
  markUnknown(claim: CteDispatchClaim): Promise<boolean>;
  markAccepted(claim: CteDispatchClaim, externalId: string): Promise<boolean>;
  markRejected(claim: CteDispatchClaim, failureCode: string): Promise<boolean>;
}

type CteDispatchDependencies = {
  readonly repository: CteDispatchRepository;
  readonly issuer: CTeIssuerPort;
  readonly channelOpen: () => boolean;
  readonly admission?: CutoverAdmission;
};

type DispatchResult = "closed" | "idle" | "accepted" | "rejected" | "unknown" | "already_resolved";

/** Resultado desconhecido mantém o recibo da virada: o dreno espera a conferência do envio. */
const known = (result: DispatchResult) => result !== "unknown" && result !== "already_resolved";

export function dispatchNextPendingCte(
  tenantId: string, dependencies: CteDispatchDependencies, now?: Date,
): Promise<DispatchResult> {
  return runCutoverWork(tenantId, "dispatch", () => dispatchPendingAdmitted(tenantId, dependencies, now), known, dependencies.admission);
}

export function resolveStalledCteDispatch(
  tenantId: string, dependencies: CteDispatchDependencies, now?: Date,
): Promise<DispatchResult> {
  return runCutoverWork(tenantId, "dispatch", () => resolveStalledAdmitted(tenantId, dependencies, now), known, dependencies.admission);
}

async function dispatchPendingAdmitted(
  tenantId: string,
  dependencies: CteDispatchDependencies,
  now = new Date(),
): Promise<DispatchResult> {
  if (!dependencies.channelOpen()) return "closed";
  const claim = await dependencies.repository.claimPending(tenantId, now, new Date(now.getTime() + CTE_DISPATCH_LEASE_MS));
  return claim ? send(claim, dispatchKey(claim), dependencies) : "idle";
}

async function resolveStalledAdmitted(
  tenantId: string,
  dependencies: CteDispatchDependencies,
  now = new Date(),
): Promise<DispatchResult> {
  const { issuer, repository, channelOpen } = dependencies;
  if (!channelOpen()) return "closed";
  const claim = await repository.claimStalled(tenantId, now, new Date(now.getTime() + CTE_DISPATCH_LEASE_MS));
  if (!claim) return "idle";
  if (!channelOpen()) return "closed";

  const stableKey = dispatchKey(claim);
  try {
    const known = await issuer.lookup(stableKey);
    if (known?.kind === "not_found") return send(claim, stableKey, dependencies);
    return storeOutcome(repository, claim, known ?? { kind: "unknown" });
  } catch {
    return storeOutcome(repository, claim, { kind: "unknown" });
  }
}

function dispatchKey(claim: CteDispatchClaim): string {
  return `cte:${claim.documentId}`;
}

async function send(
  claim: CteDispatchClaim,
  stableKey: string,
  { repository, issuer, channelOpen }: CteDispatchDependencies,
): Promise<DispatchResult> {
  if (!channelOpen()) return "closed";
  if (!(await repository.markSent(claim))) return "already_resolved";
  if (!channelOpen()) return storeOutcome(repository, claim, { kind: "unknown" });
  let outcome: CTeIssueOutcome;
  try {
    outcome = await issuer.issue({ stableKey });
  } catch {
    outcome = { kind: "unknown" };
  }
  return storeOutcome(repository, claim, outcome);
}

async function storeOutcome(repository: CteDispatchRepository, claim: CteDispatchClaim, outcome: CTeIssueOutcome): Promise<DispatchResult> {
  if (outcome.kind === "accepted" && outcome.externalId.trim()) {
    return await repository.markAccepted(claim, outcome.externalId) ? "accepted" : "already_resolved";
  }
  if (outcome.kind === "rejected") {
    const code = /^\d{3}$/.test(outcome.code) ? outcome.code : "CTE_ISSUER_REJECTED";
    return await repository.markRejected(claim, code) ? "rejected" : "already_resolved";
  }
  return await repository.markUnknown(claim) ? "unknown" : "already_resolved";
}
