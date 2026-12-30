import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { RoleRepository } from "../core-saas/repositories/role.repository.js";
import { UserPermissionGrantRepository } from "../core-saas/repositories/user-permission-grant.repository.js";
import { UserRoleRepository } from "../core-saas/repositories/user-role.repository.js";
import { PersistentAuthorizationService } from "../core-saas/services/persistent-authorization.service.js";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import {
  AUCTION_LIVE_PAYMENT_INTENT_STATUSES,
  assertDispatchAuctioneerActive,
  assertLotDispatchSendStatus,
  auctioneerNotFound,
  projectLotDispatchStatus,
  type AuctionLotDispatchCreateInput,
  type AuctionLotDispatchCreateResult,
  type AuctionLotDispatchListItem,
  type AuctionLotDispatchRecord,
  type AuctionLotSendAttemptInput,
  type AuctionLotSendAttemptResult,
  type DispatchAuctioneer,
} from "./auction-lot-dispatch.types.js";
import { AuctionError } from "./auction.types.js";
import { AuctionLotDispatchPackageOutdatedError, type AuctionLotDispatchRepository } from "./auction-lot-dispatch.repository.js";
import { canAccessLotVehicles, lotDispatchNotFound } from "./auction-lot-dispatch.scope.js";

function activeDispatchConflict(): AuctionError {
  return new AuctionError(409, "AUCTION_LOT_DISPATCH_EXISTS", "lot_dispatch_already_exists", "Já existe um lote vigente para este leilão.");
}

function rethrowActiveDispatchConflict(error: unknown): never {
  const failure = error as {
    code?: string;
    meta?: { code?: string; message?: string; driverAdapterError?: { cause?: {
      originalCode?: string;
      originalMessage?: string;
      constraint?: { fields?: string[] };
    } } };
  } | null;
  const meta = failure?.meta;
  const cause = meta?.driverAdapterError?.cause;
  const fields = cause?.constraint?.fields;
  if (failure?.code === "P2010" && (cause?.originalCode ?? meta?.code) === "23505" &&
      (fields?.length === 2 && fields.includes("tenant_id") && fields.includes("event_id") ||
       (cause?.originalMessage ?? meta?.message)?.includes('"auction_lot_dispatches_active_event_key"'))) {
    throw activeDispatchConflict();
  }
  throw error;
}

const dispatchVehicleRows = Prisma.sql`
  FROM auction_lot_dispatch_items i
  LEFT JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id AND l.event_id=d.event_id
  LEFT JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
  WHERE i.tenant_id=d.tenant_id AND i.dispatch_id=d.id
`;

async function hasWithdrawnLots(tx: Prisma.TransactionClient, tenantId: string, dispatchId: string): Promise<boolean> {
  const [packageState] = await tx.$queryRaw<Array<{ has_withdrawn_lot: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM auction_lot_dispatch_items i
      JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
      WHERE i.tenant_id=${tenantId}::uuid AND i.dispatch_id=${dispatchId}::uuid
        AND l.withdrawn_at IS NOT NULL
    ) AS has_withdrawn_lot
  `;
  return packageState?.has_withdrawn_lot === true;
}

async function assertDispatchPaymentState(tx: Prisma.TransactionClient, input: AuctionLotSendAttemptInput): Promise<void> {
  const { tenantId, dispatchId, resend } = input;
  // Quitação e abertura de intenção travam primeiro o processo. A leitura seguinte vê o commit
  // de quem chegou antes e as travas ficam com o pedido até a gravação da fila.
  await tx.$queryRaw`
    SELECT p.id
    FROM impound_processes p
    WHERE p.tenant_id=${tenantId}::uuid
      AND EXISTS (
        SELECT 1 FROM auction_lot_dispatch_items i
        JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
        WHERE i.tenant_id=p.tenant_id AND i.dispatch_id=${dispatchId}::uuid AND l.process_id=p.id
      )
    ORDER BY p.id FOR SHARE OF p
  `;
  const lots = await tx.$queryRaw<Array<{ package_outdated: boolean; live_payment: boolean }>>`
    SELECT l.withdrawn_at IS NOT NULL
             AND (${resend} OR l.withdraw_reason IS NOT DISTINCT FROM 'owner_settled_before_auction') AS package_outdated,
           EXISTS (
             SELECT 1 FROM impound_payment_intents pi
             WHERE pi.tenant_id=l.tenant_id AND pi.process_id=l.process_id
               AND pi.status IN (${Prisma.join(AUCTION_LIVE_PAYMENT_INTENT_STATUSES)})
           ) AS live_payment
    FROM auction_lot_dispatch_items i
    JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
    WHERE i.tenant_id=${tenantId}::uuid AND i.dispatch_id=${dispatchId}::uuid
    ORDER BY l.id FOR SHARE OF l
  `;
  if (lots.some((lot) => lot.package_outdated)) throw new AuctionLotDispatchPackageOutdatedError();
  if (lots.some((lot) => lot.live_payment)) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_payment_pending", "Aguarde a conclusão do pagamento on-line antes de enviar o lote.");
  }
}

// B-LEG-M06-09 (F1) — implementação Prisma do repositório de dispatch.
// Todos os acessos rodam dentro de `withTenantRls` (GUC `app.current_tenant_id` setado ANTES de
// qualquer instrução), então as políticas FORCE ROW LEVEL SECURITY casam tenant e ninguém lê/grava
// fora da própria organização, mesmo sob papel NOSUPERUSER NOBYPASSRLS.
export class PrismaAuctionLotDispatchRepository implements AuctionLotDispatchRepository {
  constructor(private readonly client: PrismaClient) {}

  async findEvent(tenantId: string, eventId: string): Promise<{ id: string; branchId: string | null } | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; branch_id: string | null }>>`
        SELECT e.id::text AS id, e.branch_id::text AS branch_id
        FROM auction_events e
        WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ${eventId}::uuid
      `;
      const row = rows[0];
      return row ? { id: row.id, branchId: row.branch_id } : undefined;
    });
  }

  async findAuctioneer(tenantId: string, auctioneerId: string): Promise<DispatchAuctioneer | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; branch_id: string | null; email: string | null; status: string }>>`
        SELECT a.id::text AS id, a.branch_id::text AS branch_id, a.email, a.status
        FROM official_auctioneers a
        WHERE a.tenant_id = ${tenantId}::uuid AND a.id = ${auctioneerId}::uuid
      `;
      const row = rows[0];
      return row ? { id: row.id, branchId: row.branch_id, email: row.email, status: row.status } : undefined;
    });
  }

  // Cabeçalho, itens ativos e outbox são gravados ou desfeitos juntos.
  async createDispatch(input: AuctionLotDispatchCreateInput): Promise<AuctionLotDispatchCreateResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // O bloqueio mantém a filial e a situação conferidas até o commit do envio.
      const [auctioneer] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT a.status
        FROM official_auctioneers a
        WHERE a.tenant_id = ${input.tenantId}::uuid
          AND a.id = ${input.auctioneerId}::uuid
          AND a.branch_id IS NOT DISTINCT FROM ${input.auctioneerSnapshot.branchId}::uuid
        FOR SHARE
      `;
      if (!auctioneer) throw auctioneerNotFound();
      assertDispatchAuctioneerActive(auctioneer.status);

      // A mesma linha que o reenvio trava. O índice arbitra inserções quando não há linha vigente.
      const [active] = await tx.$queryRaw<Array<{
        id: string; auctioneer_id: string; branch_id: string | null; status: string; vehicle_yard_ids: (string | null)[];
      }>>`
        SELECT d.id::text, d.auctioneer_id::text, d.branch_id::text, d.status,
               ARRAY(SELECT p.yard_id::text ${dispatchVehicleRows}) AS vehicle_yard_ids
        FROM auction_lot_dispatches d
        WHERE d.tenant_id = ${input.tenantId}::uuid AND d.event_id = ${input.eventId}::uuid
          AND d.status NOT IN ('FAILED', 'SUPERSEDED')
        FOR UPDATE OF d
      `;
      if (active) {
        if (active.auctioneer_id !== input.auctioneerId || !["SENT", "CONFIRMED"].includes(active.status)) {
          throw activeDispatchConflict();
        }
        if (!canAccessScopedResource(input.scope, { branchId: active.branch_id }) ||
            !canAccessLotVehicles(input.scope, active.vehicle_yard_ids)) {
          throw lotDispatchNotFound();
        }
        if (!(await hasWithdrawnLots(tx, input.tenantId, active.id))) throw activeDispatchConflict();
        await tx.$executeRaw`
          UPDATE auction_lot_dispatches SET status='SUPERSEDED', updated_by=${input.actorId}::uuid, updated_at=now()
           WHERE tenant_id=${input.tenantId}::uuid AND id=${active.id}::uuid
        `;
        await tx.$executeRaw`
          UPDATE auction_lot_dispatch_tokens SET revoked_at = now()
           WHERE tenant_id=${input.tenantId}::uuid AND dispatch_id=${active.id}::uuid
             AND revoked_at IS NULL AND expires_at > now()
        `;
      }

      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_lot_dispatches
          (tenant_id, branch_id, event_id, auctioneer_id, recipient_email, status, version, created_by, updated_by)
        VALUES
          (${input.tenantId}::uuid, ${input.branchId ?? null}::uuid, ${input.eventId}::uuid,
           ${input.auctioneerId}::uuid, ${input.recipientEmail}, 'PREPARING', 1,
           ${input.actorId}::uuid, ${input.actorId}::uuid)
        RETURNING id::text AS id
      `;
      const dispatchId = inserted[0]!.id;

      const itemCount = await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_items (tenant_id, dispatch_id, lot_id)
        SELECT ${input.tenantId}::uuid, ${dispatchId}::uuid, l.id
        FROM auction_lots l
        WHERE l.tenant_id = ${input.tenantId}::uuid AND l.event_id = ${input.eventId}::uuid AND l.status = 'PLANNED' AND l.withdrawn_at IS NULL
      `;
      if (itemCount === 0) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "lot_without_vehicles", "The event has no active lots.");
      }

      const vehicles = await tx.$queryRaw<Array<{ yard_id: string | null }>>`
        SELECT p.yard_id::text FROM auction_lot_dispatch_items i
        JOIN auction_lots l ON l.tenant_id=i.tenant_id AND l.id=i.lot_id
        JOIN impound_processes p ON p.tenant_id=l.tenant_id AND p.id=l.process_id
        WHERE i.tenant_id=${input.tenantId}::uuid AND i.dispatch_id=${dispatchId}::uuid
        ORDER BY p.id FOR SHARE OF p, l
      `;
      if (vehicles.length !== itemCount || !canAccessLotVehicles(input.scope, vehicles.map(row => row.yard_id))) {
        throw lotDispatchNotFound();
      }

      await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_outboxes (tenant_id, dispatch_id, idempotency_key, event_type)
        VALUES (${input.tenantId}::uuid, ${dispatchId}::uuid, ${`${dispatchId}:created`}, 'auction.lot_dispatch.created')
      `;

      return { id: dispatchId };
    }).catch(rethrowActiveDispatchConflict);
  }

  async listDispatches(
    tenantId: string,
    eventId: string,
    scope: EffectiveUserAccessScope,
    now = new Date(),
  ): Promise<readonly AuctionLotDispatchListItem[]> {
    const scopeFilter = scope.organizationWide ? Prisma.empty : Prisma.sql`
      AND d.branch_id = ANY(${[...scope.branchIds]}::uuid[])
      AND NOT EXISTS (
        SELECT 1 ${dispatchVehicleRows}
          AND (p.yard_id IS NULL OR NOT (p.yard_id = ANY(${[...scope.yardIds]}::uuid[])))
      )
    `;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: string; event_id: string; auctioneer_id: string; recipient_email: string; status: string;
          item_count: number; prepare_error: string | null; created_at: Date; updated_at: Date;
          photo_preview: {
            lots_without_photos?: AuctionLotDispatchListItem["lotsWithoutPhotos"];
            vehicles_without_photos?: AuctionLotDispatchListItem["vehiclesWithoutPhotos"];
          } | null;
          confirmed_at: Date | null; confirmation_expires_at: Date | null; attempts: AuctionLotDispatchListItem["attempts"];
        }>
      >`
        SELECT d.id::text AS id,
               d.event_id::text AS event_id,
               d.auctioneer_id::text AS auctioneer_id,
               d.recipient_email AS recipient_email,
               d.status AS status,
               (SELECT count(*)::int FROM auction_lot_dispatch_items i WHERE i.tenant_id=d.tenant_id AND i.dispatch_id=d.id) AS item_count,
               (SELECT o.payload->>'prepare_error' FROM auction_lot_dispatch_outboxes o
                 WHERE o.tenant_id=d.tenant_id AND o.dispatch_id=d.id
                   AND o.event_type='auction.lot_dispatch.created' AND o.status='FAILED'
                 LIMIT 1) AS prepare_error,
               (SELECT jsonb_build_object(
                  'lots_without_photos', o.payload->'lots_without_photos',
                  'vehicles_without_photos', o.payload->'vehicles_without_photos'
                ) FROM auction_lot_dispatch_outboxes o
                 WHERE o.tenant_id=d.tenant_id AND o.dispatch_id=d.id
                   AND o.event_type='auction.lot_dispatch.created' AND o.idempotency_key=(d.id::text || ':created')
               ) AS photo_preview,
               d.confirmed_at AS confirmed_at,
               CASE WHEN d.status = 'SENT' THEN (
                 SELECT max(t.expires_at)
                 FROM auction_lot_dispatch_tokens t
                 WHERE t.tenant_id = d.tenant_id AND t.dispatch_id = d.id AND t.kind = 'CONFIRM'
                   AND t.attempt_id = (
                     SELECT latest.id
                     FROM auction_lot_dispatch_attempts latest
                     WHERE latest.tenant_id = d.tenant_id AND latest.dispatch_id = d.id
                     ORDER BY latest.attempt_no DESC
                     LIMIT 1
                   )
               ) END AS confirmation_expires_at,
               COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'attemptNo', a.attempt_no, 'status', a.status,
                 'startedAt', a.started_at, 'completedAt', a.completed_at, 'createdAt', a.created_at
               ) ORDER BY a.attempt_no) FROM auction_lot_dispatch_attempts a
                 WHERE a.tenant_id=d.tenant_id AND a.dispatch_id=d.id), '[]'::jsonb) AS attempts,
               d.created_at AS created_at,
               d.updated_at AS updated_at
        FROM auction_lot_dispatches d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.event_id = ${eventId}::uuid
          ${scopeFilter}
        ORDER BY d.created_at DESC
      `;
      if (rows.length === 0) return [];

      // Baixa pelo link do e-mail ou pelo portal do leiloeiro: vale a mais recente.
      const dispatchIds = rows.map((row) => row.id);
      const downloads = await tx.$queryRaw<Array<{ dispatch_id: string; downloaded_at: Date | null }>>`
        SELECT dispatch_id::text, max(downloaded_at) AS downloaded_at
          FROM (
            SELECT dispatch_id, downloaded_at FROM auction_lot_dispatch_tokens
             WHERE tenant_id=${tenantId}::uuid AND dispatch_id=ANY(${dispatchIds}::uuid[]) AND kind='DOWNLOAD'
            UNION ALL
            SELECT dispatch_id, occurred_at FROM auctioneer_portal_accesses
             WHERE tenant_id=${tenantId}::uuid AND dispatch_id=ANY(${dispatchIds}::uuid[]) AND action='DOWNLOAD'
          ) AS downloads
         GROUP BY dispatch_id
      `;
      const downloadedByDispatch = new Map(downloads.map((row) => [row.dispatch_id, row.downloaded_at]));

      return rows.map((row) => ({
        id: row.id,
        eventId: row.event_id,
        auctioneerId: row.auctioneer_id,
        recipientEmail: row.recipient_email,
        status: projectLotDispatchStatus(row.status, row.confirmation_expires_at, now),
        itemCount: row.item_count,
        confirmedAt: row.confirmed_at,
        attempts: row.attempts,
        downloadedAt: downloadedByDispatch.get(row.id) ?? null,
        lotsWithoutPhotos: row.photo_preview?.lots_without_photos ?? null,
        vehiclesWithoutPhotos: row.photo_preview?.vehicles_without_photos ?? null,
        ...(row.prepare_error ? { prepareError: row.prepare_error } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    });
  }

  async findDispatch(tenantId: string, eventId: string, dispatchId: string): Promise<AuctionLotDispatchRecord | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        id: string; tenant_id: string; branch_id: string | null; branch_name: string | null;
        event_id: string; event_name: string; event_branch_id: string | null; auctioneer_id: string;
        vehicle_yard_ids: (string | null)[];
        recipient_email: string; status: string; artifact_ref: string | null; version: number;
        item_count: number; created_at: Date; updated_at: Date;
      }>>`
        SELECT d.id::text, d.tenant_id::text, d.branch_id::text, b.name AS branch_name,
               d.event_id::text, e.name AS event_name, e.branch_id::text AS event_branch_id, d.auctioneer_id::text,
               d.recipient_email, d.status, d.artifact_ref, d.version,
               ARRAY(SELECT p.yard_id::text ${dispatchVehicleRows}) AS vehicle_yard_ids,
               (SELECT count(*)::int FROM auction_lot_dispatch_items i WHERE i.tenant_id=d.tenant_id AND i.dispatch_id=d.id) AS item_count,
               d.created_at, d.updated_at
          FROM auction_lot_dispatches d
          JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
          LEFT JOIN branches b ON b.tenant_id=d.tenant_id AND b.id=d.branch_id
         WHERE d.tenant_id=${tenantId}::uuid AND d.event_id=${eventId}::uuid AND d.id=${dispatchId}::uuid
      `;
      const row = rows[0];
      return row ? {
        id: row.id, tenantId: row.tenant_id, branchId: row.branch_id, branchName: row.branch_name,
        eventId: row.event_id, eventName: row.event_name, eventBranchId: row.event_branch_id,
        vehicleYardIds: row.vehicle_yard_ids,
        auctioneerId: row.auctioneer_id, recipientEmail: row.recipient_email, status: row.status,
        artifactRef: row.artifact_ref, version: row.version, itemCount: row.item_count,
        createdAt: row.created_at, updatedAt: row.updated_at,
      } : undefined;
    });
  }

  async listAuthorizedCopyEmails(tenantId: string, branchId: string | null): Promise<readonly string[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const candidates = await tx.$queryRaw<Array<{ id: string; email: string }>>`
        SELECT DISTINCT u.id::text AS id, lower(u.email) AS email
          FROM users u
         WHERE u.tenant_id=${tenantId}::uuid AND u.status='active'
           AND (
             EXISTS (
               SELECT 1 FROM user_access_scopes s
                WHERE s.tenant_id=u.tenant_id AND s.user_id=u.id AND s.scope_type='ORGANIZATION'
             )
             OR (${branchId}::uuid IS NOT NULL AND EXISTS (
               SELECT 1 FROM user_access_scopes s
                WHERE s.tenant_id=u.tenant_id AND s.user_id=u.id
                  AND s.scope_type='BRANCH' AND s.branch_id=${branchId}::uuid
             ))
           )
         ORDER BY email
      `;
      const authorization = new PersistentAuthorizationService(
        new UserRoleRepository(tx),
        new RoleRepository(tx),
        {
          findStatusForTenant: async (userId, scopedTenantId) => {
            const user = await tx.user.findFirst({
              where: { id: userId, tenant_id: scopedTenantId },
              select: { status: true, local_auth_credentials: { select: { must_change_password: true } } },
            });
            return user
              ? {
                  status: user.status,
                  mustChangePassword: user.local_auth_credentials.some((credential) => credential.must_change_password),
                }
              : null;
          },
        },
        new UserPermissionGrantRepository(tx),
      );
      const emails: string[] = [];
      for (const candidate of candidates) {
        const effective = await authorization.resolveForActor({ tenantId, userId: candidate.id });
        if (effective.permissions.includes("auction:send_lot")) emails.push(candidate.email);
      }
      return [...new Set(emails)].sort();
    });
  }

  async createSendAttempt(input: AuctionLotSendAttemptInput): Promise<AuctionLotSendAttemptResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const dispatchRows = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM auction_lot_dispatches
         WHERE tenant_id=${input.tenantId}::uuid AND id=${input.dispatchId}::uuid FOR UPDATE
      `;
      if (!dispatchRows[0]) throw lotDispatchNotFound();
      assertLotDispatchSendStatus(dispatchRows[0].status, input.resend);
      await assertDispatchPaymentState(tx, input);
      if (input.resend) {
        await tx.$executeRaw`
          UPDATE auction_lot_dispatch_tokens SET revoked_at = now()
           WHERE tenant_id=${input.tenantId}::uuid AND dispatch_id=${input.dispatchId}::uuid AND revoked_at IS NULL
        `;
      }
      const nextRows = await tx.$queryRaw<Array<{ attempt_no: number }>>`
        SELECT coalesce(max(attempt_no),0)::int + 1 AS attempt_no
          FROM auction_lot_dispatch_attempts
         WHERE tenant_id=${input.tenantId}::uuid AND dispatch_id=${input.dispatchId}::uuid
      `;
      const attemptNo = nextRows[0]!.attempt_no;
      const attemptRows = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_lot_dispatch_attempts
          (tenant_id,dispatch_id,attempt_no,status,sender_email,cc_emails,subject,started_at)
        VALUES (${input.tenantId}::uuid,${input.dispatchId}::uuid,${attemptNo},'PENDING',${input.senderEmail},${[...input.ccEmails]}::text[],${input.subject},now())
        RETURNING id::text
      `;
      const attemptId = attemptRows[0]!.id;
      await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_tokens
          (id,tenant_id,dispatch_id,attempt_id,kind,token_hash,expires_at)
        VALUES
          (${input.downloadToken.id}::uuid,${input.tenantId}::uuid,${input.dispatchId}::uuid,${attemptId}::uuid,'DOWNLOAD',${input.downloadToken.hash},${input.downloadToken.expiresAt}),
          (${input.confirmToken.id}::uuid,${input.tenantId}::uuid,${input.dispatchId}::uuid,${attemptId}::uuid,'CONFIRM',${input.confirmToken.hash},${input.confirmToken.expiresAt})
      `;
      await tx.$executeRaw`
        INSERT INTO auction_lot_dispatch_outboxes (tenant_id,dispatch_id,idempotency_key,event_type,payload)
        VALUES (${input.tenantId}::uuid,${input.dispatchId}::uuid,${`${input.dispatchId}:send:${attemptNo}`},'auction.lot_dispatch.send_requested',${JSON.stringify({ attempt_id: attemptId })}::jsonb)
      `;
      await tx.$executeRaw`
        UPDATE auction_lot_dispatches SET status='SENDING', sender_email=${input.senderEmail}, subject=${input.subject}, updated_by=${input.actorId}::uuid, updated_at=now()
         WHERE tenant_id=${input.tenantId}::uuid AND id=${input.dispatchId}::uuid
      `;
      return { attemptId, attemptNo };
    }).catch(rethrowActiveDispatchConflict);
  }
}
