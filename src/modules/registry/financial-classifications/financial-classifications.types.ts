import type { Permission, Role } from "../../core-saas/permissions/catalog.js";
import type { FinancialTitleDirection } from "../../financial-titles/financial-title.types.js";

export type FinancialClassificationActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  // VOLTA-823 (02a) — negações individuais vigentes, lidas pelo resolvedor persistente; a regra por
  // lado do Financeiro as usa para recortar itens E total. Ausente = lista vazia (modo memória).
  readonly deniedPermissions?: readonly Permission[];
};

// B-LEG-M12-08 — enum-app das classificações financeiras: ORIGEM (origem das contas) e HISTORICO
// (históricos bancários). Inglês no código; label PT-BR na fronteira de apresentação.
export const FINANCIAL_CATEGORY_KINDS = ["ORIGEM", "HISTORICO"] as const;
export type FinancialCategoryKind = (typeof FINANCIAL_CATEGORY_KINDS)[number];

export const FINANCIAL_CATEGORY_KIND_LABELS: Readonly<Record<FinancialCategoryKind, string>> = {
  ORIGEM: "Origem das Contas",
  HISTORICO: "Históricos Bancários",
};

export function isFinancialCategoryKind(value: unknown): value is FinancialCategoryKind {
  return typeof value === "string" && (FINANCIAL_CATEGORY_KINDS as readonly string[]).includes(value);
}

// B-LEG-M04-01 (conserto A-03 do PR #707) — marca de sistema do centro de custo padrão protegido.
// system_key é INTERNA (nunca aceita no payload público): identifica o padrão provisionado por
// organização, independentemente do nome visível (que pode ganhar sufixo ".2"/".3" em colisão).
export const DEFAULT_COST_CENTER_SYSTEM_KEY = "administrativo";
export const DEFAULT_COST_CENTER_NAME = "Administrativo";

// Centro de custo (tenant-scoped). Chave natural [tenant_id, name] (409 duplicate_name). Desativação
// lógica via is_active=false (sem delete físico): título referenciando preserva o histórico.
export type CostCenter = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly systemKey?: string;
  readonly description?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Classificação financeira. tenant_id null = catálogo GLOBAL ("empresa 1" do velho, comum a todas as
// organizações); tenant_id preenchido = catálogo da organização. Global não é editável pelo fluxo de
// tenant (find/update casam tenant_id).
export type FinancialCategory = {
  readonly id: string;
  readonly tenantId?: string;
  readonly kind: FinancialCategoryKind;
  readonly name: string;
  readonly description?: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListCostCenterInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListCostCenterResult = {
  readonly items: readonly CostCenter[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialCategoryInput = {
  readonly tenantId: string;
  readonly kind?: FinancialCategoryKind;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialCategoryResult = {
  readonly items: readonly FinancialCategory[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

// systemKey fica FORA do create público: a marca de sistema só nasce pelo provisionamento.
export type CreateCostCenterInput = Omit<CostCenter, "id" | "isActive" | "createdAt" | "updatedAt" | "systemKey"> & {
  readonly isActive?: boolean;
};

export type UpdateCostCenterInput = Partial<Pick<CostCenter, "name" | "description" | "isActive" | "updatedBy">> & {
  readonly tenantId: string;
  readonly costCenterId: string;
};

// Entrada interna do provisionamento do padrão protegido (nunca exposta ao payload).
export type ProvisionCostCenterInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly systemKey: string;
  readonly createdBy?: string;
};

export type CreateFinancialCategoryInput = Omit<
  FinancialCategory,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateFinancialCategoryInput = Partial<
  Pick<FinancialCategory, "name" | "description" | "isActive" | "updatedBy">
> & {
  readonly tenantId: string;
  readonly financialCategoryId: string;
};

// B-LEG-M12-08b-a (§3) — leitura agregada das classificações sobre os títulos EM ABERTO da organização do
// ator (situações de FINANCIAL_TITLE_OPEN_STATUSES, sem excluídos). Valores sempre em centavos inteiros: a
// tela só formata. `months` são as três competências da série ('YYYY-MM', da mais antiga para a atual), que
// o serviço deriva do relógio injetado no fuso do negócio.
export type ClassificationUsageQuery = {
  readonly tenantId: string;
  // VOLTA-823 — o conjunto de lados autorizados já resolvido pelo serviço; o repositório nunca decide
  // autorização. Conjunto vazio falha fechado (nada entra na base).
  readonly directions: readonly FinancialTitleDirection[];
  readonly months: readonly [string, string, string];
  // B-SEG-FINANCEIRO-PATIO (§4.4-1) — pátio do título recorta uso E sugestão. Ausente = organização inteira;
  // conjunto vazio falha fechado (nada entra na base).
  readonly yardIds?: readonly string[];
};

// Uma linha por classificação visível (centros da organização; origens da organização e comuns), com ou sem
// uso. lastUsedAt = criação do título em aberto mais recente que a usa.
export type ClassificationUsageRow = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly isGlobal: boolean;
  readonly openTitleCount: number;
  // VOLTA-823 — centavos como string canônica de inteiro decimal: a soma SQL pode passar de 2^53.
  readonly openAmountCents: string;
  readonly lastUsedAt?: Date;
  readonly monthlyOpenAmountCents: readonly [string, string, string];
};

export type ClassificationUsage = {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly isGlobal: boolean;
  readonly openTitleCount: number;
  readonly openAmountCents: string;
  readonly lastUsedAt?: Date;
  readonly usedLast90Days: boolean;
  readonly monthlySeries: readonly { readonly month: string; readonly openAmountCents: string }[];
  readonly averageOpenAmountCents: string;
};

export type ClassificationUsageReport = {
  readonly months: readonly string[];
  readonly items: readonly ClassificationUsage[];
};

// B-LEG-M12-08b-a (§3, MF-08) — a sugestão olha o histórico da MESMA parte do título (party_type + party_id,
// nunca o nome) dentro da organização. Só devolve classificação ATIVA (centro ativo; origem ativa e de tipo
// ORIGEM) e nunca grava nada.
export type ClassificationSuggestionQuery = {
  readonly tenantId: string;
  readonly partyType: string;
  readonly partyId: string;
  readonly directions: readonly FinancialTitleDirection[];
  // B-SEG-FINANCEIRO-PATIO (§4.4-1) — mesma parte, mas só nos títulos cujo pátio está no alcance do ator.
  readonly yardIds?: readonly string[];
};

export type SuggestedClassification = {
  readonly id: string;
  readonly name: string;
};

export type ClassificationSuggestion = {
  readonly costCenter?: SuggestedClassification;
  readonly originCategory?: SuggestedClassification;
};

export class FinancialClassificationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialClassificationError";
  }
}

export function protectedCostCenterError(): FinancialClassificationError {
  return new FinancialClassificationError(
    409,
    "COST_CENTER_PROTECTED",
    "system_cost_center_immutable",
    "The protected default cost center cannot be renamed, re-described or deactivated.",
  );
}

// O padrão protegido (systemKey presente) não aceita renomear, alterar descrição nem inativar.
// A autorização vem da MARCA DE SISTEMA, nunca do texto "Administrativo" (§A-03 do estudo).
export function assertProtectedCostCenterEditable(
  current: Pick<CostCenter, "systemKey">,
  changes: { readonly name?: unknown; readonly description?: unknown; readonly isActive?: unknown },
): void {
  if (current.systemKey === undefined) return;
  if (changes.name !== undefined || changes.description !== undefined || changes.isActive !== undefined) {
    throw protectedCostCenterError();
  }
}