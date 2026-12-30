import { deriveCompetencia } from "../../../config/business-time.js";
import { env } from "../../../config/env.js";
import { type FinancialYardAccess } from "../../financial-entries/financial-entry.repository.js";
import { financialYardSlice } from "../../financial-entries/financial-yard-scope.js";
import { allowedTitleDirections, canActOnTitle, directionForbiddenError } from "../../financial-titles/financial-title.access.js";
import { FINANCIAL_TITLE_DIRECTIONS, type FinancialTitleDirection } from "../../financial-titles/financial-title.types.js";
import {
  InMemoryCostCenterRepository,
  InMemoryFinancialCategoryRepository,
  type CostCenterRepository,
  type FinancialCategoryRepository,
} from "./financial-classifications.repository.js";
import type {
  ClassificationSuggestion,
  ClassificationUsage,
  ClassificationUsageQuery,
  ClassificationUsageReport,
  ClassificationUsageRow,
  CostCenter,
  CreateCostCenterInput,
  CreateFinancialCategoryInput,
  FinancialCategory,
  FinancialClassificationActorContext,
  ListCostCenterInput,
  ListCostCenterResult,
  ListFinancialCategoryInput,
  ListFinancialCategoryResult,
  UpdateCostCenterInput,
  UpdateFinancialCategoryInput,
} from "./financial-classifications.types.js";
import { DEFAULT_COST_CENTER_NAME, DEFAULT_COST_CENTER_SYSTEM_KEY, FinancialClassificationError, assertProtectedCostCenterEditable } from "./financial-classifications.types.js";
import {
  assertNonEmptyString,
  parseKind,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalDescription,
  parseOptionalKind,
  parseOptionalSearch,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./financial-classifications.validators.js";

type RawRecord = Record<string, unknown>;

// B-LEG-M12-08b-a (§3) — "sem uso há 90 dias": o último uso (criação do título em aberto mais recente) ficou
// antes de agora − 90 dias. Exatamente 90 dias ainda conta como em uso.
export const CLASSIFICATION_UNUSED_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

export type FinancialClassificationServiceOptions = {
  // Relógio injetável (padrão authority-portal-queue.service.ts): o corte dos 90 dias e os três meses da
  // série nunca leem Date.now() cravado.
  readonly now?: () => number;
};

// Uma instância serve os DOIS cadastros da mesma tela (abas Centros de Custo / Origens / Históricos).
export class FinancialClassificationService {
  private readonly now: () => number;

  constructor(
    private readonly costCenters: CostCenterRepository,
    private readonly categories: FinancialCategoryRepository,
    options: FinancialClassificationServiceOptions = {},
    private readonly yardAccess?: FinancialYardAccess,
  ) {
    this.now = options.now ?? Date.now;
  }

  // B-LEG-M12-08b-a (t2-07, t2-09) — centros da organização com contas abertas, valor em aberto, último uso,
  // sem uso há 90 dias e a série dos três últimos meses (competência), com a média. `direction` filtra o lado
  // (ex.: o gráfico "Contas a pagar em aberto, por centro de custo" pede payable).
  async aggregateCostCenterUsage(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ClassificationUsageReport> {
    const usageQuery = await this.usageQuery(actor, query);
    return this.usageReport(usageQuery, await this.costCenters.aggregateUsage(usageQuery));
  }

  // B-LEG-M12-08b-a (t2-07, t2-08) — o mesmo, por ORIGEM (kind ORIGEM). HISTÓRICO fica só no cadastro (§3).
  async aggregateOriginUsage(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ClassificationUsageReport> {
    const usageQuery = await this.usageQuery(actor, query);
    return this.usageReport(usageQuery, await this.categories.aggregateOriginUsage(usageQuery));
  }

  // B-LEG-M12-08b-a (t2-12, MF-08) — sugestão da classificação mais usada com o mesmo fornecedor ou cliente
  // (party_type + party_id). Só lê: quem salva é a pessoa, no detalhe da conta (F3).
  async suggestClassification(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ClassificationSuggestion> {
    const suggestionQuery = {
      tenantId: actor.tenantId,
      partyType: parseSuggestionPartyType(query.party_type ?? query.partyType),
      partyId: parseRequiredUuid(query.party_id ?? query.partyId, "partyId"),
      directions: resolveUsageDirections(actor, parseUsageDirection(query.direction)),
      // B-SEG-FINANCEIRO-PATIO (§4.4-1) — a sugestão só olha os títulos cujo pátio está no alcance do ator.
      ...financialYardSlice(await this.yardAccess?.resolveScope(actor)),
    };
    const [costCenter, originCategory] = await Promise.all([
      this.costCenters.suggestForParty(suggestionQuery),
      this.categories.suggestOriginForParty(suggestionQuery),
    ]);
    return { ...(costCenter ? { costCenter } : {}), ...(originCategory ? { originCategory } : {}) };
  }

  private async usageQuery(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ClassificationUsageQuery> {
    return {
      tenantId: actor.tenantId,
      directions: resolveUsageDirections(actor, parseUsageDirection(query.direction)),
      months: lastThreeCompetencias(new Date(this.now())),
      // B-SEG-FINANCEIRO-PATIO (§4.4-1) — pátio do título recorta o agregado de uso (base das duas listas).
      ...financialYardSlice(await this.yardAccess?.resolveScope(actor)),
    };
  }

  private usageReport(query: ClassificationUsageQuery, rows: readonly ClassificationUsageRow[]): ClassificationUsageReport {
    const unusedBefore = this.now() - CLASSIFICATION_UNUSED_AFTER_MS;
    return { months: [...query.months], items: rows.map((row) => toUsage(row, query.months, unusedBefore)) };
  }

  async listCostCenters(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ListCostCenterResult> {
    const input: ListCostCenterInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.costCenters.list(input);
  }

  async createCostCenter(actor: FinancialClassificationActorContext, body: RawRecord): Promise<CostCenter> {
    const input: CreateCostCenterInput = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    return this.costCenters.create(input);
  }

  async getCostCenter(actor: FinancialClassificationActorContext, costCenterId: string): Promise<CostCenter> {
    const item = await this.costCenters.findById(actor.tenantId, parseRequiredUuid(costCenterId, "costCenterId"));
    if (!item) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    return item;
  }

  async updateCostCenter(actor: FinancialClassificationActorContext, costCenterId: string, body: RawRecord): Promise<CostCenter> {
    const parsedId = parseRequiredUuid(costCenterId, "costCenterId");
    const current = await this.costCenters.findById(actor.tenantId, parsedId);
    if (!current) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    const input: UpdateCostCenterInput = {
      tenantId: actor.tenantId,
      costCenterId: parsedId,
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    // B-LEG-M04-01 (A-03) — o padrão protegido (systemKey) não aceita renomear/descrever/inativar.
    assertProtectedCostCenterEditable(current, input);
    if (current.systemKey !== undefined) return current;
    const updated = await this.costCenters.update(input);
    if (!updated) {
      throw new FinancialClassificationError(404, "COST_CENTER_NOT_FOUND", "not_found", "Cost center was not found.");
    }
    return updated;
  }

  // B-LEG-M04-01 (A-03) — provisionamento idempotente do padrão protegido "Administrativo".
  // Idempotente: repetir devolve o MESMO registro. Colisão com cadastro comum preexistente de mesmo
  // nome NÃO promove pelo nome: o padrão nasce como "Administrativo.2" (e ".3" se ".2" existir…).
  async provisionDefaultCostCenter(tenantId: string, actorUserId?: string): Promise<CostCenter> {
    const existing = await this.costCenters.findBySystemKey(tenantId, DEFAULT_COST_CENTER_SYSTEM_KEY);
    if (existing) return existing;
    const name = await this.resolveDefaultCostCenterName(tenantId);
    return this.costCenters.provision({ tenantId, name, systemKey: DEFAULT_COST_CENTER_SYSTEM_KEY, createdBy: actorUserId });
  }

  async listCategories(actor: FinancialClassificationActorContext, query: RawRecord): Promise<ListFinancialCategoryResult> {
    const input: ListFinancialCategoryInput = {
      tenantId: actor.tenantId,
      kind: parseOptionalKind(query.kind),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.categories.list(input);
  }

  async createCategory(actor: FinancialClassificationActorContext, body: RawRecord): Promise<FinancialCategory> {
    // O fluxo de tenant SEMPRE cria categoria da organização (nunca global). O catálogo global
    // ("empresa 1" do velho) é carregado pelo M14/plataforma, fora deste fluxo.
    const input: CreateFinancialCategoryInput = {
      tenantId: actor.tenantId,
      kind: parseKind(body.kind),
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    return this.categories.create(input);
  }

  async getCategory(actor: FinancialClassificationActorContext, financialCategoryId: string): Promise<FinancialCategory> {
    const item = await this.categories.findVisibleById(actor.tenantId, parseRequiredUuid(financialCategoryId, "financialCategoryId"));
    if (!item) {
      throw new FinancialClassificationError(404, "FINANCIAL_CATEGORY_NOT_FOUND", "not_found", "Financial category was not found.");
    }
    return item;
  }

  async updateCategory(actor: FinancialClassificationActorContext, financialCategoryId: string, body: RawRecord): Promise<FinancialCategory> {
    const input: UpdateFinancialCategoryInput = {
      tenantId: actor.tenantId,
      financialCategoryId: parseRequiredUuid(financialCategoryId, "financialCategoryId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.categories.update(input);
    if (!updated) {
      throw new FinancialClassificationError(404, "FINANCIAL_CATEGORY_NOT_FOUND", "not_found", "Financial category was not found.");
    }
    return updated;
  }

  private async resolveDefaultCostCenterName(tenantId: string): Promise<string> {
    if (!(await this.costCenters.findByName(tenantId, DEFAULT_COST_CENTER_NAME))) {
      return DEFAULT_COST_CENTER_NAME;
    }
    let suffix = 2;
    while (await this.costCenters.findByName(tenantId, `${DEFAULT_COST_CENTER_NAME}.${suffix}`)) {
      suffix += 1;
    }
    return `${DEFAULT_COST_CENTER_NAME}.${suffix}`;
  }
}

function toUsage(row: ClassificationUsageRow, months: ClassificationUsageQuery["months"], unusedBefore: number): ClassificationUsage {
  const [first, second, third] = row.monthlyOpenAmountCents;
  return {
    id: row.id,
    name: row.name,
    isActive: row.isActive,
    isGlobal: row.isGlobal,
    openTitleCount: row.openTitleCount,
    openAmountCents: row.openAmountCents,
    lastUsedAt: row.lastUsedAt,
    usedLast90Days: row.lastUsedAt !== undefined && row.lastUsedAt.getTime() >= unusedBefore,
    monthlySeries: months.map((month, index) => ({ month, openAmountCents: row.monthlyOpenAmountCents[index] ?? "0" })),
    // VOLTA-823 — média aritmética exata dos três meses em centavos inteiros (BigInt, sem float).
    averageOpenAmountCents: averageCentsExact([first, second, third]),
  };
}

// As três competências da série, da mais antiga à atual, no fuso do negócio.
function lastThreeCompetencias(now: Date): ClassificationUsageQuery["months"] {
  const current = deriveCompetencia(now);
  const [year, month] = current.split("-").map(Number) as [number, number];
  const shift = (back: number): string => {
    const index = year * 12 + (month - 1) - back;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
  };
  return [shift(2), shift(1), current];
}

// Lado da agregação/sugestão — o token é normalizado aqui; a decisão por lado (403 para lado negado ou
// token fora do domínio, precedente da 02a) é do resolveUsageDirections.
function parseUsageDirection(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim().toLowerCase() : undefined;
}

// VOLTA-823 (02a) — recorte por lado único para agregado e sugestão: sem direction, os lados que o ator
// pode ler (itens E total); lado pedido e negado, ou token desconhecido, é 403 ANTES de consultar; lado
// conhecido e permitido volta somente ele. O repositório recebe o conjunto pronto e nunca decide acesso.
function resolveUsageDirections(
  actor: FinancialClassificationActorContext,
  requestedDirection: string | undefined,
): readonly FinancialTitleDirection[] {
  const allowed = allowedTitleDirections(actor, "read");
  if (requestedDirection !== undefined && !canActOnTitle(actor, "read", requestedDirection)) {
    throw directionForbiddenError();
  }
  if (requestedDirection === undefined) return allowed;
  return FINANCIAL_TITLE_DIRECTIONS.filter((direction) => direction === requestedDirection && allowed.includes(direction));
}

// VOLTA-823 — média exata em centavos: soma em BigInt e arredondamento da divisão não negativa por três
// ((soma + 1) / 3), devolvendo string canônica. Nunca Math.round/float sobre dinheiro.
function averageCentsExact(values: readonly [string, string, string]): string {
  const sum = values.reduce((total, value) => total + BigInt(value), 0n);
  return ((sum + 1n) / 3n).toString();
}

function parseSuggestionPartyType(value: unknown): string {
  return assertNonEmptyString(value, "partyType", 40).toLowerCase();
}

const memoryCostCenters = new InMemoryCostCenterRepository();
const memoryCategories = new InMemoryFinancialCategoryRepository();
let defaultServicePromise: Promise<FinancialClassificationService> | undefined;

export function createMemoryFinancialClassificationService(): FinancialClassificationService {
  return new FinancialClassificationService(memoryCostCenters, memoryCategories);
}

export function findMemoryCostCenterByName(tenantId: string, name: string): Promise<CostCenter | undefined> {
  return memoryCostCenters.findByName(tenantId, name);
}

export function getMemoryCostCenterRepositoryForTests(): InMemoryCostCenterRepository {
  return memoryCostCenters;
}

export function getMemoryFinancialCategoryRepositoryForTests(): InMemoryFinancialCategoryRepository {
  return memoryCategories;
}

export async function createDefaultFinancialClassificationService(): Promise<FinancialClassificationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryFinancialClassificationService();
  }
  defaultServicePromise ??= createPrismaFinancialClassificationService();
  return defaultServicePromise;
}

export async function provisionDefaultCostCenterForTenant(tenantId: string, actorUserId?: string): Promise<CostCenter> {
  return (await createDefaultFinancialClassificationService()).provisionDefaultCostCenter(tenantId, actorUserId);
}

export async function provisionDefaultCostCenterInMemory(tenantId: string, actorUserId?: string): Promise<CostCenter> {
  return createMemoryFinancialClassificationService().provisionDefaultCostCenter(tenantId, actorUserId);
}

export type DefaultCostCenterTenantPage = {
  readonly tenantIds: readonly string[];
  readonly nextCursor?: string;
};

export type DefaultCostCenterTenantSource = {
  listTenantIds(input: { readonly afterTenantId?: string; readonly limit: number }): Promise<DefaultCostCenterTenantPage>;
};

export type DefaultCostCenterReconciliationResult = {
  readonly scanned: number;
  readonly provisioned: number;
  readonly failed: number;
  readonly failedTenantIds: readonly string[];
  readonly lastCursor?: string;
};

// Reconciliação operacional para organizações anteriores ao B-LEG-M04-01. É paginada e retomável:
// repetir desde o início ou a partir de `afterTenantId` é seguro porque `systemKey` torna o provisionamento
// idempotente. Falha de uma organização não oculta as demais e volta nominalmente no resultado.
export async function reconcileDefaultCostCenters(
  source: DefaultCostCenterTenantSource,
  input: {
    readonly afterTenantId?: string;
    readonly pageSize?: number;
    readonly actorUserId?: string;
    readonly provision?: (tenantId: string, actorUserId?: string) => Promise<CostCenter>;
  } = {},
): Promise<DefaultCostCenterReconciliationResult> {
  const pageSize = input.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new Error("pageSize must be an integer between 1 and 500");
  }
  const provision = input.provision ?? provisionDefaultCostCenterForTenant;
  let cursor = input.afterTenantId;
  let scanned = 0;
  let provisioned = 0;
  const failedTenantIds: string[] = [];

  for (;;) {
    const page = await source.listTenantIds({ afterTenantId: cursor, limit: pageSize });
    for (const tenantId of page.tenantIds) {
      scanned += 1;
      try {
        await provision(tenantId, input.actorUserId);
        provisioned += 1;
      } catch {
        failedTenantIds.push(tenantId);
      }
    }
    if (!page.nextCursor || page.tenantIds.length === 0) break;
    cursor = page.nextCursor;
  }

  return {
    scanned,
    provisioned,
    failed: failedTenantIds.length,
    failedTenantIds,
    ...(cursor === undefined ? {} : { lastCursor: cursor }),
  };
}

export function resetFinancialClassificationRuntimeForTests(): void {
  memoryCostCenters.reset();
  memoryCategories.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialClassificationService(): Promise<FinancialClassificationService> {
  const [{ createPrismaCostCenterRepository, createPrismaFinancialCategoryRepository }, { RlsPrismaFinancialYardAccess }, { prisma }] =
    await Promise.all([
      import("./financial-classifications-prisma.repository.js"),
      import("../../financial-entries/financial-entry-prisma.repository.js"),
      import("../../../database/prisma.js"),
    ]);
  const [costCenters, categories] = await Promise.all([
    createPrismaCostCenterRepository(),
    createPrismaFinancialCategoryRepository(),
  ]);
  return new FinancialClassificationService(costCenters, categories, {}, new RlsPrismaFinancialYardAccess(prisma));
}
