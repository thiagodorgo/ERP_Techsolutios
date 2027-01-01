import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

export type RemovalTrackingRecord = {
  readonly status: string;
  readonly yardArrived: boolean;
  readonly driverLabel: string;
  readonly towVehicleLabel: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly capturedAt: Date | null;
  readonly yardLabel: string | null;
  readonly yardLatitude: number | null;
  readonly yardLongitude: number | null;
};

export type FindOwnRemovalTrackingInput = {
  readonly tenantId: string;
  readonly credentialId: string;
  /** Referência pública que a listagem retorna como callId. */
  readonly requestId: string;
};

// O pedido existe e está vivo, mas ainda não há guincho despachado: em triagem, ou aceito (com OS) à espera dele.
export const REMOVAL_UNDER_REVIEW = "under_review";
export const REMOVAL_AWAITING_TOW = "awaiting_tow";
export type OwnRemovalTracking =
  | RemovalTrackingRecord
  | typeof REMOVAL_UNDER_REVIEW
  | typeof REMOVAL_AWAITING_TOW
  | undefined;

export interface AuthorityRemovalTrackingRepository {
  findOwnTracking(input: FindOwnRemovalTrackingInput): Promise<OwnRemovalTracking>;
}

export class PrismaAuthorityRemovalTrackingRepository implements AuthorityRemovalTrackingRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  canShowTracking(tenantId: string, at: Date): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { modules: true },
      });
      const modules = normalizeModuleKeys(tenant?.modules);
      if (!modules.includes("vehicles") || !modules.includes("telemetry")) return false;

      const subscription = await tx.tenantSubscription.findFirst({
        where: {
          tenant_id: tenantId,
          valid_from: { lte: at },
          OR: [{ valid_to: null }, { valid_to: { gt: at } }],
        },
        orderBy: { valid_from: "desc" },
        select: {
          addons: {
            where: {
              tenant_id: tenantId,
              valid_from: { lte: at },
              OR: [{ valid_to: null }, { valid_to: { gt: at } }],
              plan: { kind: "addon_tracking" },
            },
            select: { id: true },
            take: 1,
          },
        },
      });
      return subscription !== null && subscription.addons.length > 0;
    });
  }

  findOwnTracking(input: FindOwnRemovalTrackingInput): Promise<OwnRemovalTracking> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<RemovalTrackingRecord[]>`
        SELECT d.status AS status,
               EXISTS (
                 SELECT 1
                   FROM work_order_events arrival
                  WHERE arrival.tenant_id = w.tenant_id
                    AND arrival.work_order_id = w.id
                    AND arrival.event_type = 'work_order_yard_arrival'
               ) AS "yardArrived",
               u.name AS "driverLabel",
               CASE WHEN v.id IS NOT NULL THEN concat_ws(' · ', v.plate, NULLIF(v.model, '')) END AS "towVehicleLabel",
               loc.latitude AS latitude,
               loc.longitude AS longitude,
               loc.recorded_at AS "capturedAt",
               y.name AS "yardLabel",
               y.latitude::float8 AS "yardLatitude",
               y.longitude::float8 AS "yardLongitude"
          FROM authority_removal_requests r
          JOIN authority_credentials c
            ON c.tenant_id = r.tenant_id
           AND c.id = r.credential_id
           AND c.status = 'ACTIVE'
          -- Pedido juntado a outro: a OS é a do principal que ele aponta.
          JOIN authority_removal_requests p
            ON p.tenant_id = r.tenant_id
           AND p.id = COALESCE(r.merged_into_id, r.id)
          JOIN field_dispatches d
            ON d.tenant_id = p.tenant_id
           AND d.work_order_id = p.work_order_id
           AND d.status <> 'draft'
          JOIN users u
            ON u.tenant_id = d.tenant_id
           AND u.id = d.operator_user_id
          LEFT JOIN vehicles v
            ON v.tenant_id = d.tenant_id
           AND v.id = d.tow_vehicle_id
          JOIN work_orders w
            ON w.tenant_id = r.tenant_id
           AND w.id = p.work_order_id
          LEFT JOIN authority_units au
            ON au.tenant_id = r.tenant_id
           AND au.id = r.authority_unit_id
          -- F3: o pátio é o da OS; só a OS de antes, sem pátio gravado, usa o padrão da unidade.
          LEFT JOIN yards y
            ON y.tenant_id = w.tenant_id
           AND y.id = COALESCE(w.yard_id, au.default_yard_id)
          LEFT JOIN LATERAL (
            SELECT l.latitude, l.longitude, l.recorded_at
              FROM traccar_ingress_receipts receipt
              JOIN field_operator_locations l
                ON l.tenant_id = receipt.tenant_id
               AND l.id = receipt.location_id
             WHERE receipt.tenant_id = d.tenant_id
               AND receipt.vehicle_id = d.tow_vehicle_id
               AND l.operator_user_id = d.operator_user_id
               -- G-ISO985-01: só a janela do despacho desta remoção (aceito → fim); sem aceite, sem posição.
               AND d.accepted_at IS NOT NULL
               AND receipt.fix_time >= d.accepted_at
               AND (LEAST(d.completed_at, d.cancelled_at, d.failed_at) IS NULL
                    OR receipt.fix_time <= LEAST(d.completed_at, d.cancelled_at, d.failed_at))
             ORDER BY receipt.fix_time DESC, receipt.id DESC
             LIMIT 1
          ) loc ON true
         WHERE r.tenant_id = ${input.tenantId}::uuid
           AND r.photo_target_ref = ${input.requestId}::uuid
           AND r.credential_id = ${input.credentialId}::uuid
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT 1`;
      if (rows[0]) return rows[0];
      const pending = await tx.$queryRaw<Array<{ id: string; accepted: boolean }>>`
        SELECT r.id, o.id IS NOT NULL AS accepted
          FROM authority_removal_requests r
          JOIN authority_credentials c
            ON c.tenant_id = r.tenant_id AND c.id = r.credential_id AND c.status = 'ACTIVE'
          JOIN authority_removal_requests p
            ON p.tenant_id = r.tenant_id AND p.id = COALESCE(r.merged_into_id, r.id)
          LEFT JOIN work_orders o
            ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
         WHERE r.tenant_id = ${input.tenantId}::uuid
           AND r.photo_target_ref = ${input.requestId}::uuid
           AND r.credential_id = ${input.credentialId}::uuid
           AND p.status IN ('OPEN', 'RECEIVED')
           AND (o.id IS NULL OR o.status NOT IN ('completed', 'cancelled', 'rejected'))`;
      if (pending.length !== 1) return undefined; // TRI:m-13
      return pending[0]!.accepted ? REMOVAL_AWAITING_TOW : REMOVAL_UNDER_REVIEW;
    });
  }
}

export async function createPrismaAuthorityRemovalTrackingRepository(): Promise<PrismaAuthorityRemovalTrackingRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityRemovalTrackingRepository(prisma);
}
