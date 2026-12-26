import { Prisma, type PrismaClient } from "@prisma/client";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { PrismaImpoundRepository } from "./impound-prisma.repository.js";
import { lockProcessTx } from "./impound.notification-chain-tx.js";
import {
  derivePresentationState,
  type CloseOpenForReleaseInput,
  isPresentationOverdue,
  type PresentationListQuery,
  type PresentationRepository,
} from "./impound.presentation.repository.js";
import {
  PresentationError,
  type CompletePresentationInput,
  type CorrectPresentationInput,
  type CreatePresentationInput,
  type ImpoundPresentation,
  type PresentationListItem,
  type PresentationListResult,
  type VoidPresentationInput,
} from "./impound.presentation.types.js";

import type {
  NotificationChannel,
  NotificationStatus,
} from "./impound.notifications.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type PresentationListRow = {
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
  plate: string | null;
  brand: string | null;
  model: string | null;
  color: string | null;
  notif_id: string | null;
  notif_status: string | null;
  notif_issued_at: Date | null;
  notif_channel: string | null;
  notif_issue_note: string | null;
};

export class PrismaPresentationRepository implements PresentationRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async list(input: PresentationListQuery): Promise<PresentationListResult> {
    const [rows, counts] = await Promise.all([
      this.client.$queryRaw<PresentationListRow[]>`
        ${this.presentationMatchCte(input)}
        SELECT matched.*
          FROM matched
         ORDER BY matched.due_at ASC, matched.id ASC
         LIMIT (SELECT lim FROM params) OFFSET (SELECT off FROM params)
      `,
      this.client.$queryRaw<Array<{ total_count: bigint }>>`
        ${this.presentationMatchCte(input)}
        SELECT COUNT(*) AS total_count FROM matched
      `,
    ]);
    const total = Number(counts[0]?.total_count ?? 0);
    const items: PresentationListItem[] = rows.map((row) => {
      const presentation = mapPresentation(row);
      return {
        presentation,
        state: derivePresentationState(presentation, input.now, row.notif_status === "ISSUED"),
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
    return { items, total };
  }

  private presentationMatchCte(input: PresentationListQuery): Prisma.Sql {
    const scope = input.scope ?? {
      organizationWide: true,
      yardIds: new Set<string>(),
    };
    return Prisma.sql`
      WITH params AS (
        SELECT ${input.tenantId}::uuid AS tenant_id,
               ${input.state ?? null}::text AS state,
               ${input.notified ?? null}::boolean AS notified,
               ${input.overdue ?? null}::boolean AS overdue,
               ${input.now}::timestamptz AS now,
               ${input.limit}::int AS lim,
               ${input.offset}::int AS off
             , ${scope.organizationWide}::boolean AS organization_wide
             , ${[...scope.yardIds]}::uuid[] AS yard_ids
      ),
      matched AS (
        SELECT p.*,
               pr.vehicle_plate AS plate,
               pr.vehicle_brand AS brand,
               pr.vehicle_model AS model,
               pr.vehicle_color AS color,
               pn.id AS notif_id,
               pn.status AS notif_status,
               pn.issued_at AS notif_issued_at,
               pn.channel AS notif_channel,
               pn.issue_note AS notif_issue_note
          FROM impound_presentations p
          JOIN impound_processes pr
            ON pr.tenant_id = p.tenant_id AND pr.id = p.process_id
          LEFT JOIN process_notifications pn
            ON pn.tenant_id = p.tenant_id AND pn.process_id = p.process_id
           AND pn.kind = 'REPAIR_PRESENTATION_OVERDUE'
           AND pn.id = p.notification_id
         CROSS JOIN params
         WHERE p.tenant_id = params.tenant_id
           AND (params.organization_wide
             OR pr.yard_id = ANY(params.yard_ids))
           AND (params.state IS NULL OR
             (params.state = 'OPEN'      AND p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at >= params.now) OR
             (params.state = 'NOTIFIED'  AND p.voided_at IS NULL AND p.presented_at IS NULL AND pn.status = 'ISSUED') OR
             (params.state = 'OVERDUE'   AND p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at <  params.now) OR
             (params.state = 'PRESENTED' AND p.voided_at IS NULL AND p.presented_at IS NOT NULL) OR
             (params.state = 'VOIDED'    AND p.voided_at IS NOT NULL))
           AND (params.overdue IS NULL OR params.overdue =
             (p.voided_at IS NULL AND p.presented_at IS NULL AND p.due_at < params.now))
           AND (params.notified IS NULL OR
             (params.notified = true  AND pn.status = 'ISSUED') OR
             (params.notified = false AND (pn.id IS NULL OR pn.status <> 'ISSUED')))
         ORDER BY p.due_at ASC, p.id ASC
      )
    `;
  }

  async findById(tenantId: string, processId: string, presentationId: string): Promise<ImpoundPresentation | undefined> {
    const row = await this.client.impoundPresentation.findFirst({ where: { tenant_id: tenantId, process_id: processId, id: presentationId } });
    return row ? mapPresentation(row) : undefined;
  }

  async createFromForRepairRelease(input: CreatePresentationInput): Promise<ImpoundPresentation> {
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
    try {
      const created = await this.client.impoundPresentation.create({
        data: { tenant_id: input.tenantId, process_id: input.processId, release_id: release.id, due_at: release.repair_deadline, created_by: input.actorId ?? null, updated_by: input.actorId ?? null },
      });
      return mapPresentation(created);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.client.impoundPresentation.findFirst({ where: { tenant_id: input.tenantId, release_id: release.id } });
      if (!raced) throw error;
      return mapPresentation(raced);
    }
  }

  async complete(input: CompletePresentationInput): Promise<ImpoundPresentation> {
    if (!await lockProcessTx(this.client, input.tenantId, input.processId)) throw notFound();
    const current = await this.requireOpen(input.tenantId, input.processId, input.presentationId);
    const result = await this.client.impoundPresentation.updateMany({
      where: { tenant_id: input.tenantId, process_id: input.processId, id: input.presentationId, presented_at: null, voided_at: null },
      data: { presented_at: input.presentedAt, presented_by: input.actorId ?? null, updated_by: input.actorId ?? null },
    });
    if (result.count !== 1) throw closed();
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

    await this.client.impoundPresentationVersion.create({
      data: {
        tenant_id: input.tenantId,
        presentation_id: input.presentationId,
        previous_due_at: current.due_at,
        due_at: input.dueAt,
        reason: input.reason,
        recorded_by: input.actorId,
        recorded_at: input.occurredAt,
      },
    });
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
        due_at: input.dueAt,
        version: { increment: 1 },
        updated_by: input.actorId,
      },
    });
    if (updated.count !== 1) throw versionConflict();
    await this.client.$executeRaw`
      UPDATE process_notifications n
      SET due_at = ${input.dueAt}, updated_at = ${input.occurredAt}, updated_by = ${input.actorId}::uuid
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
    const result = await this.client.impoundPresentation.updateMany({
      where: { tenant_id: input.tenantId, process_id: input.processId, id: input.presentationId, presented_at: null, voided_at: null },
      data: { voided_at: input.occurredAt, voided_by: input.actorId ?? null, void_reason: input.reason, updated_by: input.actorId ?? null },
    });
    if (result.count !== 1) throw closed();
    await new PrismaImpoundRepository(this.client).appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "PRESENTATION", payload: { event: "voided", dueAt: current.dueAt.toISOString(), reason: input.reason }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return (await this.findById(input.tenantId, input.processId, input.presentationId))!;
  }

  async listOverdueCandidates(tenantId: string, now: Date, limit: number, afterId?: string): Promise<readonly ImpoundPresentation[]> {
    const rows = await this.client.impoundPresentation.findMany({
      where: { tenant_id: tenantId, due_at: { lt: now }, presented_at: null, voided_at: null, ...(afterId ? { id: { gt: afterId } } : {}) },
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

function mapPresentation(row: { id: string; tenant_id: string; process_id: string; release_id: string; due_at: Date; version: number; presented_at: Date | null; presented_by: string | null; voided_at: Date | null; voided_by: string | null; void_reason: string | null; created_by: string | null; updated_by: string | null; created_at: Date; updated_at: Date }): ImpoundPresentation {
  return { id: row.id, tenantId: row.tenant_id, processId: row.process_id, releaseId: row.release_id, dueAt: row.due_at, version: row.version, presentedAt: row.presented_at ?? undefined, presentedBy: row.presented_by ?? undefined, voidedAt: row.voided_at ?? undefined, voidedBy: row.voided_by ?? undefined, voidReason: row.void_reason ?? undefined, createdBy: row.created_by ?? undefined, updatedBy: row.updated_by ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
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

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "P2002";
}
