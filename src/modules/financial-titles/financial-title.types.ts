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
export const FINANCIAL_TITLE_SOURCE_TYPES = ["fuel_log", "maintenance_order", "fine", "insurance_policy", "purchase_order_receipt"] as const;

// B-LEG-M04-03a (§5.1, R8/R9) — as VISTAS de lista do Financeiro: o lado em aberto. A vista decide o
// predicado de situação (FINANCIAL_TITLE_OPEN_STATUSES), o período (vencimento, R9), a ordem e a
// presença do aggregate no envelope. SEM `view`, a lista responde exatamente como antes.
export const FINANCIAL_TITLE_LIST_VIEWS = ["receivable_open", "payable_open"] as const;

// Aberto = situação que ainda circula (paridade financeiro-001/010). paid e cancelled ficam fora;
// parcialmente pago continua em aberto enquanto houver saldo.
export const FINANCIAL_TITLE_OPEN_STATUSES = ["open", "scheduled", "partially_paid", "in_dispute"] as const;

export type FinancialTitleListView = (typeof FINANCIAL_TITLE_LIST_VIEWS)[number];

// B-LEG-M04-03a (R8) — totais do RECORTE INTEIRO, somados no servidor antes de limit/offset e em
// centavos (R1). balanceCents = amountCents - paidCents (o abatimento só entra na fatia 03d).
export type FinancialTitleListAggregate = {
  readonly count: number;
  readonly amountCents: number;
  readonly paidCents: number;
  readonly abatementCents?: number;
  readonly balanceCents: number;
};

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
  readonly screenedDirections?: readonly FinancialTitleDirection[];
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
  readonly abatementAmount: number;
  /** O abatimento é a diferença trazida do sistema antigo (D-DONO-3012), não um desconto dado aqui. */
  readonly legacyDifference?: true;
  readonly status: string;
  readonly competencia: string;
  readonly accountId?: string;
  readonly yardId?: string; // B-J4 — pátio do título; ausente no legado
  readonly workOrderId?: string;
  readonly serviceQuoteId?: string;
  // Ω4C PR-02 — proveniência GENÉRICA (frota). Coexiste com workOrderId/serviceQuoteId.
  readonly sourceType?: string;
  readonly sourceId?: string;
  // B-FROTA-INTERLIGADA F4-SEGURO — número da parcela (1..99) na agenda da ORIGEM; undefined = título sem
  // parcela. Âncora da idempotência por parcela (migration 20270118140000). Não é o installmentNumber do
  // lançamento B-LEG-M04-02b (esse vive com launchId/installmentTotal).
  readonly sourceInstallment?: number;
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
  readonly yardId?: string;
  readonly workOrderId?: string;
  // Ω4C PR-02 — par genérico de proveniência (frota); só o caminho createForSource os popula.
  readonly sourceType?: string;
  readonly sourceId?: string;
  // B-FROTA-INTERLIGADA F4-SEGURO — só a agenda de parcelas da Frota (launchFleetCostScheduleInUnit) popula.
  readonly sourceInstallment?: number;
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
  /** B-SEG-FINANCEIRO-PATIO — o pátio pedido: ausente, o sistema decide; `null`, despesa geral da organização. */
  readonly yardId?: string | null;
};

// PATCH — editáveis nesta fatia: party_name/document/category/description/amount/due_date/account_id.
// IMUTÁVEIS pós-create: status/paid_amount/competencia/direction/party_type (não entram no update).
export type UpdateFinancialTitleInput = {
  readonly tenantId: string;
  readonly financialTitleId: string;
  /** Uso interno pela origem; o PATCH público não aceita trocar o tipo. */
  readonly partyType?: string;
  readonly partyId?: string;
  readonly partyName?: string;
  /** `null` apaga o valor gravado; ausente não muda. */
  readonly document?: string | null;
  readonly category?: string | null;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  readonly description?: string | null;
  readonly amount?: number;
  /** Uso interno da origem; o PATCH público não aceita emissão/competência. */
  readonly issueDate?: Date;
  readonly competencia?: string;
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
  | { readonly outcome: "amount_below_paid" }
  | { readonly outcome: "title_has_active_abatement" };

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
  readonly abatementAmount?: number;
  readonly abatementOrigin?: "legacy";
  readonly updatedBy?: string;
};

export type ListFinancialTitleInput = {
  readonly searchDocumentOnly?: boolean;
  readonly tenantId: string;
  readonly includeDeleted: boolean;
  // B-LEG-M04-03a (§5.1) — vista da lista. Ausente = o comportamento de sempre (sem aggregate, datas
  // lenientes). Presente = predicado de aberto, ordem por vencimento e aggregate do recorte inteiro.
  readonly view?: FinancialTitleListView;
  // B-LEG-M04-03a (§5.1) — situações da vista (o predicado de aberto, R8). Vem do serviço, nunca do corpo.
  readonly statuses?: readonly string[];
  readonly direction?: string;
  // B-LEG-M04-02a (§3.1) — recorte por lados permitidos: quem só tem um lado vê só aquele lado,
  // nos itens E no total. Ausente = os dois lados (quem tem a chave geral).
  readonly directions?: readonly string[];
  readonly sourceTypes?: readonly string[];
  readonly sourceId?: string;
  readonly status?: string;
  readonly partyType?: string;
  readonly costCenterId?: string;
  // B-LEG-M12-08b-a (§3, t2-14) — "sem centro de custo": cost_center_id IS NULL, nas linhas E no total. Com
  // costCenterId explícito junto, o recorte fica vazio (os dois predicados valem).
  readonly withoutCostCenter?: boolean;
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
  // B-LEG-M04-03a (§5.1, R9) — filtros novos da lista: pessoa (id e busca normalizada por nome), busca
  // livre (nome OU documento, normalizada) e o período CIVIL do vencimento — datas 'YYYY-MM-DD'
  // inclusivas, no fuso do negócio, com a regra da meia-noite UTC (R9). Só valem com `view`.
  readonly partyId?: string;
  readonly partyName?: string;
  readonly search?: string;
  readonly dueCivilFrom?: string;
  readonly dueCivilTo?: string;
  // B-SEG-FINANCEIRO-PATIO — recorte da lista: ausente = organização inteira; `[]` = nada.
  readonly yardIds?: readonly string[];
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialTitleResult = {
  readonly items: readonly FinancialTitle[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  // B-LEG-M04-03a (R8) — existe só quando a lista foi pedida com `view`.
  readonly aggregate?: FinancialTitleListAggregate;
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
  readonly documentText?: string; // cliente: o documento como foi enviado, para achar o cadastro antigo
  readonly phone?: string;
  readonly email?: string;
  readonly address?: string;
  readonly city?: string;
  readonly state?: string;
  readonly zipCode?: string;
  readonly notes?: string;
  readonly category?: string; // fornecedor
  readonly accessScopes?: readonly { readonly type: "BRANCH" | "YARD" | "AUTHORITY"; readonly resourceId: string }[]; // fornecedor
};

// Resultado da ponte: a pessoa vinculada ao título. created=true → cadastro novo; false → reuso por documento.
export type PartyBridgeResult = {
  readonly type: QuickPartyType;
  readonly id: string;
  readonly name: string;
  readonly document?: string;
  readonly created: boolean;
};
