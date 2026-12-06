import type { Permission, Role } from "../core-saas/permissions/catalog.js";

// Ω4-2a — Título financeiro (a pagar/receber). Agregado-núcleo do financeiro do tenant.
// direction ∈ {receivable,payable}, party_type ∈ {customer,supplier,other}, currency ∈ {BRL},
// status ∈ {open,scheduled,partially_paid,paid,in_dispute,cancelled} — todos validados na aplicação.
// competencia ('YYYY-MM') é DERIVADA de issue_date no servidor (NUNCA do corpo). paid_amount nasce 0 e
// é dirigido por pagamentos (Ω4-4). party_id é polimórfico (SEM FK nativa). Delete LÓGICO via deleted_at.

export const FINANCIAL_TITLE_DIRECTIONS = ["receivable", "payable"] as const;
export const FINANCIAL_TITLE_PARTY_TYPES = ["customer", "supplier", "other"] as const;
export const FINANCIAL_TITLE_CURRENCIES = ["BRL"] as const;
export const FINANCIAL_TITLE_STATUSES = [
  "open",
  "scheduled",
  "partially_paid",
  "paid",
  "in_dispute",
  "cancelled",
] as const;

// Ω4C PR-02 (D-Ω4C-FIN-SOURCE-ENUM) — enum-app das FONTES de frota que lançam contas a pagar por origem.
// Inglês no código; label PT-BR na fronteira de apresentação. `fine` já reservado aqui, mas o consumidor de
// Multa (condutor-responsável) fica para o PR-09 — nesta fatia só fuel_log/maintenance_order/insurance_policy
// montam a route-factory.
export const FINANCIAL_TITLE_SOURCE_TYPES = ["fuel_log", "maintenance_order", "fine", "insurance_policy"] as const;

export type FinancialTitleDirection = (typeof FINANCIAL_TITLE_DIRECTIONS)[number];
export type FinancialTitlePartyType = (typeof FINANCIAL_TITLE_PARTY_TYPES)[number];
export type FinancialTitleStatus = (typeof FINANCIAL_TITLE_STATUSES)[number];
export type FinancialTitleSourceType = (typeof FINANCIAL_TITLE_SOURCE_TYPES)[number];

export type FinancialTitleActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  // B-LEG-M04-02a (§3.1) — negações individuais VIGENTES do ator. Ausente = lista vazia (modo memória).
  // Só a regra por lado lê este campo; a lista efetiva de `permissions` já vem sem as chaves negadas.
  readonly deniedPermissions?: readonly Permission[];
};

export type FinancialTitle = {
  readonly id: string;
  readonly tenantId: string;
  readonly direction: string;
  readonly partyType: string;
  readonly partyId?: string;
  readonly partyName: string;
  readonly document?: string;
  readonly category?: string;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  readonly description?: string;
  readonly amount: number;
  readonly currency: string;
  readonly issueDate: Date;
  readonly dueDate: Date;
  readonly paidAmount: number;
  readonly status: string;
  readonly competencia: string;
  readonly accountId?: string;
  readonly workOrderId?: string;
  readonly serviceQuoteId?: string;
  // Ω4C PR-02 — proveniência GENÉRICA (frota). Coexiste com workOrderId/serviceQuoteId.
  readonly sourceType?: string;
  readonly sourceId?: string;
  // B-SAN3-02 (D-SAN3-02-TITULO-COMPLEMENTAR) — undefined = ORIGINAL; id = COMPLEMENTAR do original ativo da MESMA OS
  // e direção (delta de itens lançados depois do 1º faturamento). Só o caminho de faturamento popula.
  readonly parentTitleId?: string;
  readonly clientActionId?: string;
  // B-LEG-M04-02b (§3.2) — vínculo de parcela: os três juntos ou nenhum (CHECK financial_titles_installment_chk).
  readonly launchId?: string;
  readonly installmentNumber?: number;
  readonly installmentTotal?: number;
  // B-LEG-M04-02b (§3.6) — origem da conta (categoria kind=ORIGEM) e forma de pagamento prevista (DocumentType).
  readonly originCategoryId?: string;
  readonly documentTypeId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt?: Date;
};

// paid_amount NÃO entra no create (nasce 0, dirigido por pagamentos no Ω4-4). service_quote_id segue
// como proveniência não-aceita nesta fatia. Ω4-3: workOrderId É aceito, mas SÓ pelo caminho de
// faturamento (createForWorkOrder) — o create público sempre o deixa undefined.
export type CreateFinancialTitleInput = {
  readonly tenantId: string;
  readonly direction: string;
  readonly partyType: string;
  readonly partyId?: string;
  readonly partyName: string;
  readonly document?: string;
  readonly category?: string;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  readonly description?: string;
  readonly amount: number;
  readonly currency: string;
  readonly issueDate: Date;
  readonly dueDate: Date;
  readonly status: string;
  readonly competencia: string;
  readonly accountId?: string;
  readonly workOrderId?: string;
  // Ω4C PR-02 — par genérico de proveniência (frota); só o caminho createForSource os popula.
  readonly sourceType?: string;
  readonly sourceId?: string;
  // B-SAN3-02 — só o faturamento (createForWorkOrderInUnit) popula; o create público NUNCA.
  readonly parentTitleId?: string;
  readonly clientActionId?: string;
  // B-LEG-M04-02b — só os caminhos de lançamento em parcelas (installments / create com chave) populam.
  readonly launchId?: string;
  readonly installmentNumber?: number;
  readonly installmentTotal?: number;
  readonly originCategoryId?: string;
  readonly documentTypeId?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

// Ω4-3 (D-Ω4-C2) — payload do FATURAMENTO OS→Título. O agregado congelado (amount/currency) já vem
// SOMADO pelo módulo de faturamento; este caminho NUNCA relê tarifa. Grava work_order_id (proveniência
// + âncora da idempotência parcial). status nasce sempre 'open'; competencia é derivada de issueDate.
export type CreateFinancialTitleForWorkOrderInput = {
  readonly workOrderId: string;
  readonly direction: string;
  readonly partyType: string;
  readonly partyId?: string;
  readonly partyName: string;
  readonly amount: number;
  readonly currency: string;
  readonly issueDate: Date;
  readonly dueDate: Date;
  // B-SAN3-02 — undefined → título ORIGINAL; id → COMPLEMENTAR (o pai é validado na variante da unidade).
  readonly parentTitleId?: string;
};

// Ω4C PR-02 (D-Ω4C-FIN-ORIGEM) — payload do lançamento de conta a pagar POR ORIGEM (frota). Espelha o de
// faturamento OS, mas com o par GENÉRICO source_type/source_id (nunca work_order_id). direction é 'payable'
// nesta fatia; status nasce 'open'; competencia é derivada de issueDate (default = now). currency default BRL.
export type CreateFinancialTitleForSourceInput = {
  readonly sourceType: string;
  readonly sourceId: string;
  readonly direction: string;
  readonly partyType: string;
  readonly partyId?: string;
  readonly partyName: string;
  readonly amount: number;
  readonly currency?: string;
  readonly issueDate?: Date;
  readonly dueDate: Date;
  readonly description?: string;
};

// PATCH — editáveis nesta fatia: party_name/document/category/description/amount/due_date/account_id.
// IMUTÁVEIS pós-create: status/paid_amount/competencia/direction/party_type (não entram no update).
export type UpdateFinancialTitleInput = {
  readonly tenantId: string;
  readonly financialTitleId: string;
  readonly partyId?: string;
  readonly partyName?: string;
  readonly document?: string;
  readonly category?: string;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  readonly description?: string;
  readonly amount?: number;
  readonly dueDate?: Date;
  readonly accountId?: string;
  // B-LEG-M04-02b (§3.6) — PATCH: ausente = não muda (não há "limpar").
  readonly originCategoryId?: string;
  readonly documentTypeId?: string;
  readonly updatedBy?: string;
};

// B-O6R-02 F6 (DIN-004) — resultado discriminado dos CAS de PATCH/DELETE. A classificacao
// pertence ao repositorio porque precisa acontecer dentro da mesma transacao e, no Prisma,
// sob SELECT ... FOR UPDATE depois de um UPDATE que casou zero linhas.
export type UpdateFinancialTitleResult =
  | { readonly outcome: "updated"; readonly title: FinancialTitle }
  | { readonly outcome: "not_found" }
  | { readonly outcome: "amount_below_paid" };

export type DeleteFinancialTitleResult =
  | { readonly outcome: "deleted"; readonly title: FinancialTitle }
  | { readonly outcome: "not_found" }
  | { readonly outcome: "title_has_payments" };

export type ChangeFinancialTitleStatusInput = {
  readonly tenantId: string;
  readonly financialTitleId: string;
  readonly fromStatus: string;
  readonly status: string;
  readonly updatedBy?: string;
};

// B-O6R-02 F3/F4 (Ω6R-DIN-001/002) — entrada dos write-paths GUARDADOS (CAS) da liquidação e do
// estorno. `amount` é DELTA (não absoluto): o repositório aplica `paid_amount ± amount` com o
// predicado NO PRÓPRIO UPDATE (`paid_amount + X <= amount` / `paid_amount - X >= 0` + status
// liquidável/restaurável). É o predicado no WHERE que fecha a corrida: a 2ª transação bloqueia no
// row lock da vencedora e, ao destravar, re-avalia contra a TUPLA NOVA (READ COMMITTED/EvalPlanQual)
// → casa 0 linhas → undefined (o chamador classifica o erro com leitura FOR UPDATE e aborta a tx).
export type GuardedTitlePaymentInput = {
  readonly tenantId: string;
  readonly financialTitleId: string;
  readonly amount: number;
  readonly updatedBy?: string;
};

export type ListFinancialTitleInput = {
  readonly tenantId: string;
  readonly includeDeleted: boolean;
  readonly direction?: string;
  // B-LEG-M04-02a (§3.1) — recorte por lados permitidos: quem só tem um lado vê só aquele lado,
  // nos itens E no total. Ausente = os dois lados (quem tem a chave geral).
  readonly directions?: readonly string[];
  readonly status?: string;
  readonly partyType?: string;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  // B-LEG-M04-01 — filtro por CAIXA/conta de liquidação prevista (financeiro-001 "Caixa"; T-12).
  readonly accountId?: string;
  // B-LEG-M04-02b (§3.6) — filtros novos da lista.
  readonly launchId?: string;
  readonly originCategoryId?: string;
  readonly documentTypeId?: string;
  readonly overdue?: boolean;
  readonly dueFrom?: Date;
  readonly dueTo?: Date;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialTitleResult = {
  readonly items: readonly FinancialTitle[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export class FinancialTitleError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialTitleError";
  }
}

// B-LEG-M04-01 — PONTE DETERMINÍSTICA pessoa→título (cadastro rápido no ato, financeiro-004). O título
// referencia Customer/Supplier (snapshots financeiros) por party_type+party_id; a identidade multipapel
// completa é do M08. Ambíguos NÃO são fundidos aqui (esperam o fluxo de mesclagem do M08).
export type QuickPartyType = "customer" | "supplier";

// Payload de cadastro rápido aceito em POST /financial-titles (campo `party`), subconjunto do cadastro
// de cliente/fornecedor. name obrigatório; document habilita o reuso determinístico por documento EXATO.
export type QuickPartyPayload = {
  readonly name: string;
  readonly document?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly address?: string;
  readonly city?: string;
  readonly state?: string;
  readonly zipCode?: string;
  readonly notes?: string;
  readonly category?: string; // fornecedor
};

// Resultado da ponte: a pessoa vinculada ao título. created=true → cadastro novo; false → reuso por documento.
export type PartyBridgeResult = {
  readonly type: QuickPartyType;
  readonly id: string;
  readonly name: string;
  readonly document?: string;
  readonly created: boolean;
};
