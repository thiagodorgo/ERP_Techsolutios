import type { ImpoundStatus } from "../impound/impound.types.js";

// Partição EXCLUSIVA por estado (leitura declarada do orquestrador, §A6 — o plano cita "estados E1" sem
// definir E1): Em Pátio = estados de permanência física MENOS os que têm fila própria (JUDICIAL_HOLD →
// Oficial de Justiça; AUCTION_CLOSED/CLOSED/DIRECT_RECYCLING → Outros Destinos; RELEASED/RELEASED_FOR_REPAIR
// → Liberados). IN_REMOVAL (ainda não entrou) e RELEASE_IN_PROGRESS (transitório de liberação) não
// pertencem a nenhuma fila — o veículo não está fisicamente exposto em nenhuma delas.
export const PORTAL_QUEUE_STATUSES = {
  "impound-queue": ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED"],
  released: ["RELEASED", "RELEASED_FOR_REPAIR"],
  "other-destinations": ["CLOSED", "DIRECT_RECYCLING", "AUCTION_CLOSED"],
  "official-justice": ["JUDICIAL_HOLD"],
} as const satisfies Record<string, readonly ImpoundStatus[]>;

export type PortalQueueId = keyof typeof PORTAL_QUEUE_STATUSES;
export const PORTAL_QUEUE_IDS = Object.keys(PORTAL_QUEUE_STATUSES) as readonly PortalQueueId[];

export function isPortalQueueId(value: string): value is PortalQueueId {
  return (PORTAL_QUEUE_IDS as readonly string[]).includes(value);
}

// Metadados das filas (E1/T-003a): o portal DESCOBRE as filas por GET /queues — nunca hardcode. 5 filas +
// dashboard; endpoint RELATIVO (o portal monta a base). Labels PT-BR (rótulo de UI, §B3).
export const PORTAL_QUEUE_METADATA = [
  { id: "impound-queue", label: "Em Pátio", endpoint: "/portal/v1/authority/impound-queue" },
  { id: "released", label: "Liberados", endpoint: "/portal/v1/authority/released" },
  { id: "other-destinations", label: "Outros Destinos", endpoint: "/portal/v1/authority/other-destinations" },
  { id: "official-justice", label: "Oficial de Justiça", endpoint: "/portal/v1/authority/official-justice" },
  { id: "presentations", label: "Veículos a Apresentar", endpoint: "/portal/v1/authority/presentations" },
  { id: "dashboard", label: "Dashboard", endpoint: "/portal/v1/authority/dashboard" },
] as const;
