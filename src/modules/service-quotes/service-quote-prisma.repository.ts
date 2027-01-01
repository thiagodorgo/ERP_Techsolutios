import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { quoteScopeLateralJoins, quoteVisibleSql } from "../financial-entries/financial-yard-scope-sql.js";
import type {
  ServiceQuote,
  ServiceQuoteApprovalResult,
  CreateServiceQuoteInput,
  ListServiceQuoteInput,
  ListServiceQuoteResult,
  QuoteCompletenessInput,
  UpdateServiceQuoteInput,
} from "./service-quote.types.js";
import { ServiceQuoteError } from "./service-quote.types.js";
import type { ApproveWithWorkOrderInput, ConfirmQuoteYard, CreateWorkOrderInScope, RejectServiceQuoteInput, ServiceQuoteRepository } from "./service-quote.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaServiceQuoteRepository implements ServiceQuoteRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateServiceQuoteInput): Promise<ServiceQuote> {
    try {
      const quote = await this.client.serviceQuote.create({
        data: {
          tenant_id: input.tenantId,
          ...quoteFieldColumns(input),
          client_action_id: input.clientActionId,
          client_action_hash: input.clientActionHash,
          work_order_id: input.workOrderId ?? null,
          customer_id: input.customerId ?? null,
          service_catalog_id: input.serviceCatalogId,
          source_tariff_id: input.sourceTariffId ?? null,
          source_price_table_id: input.sourcePriceTableId ?? null,
          frozen_unit_price: input.frozenUnitPrice,
          frozen_currency: input.frozenCurrency,
          quantity: input.quantity,
          frozen_total: input.frozenTotal,
          frozen_at: input.frozenAt,
          price_source: input.priceSource,
          status: input.status,
          is_active: input.isActive ?? true,
          notes: input.notes ?? null,
          number: input.number ?? null,
          issued_at: input.issuedAt ?? null,
          valid_until: input.validUntil ?? null,
          created_work_order_id: input.createdWorkOrderId ?? null,
          share_token: input.shareToken ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapServiceQuoteRecord(quote);
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async list(input: ListServiceQuoteInput): Promise<ListServiceQuoteResult> {
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2) — a lista para quem é restrito a pátio é SQL cru: o recorte precisa juntar a
    // custódia e a unidade da OS. O total usa o mesmo predicado e continua disponível numa página vazia. Sem recorte
    // (organização inteira ou memória), o caminho de hoje fica intocado.
    if (input.visibleTo !== undefined) {
      return this.listScoped(input);
    }
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.serviceQuote.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.serviceQuote.count({ where }),
    ]);
    return { items: items.map(mapServiceQuoteRecord), total, limit: input.limit, offset: input.offset };
  }

  private async listScoped(input: ListServiceQuoteInput): Promise<ListServiceQuoteResult> {
    const filters: Prisma.Sql[] = [Prisma.sql`q.tenant_id = ${input.tenantId}::uuid`];
    if (input.workOrderId !== undefined) filters.push(Prisma.sql`q.work_order_id = ${input.workOrderId}::uuid`);
    if (input.status !== undefined) filters.push(Prisma.sql`q.status = ${input.status}`);
    if (input.isActive !== undefined) filters.push(Prisma.sql`q.is_active = ${input.isActive}`);
    if (input.search) {
      filters.push(
        Prisma.sql`(q.notes ILIKE ${`%${input.search}%`} OR q.status ILIKE ${`%${input.search}%`} OR q.price_source ILIKE ${`%${input.search}%`})`,
      );
    }
    if (input.visibleTo !== undefined) filters.push(quoteVisibleSql(input.visibleTo)); // recorte lista
    type ScopedRow = { readonly row_total: number } & (ServiceQuoteRecord | { readonly id: null });
    const rows = await this.client.$queryRaw<ScopedRow[]>`
      WITH matching AS (
        SELECT q.*
          FROM service_quotes q
          ${quoteScopeLateralJoins()}
         WHERE ${Prisma.join(filters, " AND ")}
      ), page AS (
        SELECT * FROM matching ORDER BY created_at DESC, id DESC
        LIMIT ${input.limit} OFFSET ${input.offset}
      )
      SELECT page.*, totals.row_total
        FROM (SELECT COUNT(*)::int AS row_total FROM matching) totals
        LEFT JOIN page ON true
       ORDER BY page.created_at DESC, page.id DESC
    `;
    const items = rows.flatMap((row) => row.id === null ? [] : [mapServiceQuoteRecord(row)]);
    return { items, total: rows[0]?.row_total ?? 0, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, serviceQuoteId: string): Promise<ServiceQuote | undefined> {
    const quote = await this.client.serviceQuote.findFirst({ where: { tenant_id: tenantId, id: serviceQuoteId } });
    return quote ? mapServiceQuoteRecord(quote) : undefined;
  }

  // CAS no banco: UPDATE ... WHERE status='draft' AND created_work_order_id IS NULL. A cláusula WHERE é
  // a guarda atômica — sob concorrência estrita só UMA transação afeta a linha; as demais recebem 0 e
  // retornam undefined (→ 409, sem criar OS). Fecha a janela TOCTOU do approve (condição critico J-Ω3F-4B).
  async claimForApproval(tenantId: string, serviceQuoteId: string, expectedVersion: number): Promise<ServiceQuote | undefined> {
    const rows = await this.client.serviceQuote.updateManyAndReturn({
      where: { tenant_id: tenantId, id: serviceQuoteId, status: "draft", version: expectedVersion, created_work_order_id: null },
      data: { status: "approved", version: expectedVersion + 1, updated_at: new Date() },
    });
    return rows[0] ? mapServiceQuoteRecord(rows[0]) : undefined;
  }

  // B-O6R-09 · fatia 6 — o vínculo condicional, preso ao `tx` da aprovação: só o orçamento ainda `approved` e sem OS
  // recebe o id. Zero linhas LANÇA, dentro da transação, e o rollback leva a reserva e a OS junto.
  async linkCreatedWorkOrder(tenantId: string, serviceQuoteId: string, workOrderId: string, updatedBy: string): Promise<ServiceQuote> {
    const rows = await this.client.serviceQuote.updateManyAndReturn({
      where: { tenant_id: tenantId, id: serviceQuoteId, status: "approved", created_work_order_id: null },
      data: { created_work_order_id: workOrderId, updated_by: updatedBy, updated_at: new Date() },
    });
    if (!rows[0]) {
      throw new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "quote_link_lost", "The quote changed while it was being approved.");
    }
    return mapServiceQuoteRecord(rows[0]);
  }

  // O cru não abre transação: a aprovação atômica é do envoltório Rls, que tem o `tx`.
  async approveWithWorkOrder(): Promise<ServiceQuoteApprovalResult> {
    throw new Error("approveWithWorkOrder precisa da transação do RlsPrismaServiceQuoteRepository.");
  }

  async findByClientActionId(tenantId: string, createdBy: string, clientActionId: string): Promise<ServiceQuote | undefined> {
    const quote = await this.client.serviceQuote.findFirst({
      where: { tenant_id: tenantId, created_by: createdBy, client_action_id: clientActionId },
    });
    return quote ? mapServiceQuoteRecord(quote) : undefined;
  }

  async setShareToken(tenantId: string, serviceQuoteId: string, token: string): Promise<ServiceQuote | undefined> {
    const rows = await this.client.serviceQuote.updateManyAndReturn({
      where: { tenant_id: tenantId, id: serviceQuoteId, share_token: null, status: { not: "void" } },
      data: { share_token: token },
    });
    return rows[0] ? mapServiceQuoteRecord(rows[0]) : undefined;
  }

  reject(input: RejectServiceQuoteInput): Promise<ServiceQuote | undefined> {
    return this.update({ ...input, expectedStatus: "draft", status: "rejected" });
  }

  async update(input: UpdateServiceQuoteInput): Promise<ServiceQuote | undefined> {
    try {
      const updated = await this.client.serviceQuote.updateManyAndReturn({
        where: {
          tenant_id: input.tenantId, id: input.serviceQuoteId,
          status: input.expectedStatus, version: input.expectedVersion,
          ...(input.status === "rejected" ? { created_work_order_id: null } : {}),
        },
        data: compactRecord({
          ...(input.fields ? quoteFieldColumns(input.fields) : {}),
          version: { increment: 1 },
          quantity: input.quantity,
          frozen_total: input.frozenTotal,
          notes: nullable(input.notes),
          status: input.status,
          is_active: input.isActive,
          number: nullable(input.number),
          issued_at: input.issuedAt,
          valid_until: input.validUntil,
          created_work_order_id: input.createdWorkOrderId,
          rejection_reason: input.rejectionReason,
          rejected_at: input.rejectedAt,
          rejected_by: input.rejectedAt ? input.updatedBy : undefined,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapServiceQuoteRecord(updated[0]) : undefined;
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }
}

export class RlsPrismaServiceQuoteRepository implements ServiceQuoteRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateServiceQuoteInput, confirmYard?: ConfirmQuoteYard): Promise<ServiceQuote> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      if (confirmYard) {
        await confirmYard(tx); // ORC-COMPLETO:patio-criar
      }
      return new PrismaServiceQuoteRepository(tx).create(input);
    });
  }

  list(input: ListServiceQuoteInput): Promise<ListServiceQuoteResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaServiceQuoteRepository(tx).list(input));
  }

  findById(tenantId: string, serviceQuoteId: string): Promise<ServiceQuote | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaServiceQuoteRepository(tx).findById(tenantId, serviceQuoteId));
  }

  update(input: UpdateServiceQuoteInput, confirmYard?: ConfirmQuoteYard): Promise<ServiceQuote | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      if (confirmYard) {
        await confirmYard(tx); // ORC-COMPLETO:patio-completar
      }
      return new PrismaServiceQuoteRepository(tx).update(input);
    });
  }

  findByClientActionId(tenantId: string, createdBy: string, clientActionId: string): Promise<ServiceQuote | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaServiceQuoteRepository(tx).findByClientActionId(tenantId, createdBy, clientActionId));
  }

  setShareToken(tenantId: string, serviceQuoteId: string, token: string): Promise<ServiceQuote | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaServiceQuoteRepository(tx).setShareToken(tenantId, serviceQuoteId, token));
  }

  reject(input: RejectServiceQuoteInput): Promise<ServiceQuote | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaServiceQuoteRepository(tx).reject(input));
  }

  // B-O6R-09 · fatia 6 (item fundido pelo dono, `D-PORTAO-3-RECOMENDACOES-1111` Q1 (c); emenda 1 §1.4) — UMA transação,
  // com o GUC da organização: o CAS da reserva, as escritas da OS (pelo `tx`, via o escopo) e o vínculo. Dentro dela só
  // há escritas pelo `tx` (as leituras de validação vieram antes, no `prepareCreate`): nada pede uma 2ª conexão. O
  // perdedor de uma corrida espera o lock da linha no CAS; se o vencedor fez commit, a reavaliação dá zero linhas.
  approveWithWorkOrder(
    input: ApproveWithWorkOrderInput,
    createWorkOrder: CreateWorkOrderInScope,
  ): Promise<ServiceQuoteApprovalResult> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const repo = new PrismaServiceQuoteRepository(tx);
      const claimed = await repo.claimForApproval(input.tenantId, input.serviceQuoteId, input.expectedVersion);
      if (!claimed) return { kind: "not_claimed" } as const;
      const workOrder = await createWorkOrder({ kind: "prisma", tx });
      const linked = await repo.linkCreatedWorkOrder(input.tenantId, input.serviceQuoteId, workOrder.id, input.updatedBy);
      return { kind: "approved", quote: linked, workOrderId: workOrder.id } as const;
    });
  }
}

export async function createPrismaServiceQuoteRepository(): Promise<RlsPrismaServiceQuoteRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaServiceQuoteRepository(prisma);
}

function buildWhere(input: ListServiceQuoteInput): Prisma.ServiceQuoteWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.workOrderId !== undefined ? { work_order_id: input.workOrderId } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? {
          OR: [
            { notes: { contains: input.search, mode: "insensitive" } },
            { status: { contains: input.search, mode: "insensitive" } },
            { price_source: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function quoteFieldColumns(input: QuoteCompletenessInput) {
  return {
    vehicle_plate: input.vehiclePlate ?? null,
    vehicle_model: input.vehicleModel ?? null,
    vehicle_color: input.vehicleColor ?? null,
    owner_name: input.ownerName ?? null,
    yard_id: input.yardId ?? null,
    service_address: input.serviceAddress ?? null,
    service_city: input.serviceCity ?? null,
    service_state: input.serviceState ?? null,
    service_zip_code: input.serviceZipCode ?? null,
    service_latitude: input.serviceLatitude ?? null,
    service_longitude: input.serviceLongitude ?? null,
    destination_address: input.destinationAddress ?? null,
    destination_city: input.destinationCity ?? null,
    destination_state: input.destinationState ?? null,
    destination_zip_code: input.destinationZipCode ?? null,
    destination_latitude: input.destinationLatitude ?? null,
    destination_longitude: input.destinationLongitude ?? null,
    activation_mode: input.activationMode ?? null,
  };
}

// O registro cru da tabela, como o $queryRaw devolve (a forma que mapServiceQuoteRecord lê).
type ServiceQuoteRecord = Parameters<typeof mapServiceQuoteRecord>[0];

function mapServiceQuoteRecord(record: {
  readonly id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly owner_name: string | null;
  readonly yard_id: string | null;
  readonly service_address: string | null;
  readonly service_city: string | null;
  readonly service_state: string | null;
  readonly service_zip_code: string | null;
  readonly service_latitude: Prisma.Decimal | null;
  readonly service_longitude: Prisma.Decimal | null;
  readonly destination_address: string | null;
  readonly destination_city: string | null;
  readonly destination_state: string | null;
  readonly destination_zip_code: string | null;
  readonly destination_latitude: Prisma.Decimal | null;
  readonly destination_longitude: Prisma.Decimal | null;
  readonly activation_mode: string | null;
  readonly version: number;
  readonly client_action_id: string | null;
  readonly client_action_hash: string | null;
  readonly rejection_reason: string | null;
  readonly rejected_at: Date | null;
  readonly rejected_by: string | null;
  readonly tenant_id: string;
  readonly work_order_id: string | null;
  readonly customer_id: string | null;
  readonly service_catalog_id: string;
  readonly source_tariff_id: string | null;
  readonly source_price_table_id: string | null;
  readonly frozen_unit_price: Prisma.Decimal;
  readonly frozen_currency: string;
  readonly quantity: Prisma.Decimal;
  readonly frozen_total: Prisma.Decimal;
  readonly frozen_at: Date;
  readonly price_source: string;
  readonly status: string;
  readonly is_active: boolean;
  readonly notes: string | null;
  readonly number: string | null;
  readonly issued_at: Date | null;
  readonly valid_until: Date | null;
  readonly created_work_order_id: string | null;
  readonly share_token: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): ServiceQuote {
  return {
    id: record.id,
    vehiclePlate: record.vehicle_plate ?? undefined,
    vehicleModel: record.vehicle_model ?? undefined,
    vehicleColor: record.vehicle_color ?? undefined,
    ownerName: record.owner_name ?? undefined,
    yardId: record.yard_id ?? undefined,
    serviceAddress: record.service_address ?? undefined,
    serviceCity: record.service_city ?? undefined,
    serviceState: record.service_state ?? undefined,
    serviceZipCode: record.service_zip_code ?? undefined,
    serviceLatitude: record.service_latitude === null ? undefined : Number(record.service_latitude),
    serviceLongitude: record.service_longitude === null ? undefined : Number(record.service_longitude),
    destinationAddress: record.destination_address ?? undefined,
    destinationCity: record.destination_city ?? undefined,
    destinationState: record.destination_state ?? undefined,
    destinationZipCode: record.destination_zip_code ?? undefined,
    destinationLatitude: record.destination_latitude === null ? undefined : Number(record.destination_latitude),
    destinationLongitude: record.destination_longitude === null ? undefined : Number(record.destination_longitude),
    activationMode: record.activation_mode ?? undefined,
    version: record.version,
    clientActionId: record.client_action_id ?? undefined,
    clientActionHash: record.client_action_hash ?? undefined,
    rejectionReason: record.rejection_reason ?? undefined,
    rejectedAt: record.rejected_at ?? undefined,
    rejectedBy: record.rejected_by ?? undefined,
    tenantId: record.tenant_id,
    workOrderId: record.work_order_id ?? undefined,
    customerId: record.customer_id ?? undefined,
    serviceCatalogId: record.service_catalog_id,
    sourceTariffId: record.source_tariff_id ?? undefined,
    sourcePriceTableId: record.source_price_table_id ?? undefined,
    frozenUnitPrice: Number(record.frozen_unit_price),
    frozenCurrency: record.frozen_currency,
    quantity: Number(record.quantity),
    frozenTotal: Number(record.frozen_total),
    frozenAt: record.frozen_at,
    priceSource: record.price_source,
    status: record.status,
    isActive: record.is_active,
    notes: record.notes ?? undefined,
    number: record.number ?? undefined,
    issuedAt: record.issued_at ?? undefined,
    validUntil: record.valid_until ?? undefined,
    createdWorkOrderId: record.created_work_order_id ?? undefined,
    shareToken: record.share_token ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// P2002 (índice único parcial da chave natural ativa) → 409 duplicate_quote_for_service.
// P2003 (FK inválida — work_order/customer/service_catalog/tariff/price_table inexistente ou de
// outro tenant) → 400 com a referência específica.
function translatePersistenceError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    return new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "duplicate_quote_for_service", "An active quote already exists for this work order and service.");
  }
  if (isPrismaError(error, "P2003")) {
    const target = foreignKeyTarget(error);
    if (target.includes("work_order")) {
      return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_work_order_reference", "The referenced work order does not exist for this tenant.");
    }
    if (target.includes("service_catalog")) {
      return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_service_reference", "The referenced service does not exist for this tenant.");
    }
    if (target.includes("customer")) {
      return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_customer_reference", "The referenced customer does not exist for this tenant.");
    }
    if (target.includes("tariff")) {
      return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_tariff_reference", "The referenced tariff does not exist for this tenant.");
    }
    if (target.includes("price_table")) {
      return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_price_table_reference", "The referenced price table does not exist for this tenant.");
    }
    return new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_reference", "A referenced record does not exist for this tenant.");
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function foreignKeyTarget(error: unknown): string {
  const meta = (error as { readonly meta?: Record<string, unknown> }).meta ?? {};
  return Object.values(meta).map((value) => String(value)).join(" ").toLowerCase();
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
