import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  originateSystemRemovalWorkOrder,
  type InMemoryWorkOrderRepository,
} from "../work-orders/work-order.repository.js";
import { PrismaWorkOrderRepository } from "../work-orders/work-order-prisma.repository.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type {
  AuthorityConsumptionContext,
  AuthorityRemovalConsumptionPort,
  AuthorityRemovalRepository,
  AuthorityRemovalStatus,
  CreateAuthorityRemovalInput,
  CreateAuthorityRemovalResult,
} from "./authority-removal.types.js";

// Ω5P PR-18b — repositório da AuthorityRemovalRequest (memory×prisma pelo mesmo env-gate das demais fatias) + porta
// de CONSUMO estreita. A escrita é ATÔMICA: INSERT da solicitação (OPEN) + origem da
// WorkOrder(open) SISTEMA na MESMA tx + UPDATE work_order_id; sem pátio ou sem catálogo, nada é gravado). A partial-unique (tenant, plate) WHERE status='OPEN'
// é a barreira anti-spam: a 2ª solicitação ABERTA da mesma placa bate 23505 → created:false (tx aborta, NADA extra).

// ── porta de CONSUMO (resolve credencial + catálogo de remoção do tenant, sob RLS) ──────────────────────────────

// Resolve o catálogo de remoção do tenant (D-Ω5P-AUTH-06, fail-closed): o ÚNICO service_catalog ATIVO com
// custody_profile_id IS NOT NULL. `null` quando há 0 ou ≥2 — NUNCA se chuta um catálogo (jurisdição/tarifa erradas).
export type RemovalCatalogResolver = (tenantId: string) => Promise<string | null>;

// Porta de leitura da credencial que o consumo precisa (subset — NUNCA o repo cheio de provisionamento).
export interface AuthorityCredentialConsumptionReader {
  findById(tenantId: string, id: string): Promise<{ readonly status: string; readonly authorityName: string; readonly authorityUnitId: string | null } | undefined>;
}

// Adapter genérico (memory×prisma): a leitura da credencial vem de um reader estreito; o catálogo, de um resolver
// injetado. No Prisma ambos correm sob RLS. Em memory/dev o resolver default é fail-closed (null ⇒ enfileira).
export class AuthorityRemovalConsumptionAdapter implements AuthorityRemovalConsumptionPort {
  constructor(
    private readonly credentials: AuthorityCredentialConsumptionReader,
    private readonly resolveCatalog: RemovalCatalogResolver,
  ) {}

  async findConsumptionContext(tenantId: string, credentialId: string): Promise<AuthorityConsumptionContext | undefined> {
    const credential = await this.credentials.findById(tenantId, credentialId);
    if (!credential) return undefined;
    const removalServiceCatalogId = await this.resolveCatalog(tenantId);
    return { status: credential.status, authorityName: credential.authorityName, removalServiceCatalogId, authorityUnitId: credential.authorityUnitId };
  }
}

// Resolver Prisma do catálogo de remoção (sob RLS FORCE — tenant vinculado). LIMIT 2: distingue 0/1/≥2 sem varrer.
export function createPrismaRemovalCatalogResolver(prismaClient: PrismaClient): RemovalCatalogResolver {
  return async (tenantId: string) =>
    withTenantRls(prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM service_catalog
        WHERE tenant_id = ${tenantId}::uuid AND is_active = true AND custody_profile_id IS NOT NULL
        LIMIT 2
      `;
      return rows.length === 1 ? rows[0].id : null;
    });
}

// ── InMemory (dev/test): espelha a partial-unique checando a coleção (processo único de teste, sem corrida) ──────
type Row = {
  readonly id: string;
  readonly tenantId: string;
  readonly credentialId: string;
  workOrderId: string | null;
  readonly plate: string;
  readonly legalBasis: string | null;
  readonly locationNote: string | null;
  readonly address: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly vehicleQuantity: number | null;
  readonly vehicleDetail: Record<string, unknown> | null;
  readonly authorityUnitId: string | null;
  // B-LEG-M09-04b E4-1 — pátio da abertura (coluna yard_id); null quando não informado.
  readonly yardId: string | null;
  status: AuthorityRemovalStatus;
  readonly sessionRef: string | null;
  readonly requestedAt: Date;
};

export class InMemoryAuthorityRemovalRepository implements AuthorityRemovalRepository {
  private readonly rows: Row[] = [];

  // Recebe um InMemoryWorkOrderRepository (o mesmo do modo memory) para ORIGINAR a OS em memória, espelhando a
  // atomicidade do Prisma (INSERT + origem na mesma "tx").
  constructor(private readonly workOrders: InMemoryWorkOrderRepository) {}

  async createRemoval(input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult> {
    // E4-1 (B-LEG-M09-04b) — pátio da abertura validado ANTES de qualquer escrita: mesmo tenant E ativo.
    // Outro tenant OU inativo ⇒ invalid_yard (sem INSERT, sem OS) — espelha o SELECT ... active = true do Prisma.
    if (input.yardId) {
      const yards = getMemoryYardRepositoryForTests();
      const yard = await yards.findYardById(input.tenantId, input.yardId);
      if (!yard || yard.active === false) return { created: false, originated: false, rejected: "invalid_yard" };
    }

    const hasOpen = this.rows.some(
      (row) => row.tenantId === input.tenantId && row.plate === input.plate && row.status === "OPEN",
    );
    if (hasOpen) return { created: false, originated: false };

    let workOrderId: string | null = null;
    if (input.removalServiceCatalogId) {
      const workOrder = await originateSystemRemovalWorkOrder(this.workOrders, {
        tenantId: input.tenantId,
        plate: input.plate,
        serviceCatalogId: input.removalServiceCatalogId,
        serviceAddress: input.address,
        serviceCity: input.city,
        serviceState: input.state,
        serviceLatitude: input.latitude,
        serviceLongitude: input.longitude,
        occurrenceType: input.occurrenceType,
        removalTowType: input.towType,
        removalRequestedAt: input.requestedAt,
        authorityUnitId: input.authorityUnitId ?? null,
        yardId: input.yardId ?? null,
        vehicleDetail: input.vehicleDetail ?? undefined,
        vehicleQuantity: input.vehicleQuantity,
      });
      workOrderId = workOrder.id;
    }
    this.rows.push({
      id: randomUUID(),
      tenantId: input.tenantId,
      credentialId: input.credentialId,
      workOrderId,
      plate: input.plate,
      legalBasis: input.legalBasis ?? null,
      locationNote: input.locationNote ?? null,
      address: input.address ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      towType: input.towType ?? null,
      occurrenceType: input.occurrenceType ?? null,
      city: input.city ?? null,
      state: input.state ?? null,
      vehicleQuantity: input.vehicleQuantity ?? null,
      vehicleDetail: input.vehicleDetail ?? null,
      authorityUnitId: input.authorityUnitId ?? null,
      yardId: input.yardId ?? null,
      status: "OPEN",
      sessionRef: input.sessionRef ?? null,
      requestedAt: input.requestedAt,
    });
    return { created: true, originated: workOrderId !== null, workOrderId: workOrderId ?? undefined };
  }

  /** O chamado aberto acompanha o veículo que mudou de pátio; devolve os que mudaram. */
  moveOpenCallsToYard(tenantId: string, workOrderId: string, yardId: string): string[] {
    const moved: string[] = [];
    this.rows.forEach((row, index) => {
      if (row.tenantId !== tenantId || row.workOrderId !== workOrderId || !["OPEN", "RECEIVED"].includes(row.status)) return;
      this.rows[index] = { ...row, yardId };
      moved.push(row.id);
    });
    return moved;
  }

  readForTests(): readonly Row[] {
    return this.rows.map((row) => ({ ...row }));
  }

  reset(): void {
    this.rows.length = 0;
  }
}

// Singleton in-memory COMPARTILHADO (mesmo espírito de getMemoryAuthorityCredentialRepository/getMemoryWorkOrder
// RepositoryForTests): permite que o runtime de authority-release-approval (PR-19) enxergue as MESMAS solicitações
// que o runtime de authority-removal (PR-18b) originou em modo dev/memory (paridade com o Prisma, 1 tabela só).
let memoryRemovalRepository: InMemoryAuthorityRemovalRepository | undefined;

export function getMemoryAuthorityRemovalRepository(workOrders: InMemoryWorkOrderRepository): InMemoryAuthorityRemovalRepository {
  memoryRemovalRepository ??= new InMemoryAuthorityRemovalRepository(workOrders);
  return memoryRemovalRepository;
}

export function resetMemoryAuthorityRemovalRepositoryForTests(): void {
  memoryRemovalRepository = undefined;
}

// ── Prisma (produção) ───────────────────────────────────────────────────────────────────────────────────────────
// Casa SÓ o nome da constraint de idempotência (não "23505" solto — qualquer outra unique/PK violation na mesma tx
// seria engolida como falso-duplicata se casássemos o código genérico; achado F1 da junta do PR-18b).
function isOpenRemovalUniqueViolation(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("authority_removal_requests_open_plate_key");
}

export class PrismaAuthorityRemovalRepository implements AuthorityRemovalRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async createRemoval(input: CreateAuthorityRemovalInput): Promise<CreateAuthorityRemovalResult> {
    try {
      return await withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
        // E4-1 (B-LEG-M09-04b) — pátio da abertura: SELECT ... active = true FOR SHARE ANTES de qualquer escrita.
        // Zero linhas (outro tenant OU inativo) ⇒ rejected:"invalid_yard" — nada escrito, sem OS, sem origem.
        if (input.yardId) {
          const yardRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM yards
            WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.yardId}::uuid AND active = true
            FOR SHARE
          `;
          if (yardRows.length === 0) return { created: false, originated: false, rejected: "invalid_yard" };
        }

        // B-REQUISITOS-DE-CRIACAO (J1154-G1) — sem pátio no pedido, vale o padrão ATIVO da unidade; sem nenhum, o pedido é
        // recusado antes de qualquer escrita, com ou sem catálogo. Quem desativa o pátio espera esta transação, e vice-versa.
        let yardId = input.yardId ?? null;
        if (!yardId && input.authorityUnitId) {
          const defaultYard = await tx.$queryRaw<Array<{ id: string }>>`SELECT y.id FROM authority_units u JOIN yards y ON y.tenant_id = u.tenant_id AND y.id = u.default_yard_id WHERE u.tenant_id = ${input.tenantId}::uuid AND u.id = ${input.authorityUnitId}::uuid AND y.active = true FOR SHARE OF y`; // OS-PATIO-CRIA:portal
          yardId = defaultYard[0]?.id ?? null;
        }
        if (!yardId) return { created: false, originated: false, rejected: "yard_unavailable" }; // CHAMADO-PATIO:recusa
        // Sem um único serviço de remoção ligado à custódia, nenhuma OS nasceria: recusado também, em vez de guardado sem ninguém ver.
        if (!input.removalServiceCatalogId) return { created: false, originated: false, rejected: "service_unavailable" }; // CHAMADO-PATIO:servico
        // O chamado anterior da placa cuja OS já terminou, ou que nem tem OS, é encerrado aqui: aberto, ele faria este pedido
        // passar por repetido. Com a OS em andamento ele fica, e o índice único segue decidindo os pedidos simultâneos.
        await tx.$executeRaw`UPDATE authority_removal_requests SET status = CASE WHEN EXISTS (SELECT 1 FROM work_orders o WHERE o.tenant_id = authority_removal_requests.tenant_id AND o.id = authority_removal_requests.work_order_id AND o.status = 'completed') THEN 'DISPATCHED' ELSE 'CANCELLED' END, updated_at = now() WHERE tenant_id = ${input.tenantId}::uuid AND plate = ${input.plate} AND status = 'OPEN' AND NOT EXISTS (SELECT 1 FROM work_orders o WHERE o.tenant_id = authority_removal_requests.tenant_id AND o.id = authority_removal_requests.work_order_id AND o.status NOT IN ('completed', 'cancelled', 'rejected'))`; // CHAMADO-PATIO:encerra

        // INSERT PRIMEIRO: se já houver uma solicitação ABERTA para a placa, a partial-unique dispara 23505 AQUI
        // (antes de qualquer OS ser criada) → a tx inteira aborta. RAW insert (a partial-unique é raw-only).
        const inserted = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO authority_removal_requests
            (tenant_id, credential_id, plate, legal_basis, location_note, address, latitude, longitude,
             tow_type, occurrence_type, city, state, vehicle_quantity, vehicle_detail, authority_unit_id,
             yard_id, status, session_ref, requested_at)
          VALUES (
            ${input.tenantId}::uuid,
            ${input.credentialId}::uuid,
            ${input.plate},
            ${input.legalBasis ?? null},
            ${input.locationNote ?? null},
            ${input.address ?? null},
            ${input.latitude ?? null}::numeric(10,7),
            ${input.longitude ?? null}::numeric(10,7),
            ${input.towType ?? null},
            ${input.occurrenceType ?? null},
            ${input.city ?? null},
            ${input.state ?? null},
            ${input.vehicleQuantity ?? null},
            ${input.vehicleDetail ? JSON.stringify(input.vehicleDetail) : null}::jsonb,
            ${input.authorityUnitId ?? null}::uuid,
            ${yardId /* CHAMADO-PATIO:grava */}::uuid,
            'OPEN',
            ${input.sessionRef ?? null},
            ${input.requestedAt}
          )
          RETURNING id
        `;
        const requestId = inserted[0].id;

        // Origina a OS(open) na MESMA tx (ator SISTEMA), pelo método estreito. A FK composta tenant-first
        // (tenant_id, work_order_id) → work_orders é ligada logo em seguida.
        const workOrder = await originateSystemRemovalWorkOrder(new PrismaWorkOrderRepository(tx), {
          tenantId: input.tenantId,
          plate: input.plate,
          serviceCatalogId: input.removalServiceCatalogId,
          serviceAddress: input.address,
          serviceCity: input.city,
          serviceState: input.state,
          serviceLatitude: input.latitude,
          serviceLongitude: input.longitude,
          occurrenceType: input.occurrenceType,
          removalTowType: input.towType,
          removalRequestedAt: input.requestedAt,
          authorityUnitId: input.authorityUnitId ?? null,
          yardId,
          vehicleDetail: input.vehicleDetail ?? undefined,
          vehicleQuantity: input.vehicleQuantity,
        });
        await tx.$executeRaw`
          UPDATE authority_removal_requests
          SET work_order_id = ${workOrder.id}::uuid, updated_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${requestId}::uuid
        `;
        return { created: true, originated: true, workOrderId: workOrder.id };
      });
    } catch (error) {
      if (isOpenRemovalUniqueViolation(error)) return { created: false, originated: false };
      throw error;
    }
  }
}

export async function createPrismaAuthorityRemovalRepository(): Promise<PrismaAuthorityRemovalRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaAuthorityRemovalRepository(prisma);
}
