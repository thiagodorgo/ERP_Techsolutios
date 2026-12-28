export function authorityCallEta(status: string, acceptedAt: Date | null, estimatedMinutes: number | null, now: Date): { estimatedArrivalAt: string | null; etaMinutes: number | null } {
  if (estimatedMinutes === null || !Number.isFinite(estimatedMinutes) || estimatedMinutes < 0 || acceptedAt === null || !Number.isFinite(acceptedAt.getTime()) || !Number.isFinite(now.getTime())) return { estimatedArrivalAt: null, etaMinutes: null };
  const arrival = acceptedAt.getTime() + estimatedMinutes * 60_000;
  if (!Number.isFinite(arrival) || Math.abs(arrival) > 8.64e15) return { estimatedArrivalAt: null, etaMinutes: null };
  const etaMinutes = ["arrived", "in_service", "completed"].includes(status) ? 0 : ["accepted", "on_route"].includes(status) ? Math.max(0, Math.ceil((arrival - now.getTime()) / 60_000)) : null;
  return { estimatedArrivalAt: new Date(arrival).toISOString(), etaMinutes };
}
