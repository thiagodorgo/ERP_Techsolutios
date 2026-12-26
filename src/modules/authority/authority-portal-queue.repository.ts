import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryPresentationRepositoryForTests } from "../impound/impound.presentation.service.js";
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
  readonly state: "OPEN" | "OVERDUE";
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

export type PortalQueuePresentationInput = {
  readonly tenantId: string;
  readonly unitIds: readonly string[];
  readonly limit: number;
  readonly offset: number;
  readonly now: Date;
};

export interface AuthorityPortalQueueRepository {
  listProcesses(input: PortalQueueListInput): Promise<PortalQueuePage<PortalQueueProcessRow>>;
  listPresentations(input: PortalQueuePresentationInput): Promise<PortalQueuePage<PortalQueuePresentationRow>>;
}

// Leitor ESTREITO da credencial para o escopo (status por-requisição + unidade). O repositório de
// credenciais (memory/prisma) satisfaz estruturalmente — nada além disso é exposto às filas.
export interface AuthorityPortalQueueCredentialReader {
  findById(
    tenantId: string,
    id: string,
  ): Promise<{ readonly status: string; readonly authorityUnitId: string | null } | undefined>;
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
    const inScope = scoped.items.filter((process) => {
      const unitId = process.serviceOrderId ? this.serviceOrderUnits.get(process.serviceOrderId) : undefined;
      return unitId !== undefined && input.unitIds.includes(unitId);
    });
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
    if (input.unitIds.length === 0) return { items: [], total: 0 };
    const impound = getMemoryImpoundRepositoryForTests();
    const presentations = getMemoryPresentationRepositoryForTests();
    const listed = await presentations.list({
      tenantId: input.tenantId,
      limit: 10_000,
      offset: 0,
      now: input.now,
    });
    const rows: PortalQueuePresentationRow[] = [];
    for (const item of listed.items) {
      if (item.presentation.presentedAt || item.presentation.voidedAt) continue;
      const process = await impound.findProcessById(input.tenantId, item.presentation.processId);
      if (!process) continue;
      const unitId = process.serviceOrderId ? this.serviceOrderUnits.get(process.serviceOrderId) : undefined;
      if (unitId === undefined || !input.unitIds.includes(unitId)) continue;
      rows.push({
        presentationId: item.presentation.id,
        processId: process.id,
        vehiclePlate: item.plate ?? null,
        dueAt: item.presentation.dueAt,
        state: item.overdue ? "OVERDUE" : "OPEN",
      });
    }
    return { items: rows.slice(input.offset, input.offset + input.limit), total: rows.length };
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
  state: string;
};

// Tudo sob withTenantRls(tenant do binding) — RLS FORCE nas tabelas envolvidas é o cinto estrutural; o join
// tenant-first (wo.tenant_id = p.tenant_id) impede pareamento cross-tenant mesmo antes da RLS. O filtro de
// unidade é `wo.authority_unit_id = ANY(unitIds)` (padrão medido em cycle-count-prisma.repository.ts).
export class PrismaAuthorityPortalQueueRepository implements AuthorityPortalQueueRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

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
    if (input.unitIds.length === 0) return { items: [], total: 0 };
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const unitIds = [...input.unitIds];
      // Pendentes = sem presented_at e sem voided_at; OPEN/OVERDUE derivado de due_at × now (mesma regra de
      // derivePresentationState no app — o banco não tem coluna de estado).
      const rows = await tx.$queryRaw<PrismaPresentationRow[]>`
        SELECT pr.id AS presentation_id, pr.process_id, p.vehicle_plate, pr.due_at,
               CASE WHEN pr.due_at < ${input.now} THEN 'OVERDUE' ELSE 'OPEN' END AS state
        FROM impound_presentations pr
        JOIN impound_processes p ON p.tenant_id = pr.tenant_id AND p.id = pr.process_id
        JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
        WHERE pr.tenant_id = ${input.tenantId}::uuid
          AND pr.presented_at IS NULL AND pr.voided_at IS NULL
          AND wo.authority_unit_id = ANY(${unitIds}::uuid[])
        ORDER BY pr.due_at ASC, pr.id ASC
        LIMIT ${input.limit}::int OFFSET ${input.offset}::int
      `;
      const counted = await tx.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*)::bigint AS total
        FROM impound_presentations pr
        JOIN impound_processes p ON p.tenant_id = pr.tenant_id AND p.id = pr.process_id
        JOIN work_orders wo ON wo.tenant_id = p.tenant_id AND wo.id = p.service_order_id
        WHERE pr.tenant_id = ${input.tenantId}::uuid
          AND pr.presented_at IS NULL AND pr.voided_at IS NULL
          AND wo.authority_unit_id = ANY(${unitIds}::uuid[])
      `;
      return {
        items: rows.map((row) => ({
          presentationId: row.presentation_id,
          processId: row.process_id,
          vehiclePlate: row.vehicle_plate,
          dueAt: row.due_at,
          state: row.state === "OVERDUE" ? "OVERDUE" : "OPEN",
        })),
        total: Number(counted[0]?.total ?? 0),
      };
    });
  }
}

export async function createPrismaAuthorityPortalQueueRepository(): Promise<PrismaAuthorityPortalQueueRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityPortalQueueRepository(prisma);
}
