
import {
  CteCancelRepository,
  cteCancelError,
  type CteCancelIdentity,
  type CteCancelReservation,
  type CteCancelSnapshot,
} from "./cte-cancel.repository.js";
import { CTeDispatchClosedError, type CTeIssuerPort, type CteCancelLookupResult } from "./cte-issuer.port.js";
import { FiscalDocumentError } from "./fiscal-document.types.js";

export class CteCancelRefusedError extends FiscalDocumentError {
  constructor(readonly documentId: string, readonly replayed: boolean, code: string) {
    super(422, code, "cte_cancel_refused", "O emissor recusou o cancelamento do CT-e.");
  }
}

export type CteCancelResult = {
  readonly kind: "CTE";
  readonly document: { id: string; documentType: "CTE"; status: string; number: number; cancelledAt: string | null };
  readonly cancelPending: boolean;
  readonly replayed: boolean;
};

export class CteCancellationService {
  constructor(readonly repository: CteCancelRepository, private readonly issuer: CTeIssuerPort) {}

  async cancel(input: CteCancelIdentity): Promise<CteCancelResult> {
    const claim = await this.repository.reserveCteCancel({ ...input, now: new Date() });
    return this.toResult(await this.resolve(claim), claim.mode !== "send");
  }

  async reconcile(tenantId: string, now: Date, limit: number): Promise<{ processed: number; pending: number }> {
    if (!this.issuer.lookupCancel) return { processed: 0, pending: 0 };
    const due = await this.repository.listDue(tenantId, now, limit);
    let processed = 0;
    let pending = 0;
    for (const identity of due) {
      const claim = await this.repository.reserveCteCancel({ ...identity, now }, true);
      if (claim.mode !== "lookup") continue;
      const snapshot = await this.resolve(claim);
      processed += 1;
      if (snapshot.intent.state === "UNKNOWN" || snapshot.intent.state === "PENDING") pending += 1;
    }
    return { processed, pending };
  }

  private async resolve(claim: CteCancelReservation): Promise<CteCancelSnapshot> {
    const { document, intent, mode } = claim;
    if (mode === "replay") return claim;
    const { issuer, repository } = this;
    const finish = (state: "COMPLETED" | "FAILED" | "UNKNOWN", code: string | null = null) =>
      repository.finishCteCancel(intent, state, code, new Date());
    if (!issuer.cancel && mode === "send") return finish("FAILED", "cte_dispatch_closed");
    if (!document.access_key) return finish(mode === "send" ? "FAILED" : "UNKNOWN", "cte_cancel_access_key_required");

    const context = { document: document.issuer_document, environment: document.environment };
    let outcome: CteCancelLookupResult;
    try {
      outcome = mode === "lookup"
        ? await issuer.lookupCancel?.(context, intent.stable_key) ?? { kind: "unknown" }
        : { kind: "not_found" };
      if (outcome.kind === "not_found") {
        outcome = await issuer.cancel?.({
          issuer: context, target: { accessKey: document.access_key }, stableKey: intent.stable_key, reason: intent.reason,
        }) ?? { kind: "unknown" };
      }
    } catch (error) {
      if (error instanceof CTeDispatchClosedError && mode === "send") return finish("FAILED", "cte_dispatch_closed");
      return finish("UNKNOWN").catch(() => claim); // CTE_CANCEL_UNKNOWN_KEEPS
    }

    switch (outcome.kind) {
      case "accepted": return finish("COMPLETED").catch(() => claim);
      case "rejected": return finish("FAILED", /^\d{3}$/.test(outcome.code) ? outcome.code : "CTE_CANCEL_PROVIDER_REJECTED");
      case "unknown": return finish("UNKNOWN").catch(() => claim);
    }
  }

  private toResult(snapshot: CteCancelSnapshot, replayed: boolean): CteCancelResult {
    const { document, intent } = snapshot;
    if (intent.state === "FAILED") {
      if (intent.failure_code === "cte_dispatch_closed") {
        throw cteCancelError(503, "cte_dispatch_closed", "O emissor de CT-e está indisponível.");
      }
      if (intent.failure_code === "cte_cancel_access_key_required") {
        throw cteCancelError(422, "cte_cancel_access_key_required", "O CT-e confirmado precisa de chave de acesso.");
      }
      throw new CteCancelRefusedError(document.id, replayed, intent.failure_code ?? "CTE_CANCEL_PROVIDER_REJECTED");
    }
    return {
      kind: "CTE",
      document: {
        id: document.id, documentType: "CTE", status: document.status, number: document.number,
        cancelledAt: document.cancelled_at?.toISOString() ?? null,
      },
      cancelPending: intent.state === "PENDING" || intent.state === "UNKNOWN",
      replayed,
    };
  }
}
