// Ω4C PR-03 — Extrato do Profissional (razão financeiro POR profissional). DTO camelCase do backend
// /professional-statements. §2.8/LGPD: o DTO NUNCA traz tenant_id/source_id/client_action_id nem CNH — só
// o nome do profissional como rótulo (professionalName). `runningBalance`/summary são DERIVADOS server-side.

// Enums em INGLÊS no contrato (labels PT-BR só na fronteira de apresentação — statement.adapter.ts).
export type StatementEntryType = "damage" | "fine" | "remuneration" | "adjustment";
export type StatementDirection = "debit" | "credit";
export type StatementStatus = "pending" | "settled" | "cancelled";

// Uma PARCELA do extrato (linha da lista densa). `amount` é o valor DA PARCELA (> 0); a direção define o
// sinal na apresentação. `runningBalance` é o saldo corrente acumulado até a linha (Σcredit − Σdebit).
export type ProfessionalStatementEntry = {
  readonly id: string;
  readonly operatorProfileId: string;
  readonly groupId: string;
  readonly entryType: string;
  readonly direction: string;
  readonly description: string | null;
  readonly amount: number;
  readonly currency: string;
  readonly installmentNumber: number;
  readonly installmentTotal: number;
  readonly dueDate: string;
  readonly competencia: string;
  readonly status: string;
  readonly settledAt: string | null;
  readonly sourceType: string | null;
  readonly createdAt: string;
  readonly runningBalance: number;
};

// Resumo agregado (DERIVADO server-side): Saldo = Σcredit − Σdebit. Positivo = a empresa deve ao
// profissional; negativo = o profissional deve à empresa (D-Ω4C-EXTRATO-DIRECTION).
export type ProfessionalStatementSummary = {
  readonly currentBalance: number;
  readonly totalDebits: number;
  readonly totalCredits: number;
  readonly count: number;
};

export type StatementPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

// `forbidden` é o estado §7 "acesso não permitido" (403 mapeado no service) — distinto do fallback genérico.
export type StatementSource = "api" | "mock" | "fallback" | "forbidden";

// Extrato de UM profissional. `operatorProfileId` é null enquanto nenhum profissional está selecionado.
export type ProfessionalStatementLedger = {
  readonly operatorProfileId: string | null;
  readonly professionalName: string | null;
  /** `false` só quando o servidor avisa que a pessoa está fora do alcance de quem consulta. */
  readonly manageable: boolean;
  readonly summary: ProfessionalStatementSummary;
  readonly items: ProfessionalStatementEntry[];
  readonly pagination: StatementPagination;
  readonly source: StatementSource;
  readonly fallbackReason?: string;
};

export type StatementApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Filtros server-side (janela do razão). Ordenação/paginação da tabela são client-side na dense-list.
export type StatementQuery = {
  readonly entryType?: string;
  readonly from?: string;
  readonly to?: string;
  readonly limit?: number;
  readonly offset?: number;
};

// Rascunho do AJUSTE manual validado no cliente (números podem faltar durante a digitação). O POST público
// cria SOMENTE adjustment (D-Ω4C-EXTRATO-CREATE-SCOPE) — tipo é fixo, a direção é escolhida.
export type StatementAdjustmentDraft = {
  readonly operatorProfileId: string;
  readonly direction: StatementDirection;
  readonly description: string;
  readonly amount?: number;
  readonly installmentTotal?: number;
  readonly firstDueDate: string;
};

export type StatementAdjustmentPayload = {
  // Identificação do pedido: nasce com o formulário e se repete em todo reenvio dele. O servidor não grava duas vezes.
  readonly clientActionId: string;
  readonly operatorProfileId: string;
  readonly direction: StatementDirection;
  readonly description: string;
  readonly amount: number;
  readonly installmentTotal: number;
  readonly firstDueDate: string;
};

// Lançamento (grupo) + suas parcelas — resposta de create/delete (envelope { data }).
export type ProfessionalStatementGroup = {
  readonly groupId: string;
  readonly operatorProfileId: string;
  readonly entryType: string;
  readonly direction: string;
  readonly description: string | null;
  readonly currency: string;
  readonly sourceType: string | null;
  readonly installmentTotal: number;
  readonly totalAmount: number;
  readonly installments: ProfessionalStatementEntry[];
  readonly createdAt: string;
};

// Resposta do ajuste. `group` null = resposta ilegível (não dá para afirmar que gravou). `replayed` = já estava gravado.
export type StatementAdjustmentResult = {
  readonly group: ProfessionalStatementGroup | null;
  readonly replayed: boolean;
};

// O que o pop-up mostra depois de um envio que não terminou em ajuste novo. `reload` pede à página que releia o extrato.
export type StatementAdjustmentNotice = {
  readonly title: string;
  readonly message: string;
  readonly tone: "info" | "warning" | "danger";
  readonly reload: boolean;
};

export type StatementAdjustmentField = "direction" | "description" | "amount" | "installmentTotal" | "firstDueDate";

export type StatementAdjustmentFieldError = {
  readonly field: StatementAdjustmentField;
  readonly message: string;
};
