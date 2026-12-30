import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { startOfSaoPauloDay } from "../impound/impound.presentation.repository.js";
import { getMemoryPresentationRepositoryForTests } from "../impound/impound.presentation.service.js";
import type { PresentationState } from "../impound/impound.presentation.types.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";

// B-LEG-M09-02 — leitura das FILAS do portal da autoridade. O recorte é SEMPRE
// `work_orders.authority_unit_id IN <unitIdSet>` (a OS que originou o processo carrega a unidade da
// autoridade — §5.2.4; nunca profile_id/JurisdictionProfile) + tenant do BINDING de deploy. unitIds VAZIO
// ⇒ resultado VAZIO sem consultar (fail-closed — nunca "a organização inteira"). As linhas devolvidas são
// a allowlist do DTO (placa/marca/modelo/entrada/pátio/status) — sem owner PII, sem tenant_id.

export type PortalQueueProcessRow = {
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly enteredAt: Date | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly status: string;
};

export type PortalQueuePresentationRow = {
  readonly presentationId: string;
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly dueAt: Date;
  readonly state: PresentationState;
  readonly overdue: boolean;
};

export const PORTAL_PRESENTATION_STATES = [
  "OPEN", "OVERDUE", "NOTIFIED", "PRESENTED", "VOIDED",
] as const satisfies readonly PresentationState[];

export type PortalPresentationHistoryItem = {
  readonly type: "CREATED" | "CORRECTED" | "NOTIFIED" | "PRESENTED" | "VOIDED"
    | "LEGACY_NOTIFIED" | "LEGACY_PRESENTED" | "LEGACY_VOIDED";
  readonly occurredAt: Date | null;
  readonly state: PresentationState;
};

export type PortalQueuePage<T> = {
  readonly items: readonly T[];
  readonly total: number;
};

export type PortalQueueListInput = {
  readonly tenantId: string;
  readonly unitIds: readonly string[];
  readonly statuses: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

export type PortalProcessScope = Pick<PortalQueueListInput, "tenantId" | "unitIds"> & {
  readonly processId: string;
};

type PortalPresentationScope = {
  readonly tenantId: string;
  readonly unitIds: readonly string[];
  readonly now: Date;
};

export type PortalQueuePresentationInput = PortalPresentationScope & {
  readonly limit: number;
  readonly offset: number;
  readonly state?: PresentationState;
};

export type PortalPresentationSubject = PortalPresentationScope & {
  readonly processId: string;
  readonly presentationId: string;
};

type PresentationRead = {
  readonly row: PortalQueuePresentationRow;
  readonly history: readonly PortalPresentationHistoryItem[];
};

export interface AuthorityPortalQueueRepository {
  listProcesses(input: PortalQueueListInput): Promise<PortalQueuePage<PortalQueueProcessRow>>;
  listPresentations(input: PortalQueuePresentationInput): Promise<PortalQueuePage<PortalQueuePresentationRow>>;
  findPresentation(input: PortalPresentationSubject, includeHistory: boolean): Promise<PresentationRead | undefined>;
}

function publicPresentationState(
  row: { dueAt: Date; presentedAt?: Date | null; voidedAt?: Date | null }, now: Date, issued: boolean,
): { state: PresentationState; overdue: boolean } {
  const overdue = !row.presentedAt && !row.voidedAt && row.dueAt < startOfSaoPauloDay(now);
  const state = row.voidedAt ? "VOIDED" : row.presentedAt ? "PRESENTED" : issued ? "NOTIFIED" : overdue ? "OVERDUE" : "OPEN";
  return { state, overdue };
}

function emptyPortalPresentationPage(): PortalQueuePage<PortalQueuePresentationRow> {
  return { items: [], total: 0 };
}

type PresentationHistoryFacts = {
  readonly createdAt: Date | null;
  readonly issued: boolean;
  readonly issuedAt: Date | null;
  readonly presentedAt: Date | null;
  readonly voidedAt: Date | null;
  readonly legacyNotified: boolean;
  readonly legacyNotifiedAt: Date | null;
  readonly legacyClosure: { readonly kind: "PRESENTED" | "VOIDED"; readonly occurredAt: Date | null } | null;
  readonly corrections: readonly { readonly occurredAt: Date; readonly dueAt: Date }[];
};

function buildPresentationHistory(facts: PresentationHistoryFacts): PortalPresentationHistoryItem[] {
  const history: PortalPresentationHistoryItem[] = [];
  if (facts.createdAt) history.push({ type: "CREATED", occurredAt: facts.createdAt, state: "OPEN" });
  for (const { occurredAt, dueAt } of facts.corrections) {
    const alreadyNotified = (facts.legacyNotified && (!facts.legacyNotifiedAt || facts.legacyNotifiedAt <= occurredAt))
      || (facts.issuedAt !== null && facts.issuedAt <= occurredAt);
    history.push({ type: "CORRECTED", occurredAt, state: alreadyNotified ? "NOTIFIED" : dueAt < startOfSaoPauloDay(occurredAt) ? "OVERDUE" : "OPEN" });
  }
  if (facts.issued) history.push({ type: "NOTIFIED", occurredAt: facts.issuedAt, state: "NOTIFIED" });
  else if (facts.legacyNotified) history.push({ type: "LEGACY_NOTIFIED", occurredAt: facts.legacyNotifiedAt, state: "NOTIFIED" });
  if (facts.legacyClosure) history.push({
    type: facts.legacyClosure.kind === "PRESENTED" ? "LEGACY_PRESENTED" : "LEGACY_VOIDED",
    occurredAt: facts.legacyClosure.occurredAt, state: facts.legacyClosure.kind,
  });
  else if (facts.presentedAt) history.push({
    type: "PRESENTED", occurredAt: facts.presentedAt, state: "PRESENTED",
  });
  else if (facts.voidedAt) history.push({
    type: "VOIDED", occurredAt: facts.voidedAt, state: "VOIDED",
  });
  return history.sort((left, right) =>
    (left.occurredAt?.getTime() ?? Infinity) - (right.occurredAt?.getTime() ?? Infinity),
  );
}

// Leitor ESTREITO da credencial para o escopo (status por-requisição + unidade). O repositório de
// credenciais (memory/prisma) satisfaz estruturalmente — nada além disso é exposto às filas.
export interface AuthorityPortalQueueCredentialReader {
  findById(
    tenantId: string,
    id: string,
  ): Promise<{ readonly status: string; readonly authorityUnitId: string | null; readonly canUploadPhotos?: boolean } | undefined>;
}

// ── InMemory (dev/test) ────────────────────────────────────────────────────────────────────────────────────────
// O WorkOrder de memória NÃO carrega authority_unit_id (só o schema Prisma/importador têm a coluna — medido
// na main), então o vínculo OS→unidade vive num store próprio do repositório de fila: `linkServiceOrderToUnit`.
// Em produção o join é a coluna real; em memória o teste liga a OS do processo à unidade (mesma semântica).
export class InMemoryAuthorityPortalQueueRepository implements AuthorityPortalQueueRepository {
  private readonly serviceOrderUnits = new Map<string, string>();

  linkServiceOrderToUnit(serviceOrderId: string, unitId: string): void {
    this.serviceOrderUnits.set(serviceOrderId, unitId);
  }

  reset(): void {
    this.serviceOrderUnits.clear();
  }

  private includesServiceOrder(unitIds: readonly string[], serviceOrderId: string | undefined): boolean {
    const unitId = serviceOrderId ? this.serviceOrderUnits.get(serviceOrderId) : undefined;
    return unitId !== undefined && unitIds.includes(unitId);
  }

  async hasProcessInScope(input: PortalProcessScope): Promise<boolean> {
    if (input.unitIds.length === 0) return false;
    const process = await getMemoryImpoundRepositoryForTests().findProcessById(input.tenantId, input.processId);
    return this.includesServiceOrder(input.unitIds, process?.serviceOrderId);
  }

  async listProcesses(input: PortalQueueListInput): Promise<PortalQueuePage<PortalQueueProcessRow>> {
    if (input.unitIds.length === 0) return { items: [], total: 0 };
    const impound = getMemoryImpoundRepositoryForTests();
    const yards = getMemoryYardRepositoryForTests();
    const scoped = await impound.listProcesses({
      tenantId: input.tenantId,
      statuses: input.statuses as never,
      limit: 10_000,
      offset: 0,
    });
    const inScope = scoped.items.filter((process) => this.includesServiceOrder(input.unitIds, process.serviceOrderId));
    const rows: PortalQueueProcessRow[] = [];
    for (const process of inScope) {
      const yard = process.yardId ? await yards.findYardById(input.tenantId, process.yardId) : undefined;
      rows.push({
        processId: process.id,
        vehiclePlate: process.vehiclePlate ?? null,
        vehicleBrand: process.vehicleBrand ?? null,
        vehicleModel: process.vehicleModel ?? null,
        enteredAt: process.enteredAt ?? null,
        yardId: process.yardId ?? null,
        yardName: yard?.name ?? null,
        status: process.status,
      });
    }
    rows.sort((left, right) => (right.enteredAt?.getTime() ?? 0) - (left.enteredAt?.getTime() ?? 0));
    return { items: rows.slice(input.offset, input.offset + input.limit), total: rows.length };
  }

  async listPresentations(input: PortalQueuePresentationInput): Promise<PortalQueuePage<PortalQueuePresentationRow>> {
    if (input.unitIds.length === 0) return emptyPortalPresentationPage();
    const impound = getMemoryImpoundRepositoryForTests();
    const presentations = getMemoryPresentationRepositoryForTests();
    const listed = await presentations.list({
      tenantId: input.tenantId,
      limit: Number.MAX_SAFE_INTEGER,
      offset: 0,
      now: input.now,
    });
    const rows: PortalQueuePresentationRow[] = [];
    for (const item of listed.items) {
      const { state, overdue } = publicPresentationState(item.presentation, input.now, item.notification?.status === "ISSUED");
      if (input.state === "OVERDUE" ? !overdue
        : input.state ? state !== input.state : item.presentation.presentedAt || item.presentation.voidedAt) continue;
      const process = await impound.findProcessById(input.tenantId, item.presentation.processId);
      if (!process) continue;
      if (!this.includesServiceOrder(input.unitIds, process.serviceOrderId)) continue;
      rows.push({
        presentationId: item.presentation.id,
        processId: process.id,
        vehiclePlate: process.vehiclePlate ?? null,
        dueAt: item.presentation.dueAt,
        state,
        overdue,
      });
    }
    return { items: rows.slice(input.offset, input.offset + input.limit), total: rows.length };
  }

  async findPresentation(input: PortalPresentationSubject, includeHistory: boolean): Promise<PresentationRead | undefined> {
    if (input.unitIds.length === 0) return undefined;
    const process = await getMemoryImpoundRepositoryForTests().findProcessById(input.tenantId, input.processId);
    if (!process || !this.includesServiceOrder(input.unitIds, process.serviceOrderId)) return undefined;
    const evidence = await getMemoryPresentationRepositoryForTests().history(input.tenantId, input.processId, input.presentationId);
    if (!evidence) return undefined;
    const row = evidence.presentation;
    const issued = evidence.notification?.status === "ISSUED";
    const { state, overdue } = publicPresentationState(row, input.now, issued);
    return {
      row: {
        presentationId: row.id, processId: row.processId, vehiclePlate: process.vehiclePlate ?? null, dueAt: row.dueAt,
        state,
        overdue,
      },
      history: includeHistory ? buildPresentationHistory({
        createdAt: row.createdAt, issued, issuedAt: evidence.notification?.issuedAt ?? null,
        presentedAt: row.presentedAt ?? null, voidedAt: row.voidedAt ?? null,
        legacyNotified: false, legacyNotifiedAt: null, legacyClosure: null,
        corrections: evidence.versions.filter(version => version.kind === "CORRECTION").map(version => ({
          occurredAt: version.recordedAt, dueAt: new Date(version.snapshot.dueAt ?? row.dueAt),
        })),
      }) : [],
    };
  }
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
type PrismaProcessRow = {
  process_id: string;
  vehicle_plate: string | null;
  vehicle_brand: string | null;
  vehicle_model: string | null;
  entered_at: Date | null;
  yard_id: string | null;
  yard_name: string | null;
  status: string;
};

type PrismaPresentationRow = {
  presentation_id: string;
  process_id: string;
  vehicle_plate: string | null;
  due_at: Date;
  state: PresentationState;
  overdue: boolean;
  created_at: Date | null;
  issued: boolean;
  issued_at: Date | null;
  presented_at: Date | null;
  voided_at: Date | null;
  legacy_notified: boolean;
  legacy_notified_at: string | null;
  legacy_closure: "PRESENTED" | "VOIDED" | null;
  legacy_closed_at: string | null;
  corrections: Array<{ occurredAt: string; dueAt: string }>;
};

function mapPublicPresentation(row: PrismaPresentationRow): PortalQueuePresentationRow {
  return {
    presentationId: row.presentation_id, processId: row.process_id, vehiclePlate: row.vehicle_plate,
    dueAt: row.due_at, state: row.state, overdue: row.overdue,
  };
}

// Tudo sob withTenantRls(tenant do binding) — RLS FORCE nas tabelas envolvidas é o cinto estrutural; o join
// tenant-first (wo.tenant_id = p.tenant_id) impede pareamento cross-tenant mesmo antes da RLS. O filtro de
// unidade é `wo.authority_unit_id = ANY(unitIds)` (padrão medido em cycle-count-prisma.repository.ts).
export class PrismaAuthorityPortalQueueRepository implements AuthorityPortalQueueRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async hasProcessInScope(input: PortalProcessScope): Promise<boolean> {
    if (input.unitIds.length === 0) return false;
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ allowed: boolean }>>`
        SELECT EXISTS (
          SELECT 1
          FROM impound_processes p
          JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
          WHERE p.tenant_id = ${input.tenantId}::uuid AND p.id = ${input.processId}::uuid
            AND wo.authority_unit_id = ANY(${[...input.unitIds]}::uuid[])
        ) AS allowed
      `;
      return row?.allowed === true;
    });
  }

  async listProcesses(input: PortalQueueListInput): Promise<PortalQueuePage<PortalQueueProcessRow>> {
    if (input.unitIds.length === 0) return { items: [], total: 0 };
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const unitIds = [...input.unitIds];
      const statuses = [...input.statuses];
      const rows = await tx.$queryRaw<PrismaProcessRow[]>`
        SELECT p.id AS process_id, p.vehicle_plate, p.vehicle_brand, p.vehicle_model,
               p.entered_at, p.yard_id, y.name AS yard_name, p.status
        FROM impound_processes p
        JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
        LEFT JOIN yards y ON y.tenant_id = p.tenant_id AND y.id = p.yard_id
        WHERE p.tenant_id = ${input.tenantId}::uuid
          AND wo.authority_unit_id = ANY(${unitIds}::uuid[])
          AND p.status = ANY(${statuses}::text[])
        ORDER BY p.entered_at DESC NULLS LAST, p.id DESC
        LIMIT ${input.limit}::int OFFSET ${input.offset}::int
      `;
      const counted = await tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*)::bigint AS total
        FROM impound_processes p
        JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
        WHERE p.tenant_id = ${input.tenantId}::uuid
          AND wo.authority_unit_id = ANY(${unitIds}::uuid[])
          AND p.status = ANY(${statuses}::text[])
      `;
      return {
        items: rows.map((row) => ({
          processId: row.process_id,
          vehiclePlate: row.vehicle_plate,
          vehicleBrand: row.vehicle_brand,
          vehicleModel: row.vehicle_model,
          enteredAt: row.entered_at,
          yardId: row.yard_id,
          yardName: row.yard_name,
          status: row.status,
        })),
        total: Number(counted[0]?.total ?? 0),
      };
    });
  }

  async listPresentations(input: PortalQueuePresentationInput): Promise<PortalQueuePage<PortalQueuePresentationRow>> {
    if (input.unitIds.length === 0) return emptyPortalPresentationPage();
    const result = await this.readPresentations(input);
    return { items: result.rows.map(mapPublicPresentation), total: result.total };
  }

  async findPresentation(input: PortalPresentationSubject, includeHistory: boolean): Promise<PresentationRead | undefined> {
    if (input.unitIds.length === 0) return undefined;
    const { rows: [row] } = await this.readPresentations({ ...input, limit: 1, offset: 0 }, input, includeHistory);
    if (!row) return undefined;
    return {
      row: mapPublicPresentation(row),
      history: includeHistory ? buildPresentationHistory({
        createdAt: row.created_at, issued: row.issued, issuedAt: row.issued_at,
        presentedAt: row.presented_at, voidedAt: row.voided_at,
        legacyNotified: row.legacy_notified,
        legacyNotifiedAt: row.legacy_notified_at ? new Date(row.legacy_notified_at) : null,
        legacyClosure: row.legacy_closure ? {
          kind: row.legacy_closure,
          occurredAt: row.legacy_closed_at ? new Date(row.legacy_closed_at) : null,
        } : null,
        corrections: row.corrections.map(version => ({
          occurredAt: new Date(version.occurredAt), dueAt: new Date(version.dueAt),
        })),
      }) : [],
    };
  }

  private async readPresentations(
    input: PortalQueuePresentationInput,
    subject?: PortalPresentationSubject,
    includeHistory = false,
  ): Promise<{ rows: PrismaPresentationRow[]; total: number }> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const unitIds = [...input.unitIds];
      const result = await tx.$queryRaw<Array<({ presentation_id: null } | PrismaPresentationRow) & { total: bigint }>>`
        WITH params AS (
          SELECT ${input.tenantId}::uuid AS tenant_id, ${startOfSaoPauloDay(input.now)}::timestamptz AS today_start,
            ${input.state ?? null}::text AS requested_state, ${subject?.processId ?? null}::uuid AS process_id,
            ${subject?.presentationId ?? null}::uuid AS presentation_id
        ),
        facts AS NOT MATERIALIZED (
          SELECT pr.id, pr.process_id, p.vehicle_plate, pr.due_at, wo.authority_unit_id,
            CASE WHEN pr.origin = 'MANUAL' THEN pr.created_at END AS created_at,
            pr.presented_at, pr.voided_at, n.issued_at, n.id IS NOT NULL AS issued,
            pr.presented_at IS NULL AND pr.voided_at IS NULL AND pr.due_at < params.today_start AS overdue,
            notice_version.id IS NOT NULL AS legacy_notified,
            notice_version.snapshot->>'notifiedAt' AS legacy_notified_at,
            closure_version.snapshot->>'closure' AS legacy_closure,
            CASE closure_version.snapshot->>'closure'
              WHEN 'PRESENTED' THEN closure_version.snapshot->>'presentedAt'
              WHEN 'VOIDED' THEN closure_version.snapshot->>'voidedAt'
            END AS legacy_closed_at
          FROM impound_presentations pr
          JOIN params ON params.tenant_id = pr.tenant_id
          JOIN impound_processes p ON p.tenant_id = pr.tenant_id AND p.id = pr.process_id
          JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
          LEFT JOIN process_notifications n ON n.tenant_id = pr.tenant_id AND n.process_id = pr.process_id
            AND n.id = pr.notification_id AND n.kind = 'REPAIR_PRESENTATION_OVERDUE' AND n.status = 'ISSUED'
          LEFT JOIN impound_presentation_versions notice_version ON notice_version.tenant_id = pr.tenant_id
            AND notice_version.presentation_id = pr.id AND notice_version.id = pr.legacy_notice_version_id
            AND notice_version.kind = 'LEGACY_IMPORT' AND notice_version.snapshot @> '{"notified":true}'
          LEFT JOIN impound_presentation_versions closure_version ON closure_version.tenant_id = pr.tenant_id
            AND closure_version.presentation_id = pr.id AND closure_version.id = pr.legacy_closure_version_id
            AND closure_version.kind = 'LEGACY_IMPORT'
          WHERE (params.presentation_id IS NULL OR
            (pr.id = params.presentation_id AND pr.process_id = params.process_id))
        ),
        classified AS NOT MATERIALIZED (
          SELECT facts.*, CASE
            WHEN voided_at IS NOT NULL THEN 'VOIDED'
            WHEN presented_at IS NOT NULL THEN 'PRESENTED'
            WHEN issued OR legacy_notified THEN 'NOTIFIED'
            WHEN overdue THEN 'OVERDUE'
            ELSE 'OPEN'
          END AS state
          FROM facts
        ),
        matched AS NOT MATERIALIZED (
          SELECT classified.* FROM classified CROSS JOIN params
          WHERE CASE
            WHEN params.presentation_id IS NOT NULL THEN true
            WHEN params.requested_state IS NULL THEN presented_at IS NULL AND voided_at IS NULL
            WHEN params.requested_state = 'OVERDUE' THEN overdue
            ELSE params.requested_state = state
          END
        ),
        page AS (
          SELECT pr.* FROM matched pr
          WHERE pr.authority_unit_id = ANY(${unitIds}::uuid[])
          ORDER BY pr.due_at ASC, pr.id ASC
          LIMIT ${input.limit}::int OFFSET ${input.offset}::bigint
        ),
        counted AS (
          SELECT count(*)::bigint AS total FROM matched pr
          WHERE pr.authority_unit_id = ANY(${unitIds}::uuid[])
        )
        SELECT counted.total, page.id AS presentation_id, page.process_id, page.vehicle_plate, page.due_at,
          page.state, page.overdue, page.created_at, page.issued, page.issued_at, page.presented_at, page.voided_at,
          page.legacy_notified, page.legacy_notified_at, page.legacy_closure, page.legacy_closed_at,
          CASE WHEN ${includeHistory}::boolean THEN COALESCE((
            SELECT jsonb_agg(jsonb_build_object('occurredAt', v.recorded_at, 'dueAt', v.due_at) ORDER BY v.version)
            FROM impound_presentation_versions v
            WHERE v.tenant_id = ${input.tenantId}::uuid AND v.process_id = page.process_id
              AND v.presentation_id = page.id AND v.kind = 'CORRECTION'
          ), '[]'::jsonb) ELSE '[]'::jsonb END AS corrections
        FROM counted LEFT JOIN page ON true
        ORDER BY page.due_at ASC, page.id ASC
      `;
      return {
        rows: result.filter((row): row is PrismaPresentationRow & { total: bigint } => row.presentation_id !== null),
        total: Number(result[0]?.total ?? 0),
      };
    });
  }
}

export async function createPrismaAuthorityPortalQueueRepository(): Promise<PrismaAuthorityPortalQueueRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityPortalQueueRepository(prisma);
}
