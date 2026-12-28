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

export interface CTeIssuerPort {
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
