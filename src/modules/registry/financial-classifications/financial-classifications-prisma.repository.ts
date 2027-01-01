import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import { buildAuditMetadata } from "../../core-saas/audit/audit-log.metadata.js";
import { FINANCIAL_TITLE_OPEN_STATUSES, type FinancialTitleDirection } from "../../financial-titles/financial-title.types.js";
import type {
  ClassificationSuggestionQuery,
  ClassificationUsageQuery,
  ClassificationUsageRow,
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
  FinancialCategoryKind,
  ListCostCenterInput,
  ListCostCenterResult,
  ListFinancialCategoryInput,
  ListFinancialCategoryResult,
  ProvisionCostCenterInput,
  SuggestedClassification,
  UpdateCostCenterInput,
  UpdateFinancialCategoryInput,
} from "./financial-classifications.types.js";
import { FinancialClassificationError, assertProtectedCostCenterEditable } from "./financial-classifications.types.js";
import { duplicateCategoryError, type CostCenterRepository, type FinancialCategoryRepository } from "./financial-classifications.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaCostCenterRepository implements CostCenterRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateCostCenterInput): Promise<CostCenter> {
    try {
      const record = await this.client.costCenter.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          description: input.description,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapCostCenterRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }

  async list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    const where = buildCostCenterWhere(input);
    const [items, total] = await Promise.all([
      this.client.costCenter.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.costCenter.count({ where }),
    ]);
    return { items: items.map(mapCostCenterRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, id: costCenterId } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, system_key: systemKey } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async findByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
    const record = await this.client.costCenter.findFirst({ where: { tenant_id: tenantId, name } });
    return record ? mapCostCenterRecord(record) : undefined;
  }

  async provision(input: ProvisionCostCenterInput): Promise<CostCenter> {
    try {
      const record = await this.client.costCenter.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          system_key: input.systemKey,
          is_active: true,
          created_by: input.createdBy,
          updated_by: input.createdBy,
        },
      });
      // O wrapper de provisionamento entrega a mesma transação para o centro e sua trilha.
      // Grava a linha direto, sem o serviço que publica eventos: a importação do legado também passa por aqui.
      await this.client.auditLog.create({
        data: {
          tenant_id: input.tenantId,
          actor_user_id: input.createdBy ?? null,
          action: "cost_center.created",
          entity: "cost_center",
          entity_id: record.id,
          metadata: buildAuditMetadata({
            tenantId: input.tenantId,
            actorId: input.createdBy,
            actorType: input.createdBy ? "user" : "system",
            action: "cost_center.created",
            resourceType: "cost_center",
            resourceId: record.id,
            metadata: { provisioned: true },
          }),
        },
      });
      return mapCostCenterRecord(record);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }

  async update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    try {
      const currentRecord = await this.client.costCenter.findFirst({ where: { tenant_id: input.tenantId, id: input.costCenterId } });
      if (!currentRecord) return undefined;
      assertProtectedCostCenterEditable(mapCostCenterRecord(currentRecord), input);
      const updated = await this.client.costCenter.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.costCenterId },
        data: compactRecord({
          name: input.name,
          description: input.description,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapCostCenterRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
      }
      throw error;
    }
  }

  // B-LEG-M12-08b-a (§3, A1) — um centro por linha, com ou sem uso; a soma vem da base de títulos em aberto da
  // organização do ator (openTitleBase). Chamado só dentro de withTenantRls (RlsCostCenterRepository).
  async aggregateUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    const rows = await this.client.$queryRaw<UsageSqlRow[]>(Prisma.sql`
      WITH base AS (${openTitleBase(query, Prisma.raw("cost_center_id"))})
      SELECT cc.id, cc.name, cc.is_active, FALSE AS is_global, ${usageColumns(query)}
        FROM cost_centers cc
        LEFT JOIN base ON base.classification_id = cc.id
       WHERE cc.tenant_id = ${query.tenantId}::uuid
       GROUP BY cc.id, cc.name, cc.is_active
       ORDER BY cc.name, cc.id
    `);
    return rows.map(mapUsageRow);
  }

  // B-LEG-M12-08b-a (§3, MF-08, A3) — centro ATIVO mais usado com a mesma parte; desempate por frequência,
  // uso mais recente e menor id. Só lê.
  async suggestForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
      SELECT cc.id, cc.name
        FROM financial_titles
        JOIN cost_centers cc ON cc.id = financial_titles.cost_center_id AND cc.tenant_id = financial_titles.tenant_id
       WHERE ${Prisma.join(samePartyFilters(query), " AND ")}
         AND cc.is_active
       GROUP BY cc.id, cc.name
       ORDER BY COUNT(*) DESC, MAX(financial_titles.created_at) DESC, cc.id ASC
       LIMIT 1
    `);
    return rows[0] ? { id: rows[0].id, name: rows[0].name } : undefined;
  }
}

export class PrismaFinancialCategoryRepository implements FinancialCategoryRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    try {
      const record = await this.client.financialCategory.create({
        data: {
          tenant_id: input.tenantId ?? null,
          kind: input.kind,
          name: input.name,
          description: input.description,
          is_active: input.isActive ?? true,
          created_by: input.createdBy,
          updated_by: input.updatedBy,
        },
      });
      return mapFinancialCategoryRecord(record);
    } catch (error) {
      // B-LEG-M04-01 — índice único PARCIAL (tenant, kind, name) entre ativos → 409 duplicate_name.
      if (isUniqueViolation(error)) throw duplicateCategoryError();
      throw error;
    }
  }

  async list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    const where = buildFinancialCategoryWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialCategory.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.financialCategory.count({ where }),
    ]);
    return { items: items.map(mapFinancialCategoryRecord), total, limit: input.limit, offset: input.offset };
  }

  async findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    const record = await this.client.financialCategory.findFirst({
      where: { id: financialCategoryId, OR: [{ tenant_id: null }, { tenant_id: tenantId }] },
    });
    return record ? mapFinancialCategoryRecord(record) : undefined;
  }

  async update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    try {
      const updated = await this.client.financialCategory.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.financialCategoryId },
        data: compactRecord({
          name: input.name,
          description: input.description,
          is_active: input.isActive,
          updated_by: input.updatedBy,
        }),
      });
      return updated[0] ? mapFinancialCategoryRecord(updated[0]) : undefined;
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicateCategoryError();
      throw error;
    }
  }

  // B-LEG-M12-08b-a (§3, A1) — origens (kind ORIGEM) visíveis à organização: as dela e as comuns. A origem comum
  // aparece para todas, mas a soma é só dos títulos da organização do ator (a base já é dela).
  async aggregateOriginUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    const rows = await this.client.$queryRaw<UsageSqlRow[]>(Prisma.sql`
      WITH base AS (${openTitleBase(query, Prisma.raw("origin_category_id"))})
      SELECT fc.id, fc.name, fc.is_active, (fc.tenant_id IS NULL) AS is_global, ${usageColumns(query)}
        FROM financial_categories fc
        LEFT JOIN base ON base.classification_id = fc.id
       WHERE fc.kind = 'ORIGEM' AND (fc.tenant_id IS NULL OR fc.tenant_id = ${query.tenantId}::uuid)
       GROUP BY fc.id, fc.name, fc.is_active, fc.tenant_id
       ORDER BY fc.name, fc.id
    `);
    return rows.map(mapUsageRow);
  }

  // B-LEG-M12-08b-a (§3, MF-08, A3) — origem ATIVA de tipo ORIGEM mais usada com a mesma parte. Só lê.
  async suggestOriginForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
      SELECT fc.id, fc.name
        FROM financial_titles
        JOIN financial_categories fc ON fc.id = financial_titles.origin_category_id
       WHERE ${Prisma.join(samePartyFilters(query), " AND ")}
         AND fc.kind = 'ORIGEM' AND fc.is_active
         AND (fc.tenant_id IS NULL OR fc.tenant_id = financial_titles.tenant_id)
       GROUP BY fc.id, fc.name
       ORDER BY COUNT(*) DESC, MAX(financial_titles.created_at) DESC, fc.id ASC
       LIMIT 1
    `);
    return rows[0] ? { id: rows[0].id, name: rows[0].name } : undefined;
  }
}

export class RlsCostCenterRepository implements CostCenterRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateCostCenterInput): Promise<CostCenter> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).create(input));
  }
  list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).list(input));
  }
  findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findById(tenantId, costCenterId));
  }
  findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findBySystemKey(tenantId, systemKey));
  }
  findByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaCostCenterRepository(tx).findByName(tenantId, name));
  }
  provision(input: ProvisionCostCenterInput): Promise<CostCenter> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).provision(input));
  }
  update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaCostCenterRepository(tx).update(input));
  }
  aggregateUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaCostCenterRepository(tx).aggregateUsage(query));
  }
  suggestForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaCostCenterRepository(tx).suggestForParty(query));
  }
}

export class RlsFinancialCategoryRepository implements FinancialCategoryRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    const tenantId = input.tenantId ?? "";
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).create(input));
  }
  list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).list(input));
  }
  findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).findVisibleById(tenantId, financialCategoryId));
  }
  update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).update(input));
  }
  aggregateOriginUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).aggregateOriginUsage(query));
  }
  suggestOriginForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaFinancialCategoryRepository(tx).suggestOriginForParty(query));
  }
}

export async function createPrismaCostCenterRepository(): Promise<RlsCostCenterRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsCostCenterRepository(prisma);
}

export async function createPrismaFinancialCategoryRepository(): Promise<RlsFinancialCategoryRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsFinancialCategoryRepository(prisma);
}

// B-LEG-M12-08b-a (§3) — a BASE do agregado: títulos da organização do ator, sem excluídos, nas situações de
// aberto (pago e cancelado ficam fora) e no conjunto de lados autorizados (VOLTA-823). Saldo em centavos
// exatos (amount − paid_amount − abatement_amount).
// Uma base só para centros e origens: o predicado de organização, a lista de situações e o saldo vivem aqui.
const USAGE_OPEN_STATUSES: readonly string[] = [...FINANCIAL_TITLE_OPEN_STATUSES];

// VOLTA-823 (02a) — helper ÚNICO do recorte por lado, usado pela base do agregado E pelo histórico da
// sugestão. Conjunto vazio = ANY('{}') = nenhuma linha (falha fechado); o repositório não decide autorização.
function titleDirectionsFilter(query: { readonly directions: readonly FinancialTitleDirection[] }): Prisma.Sql {
  return Prisma.sql`financial_titles.direction = ANY(${[...query.directions]}::text[])`;
}

// B-SEG-FINANCEIRO-PATIO (§4.4-1) — o recorte por pátio do título entra nas DUAS bases (uso de centro/origem e
// sugestão). Ausente = organização inteira (não filtra); conjunto vazio = ANY('{}') = nenhuma linha (falha
// fechado), espelhando o recorte por lado do VOLTA-823.
function titleYardsFilter(query: { readonly yardIds?: readonly string[] }): readonly Prisma.Sql[] {
  return query.yardIds === undefined ? [] : [Prisma.sql`financial_titles.yard_id = ANY(${[...query.yardIds]}::uuid[])`];
}

function openTitleBase(query: ClassificationUsageQuery, keyColumn: Prisma.Sql): Prisma.Sql {
  const filters = [
    Prisma.sql`financial_titles.tenant_id = ${query.tenantId}::uuid`,
    Prisma.sql`deleted_at IS NULL`,
    Prisma.sql`status = ANY(${[...USAGE_OPEN_STATUSES]}::text[])`,
    titleDirectionsFilter(query),
    ...titleYardsFilter(query), // recorte uso
  ];
  return Prisma.sql`
    SELECT ${keyColumn} AS classification_id, competencia, created_at, ((amount - paid_amount - abatement_amount) * 100)::bigint AS open_cents
      FROM financial_titles
     WHERE ${keyColumn} IS NOT NULL AND ${Prisma.join(filters, " AND ")}`;
}

// Contagem, soma, último uso e os três meses da série (competência), todos sobre a base.
function usageColumns(query: ClassificationUsageQuery): Prisma.Sql {
  const [first, second, third] = query.months;
  return Prisma.sql`
    COUNT(base.classification_id)::int AS open_title_count,
    COALESCE(SUM(base.open_cents), 0)::bigint::text AS open_amount_cents,
    MAX(base.created_at) AS last_used_at,
    COALESCE(SUM(base.open_cents) FILTER (WHERE base.competencia = ${first}), 0)::bigint::text AS month0_cents,
    COALESCE(SUM(base.open_cents) FILTER (WHERE base.competencia = ${second}), 0)::bigint::text AS month1_cents,
    COALESCE(SUM(base.open_cents) FILTER (WHERE base.competencia = ${third}), 0)::bigint::text AS month2_cents`;
}

// Histórico da MESMA parte (party_type + party_id; nunca o nome) na organização, sem excluídos.
function samePartyFilters(query: ClassificationSuggestionQuery): Prisma.Sql[] {
  return [
    Prisma.sql`financial_titles.tenant_id = ${query.tenantId}::uuid AND financial_titles.deleted_at IS NULL`,
    Prisma.sql`financial_titles.party_type = ${query.partyType}`,
    Prisma.sql`financial_titles.party_id = ${query.partyId}::uuid`,
    titleDirectionsFilter(query),
    ...titleYardsFilter(query), // recorte uso
  ];
}

type UsageSqlRow = {
  readonly id: string;
  readonly name: string;
  readonly is_active: boolean;
  readonly is_global: boolean;
  readonly open_title_count: number;
  readonly open_amount_cents: string;
  readonly last_used_at: Date | null;
  readonly month0_cents: string;
  readonly month1_cents: string;
  readonly month2_cents: string;
};

function mapUsageRow(row: UsageSqlRow): ClassificationUsageRow {
  return {
    id: row.id,
    name: row.name,
    isActive: row.is_active,
    isGlobal: row.is_global,
    openTitleCount: Number(row.open_title_count),
    // VOLTA-823 — o texto exato do banco (bigint::text) vai intacto até o JSON; proibido Number/parseInt
    // sobre centavos agregados (a soma pode passar de Number.MAX_SAFE_INTEGER).
    openAmountCents: row.open_amount_cents,
    lastUsedAt: row.last_used_at ?? undefined,
    monthlyOpenAmountCents: [row.month0_cents, row.month1_cents, row.month2_cents],
  };
}

function buildCostCenterWhere(input: ListCostCenterInput): Prisma.CostCenterWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.search
      ? { OR: [{ name: { contains: input.search, mode: "insensitive" } }, { description: { contains: input.search, mode: "insensitive" } }] }
      : {}),
  };
}

function buildFinancialCategoryWhere(input: ListFinancialCategoryInput): Prisma.FinancialCategoryWhereInput {
  const scope: Prisma.FinancialCategoryWhereInput = { OR: [{ tenant_id: null }, { tenant_id: input.tenantId }] };
  const filters: Prisma.FinancialCategoryWhereInput[] = [];
  if (input.kind !== undefined) filters.push({ kind: input.kind });
  if (input.isActive !== undefined) filters.push({ is_active: input.isActive });
  if (input.search) {
    filters.push({
      OR: [{ name: { contains: input.search, mode: "insensitive" } }, { description: { contains: input.search, mode: "insensitive" } }],
    });
  }
  return { AND: [scope, ...filters] };
}

function mapCostCenterRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly system_key: string | null;
  readonly description: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): CostCenter {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    systemKey: record.system_key ?? undefined,
    description: record.description ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function mapFinancialCategoryRecord(record: {
  readonly id: string;
  readonly tenant_id: string | null;
  readonly kind: string;
  readonly name: string;
  readonly description: string | null;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FinancialCategory {
  return {
    id: record.id,
    tenantId: record.tenant_id ?? undefined,
    kind: record.kind as FinancialCategoryKind,
    name: record.name,
    description: record.description ?? undefined,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}