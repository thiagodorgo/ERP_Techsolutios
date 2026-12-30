import { Prisma, type PrismaClient } from "@prisma/client";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { PrismaImpoundRepository } from "./impound-prisma.repository.js";
import { PRESENTATION_PROOF_ENTITY, requireStoredPresentationProofTx } from "./impound.presentation-proof.js";
import { lockProcessTx } from "./impound.notification-chain-tx.js";
import {
  derivePresentationState,
  startOfSaoPauloDay,
  type CloseOpenForReleaseInput,
  isPresentationOverdue,
  type PresentationListQuery,
  type PresentationRepository,
} from "./impound.presentation.repository.js";
import {
  PresentationError,
  readLegacyPresentationClosure,
  readLegacyPresentationNotice,
  type CompletePresentationInput,
  type CorrectPresentationInput,
  type CreatePresentationInput,
  type ImpoundPresentation,
  type ImpoundPresentationVersion,
  type PresentationHistory,
  type PresentationSnapshot,
  type PresentationListItem,
  type PresentationListResult,
  type PresentationSummary,
  type VoidPresentationInput,
} from "./impound.presentation.types.js";

import type {
  NotificationChannel,
  NotificationStatus,
} from "./impound.notifications.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type VersionRow = {
  id: string;
  version: number;
  kind: ImpoundPresentationVersion["kind"];
  snapshot: PresentationSnapshot;
  previous_version_id: string | null;
  reason: string | null;
  recorded_by: string | null;
  recorded_at: Date;
};

type PresentationStoredRow = {
  id: string;
  tenant_id: string;
  process_id: string;
  release_id: string;
  due_at: Date;
  version: number;
  presented_at: Date | null;
  presented_by: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
  notification_id: string | null;
  presented_reason?: string | null;
  closure_proof_id?: string | null;
  legacy_notice_version_id?: string | null;
  legacy_closure_version_id?: string | null;
};

type PresentationListRow = PresentationStoredRow & {
  plate: string | null;
  brand: string | null;
  model: string | null;
  color: string | null;
  is_notified: boolean;
  notif_id: string | null;
  notif_status: string | null;
  notif_issued_at: Date | null;
  notif_channel: string | null;
  notif_issue_note: string | null;
};

export class PrismaPresentationRepository implements PresentationRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async list(input: PresentationListQuery): Promise<PresentationListResult> {
    const rows = await this.client.$queryRaw<Array<PresentationListRow & {
      total_count: bigint;
      overdue_without_notice: bigint;
      monthly: PresentationSummary["monthly"];
    }>>`
      ${this.presentationMatchCte(input)},
      page AS (
        SELECT * FROM matched ORDER BY due_at, id
        LIMIT (SELECT lim FROM params) OFFSET (SELECT off FROM params)
      ),
      monthly AS (
        SELECT to_char(presented_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
               count(*) FILTER (WHERE presented_at <= due_at) AS on_time,
               count(*) FILTER (WHERE presented_at > due_at) AS late
        FROM authorized
        WHERE presented_at IS NOT NULL AND voided_at IS NULL
        GROUP BY 1
      )
      SELECT page.*,
             (SELECT count(*) FROM matched) AS total_count,
             (SELECT count(*) FROM authorized, params
              WHERE presented_at IS NULL AND voided_at IS NULL AND due_at < params.now
                AND NOT is_notified) AS overdue_without_notice,
             (SELECT coalesce(jsonb_agg(jsonb_build_object('month', month, 'onTime', on_time, 'late', late)
                                        ORDER BY month), '[]'::jsonb) FROM monthly) AS monthly
      FROM (SELECT 1) AS totals LEFT JOIN page ON true
      ORDER BY page.due_at, page.id
    `;
    const totals = rows[0];
    const items: PresentationListItem[] = rows.filter((row) => row.id !== null).map((row) => {
      const presentation = mapPresentation(row);
      return {
        presentation,
        state: derivePresentationState(presentation, input.now, row.is_notified),
        overdue: isPresentationOverdue(presentation, input.now),
        plate: row.plate ?? undefined,
        brand: row.brand ?? undefined,
        model: row.model ?? undefined,
        color: row.color ?? undefined,
        notification: row.notif_id
          ? {
              id: row.notif_id,
              status: row.notif_status as NotificationStatus,
              issuedAt: row.notif_issued_at ?? undefined,
              channel: (row.notif_channel as NotificationChannel) ?? undefined,
              note: row.notif_issue_note ?? undefined,
            }
          : undefined,
      };
    });
    return {
      items,
      total: Number(totals.total_count),
      summary: { overdueWithoutNotice: Number(totals.overdue_without_notice), monthly: totals.monthly },
    };
  }

  private presentationMatchCte(input: PresentationListQuery): Prisma.Sql {
    const scope = input.scope ?? {
      organizationWide: true,
      yardIds: new Set<string>(),
      authorityIds: new Set<string>(),
    };
    // segrecorte:f07b:lista-prisma predicate
    return Prisma.sql`
      WITH params AS (
        SELECT ${input.tenantId}::uuid AS tenant_id,
               ${input.state ?? null}::text AS state,
               ${input.notified ?? null}::boolean AS notified,
               ${input.overdue ?? null}::boolean AS overdue,
               ${startOfSaoPauloDay(input.now)}::timestamptz AS now,
               ${input.limit}::int AS lim,
               ${input.offset}::int AS off
             , ${scope.organizationWide}::boolean AS organization_wide
             , ${[...scope.yardIds]}::uuid[] AS yard_ids
             , ${[...scope.authorityIds]}::uuid[] AS authority_ids
      ),
      authorized AS (
        SELECT p.*,
               CASE WHEN v.snapshot ? 'vehiclePlate' THEN v.snapshot->>'vehiclePlate' ELSE pr.vehicle_plate END AS plate,
               CASE WHEN v.snapshot ? 'vehicleBrand' THEN v.snapshot->>'vehicleBrand' ELSE pr.vehicle_brand END AS brand,
               CASE WHEN v.snapshot ? 'vehicleModel' THEN v.snapshot->>'vehicleModel' ELSE pr.vehicle_model END AS model,
               CASE WHEN v.snapshot ? 'vehicleColor' THEN v.snapshot->>'vehicleColor' ELSE pr.vehicle_color END AS color,
               (COALESCE(pn.status = 'ISSUED', false) OR notice_version.id IS NOT NULL) AS is_notified,
               pn.id AS notif_id,
               pn.status AS notif_status,
               pn.issued_at AS notif_issued_at,
               pn.channel AS notif_channel,
               pn.issue_note AS notif_issue_note
          FROM impound_presentations p
          JOIN impound_processes pr
            ON pr.tenant_id = p.tenant_id AND pr.id = p.process_id
          LEFT JOIN impound_presentation_versions v
            ON v.tenant_id = p.tenant_id AND v.presentation_id = p.id AND v.version = p.version
          LEFT JOIN process_notifications pn
            ON pn.tenant_id = p.tenant_id AND pn.process_id = p.process_id
           AND pn.kind = 'REPAIR_PRESENTATION_OVERDUE'
           AND pn.id = p.notification_id
          LEFT JOIN impound_presentation_versions notice_version
            ON notice_version.tenant_id = p.tenant_id AND notice_version.presentation_id = p.id
           AND notice_version.id = p.legacy_notice_version_id AND notice_version.kind = 'LEGACY_IMPORT'
           AND notice_version.snapshot @> '{"notified":true}'
         CROSS JOIN params
         WHERE p.tenant_id = params.tenant_id
           AND (params.organization_wide
             OR pr.yard_id = ANY(params.yard_ids)
             OR pr.profile_id = ANY(params.authority_ids))
      ),
      matched AS (
        SELECT p.* FROM authorized p CROSS JOIN params
        WHERE (params.state IS NULL OR
             (params.state = 'OPEN'      AND p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at >= params.now) OR
             (params.state = 'NOTIFIED'  AND p.voided_at IS NULL AND p.presented_at IS NULL AND p.is_notified) OR
             (params.state = 'OVERDUE'   AND p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at <  params.now) OR
             (params.state = 'PRESENTED' AND p.voided_at IS NULL AND p.presented_at IS NOT NULL) OR
             (params.state = 'VOIDED'    AND p.voided_at IS NOT NULL))
           AND (params.overdue IS NULL OR params.overdue =
             (p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at < params.now))
           AND (params.notified IS NULL OR params.notified = p.is_notified)
      )
    `;
  }

  async findProofSubject(tenantId: string, presentationId: string): Promise<ImpoundPresentation | undefined> {
    const [row] = await this.client.$queryRaw<PresentationStoredRow[]>`
      SELECT * FROM impound_presentations
      WHERE tenant_id = ${tenantId}::uuid AND id = ${presentationId}::uuid
    `;
    return row ? mapPresentation(row) : undefined;
  }

  async history(tenantId: string, processId: string, presentationId: string): Promise<PresentationHistory | undefined> {
    const row = await this.findStoredPresentation(tenantId, processId, presentationId);
    if (!row) return undefined;
    const presentation = mapPresentation(row);
    const versions = await this.listVersions(presentation);
    const noticeVersion = versions.find(version =>
      version.id === row.legacy_notice_version_id && version.kind === "LEGACY_IMPORT");
    const closureVersion = versions.find(version =>
      version.id === row.legacy_closure_version_id && version.kind === "LEGACY_IMPORT");
    const notices = row.notification_id ? await this.client.$queryRaw<Array<{
      id: string; status: NotificationStatus; issued_at: Date | null; channel: NotificationChannel | null;
      issue_note: string | null; issue_proof_id: string | null; issued_by: string | null;
    }>>`
      SELECT n.id, n.status, n.issued_at, n.channel, n.issue_note, n.issue_proof_id, event.actor_id AS issued_by
      FROM process_notifications n
      LEFT JOIN LATERAL (
        SELECT e.actor_id FROM custody_events e
        WHERE e.tenant_id = n.tenant_id AND e.process_id = n.process_id AND e.type = 'NOTIFICATION'
          AND e.payload->>'event' = 'issued' AND e.payload->>'notificationId' = n.id::text
        ORDER BY e.seq LIMIT 1
      ) event ON true
      WHERE n.tenant_id = ${tenantId}::uuid AND n.process_id = ${processId}::uuid
        AND n.id = ${row.notification_id}::uuid AND n.kind = 'REPAIR_PRESENTATION_OVERDUE'
    ` : [];
    const notice = notices[0];
    return {
      presentation,
      versions,
      legacyNotice: readLegacyPresentationNotice(noticeVersion?.snapshot),
      legacyClosure: readLegacyPresentationClosure(closureVersion?.snapshot),
      notification: notice && {
        id: notice.id, status: notice.status, issuedAt: notice.issued_at ?? undefined,
        channel: notice.channel ?? undefined, note: notice.issue_note ?? undefined,
        issuedBy: notice.issued_by ?? undefined, proofId: notice.issue_proof_id ?? undefined,
      },
    };
  }

  async historyWithAuthors(tenantId: string, processId: string, presentationId: string): Promise<PresentationHistory | undefined> {
    const history = await this.history(tenantId, processId, presentationId);
    if (!history) return undefined;
    const authorIds = new Set(history.versions.flatMap(({ recordedBy }) => recordedBy ? [recordedBy] : []));
    for (const id of [history.presentation.presentedBy, history.presentation.voidedBy, history.notification?.issuedBy]) {
      if (id) authorIds.add(id);
    }
    if (authorIds.size === 0) return history;
    const authors = await this.client.user.findMany({
      where: { tenant_id: tenantId, id: { in: [...authorIds] } },
      select: { id: true, name: true },
    });
    return { ...history, authorNames: new Map(authors.map(({ id, name }) => [id, name])) };
  }

  private async listVersions(presentation: ImpoundPresentation): Promise<ImpoundPresentationVersion[]> {
    const rows = await this.client.$queryRaw<VersionRow[]>`
      SELECT id, version, kind, snapshot, previous_version_id, reason, recorded_by, recorded_at
      FROM impound_presentation_versions
      WHERE tenant_id = ${presentation.tenantId}::uuid AND process_id = ${presentation.processId}::uuid
        AND presentation_id = ${presentation.id}::uuid AND version <= ${presentation.version}
      ORDER BY version
    `;
    return rows.map(row => ({
      id: row.id, tenantId: presentation.tenantId, processId: presentation.processId,
      presentationId: presentation.id, version: row.version, kind: row.kind, snapshot: row.snapshot,
      previousVersionId: row.previous_version_id ?? undefined, reason: row.reason ?? undefined,
      recordedBy: row.recorded_by ?? undefined, recordedAt: row.recorded_at,
    }));
  }

  async findById(tenantId: string, processId: string, presentationId: string): Promise<ImpoundPresentation | undefined> {
    const row = await this.findStoredPresentation(tenantId, processId, presentationId);
    return row ? mapPresentation(row) : undefined;
  }

  private async findStoredPresentation(tenantId: string, processId: string, presentationId: string): Promise<PresentationStoredRow | undefined> {
    const [row] = await this.client.$queryRaw<PresentationStoredRow[]>`
      SELECT * FROM impound_presentations
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND id = ${presentationId}::uuid
    `;
    return row;
  }

  async createFromForRepairRelease(input: CreatePresentationInput): Promise<ImpoundPresentation> {
    if (!await lockProcessTx(this.client, input.tenantId, input.processId)) throw notFound();
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: input.tenantId, id: input.processId }, select: { status: true } });
    if (!process) throw notFound();
    if (process.status !== "RELEASED_FOR_REPAIR") {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "process_not_released_for_repair", "Only a process released for repair can receive a presentation obligation.");
    }
    const release = await this.client.impoundRelease.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, kind: "FOR_REPAIR", status: "AUTHORIZED", repair_deadline: { not: null } },
      orderBy: { created_at: "desc" },
      select: { id: true, repair_deadline: true },
    });
    if (!release?.repair_deadline) {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "for_repair_release_not_found", "No active for-repair release with a deadline was found for this process.");
    }
    const existing = await this.client.impoundPresentation.findFirst({ where: { tenant_id: input.tenantId, release_id: release.id } });
    if (existing) return mapPresentation(existing);
    const created = await this.client.impoundPresentation.create({
      data: { tenant_id: input.tenantId, process_id: input.processId, release_id: release.id, due_at: release.repair_deadline, created_by: input.actorId ?? null, updated_by: input.actorId ?? null },
    });
    return mapPresentation(created);
  }

  async complete(input: CompletePresentationInput): Promise<ImpoundPresentation> {
    if (!await lockProcessTx(this.client, input.tenantId, input.processId)) throw notFound();
    const current = await this.requireOpen(input.tenantId, input.processId, input.presentationId);
    if (current.version !== input.expectedVersion) throw versionConflict();
    await requireStoredPresentationProofTx(this.client, input.tenantId, input.proofId, {
      entityType: PRESENTATION_PROOF_ENTITY, entityId: input.presentationId,
    });
    const count = await this.client.$executeRaw`
      UPDATE impound_presentations
      SET presented_at = ${input.presentedAt}, presented_by = ${input.actorId}::uuid,
          presented_reason = ${input.reason}, closure_proof_id = ${input.proofId}::uuid,
          updated_at = now(), updated_by = ${input.actorId}::uuid
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND id = ${input.presentationId}::uuid AND version = ${input.expectedVersion}
        AND presented_at IS NULL AND voided_at IS NULL
    `;
    if (count !== 1) throw closed();
    await new PrismaImpoundRepository(this.client).appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "PRESENTATION", payload: { event: "presented", dueAt: current.dueAt.toISOString(), presentedAt: input.presentedAt.toISOString() }, occurredAt: input.presentedAt, actorId: input.actorId },
    });
    return (await this.findById(input.tenantId, input.processId, input.presentationId))!;
  }

  async correct(input: CorrectPresentationInput): Promise<ImpoundPresentation> {
    if (!await lockProcessTx(this.client, input.tenantId, input.processId)) throw notFound();
    const rows = await this.client.$queryRaw<Array<{
      id: string;
      due_at: Date;
      version: number;
      presented_at: Date | null;
      voided_at: Date | null;
    }>>`
      SELECT id, due_at, version, presented_at, voided_at
        FROM impound_presentations
       WHERE tenant_id = ${input.tenantId}::uuid
         AND process_id = ${input.processId}::uuid
         AND id = ${input.presentationId}::uuid
       FOR UPDATE
    `;
    const current = rows[0];
    if (!current) throw notFound();
    if (current.presented_at || current.voided_at) throw closed();

    if (current.version !== input.expectedVersion) throw versionConflict();
    const [previous] = await this.client.$queryRaw<Array<{ id: string; snapshot: PresentationSnapshot }>>`
      SELECT id, snapshot FROM impound_presentation_versions
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND presentation_id = ${input.presentationId}::uuid AND version = ${current.version}
    `;
    if (!previous) throw new Error("Presentation version is missing.");
    const dueAt = input.patch.dueAt ? new Date(input.patch.dueAt) : current.due_at;
    const snapshot = { ...previous.snapshot, ...input.patch };
    await this.client.$executeRaw`
      INSERT INTO impound_presentation_versions (
        tenant_id, process_id, presentation_id, version, kind, snapshot, previous_version_id,
        previous_due_at, due_at, reason, recorded_by, recorded_at
      ) VALUES (
        ${input.tenantId}::uuid, ${input.processId}::uuid, ${input.presentationId}::uuid, ${current.version + 1},
        'CORRECTION', ${JSON.stringify(snapshot)}::jsonb, ${previous.id}::uuid,
        ${current.due_at}, ${dueAt}, ${input.reason}, ${input.actorId}::uuid, ${input.occurredAt}
      )
    `;
    const updated = await this.client.impoundPresentation.updateMany({
      where: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        id: input.presentationId,
        presented_at: null,
        voided_at: null,
        version: input.expectedVersion,
      },
      data: {
        due_at: dueAt,
        version: { increment: 1 },
        updated_by: input.actorId,
      },
    });
    if (updated.count !== 1) throw versionConflict();
    if (input.patch.dueAt) await this.client.$executeRaw`
      UPDATE process_notifications n
      SET due_at = ${dueAt}, updated_at = ${input.occurredAt}, updated_by = ${input.actorId}::uuid
      FROM impound_presentations p
      WHERE p.tenant_id = ${input.tenantId}::uuid AND p.process_id = ${input.processId}::uuid
        AND p.id = ${input.presentationId}::uuid
        AND n.tenant_id = p.tenant_id AND n.process_id = p.process_id AND n.id = p.notification_id
        AND n.kind = 'REPAIR_PRESENTATION_OVERDUE' AND n.status = 'DUE'
    `;
    await new PrismaImpoundRepository(this.client).appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "PRESENTATION",
        payload: { event: "due_at_corrected", previousVersion: current.version, version: current.version + 1 },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return (await this.findById(input.tenantId, input.processId, input.presentationId))!;
  }

  async void(input: VoidPresentationInput): Promise<ImpoundPresentation> {
    if (!await lockProcessTx(this.client, input.tenantId, input.processId)) throw notFound();
    const current = await this.requireOpen(input.tenantId, input.processId, input.presentationId);
    if (current.version !== input.expectedVersion) throw versionConflict();
    await requireStoredPresentationProofTx(this.client, input.tenantId, input.proofId, {
      entityType: PRESENTATION_PROOF_ENTITY, entityId: input.presentationId,
    });
    const count = await this.client.$executeRaw`
      UPDATE impound_presentations
      SET voided_at = ${input.occurredAt}, voided_by = ${input.actorId}::uuid,
          void_reason = ${input.reason}, closure_proof_id = ${input.proofId}::uuid,
          updated_at = now(), updated_by = ${input.actorId}::uuid
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND id = ${input.presentationId}::uuid AND version = ${input.expectedVersion}
        AND presented_at IS NULL AND voided_at IS NULL
    `;
    if (count !== 1) throw closed();
    await new PrismaImpoundRepository(this.client).appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "PRESENTATION", payload: { event: "voided", dueAt: current.dueAt.toISOString(), hasNote: true }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return (await this.findById(input.tenantId, input.processId, input.presentationId))!;
  }

  async listOverdueCandidates(tenantId: string, now: Date, limit: number, afterId?: string): Promise<readonly ImpoundPresentation[]> {
    const rows = await this.client.impoundPresentation.findMany({
      where: { tenant_id: tenantId, due_at: { lt: startOfSaoPauloDay(now) }, presented_at: null, voided_at: null, ...(afterId ? { id: { gt: afterId } } : {}) },
      orderBy: { id: "asc" },
      take: limit,
    });
    return rows.map(mapPresentation);
  }

  async closeOpenForRelease(input: CloseOpenForReleaseInput): Promise<void> {
    await this.client.impoundPresentation.updateMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId, presented_at: null, voided_at: null },
      data: { presented_at: input.presentedAt, presented_by: input.actorId ?? null, updated_by: input.actorId ?? null },
    });
  }

  private async requireOpen(tenantId: string, processId: string, presentationId: string): Promise<ImpoundPresentation> {
    const current = await this.findById(tenantId, processId, presentationId);
    if (!current) throw notFound();
    if (current.presentedAt || current.voidedAt) {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "presentation_closed", "The presentation obligation is already closed.");
    }
    return current;
  }
}

export class RlsPrismaPresentationRepository implements PresentationRepository {
  constructor(private readonly prisma: PrismaClient) {}
  findProofSubject(tenantId: string, presentationId: string) {
    return withTenantRls(this.prisma, tenantId, tx => new PrismaPresentationRepository(tx).findProofSubject(tenantId, presentationId));
  }
  history(tenantId: string, processId: string, presentationId: string) {
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaPresentationRepository(tx).historyWithAuthors(tenantId, processId, presentationId));
  }
  list(input: PresentationListQuery) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaPresentationRepository(tx).list(input)); }
  findById(tenantId: string, processId: string, presentationId: string) { return withTenantRls(this.prisma, tenantId, (tx) => new PrismaPresentationRepository(tx).findById(tenantId, processId, presentationId)); }
  createFromForRepairRelease(input: CreatePresentationInput) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaPresentationRepository(tx).createFromForRepairRelease(input)); }
  complete(input: CompletePresentationInput) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaPresentationRepository(tx).complete(input)); }
  correct(input: CorrectPresentationInput) {
    return this.prisma.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.tenantId);
        return new PrismaPresentationRepository(tx).correct(input);
      },
      { timeout: 15_000 },
    );
  }
  void(input: VoidPresentationInput) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaPresentationRepository(tx).void(input)); }
  listOverdueCandidates(tenantId: string, now: Date, limit: number, afterId?: string) { return withTenantRls(this.prisma, tenantId, (tx) => new PrismaPresentationRepository(tx).listOverdueCandidates(tenantId, now, limit, afterId)); }
  closeOpenForRelease(input: CloseOpenForReleaseInput) { return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaPresentationRepository(tx).closeOpenForRelease(input)); }
}

export async function createPrismaPresentationRepository(): Promise<RlsPrismaPresentationRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaPresentationRepository(prisma);
}

function mapPresentation(row: PresentationStoredRow): ImpoundPresentation {
  return { id: row.id, tenantId: row.tenant_id, processId: row.process_id, releaseId: row.release_id, dueAt: row.due_at, version: row.version, presentedAt: row.presented_at ?? undefined, presentedBy: row.presented_by ?? undefined, presentedReason: row.presented_reason ?? undefined, closureProofId: row.closure_proof_id ?? undefined, voidedAt: row.voided_at ?? undefined, voidedBy: row.voided_by ?? undefined, voidReason: row.void_reason ?? undefined, createdBy: row.created_by ?? undefined, updatedBy: row.updated_by ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
}

function notFound(): PresentationError {
  return new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
}

function closed(): PresentationError {
  return new PresentationError(409, "PRESENTATION_CONFLICT", "presentation_closed", "The presentation obligation is already closed.");
}

function versionConflict(): PresentationError {
  return new PresentationError(409, "PRESENTATION_CONFLICT", "presentation_version_conflict", "Presentation obligation changed; reload it before correcting the deadline.");
}
