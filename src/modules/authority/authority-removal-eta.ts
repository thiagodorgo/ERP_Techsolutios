const WITH_FORECAST: ReadonlySet<string> = new Set(["accepted", "on_route"]);
const ALREADY_THERE: ReadonlySet<string> = new Set(["arrived", "in_service", "completed"]);
const MAX_TIME_MS = 8.64e15; // maior instante que Date representa

export type AuthorityCallEta = {
  readonly estimatedArrivalAt: string | null;
  readonly etaMinutes: number | null;
};

const NO_FORECAST: AuthorityCallEta = { estimatedArrivalAt: null, etaMinutes: null };

// Previsão de chegada = aceite do motorista + minutos que ele estimou, pelo relógio do servidor. Sem posição nem roteirizador.
export function authorityCallEta(
  status: string,
  acceptedAt: Date | null,
  estimatedMinutes: number | null,
  now: Date,
): AuthorityCallEta {
  const thereAlready = ALREADY_THERE.has(status);
  if (!thereAlready && !WITH_FORECAST.has(status)) return NO_FORECAST;
  if (estimatedMinutes === null || !Number.isFinite(estimatedMinutes) || estimatedMinutes < 0) return NO_FORECAST;
  if (acceptedAt === null) return NO_FORECAST;

  const arrivalMs = acceptedAt.getTime() + estimatedMinutes * 60_000;
  const nowMs = now.getTime();
  if (!Number.isFinite(arrivalMs) || Math.abs(arrivalMs) > MAX_TIME_MS || !Number.isFinite(nowMs)) return NO_FORECAST;

  return {
    estimatedArrivalAt: new Date(arrivalMs).toISOString(),
    etaMinutes: thereAlready ? 0 : Math.max(0, Math.ceil((arrivalMs - nowMs) / 60_000)),
  };
}
