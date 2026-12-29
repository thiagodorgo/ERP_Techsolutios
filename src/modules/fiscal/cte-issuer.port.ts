export type CTeIssueRequest = {
  readonly stableKey: string;
};

export type CTeIssueOutcome =
  | { readonly kind: "accepted"; readonly externalId: string }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "unknown" };

export type CTeLookupResult =
  | { readonly kind: "accepted"; readonly externalId: string }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "unknown" };

export type CteCancelRequest = {
  readonly issuer: { readonly document: string; readonly environment: string };
  readonly target: { readonly accessKey: string };
  readonly stableKey: string;
  readonly reason: string;
};

export type CteCancelOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "unknown" };

export type CteCancelLookupResult = CteCancelOutcome | { readonly kind: "not_found" };

export interface CTeIssuerPort {
  cancel?(request: CteCancelRequest): Promise<CteCancelOutcome>;
  lookupCancel?(issuer: CteCancelRequest["issuer"], stableKey: string): Promise<CteCancelLookupResult>;
  issue(request: CTeIssueRequest): Promise<CTeIssueOutcome>;
  lookup(stableKey: string): Promise<CTeLookupResult>;
}

export class CTeDispatchClosedError extends Error {
  readonly code = "cte_dispatch_closed";

  constructor() {
    super("CT-e dispatch is closed until fiscal rules and provider credentials are approved.");
    this.name = "CTeDispatchClosedError";
  }
}

export class ClosedCTeIssuer implements CTeIssuerPort {
  async issue(_request: CTeIssueRequest): Promise<CTeIssueOutcome> {
    throw new CTeDispatchClosedError();
  }

  async lookup(_stableKey: string): Promise<CTeLookupResult> {
    throw new CTeDispatchClosedError();
  }
}
