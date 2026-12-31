// Ω5P PR-18a — DTO da resposta PÚBLICA do login do authority-portal. §2.8 INQUEBRÁVEL: a resposta traz SÓ
// `{ session, authorityName, locationNoticeRequired }` — a sessão JWE (opaca) + o nome do ÓRGÃO (não pessoal) + a
// flag do censo. NUNCA credentialId, tenant_id, hash, locked_until, failed_login_count nem qualquer contador. O
// desfecho interno (CREDENTIAL_INVALID/LOCKED/…) fica SÓ no PortalAccessLog — a resposta ao cliente é uniforme.

export type AuthorityLoginResponse = {
  readonly session: string;
  readonly authorityName: string;
  // B-GRAVE-LOC-GATE-AUTORIDADE — true quando as 2 colunas de aceite faltam OU a versão aceita ≠ vigente (o app
  // mostra o aviso; o BACKEND ainda censura as rotas de negócio com 403 até o aceite vigente).
  readonly locationNoticeRequired: boolean;
};

export function toAuthorityLoginResponse(
  session: string,
  authorityName: string,
  locationNoticeRequired: boolean,
): AuthorityLoginResponse {
  return { session, authorityName, locationNoticeRequired };
}

import type { RemovalTrackingView } from "./authority-removal-tracking.service.js";

export function toAuthorityRemovalTrackingDto(view: RemovalTrackingView) {
  return {
    status: view.status,
    terminal: view.terminal,
    driverLabel: view.driverLabel,
    towVehicleLabel: view.towVehicleLabel,
    position: view.position,
    capturedAt: view.capturedAt,
    isStale: view.isStale,
    yardLabel: view.yardLabel,
    travel: view.travel,
  };
}

// Pedido gravado e ainda sem guincho despachado: o órgão vê se ele está em análise ou já aceito, e nada mais.
export function toAuthorityRemovalUnderReviewDto(accepted = false) {
  return {
    status: accepted ? "awaiting_tow" : "under_review",
    statusLabel: accepted ? "Pedido aceito, aguardando o guincho" : "Pedido recebido, em análise",
    terminal: false,
    driverLabel: null,
    towVehicleLabel: null,
    position: null,
    capturedAt: null,
    isStale: false,
    yardLabel: null,
    travel: null,
  };
}

// ── B-LEG-M09-02 (aditivo) — DTOs das FILAS do portal (A-6..A-9, E1) ───────────────────────────────────────────
// Allowlist ESTRITA (T-015): placa/marca/modelo/entrada/pátio/status + ids de recurso do próprio portal.
// NUNCA: tenant_id, ownerName/CPF ou qualquer PII do proprietário, base64, storage key, bucket,
// reference/note. O mapeamento é o único lugar onde a linha do repositório vira resposta pública.
import type {
  PortalDashboardEntry,
} from "./authority-portal-queue.service.js";
import type {
  PortalPresentationHistoryItem,
  PortalQueuePresentationRow,
  PortalQueueProcessRow,
} from "./authority-portal-queue.repository.js";

export type PortalQueueItemDto = {
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly enteredAt: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly status: string;
};

export function toPortalQueueItemDto(row: PortalQueueProcessRow): PortalQueueItemDto {
  return {
    processId: row.processId,
    vehiclePlate: row.vehiclePlate,
    vehicleBrand: row.vehicleBrand,
    vehicleModel: row.vehicleModel,
    enteredAt: row.enteredAt ? row.enteredAt.toISOString() : null,
    yardId: row.yardId,
    yardName: row.yardName,
    status: row.status,
  };
}

export type PortalQueuePageDto = {
  readonly items: readonly PortalQueueItemDto[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export function toPortalQueuePageDto(page: {
  readonly items: readonly PortalQueueProcessRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}): PortalQueuePageDto {
  return { items: page.items.map(toPortalQueueItemDto), total: page.total, limit: page.limit, offset: page.offset };
}

export type PortalPresentationItemDto = {
  readonly presentationId: string;
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly dueAt: string;
  readonly state: PortalQueuePresentationRow["state"];
  readonly overdue: boolean;
};

export type PortalPresentationPageDto = {
  readonly items: readonly PortalPresentationItemDto[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export function toPortalPresentationItemDto(row: PortalQueuePresentationRow): PortalPresentationItemDto {
  return {
    presentationId: row.presentationId,
    processId: row.processId,
    vehiclePlate: row.vehiclePlate,
    dueAt: row.dueAt.toISOString(),
    state: row.state,
    overdue: row.overdue,
  };
}

export function toPortalPresentationHistoryDto(history: readonly PortalPresentationHistoryItem[]) {
  return {
    items: history.map(item => ({
      type: item.type,
      occurredAt: item.occurredAt?.toISOString() ?? null,
      state: item.state,
    })),
  };
}

export function toPortalPresentationPageDto(page: {
  readonly items: readonly PortalQueuePresentationRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly canUploadRepairPhotos?: boolean;
}): PortalPresentationPageDto & { readonly canUploadRepairPhotos: boolean } {
  return {
    items: page.items.map(toPortalPresentationItemDto),
    total: page.total,
    limit: page.limit,
    offset: page.offset,
    canUploadRepairPhotos: page.canUploadRepairPhotos === true,
  };
}

// E1/A-6a — metadados das filas (o portal DESCOBRE as filas aqui; nunca hardcode).
export type PortalQueueMetadataDto = {
  readonly id: string;
  readonly label: string;
  readonly endpoint: string;
};

export function toPortalQueuesMetadataDto(queues: readonly PortalQueueMetadataDto[]): {
  readonly queues: readonly PortalQueueMetadataDto[];
} {
  return { queues };
}

export function toPortalDashboardDto(entries: readonly PortalDashboardEntry[]): {
  readonly queues: readonly PortalDashboardEntry[];
} {
  return { queues: entries };
}

// ── B-LEG-M10-02a — chamados do órgão. Sem posição, coordenada, endereço, telefone, pessoa ou id interno: `callId` é a
// referência opaca do pedido.
import { authorityCallEta } from "./authority-removal-eta.js";
import { isLiveDispatch, type AuthorityCallRow, type AuthorityCallsPage } from "./authority-removal-calls.types.js";

export function toAuthorityCallTrackingDto(row: AuthorityCallRow, now: Date) {
  const { dispatch } = row;
  const eta = authorityCallEta(dispatch?.status ?? "", dispatch?.acceptedAt ?? null, dispatch?.estimatedMinutes ?? null, now);
  return {
    callId: row.callRef,
    plate: row.plate,
    requestedAt: row.requestedAt.toISOString(),
    callStatus: row.callStatus,
    situation: row.situation,
    dispatch: dispatch && {
      status: dispatch.status,
      estimatedMinutes: eta.estimatedArrivalAt === null ? null : dispatch.estimatedMinutes,
      estimatedArrivalAt: eta.estimatedArrivalAt,
      etaMinutes: eta.etaMinutes,
      updatedAt: dispatch.updatedAt.toISOString(),
      arrivedAt: dispatch.arrivedAt?.toISOString() ?? null,
      completedAt: dispatch.completedAt?.toISOString() ?? null,
    },
    timeline: row.timeline.map((event) => ({ status: event.status, occurredAt: event.occurredAt.toISOString() })),
    authorityArrival: {
      confirmed: row.authorityArrivalConfirmedAt !== null,
      confirmedAt: row.authorityArrivalConfirmedAt?.toISOString() ?? null,
      canConfirm: row.authorityArrivalConfirmedAt === null && row.callStatus === "DISPATCHED" && isLiveDispatch(dispatch?.status),
    },
  };
}

export function toAuthorityCallsPageDto(page: AuthorityCallsPage, query: { readonly limit: number; readonly offset: number }, now: Date) {
  const { waiting, on_the_way, arrived, closed } = page.summary;
  return {
    items: page.items.map((row) => toAuthorityCallTrackingDto(row, now)),
    total: page.total,
    limit: query.limit,
    offset: query.offset,
    summary: { waiting, on_the_way, arrived, closed },
  };
}
