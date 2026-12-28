import { apiRequest } from "../../../services/api/client";
import { buildQuery } from "../processes/processes.service";
import type { ImpoundStatus, ProcessesApiContext } from "../processes/processes.types";

// B-LEG-M10-05 (05d) — os totais da fila de Liberações contados no servidor (`queue_totals=true`): por pátio, por
// autoridade e com restrição. O servidor conta só os pátios liberados para quem pede.
export type QueueStatusTotals = {
  readonly total: number;
  readonly withRestriction: number;
  readonly byYard: readonly { readonly key: string | null; readonly count: number }[];
  readonly byAuthority: readonly { readonly key: string | null; readonly count: number }[];
};

const record = (value: unknown) => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const count = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

function groups(value: unknown, key: string): QueueStatusTotals["byYard"] | null {
  if (!Array.isArray(value)) return null;
  const rows = value.map((item) => {
    const row = record(item);
    const total = count(row?.count);
    const id = row?.[key];
    return total === null || (id !== null && typeof id !== "string") ? null : { key: typeof id === "string" && id ? id : null, count: total };
  });
  return rows.some((row) => row === null) ? null : (rows as QueueStatusTotals["byYard"]);
}

/** Os totais de UMA situação; resposta sem o contrato → `null` (a tela conta o que leu e diz isso), nunca zero inventado. */
export function adaptQueueTotals(response: unknown, status: ImpoundStatus): QueueStatusTotals | null {
  const root = record(response);
  const list = root?.queueTotals ?? record(root?.data)?.queueTotals;
  if (!Array.isArray(list)) return null;
  // Situação sem linha na resposta = nenhum processo dela nos pátios de quem pede.
  const row = record(list.find((item) => record(item)?.status === status));
  if (!row) return { total: 0, withRestriction: 0, byYard: [], byAuthority: [] };
  const total = count(row.total);
  const withRestriction = count(row.withRestriction);
  const byYard = groups(row.byYard, "yardId");
  const byAuthority = groups(row.byAuthority, "originAuthority");
  return total === null || withRestriction === null || !byYard || !byAuthority ? null : { total, withRestriction, byYard, byAuthority };
}

export async function fetchQueueTotals(context: ProcessesApiContext, status: ImpoundStatus): Promise<QueueStatusTotals | null> {
  try {
    return adaptQueueTotals(await apiRequest<unknown>(`/impound-processes${buildQuery({ status, limit: 1 })}&queue_totals=true`, context), status);
  } catch {
    return null;
  }
}
