import { randomUUID } from "node:crypto";

import { FINANCIAL_TITLE_OPEN_STATUSES, type FinancialTitle } from "../../financial-titles/financial-title.types.js";
import { titleOpenBalanceCents } from "../../financial-titles/financial-title.dto.js";
import type {
  ClassificationSuggestionQuery,
  ClassificationUsageQuery,
  ClassificationUsageRow,
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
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

export interface CostCenterRepository {
  create(input: CreateCostCenterInput): Promise<CostCenter>;
  list(input: ListCostCenterInput): Promise<ListCostCenterResult>;
  findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined>;
  findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined>;
  findByName(tenantId: string, name: string): Promise<CostCenter | undefined>;
  provision(input: ProvisionCostCenterInput): Promise<CostCenter>;
  update(input: UpdateCostCenterInput): Promise<CostCenter | undefined>;
  // B-LEG-M12-08b-a — leitura agregada dos centros da organização sobre os títulos em aberto (§3).
  aggregateUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]>;
  // B-LEG-M12-08b-a — centro ativo mais usado com a mesma parte (party_type + party_id); só lê.
  suggestForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined>;
  reset?(): void;
}

export interface FinancialCategoryRepository {
  create(input: CreateFinancialCategoryInput): Promise<FinancialCategory>;
  list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult>;
  findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined>;
  update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined>;
  // B-LEG-M12-08b-a — leitura agregada das ORIGENS (kind ORIGEM, da organização e comuns) sobre os títulos em
  // aberto DA organização do ator: a origem comum aparece para todos, mas a soma é só da organização.
  aggregateOriginUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]>;
  // B-LEG-M12-08b-a — origem ativa (kind ORIGEM) mais usada com a mesma parte; só lê.
  suggestOriginForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined>;
  reset?(): void;
}

// B-LEG-M12-08b-a — no modo memória os títulos moram no repositório em memória do módulo de títulos. O import
// é tardio porque o módulo de títulos já importa este (o resolver de classificação em memória).
export type ClassificationTitleSource = (tenantId: string) => Promise<readonly FinancialTitle[]>;

async function memoryTitleSource(tenantId: string): Promise<readonly FinancialTitle[]> {
  const { getMemoryFinancialTitleRepositoryForTests } = await import("../../financial-titles/financial-title.service.js");
  const page = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, includeDeleted: false, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
  return page.items;
}

// O MESMO predicado da base do SQL (financial-classifications-prisma.repository.ts): organização do ator, sem
// excluídos, situações de aberto, o conjunto de lados autorizados (VOLTA-823; vazio falha fechado) e o recorte
// por pátio do título (B-SEG-FINANCEIRO-PATIO; ausente = organização, vazio falha fechado).
function isOpenUsageTitle(title: FinancialTitle, query: ClassificationUsageQuery): boolean {
  return (
    title.tenantId === query.tenantId &&
    title.deletedAt == null &&
    (FINANCIAL_TITLE_OPEN_STATUSES as readonly string[]).includes(title.status) &&
    (query.directions as readonly string[]).includes(title.direction) &&
    matchesYard(title, query.yardIds)
  );
}

function matchesYard(title: FinancialTitle, yardIds: readonly string[] | undefined): boolean {
  return yardIds === undefined || (title.yardId !== undefined && (yardIds as readonly string[]).indexOf(title.yardId) !== -1);
}

// VOLTA-823 — cada valor individual ainda cabe no inteiro seguro (Decimal(12,2)); a conversão para BigInt
// é por título, e a SOMA acumula em bigint para não perder centavo no agregado. Saldo pela MESMA função do
// recorte (titleOpenBalanceCents): valor − pago − abatimento.
function openCents(title: FinancialTitle): bigint {
  return BigInt(titleOpenBalanceCents(title));
}

function usageRow(
  classification: { readonly id: string; readonly name: string; readonly isActive: boolean; readonly isGlobal: boolean },
  titles: readonly FinancialTitle[],
  months: ClassificationUsageQuery["months"],
): ClassificationUsageRow {
  let lastUsedAt: Date | undefined;
  for (const title of titles) {
    if (lastUsedAt === undefined || title.createdAt.getTime() > lastUsedAt.getTime()) lastUsedAt = title.createdAt;
  }
  const monthly = months.map((month) => titles.filter((title) => title.competencia === month).reduce((sum, title) => sum + openCents(title), 0n));
  return {
    ...classification,
    openTitleCount: titles.length,
    openAmountCents: titles.reduce((sum, title) => sum + openCents(title), 0n).toString(),
    lastUsedAt,
    monthlyOpenAmountCents: [(monthly[0] ?? 0n).toString(), (monthly[1] ?? 0n).toString(), (monthly[2] ?? 0n).toString()],
  };
}

function compareUsageRows(left: ClassificationUsageRow, right: ClassificationUsageRow): number {
  if (left.name !== right.name) return left.name < right.name ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

// Histórico da MESMA parte (party_type + party_id; nunca o nome), sem excluídos, em qualquer situação, com o
// recorte por pátio do título (B-SEG-FINANCEIRO-PATIO; ausente = organização, vazio falha fechado).
function isSamePartyTitle(title: FinancialTitle, query: ClassificationSuggestionQuery): boolean {
  return (
    title.tenantId === query.tenantId &&
    title.deletedAt == null &&
    title.partyType === query.partyType &&
    title.partyId === query.partyId &&
    (query.directions as readonly string[]).includes(title.direction) &&
    matchesYard(title, query.yardIds)
  );
}

// Desempate do §3: frequência, depois uso mais recente, depois o menor id.
export function pickMostUsedClassification(uses: readonly { readonly id: string; readonly usedAt: Date }[]): string | undefined {
  const tally = new Map<string, { count: number; lastUsedAt: number }>();
  for (const use of uses) {
    const current = tally.get(use.id) ?? { count: 0, lastUsedAt: Number.NEGATIVE_INFINITY };
    tally.set(use.id, { count: current.count + 1, lastUsedAt: Math.max(current.lastUsedAt, use.usedAt.getTime()) });
  }
  const ranked = [...tally.entries()].sort(([leftId, left], [rightId, right]) => {
    if (left.count !== right.count) return right.count - left.count;
    if (left.lastUsedAt !== right.lastUsedAt) return right.lastUsedAt - left.lastUsedAt;
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  return ranked[0]?.[0];
}

export class InMemoryCostCenterRepository implements CostCenterRepository {
  private readonly costCenters = new Map<string, CostCenter>();

  constructor(private readonly titleSource: ClassificationTitleSource = memoryTitleSource) {}

  async create(input: CreateCostCenterInput): Promise<CostCenter> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
    }
    const now = new Date();
    const item: CostCenter = { ...input, id: randomUUID(), isActive: input.isActive ?? true, createdAt: now, updatedAt: now };
    this.costCenters.set(item.id, item);
    return item;
  }

  async list(input: ListCostCenterInput): Promise<ListCostCenterResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => matchesSearch(item.name, item.description, input.search));
    return { items: filtered.slice(input.offset, input.offset + input.limit), total: filtered.length, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, costCenterId: string): Promise<CostCenter | undefined> {
    const item = this.costCenters.get(costCenterId);
    return item?.tenantId === tenantId ? item : undefined;
  }

  async findBySystemKey(tenantId: string, systemKey: string): Promise<CostCenter | undefined> {
    return [...this.costCenters.values()].find((item) => item.tenantId === tenantId && item.systemKey === systemKey);
  }

  async findByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
    return [...this.costCenters.values()].find((item) => item.tenantId === tenantId && item.name === name);
  }

  async provision(input: ProvisionCostCenterInput): Promise<CostCenter> {
    if (this.hasName(input.tenantId, input.name)) {
      throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
    }
    const now = new Date();
    const item: CostCenter = {
      tenantId: input.tenantId,
      name: input.name,
      systemKey: input.systemKey,
      isActive: true,
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    this.costCenters.set(item.id, item);
    return item;
  }

  async update(input: UpdateCostCenterInput): Promise<CostCenter | undefined> {
    const current = await this.findById(input.tenantId, input.costCenterId);
    if (!current) return undefined;
    assertProtectedCostCenterEditable(current, input);
    if (input.name !== undefined && input.name !== current.name && this.hasName(input.tenantId, input.name)) {
      throw new FinancialClassificationError(409, "COST_CENTER_CONFLICT", "duplicate_name", "A cost center with this name already exists.");
    }
    const updated: CostCenter = { ...current, ...definedFields(input), updatedAt: new Date() };
    this.costCenters.set(updated.id, updated);
    return updated;
  }

  async aggregateUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    const titles = (await this.titleSource(query.tenantId)).filter((title) => isOpenUsageTitle(title, query));
    return [...this.costCenters.values()]
      .filter((item) => item.tenantId === query.tenantId)
      .map((item) =>
        usageRow(
          { id: item.id, name: item.name, isActive: item.isActive, isGlobal: false },
          titles.filter((title) => title.costCenterId === item.id),
          query.months,
        ),
      )
      .sort(compareUsageRows);
  }

  async suggestForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    const titles = (await this.titleSource(query.tenantId)).filter((title) => isSamePartyTitle(title, query));
    const uses = titles.flatMap((title) => {
      const item = title.costCenterId === undefined ? undefined : this.costCenters.get(title.costCenterId);
      return item !== undefined && item.tenantId === query.tenantId && item.isActive ? [{ id: item.id, usedAt: title.createdAt }] : [];
    });
    const id = pickMostUsedClassification(uses);
    const item = id === undefined ? undefined : this.costCenters.get(id);
    return item === undefined ? undefined : { id: item.id, name: item.name };
  }

  reset(): void {
    this.costCenters.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.costCenters.values()].some((item) => item.tenantId === tenantId && item.name === name);
  }

  private sorted(): CostCenter[] {
    return [...this.costCenters.values()].sort((l, r) => r.createdAt.getTime() - l.createdAt.getTime());
  }
}

// B-LEG-M04-01 — unicidade PARCIAL por organização entre ATIVOS (tenant_id, kind, name). Espelha o índice
// financial_categories_tenant_kind_name_active_key (WHERE is_active=true AND tenant_id IS NOT NULL). O
// catálogo global (tenantId undefined) fica fora da regra — sua carga é do M14/plataforma.
export function duplicateCategoryError(): FinancialClassificationError {
  return new FinancialClassificationError(
    409,
    "FINANCIAL_CATEGORY_CONFLICT",
    "duplicate_name",
    "An active financial category with this name and kind already exists for this organization.",
  );
}

export class InMemoryFinancialCategoryRepository implements FinancialCategoryRepository {
  private readonly categories = new Map<string, FinancialCategory>();

  constructor(private readonly titleSource: ClassificationTitleSource = memoryTitleSource) {}

  async create(input: CreateFinancialCategoryInput): Promise<FinancialCategory> {
    const isActive = input.isActive ?? true;
    if (input.tenantId !== undefined && isActive && this.hasActiveName(input.tenantId, input.kind, input.name)) {
      throw duplicateCategoryError();
    }
    const now = new Date();
    const item: FinancialCategory = { ...input, id: randomUUID(), isActive, createdAt: now, updatedAt: now };
    this.categories.set(item.id, item);
    return item;
  }

  async list(input: ListFinancialCategoryInput): Promise<ListFinancialCategoryResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === undefined || item.tenantId === input.tenantId)
      .filter((item) => input.kind === undefined || item.kind === input.kind)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => matchesSearch(item.name, item.description, input.search));
    return { items: filtered.slice(input.offset, input.offset + input.limit), total: filtered.length, limit: input.limit, offset: input.offset };
  }

  async findVisibleById(tenantId: string, financialCategoryId: string): Promise<FinancialCategory | undefined> {
    const item = this.categories.get(financialCategoryId);
    if (!item) return undefined;
    return item.tenantId === undefined || item.tenantId === tenantId ? item : undefined;
  }

  async update(input: UpdateFinancialCategoryInput): Promise<FinancialCategory | undefined> {
    const current = await this.findVisibleById(input.tenantId, input.financialCategoryId);
    // Global (tenantId undefined) nunca casa com input.tenantId → devolve undefined (404 no serviço).
    if (!current || current.tenantId === undefined) return undefined;
    // Unicidade parcial: renomear OU reativar colide só com OUTRA categoria ATIVA do mesmo kind/nome.
    const nextName = input.name ?? current.name;
    const nextActive = input.isActive ?? current.isActive;
    if (nextActive && this.hasActiveName(current.tenantId, current.kind, nextName, current.id)) {
      throw duplicateCategoryError();
    }
    const updated: FinancialCategory = { ...current, ...definedFields(input), updatedAt: new Date() };
    this.categories.set(updated.id, updated);
    return updated;
  }

  async aggregateOriginUsage(query: ClassificationUsageQuery): Promise<readonly ClassificationUsageRow[]> {
    const titles = (await this.titleSource(query.tenantId)).filter((title) => isOpenUsageTitle(title, query));
    return [...this.categories.values()]
      .filter((item) => item.kind === "ORIGEM" && (item.tenantId === undefined || item.tenantId === query.tenantId))
      .map((item) =>
        usageRow(
          { id: item.id, name: item.name, isActive: item.isActive, isGlobal: item.tenantId === undefined },
          titles.filter((title) => title.originCategoryId === item.id),
          query.months,
        ),
      )
      .sort(compareUsageRows);
  }

  async suggestOriginForParty(query: ClassificationSuggestionQuery): Promise<SuggestedClassification | undefined> {
    const titles = (await this.titleSource(query.tenantId)).filter((title) => isSamePartyTitle(title, query));
    const uses = titles.flatMap((title) => {
      const item = title.originCategoryId === undefined ? undefined : this.categories.get(title.originCategoryId);
      const visible = item !== undefined && (item.tenantId === undefined || item.tenantId === query.tenantId);
      return visible && item.kind === "ORIGEM" && item.isActive ? [{ id: item.id, usedAt: title.createdAt }] : [];
    });
    const id = pickMostUsedClassification(uses);
    const item = id === undefined ? undefined : this.categories.get(id);
    return item === undefined ? undefined : { id: item.id, name: item.name };
  }

  reset(): void {
    this.categories.clear();
  }

  private hasActiveName(tenantId: string, kind: string, name: string, excludeId?: string): boolean {
    return [...this.categories.values()].some(
      (item) => item.tenantId === tenantId && item.kind === kind && item.name === name && item.isActive && item.id !== excludeId,
    );
  }

  private sorted(): FinancialCategory[] {
    return [...this.categories.values()].sort((l, r) => r.createdAt.getTime() - l.createdAt.getTime());
  }
}

function matchesSearch(name: string, description: string | undefined, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [name, description].filter(Boolean).some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}