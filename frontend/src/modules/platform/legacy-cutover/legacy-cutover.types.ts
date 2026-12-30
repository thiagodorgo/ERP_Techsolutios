// B-LEG-M14-11 (T5) — contrato de leitura do console de acompanhamento da volta.
// O servidor devolve `{ data }` com o estado dobrado, os eventos sanitizados, a
// pendência estável e se o operador pode agir. Nada aqui inventa progresso.

export type CutoverPhase = "BEFORE_OPEN" | "AFTER_OPEN";

export type RollbackState = {
  readonly phase: CutoverPhase;
  readonly status: string;
  readonly captured: number;
  readonly confirmed: number;
};

export type RollbackEvent = {
  readonly kind: string;
  readonly when: string | null;
  readonly decision: string | null;
  readonly destinationConfirmed: boolean;
};

export type RollbackCurrent = {
  readonly state: RollbackState;
  readonly events: readonly RollbackEvent[];
  readonly pending: { readonly code: string; readonly message: string } | null;
  readonly operationsUnavailableForOperator: boolean;
};

export type LegacyCutoverData = {
  readonly source: "api" | "mock" | "fallback";
  readonly current: RollbackCurrent | null;
  readonly forbidden: boolean;
  readonly stale: boolean;
  readonly failure: "unavailable" | null;
};

export function emptyLegacyCutover(source: LegacyCutoverData["source"] = "api"): LegacyCutoverData {
  return { source, current: null, forbidden: false, stale: false, failure: null };
}

export type LegacyCutoverModel =
  | { readonly kind: "forbidden" }
  | { readonly kind: "error" }
  | { readonly kind: "empty" }
  | { readonly kind: "current"; readonly current: RollbackCurrent; readonly stale: boolean };

export function buildLegacyCutoverModel(data: LegacyCutoverData): LegacyCutoverModel {
  if (data.forbidden) return { kind: "forbidden" };
  if (data.failure !== null) return { kind: "error" };
  if (data.current === null || data.source === "mock") return { kind: "empty" };
  return { kind: "current", current: data.current, stale: data.stale };
}