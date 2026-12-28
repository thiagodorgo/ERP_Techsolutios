import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { originateSystemRemovalWorkOrder } from "../work-orders/work-order.repository.js";
import type { SystemRemovalWorkOrderInput } from "../work-orders/work-order.types.js";
import { lockRemovalAlarmCreation } from "./authority-removal-queue-alarm.js";
import { resolveCallYardCandidatesInTx } from "./authority-removal-queue.service.js";
import type { CreateAuthorityRemovalInput, JoinedRemovalEntry } from "./authority-removal.types.js";
import type { RemovalRawInput } from "./authority-removal.validators.js";

// Unidade de escrita do pedido de remoção: UMA transação sob RLS e UMA ordem de travas para a entrada, a triagem, o aceite e
// a junção. Quem usa a unidade não recebe a transação: só estas operações existem, e nesta ordem:
//   1. placa (trava consultiva, em ordem alfabética) · 2. pedidos (FOR UPDATE, numa consulta, por id) · 3. processo ·
//   4. pátios (FOR SHARE, numa consulta, por id) · 5. usuário · 6. escrita.
// Trocar a ordem num só caminho faz a entrada do policial e o aceite do operador travarem um ao outro.

export type LockedRemoval = {
  readonly id: string;
  readonly photoTargetRef: string;
  readonly ownAction: string | null;
  readonly credentialId: string;
  readonly status: string;
  readonly plate: string | null;
  readonly ownerName: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly address: string | null;
  readonly locationNote: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly vehicleQuantity: number | null;
  readonly vehicleDetail: { readonly kind?: string; readonly make?: string; readonly model?: string; readonly note?: string } | null;
  readonly authorityUnitId: string | null;
  readonly yardId: string | null;
  readonly serviceCatalogId: string | null;
  readonly workOrderId: string | null;
  readonly workOrderStatus: string | null;
  readonly mergedIntoId: string | null;
  readonly rawInput: (RemovalRawInput & { readonly clientActionId?: string | null }) | null;
  readonly joinedEntries: readonly JoinedRemovalEntry[];
  readonly requestedAt: Date;
  readonly updatedAt: Date;
};

export type ActiveRemovalCandidate = {
  readonly id: string;
  readonly status: string;
  readonly workOrderId: string | null;
  readonly workOrderStatus: string | null;
  readonly yardId: string | null;
  readonly processYardId: string | null;
};

// Um envio já guardado: a linha onde está e o pedido principal que a empresa trata.
export type KnownRemovalSubmission = {
  readonly id: string;
  readonly principalId: string;
  readonly photoTargetRef: string;
  readonly status: string;
  readonly workOrderId: string | null;
  readonly workOrderStatus: string | null;
  readonly ownHash: string | null;
  readonly ownAction: string | null;
  readonly entries: readonly JoinedRemovalEntry[];
  readonly own: boolean;
};

export type RemovalTriageColumns = {
  readonly ownerName: string | null;
  readonly plate: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly yardId: string | null;
  readonly serviceCatalogId: string | null;
};

export type NewRemoval = Omit<CreateAuthorityRemovalInput, "tenantId" | "yardId"> & {
  readonly photoTargetRef: string;
  readonly yardId: string | null;
  readonly mergedIntoId: string | null;
  readonly sourceActionId?: string;
};

export interface RemovalUnit {
  lockWorkOrderNumbers(): Promise<void>;
  lockPlates(plates: ReadonlyArray<string | null | undefined>): Promise<void>;
  peek(id: string): Promise<{ readonly id: string; readonly plate: string | null; readonly updatedAt: Date } | undefined>;
  lockRemovalRows(ids: readonly string[], pointingTo?: readonly string[]): Promise<LockedRemoval[]>;
  idsPointingTo(id: string): Promise<readonly string[]>;
  findActiveIdsByPlate(plate: string): Promise<readonly ActiveRemovalCandidate[]>;
  findByClientAction(credentialId: string, clientActionId: string): Promise<readonly KnownRemovalSubmission[]>;
  findOwnMergedId(credentialId: string, principalId: string): Promise<string | undefined>;
  closeFinished(plate: string): Promise<void>;
  resolveEntryYard(yardId: string | null, authorityUnitId: string | null): Promise<string | null>;
  lockCallYards(row: Pick<LockedRemoval, "yardId" | "workOrderId" | "status">, extraYardIds?: readonly string[]): Promise<{ readonly reachYardIds: readonly string[]; readonly activeYardIds: ReadonlySet<string> }>;
  lockUserReach(userId: string): Promise<EffectiveUserAccessScope | undefined>;
  isRemovalService(serviceCatalogId: string): Promise<boolean>;
  insert(input: NewRemoval): Promise<string>;
  appendEntries(id: string, entries: readonly JoinedRemovalEntry[]): Promise<void>;
  pinLegacyPhotoTarget(entry: JoinedRemovalEntry, rows: readonly LockedRemoval[]): Promise<string>;
  saveTriage(id: string, userId: string, columns: RemovalTriageColumns, clearNewInfo: boolean): Promise<void>;
  originateWorkOrder(input: Omit<SystemRemovalWorkOrderInput, "tenantId">): Promise<string>;
  markReceived(id: string, userId: string, workOrderId: string): Promise<Date>;
  markMerged(id: string, targetId: string): Promise<void>;
  audit(entry: { readonly actorUserId: string | null; readonly action: string; readonly callId: string; readonly metadata: Record<string, unknown> }): Promise<void>;
}

export async function runRemovalUnit<T>(
  client: PrismaClient,
  tenantId: string,
  work: (unit: RemovalUnit) => Promise<T>,
): Promise<T> {
  return withTenantRls(client, tenantId, async (tx) => {
    const unit: RemovalUnit = {
      async lockWorkOrderNumbers() {
        await acquireNamedLockExclusive(tx, `authority_removal_work_order:${tenantId}`);
      },
      async lockPlates(plates) {
        const keys = [...new Set(plates.filter((plate): plate is string => plate !== null && plate !== undefined))].sort();
        for (const plate of keys) await acquireNamedLockExclusive(tx, `authority_removal_plate:${tenantId}:${plate}`);
      },
      // Leitura sem trava, para saber quais placas e linhas travar. Nada se decide por ela.
      async peek(id) {
        const rows = await tx.$queryRaw<Array<{ id: string; plate: string | null; updatedAt: Date }>>`
          SELECT id, plate, updated_at AS "updatedAt" FROM authority_removal_requests
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
        return rows[0];
      },
      // Trava e SÓ DEPOIS lê, em outra consulta: a releitura enxerga o que foi gravado enquanto se esperava.
      async lockRemovalRows(ids, pointingTo = []) {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM authority_removal_requests
          WHERE tenant_id = ${tenantId}::uuid
            AND (id = ANY(${[...ids]}::uuid[]) OR merged_into_id = ANY(${[...pointingTo]}::uuid[]))
          ORDER BY id FOR UPDATE`; // TRI:m-04
        return tx.$queryRaw<LockedRemoval[]>`
          SELECT r.id, r.photo_target_ref AS "photoTargetRef",
                 COALESCE(r.client_action_id, r.raw_input->>'clientActionId') AS "ownAction",
                 r.credential_id AS "credentialId", r.status, r.plate, r.owner_name AS "ownerName",
                 COALESCE(r.vehicle_model, r.vehicle_detail->>'model') AS "vehicleModel", r.vehicle_color AS "vehicleColor",
                 r.address, r.location_note AS "locationNote", r.city, r.state,
                 r.latitude::float8 AS latitude, r.longitude::float8 AS longitude,
                 r.tow_type AS "towType", r.occurrence_type AS "occurrenceType", r.vehicle_quantity AS "vehicleQuantity",
                 r.vehicle_detail AS "vehicleDetail", r.authority_unit_id AS "authorityUnitId", r.yard_id AS "yardId",
                 r.service_catalog_id AS "serviceCatalogId", r.work_order_id AS "workOrderId", o.status AS "workOrderStatus",
                 r.merged_into_id AS "mergedIntoId", r.raw_input AS "rawInput", r.joined_entries AS "joinedEntries",
                 r.requested_at AS "requestedAt", r.updated_at AS "updatedAt"
          FROM authority_removal_requests r
          LEFT JOIN work_orders o ON o.tenant_id = r.tenant_id AND o.id = r.work_order_id
          WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ANY(${locked.map((row) => row.id)}::uuid[])
          ORDER BY (r.merged_into_id IS NULL), r.requested_at, r.id`;
      },
      async idsPointingTo(id) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM authority_removal_requests WHERE tenant_id = ${tenantId}::uuid AND merged_into_id = ${id}::uuid`;
        return rows.map((row) => row.id);
      },
      // O pedido vivo da placa. A regra é a mesma de isActiveRemoval; aqui ela escolhe a linha a travar.
      async findActiveIdsByPlate(plate) {
        return tx.$queryRaw<ActiveRemovalCandidate[]>`
          SELECT r.id, r.status, r.work_order_id AS "workOrderId", o.status AS "workOrderStatus",
                 r.yard_id AS "yardId", ip.yard_id AS "processYardId"
          FROM authority_removal_requests r
          LEFT JOIN work_orders o ON o.tenant_id = r.tenant_id AND o.id = r.work_order_id
          LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
          WHERE r.tenant_id = ${tenantId}::uuid AND r.plate = ${plate} AND r.status IN ('OPEN', 'RECEIVED')
          ORDER BY (r.status = 'OPEN') DESC, r.requested_at DESC, r.id`;
      },
      // Os envios já guardados com este identificador, na linha da credencial ou no que ela juntou a um pedido.
      async findByClientAction(credentialId, clientActionId) {
        const probe = JSON.stringify([{ credentialId, clientActionId }]);
        return tx.$queryRaw<KnownRemovalSubmission[]>`
          SELECT r.id, r.photo_target_ref AS "photoTargetRef", p.id AS "principalId", p.status, p.work_order_id AS "workOrderId", o.status AS "workOrderStatus",
                 r.raw_input->>'hash' AS "ownHash", COALESCE(r.client_action_id, r.raw_input->>'clientActionId') AS "ownAction",
                 r.joined_entries AS entries, r.credential_id = ${credentialId}::uuid AS own
          FROM authority_removal_requests r
          JOIN authority_removal_requests p ON p.tenant_id = r.tenant_id AND p.id = COALESCE(r.merged_into_id, r.id)
          LEFT JOIN work_orders o ON o.tenant_id = p.tenant_id AND o.id = p.work_order_id
          WHERE r.tenant_id = ${tenantId}::uuid
            AND ((r.credential_id = ${credentialId}::uuid
                  AND (r.client_action_id = ${clientActionId} OR r.raw_input->>'clientActionId' = ${clientActionId}))
                 OR r.joined_entries @> ${probe}::jsonb)
          ORDER BY (r.credential_id = ${credentialId}::uuid) DESC, r.requested_at DESC, r.id`;
      },
      async findOwnMergedId(credentialId, principalId) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM authority_removal_requests
          WHERE tenant_id = ${tenantId}::uuid AND merged_into_id = ${principalId}::uuid AND credential_id = ${credentialId}::uuid
          ORDER BY requested_at DESC, id LIMIT 1`;
        return rows[0]?.id;
      },
      // Encerra o pedido antigo da placa cuja OS JÁ TERMINOU, para o novo entrar. Pedido sem OS nunca é encerrado por outro.
      async closeFinished(plate) {
        await tx.$executeRaw`UPDATE authority_removal_requests r SET status = CASE WHEN o.status = 'completed' THEN 'DISPATCHED' ELSE 'CANCELLED' END, updated_at = clock_timestamp() FROM work_orders o WHERE r.tenant_id = ${tenantId}::uuid AND r.plate = ${plate} AND r.status = 'OPEN' AND o.tenant_id = r.tenant_id AND o.id = r.work_order_id AND o.status IN ('completed', 'cancelled', 'rejected')`; // TRI:m-05a CHAMADO-PATIO:encerra
      },
      // Pátio do pedido se vale; senão o padrão ativo da unidade; senão nenhum. Quem desativa o pátio espera, e vice-versa.
      async resolveEntryYard(yardId, authorityUnitId) {
        const rows = await tx.$queryRaw<Array<{ id: string; preferred: boolean }>>`
          SELECT y.id, y.id = ${yardId}::uuid AS preferred FROM yards y
          WHERE y.tenant_id = ${tenantId}::uuid AND y.active = true
            AND (y.id = ${yardId}::uuid
                 OR y.id = (SELECT u.default_yard_id FROM authority_units u WHERE u.tenant_id = ${tenantId}::uuid AND u.id = ${authorityUnitId}::uuid))
          ORDER BY y.id FOR SHARE OF y`; // OS-PATIO-CRIA:portal
        return (rows.find((row) => row.preferred) ?? rows[0])?.id ?? null;
      },
      // Pátios do alcance do pedido, com as travas dos pátios que a escrita vai usar.
      async lockCallYards(row, extraYardIds = []) {
        const reachYardIds = await resolveCallYardCandidatesInTx(tx, tenantId, row.yardId, row.workOrderId, row.status, extraYardIds);
        const yards = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${[...reachYardIds, ...extraYardIds]}::uuid[]) AND active = true`;
        return { reachYardIds, activeYardIds: new Set(yards.map((yard) => yard.id)) };
      },
      async lockUserReach(userId): Promise<EffectiveUserAccessScope | undefined> {
        const users = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid AND status = 'active' FOR SHARE`;
        return users.length === 0 ? undefined : readEffectiveReachInTx(tx, { tenantId, userId });
      },
      async isRemovalService(serviceCatalogId) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM service_catalog
          WHERE tenant_id = ${tenantId}::uuid AND id = ${serviceCatalogId}::uuid AND is_active = true AND custody_profile_id IS NOT NULL
          FOR SHARE`;
        return rows.length === 1;
      },
      async insert(input) {
        const raw = input.rawInput ? JSON.stringify({ ...input.rawInput, clientActionId: input.sourceActionId ?? input.clientActionId ?? null }) : null;
        await lockRemovalAlarmCreation(tx, tenantId, "shared");
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO authority_removal_requests
            (tenant_id, credential_id, plate, owner_name, vehicle_model, vehicle_color, service_catalog_id, raw_input,
             client_action_id, merged_into_id, photo_target_ref, legal_basis, location_note, address, latitude, longitude, tow_type,
             occurrence_type, city, state, vehicle_quantity, vehicle_detail, authority_unit_id, yard_id, status, session_ref, requested_at, created_at)
          VALUES (
            ${tenantId}::uuid, ${input.credentialId}::uuid, ${input.plate ?? null}, ${input.ownerName ?? null},
            ${input.vehicleModel ?? null}, ${input.vehicleColor ?? null}, ${input.removalServiceCatalogId}::uuid, ${raw}::jsonb,
            ${input.clientActionId ?? null}, ${input.mergedIntoId}::uuid, ${input.photoTargetRef}::uuid, ${input.legalBasis ?? null}, ${input.locationNote ?? null},
            ${input.address ?? null}, ${input.latitude ?? null}::numeric(10,7), ${input.longitude ?? null}::numeric(10,7),
            ${input.towType ?? null}, ${input.occurrenceType ?? null}, ${input.city ?? null}, ${input.state ?? null},
            ${input.vehicleQuantity ?? null}, ${input.vehicleDetail ? JSON.stringify(input.vehicleDetail) : null}::jsonb,
            ${input.authorityUnitId ?? null}::uuid, ${input.yardId /* CHAMADO-PATIO:grava */}::uuid,
            ${input.mergedIntoId ? "CANCELLED" : "OPEN"}, ${input.sessionRef ?? null}, ${input.requestedAt}, clock_timestamp())
          RETURNING id`;
        return rows[0].id;
      },
      async appendEntries(id, entries) {
        await tx.$executeRaw`
          UPDATE authority_removal_requests
          SET joined_entries = joined_entries || ${JSON.stringify(entries)}::jsonb, new_info_at = clock_timestamp(),
              updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
      },
      async pinLegacyPhotoTarget(entry, rows) {
        const copies = rows.flatMap((row) => {
          const copy = row.joinedEntries.find((item) => item.id === entry.id && item.credentialId === entry.credentialId);
          return copy ? [{ row, copy }] : [];
        });
        const recorded = copies.find(({ copy }) => copy.photoTargetRef)?.copy.photoTargetRef;
        const author = rows.find((row) => row.credentialId === entry.credentialId && (
          row.id === entry.id ||
          (row.ownAction === entry.clientActionId && (row.rawInput?.hash ?? "") === entry.hash)
        ));
        // The locked rows are ordered by merged status, requested_at and id.
        const original = author ?? copies.find(({ row }) => row.credentialId === entry.credentialId)?.row;
        const photoTargetRef = recorded ?? original?.photoTargetRef;
        if (!photoTargetRef) throw new Error("Missing author row for a legacy removal entry.");

        const missing = copies.filter(({ copy }) => !copy.photoTargetRef).map(({ row }) => row.id);
        if (missing.length > 0) {
          await tx.$executeRaw`
            UPDATE authority_removal_requests r
            SET joined_entries = (
              SELECT jsonb_agg(
                CASE WHEN item->>'id' = ${entry.id} AND item->>'credentialId' = ${entry.credentialId}
                       AND item->>'photoTargetRef' IS NULL
                  THEN item || jsonb_build_object('photoTargetRef', ${photoTargetRef}::text)
                  ELSE item END ORDER BY position)
              FROM jsonb_array_elements(r.joined_entries) WITH ORDINALITY AS e(item, position)
            )
            WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ANY(${missing}::uuid[])`;
        }
        return photoTargetRef;
      },
      async saveTriage(id, userId, columns, clearNewInfo) {
        await tx.$executeRaw`
          UPDATE authority_removal_requests
          SET owner_name = ${columns.ownerName}, plate = ${columns.plate}, vehicle_model = ${columns.vehicleModel},
              vehicle_detail = CASE WHEN ${columns.vehicleModel}::text IS NULL AND jsonb_typeof(vehicle_detail) = 'object'
                THEN vehicle_detail - 'model' ELSE vehicle_detail END,
              vehicle_color = ${columns.vehicleColor}, address = ${columns.address}, city = ${columns.city}, state = ${columns.state},
              latitude = ${columns.latitude}::numeric(10,7), longitude = ${columns.longitude}::numeric(10,7),
              yard_id = ${columns.yardId}::uuid, service_catalog_id = ${columns.serviceCatalogId}::uuid,
              triaged_by = ${userId}::uuid, triaged_at = clock_timestamp(), new_info_at = CASE WHEN ${clearNewInfo} THEN NULL ELSE new_info_at END,
              updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
      },
      async originateWorkOrder(input) {
        const { PrismaWorkOrderRepository } = await import("../work-orders/work-order-prisma.repository.js");
        const workOrder = await originateSystemRemovalWorkOrder(new PrismaWorkOrderRepository(tx), { ...input, tenantId });
        return workOrder.id;
      },
      async markReceived(id, userId, workOrderId) {
        const rows = await tx.$queryRaw<Array<{ received_at: Date }>>`
          UPDATE authority_removal_requests
          SET status = 'RECEIVED', received_at = clock_timestamp(), received_by = ${userId}::uuid, work_order_id = ${workOrderId}::uuid,
              new_info_at = NULL, updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
          RETURNING received_at`;
        return rows[0].received_at;
      },
      async markMerged(id, targetId) {
        await tx.$executeRaw`
          UPDATE authority_removal_requests
          SET status = CASE WHEN id = ${id}::uuid THEN 'CANCELLED' ELSE status END, merged_into_id = ${targetId}::uuid, new_info_at = NULL,
              updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')
          WHERE tenant_id = ${tenantId}::uuid AND (id = ${id}::uuid OR merged_into_id = ${id}::uuid)`;
      },
      async audit(entry) {
        const { AuditLogRepository } = await import("../core-saas/repositories/audit-log.repository.js");
        await new AuditLogRepository(tx).create({
          tenant_id: tenantId,
          actor_user_id: entry.actorUserId,
          action: entry.action,
          entity: "authority_removal_request",
          entity_id: entry.callId,
          metadata: { callId: entry.callId, ...entry.metadata } as Prisma.InputJsonObject,
        });
      },
    };
    return work(unit);
  });
}
