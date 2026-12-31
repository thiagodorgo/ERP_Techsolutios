// Ω4-2b — camada de dados das telas Cobranças (a receber) e Pagamentos (a pagar), sobre o
// backend financial-titles (Ω4-2a). O DTO espelha exatamente o que a resposta REST traz
// (§2.8: SEM tenant_id). `overdue` é DERIVADO no backend — a UI NÃO recalcula, só apresenta.

export type FinancialTitleDirection = "receivable" | "payable";
export type FinancialTitlePartyType = "customer" | "supplier" | "other";
export type FinancialTitleStatus =
  | "open"
  | "scheduled"
  | "partially_paid"
  | "paid"
  | "in_dispute"
  | "cancelled";

export type FinancialTitle = {
  readonly id: string;
  readonly direction: FinancialTitleDirection;
  readonly partyType: FinancialTitlePartyType;
  readonly partyName: string;
  readonly document: string | null;
  readonly category: string | null;
  // Só o DTO de detalhe traz `description`/`issueDate`; a lista omite → leitura defensiva vira null.
  readonly description: string | null;
  readonly amount: number;
  readonly currency: string;
  readonly issueDate: string | null;
  readonly dueDate: string;
  readonly paidAmount: number;
  /** Abatimento concedido (servidor); opcional para quem monta título à mão. */
  readonly abatementAmount?: number;
  /** Diferença da conta que o sistema antigo quitou por valor menor. Não é abatimento dado aqui. */
  readonly legacyDifferenceAmount?: number;
  /** Saldo em aberto somado pelo servidor; null (ou ausente) = o servidor não informou, e a tela não calcula. */
  readonly openBalance?: number | null;
  /** Parcela do lançamento ("02/05"), derivada no servidor; null = título sem parcelas. */
  readonly installmentLabel?: string | null;
  /** Pátio dono do título; null = título sem pátio. */
  readonly yardId?: string | null;
  readonly status: FinancialTitleStatus;
  readonly competencia: string; // 'YYYY-MM'
  readonly accountId: string | null;
  // B-LEG-M12-08bc — classificação do título (centro de custo e origem) e a pessoa, para a sugestão.
  readonly costCenterId?: string | null;
  readonly originCategoryId?: string | null;
  readonly partyId?: string | null;
  // B-SAN3-12a (§4.7) — a LISTA passa a trazer a OS de origem; opcional para quem monta título à mão (mock, testes).
  readonly workOrderId?: string | null;
  // B-LEG-M04-10 — a ORIGEM do título (lista e detalhe). `impound_process` = recebimento criado pela quitação do pátio; o
  // `sourceId` é o id do ATO de quitação (não do processo). Opcional para quem monta título à mão (mock, testes).
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly overdue: boolean; // DERIVADO no backend — não recalcular
  readonly active: boolean;
  readonly createdAt: string;
};

export type FinancialTitlesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type FinancialTitlesSource = "api" | "mock" | "fallback";

export type FinancialTitlesData = {
  readonly items: FinancialTitle[];
  readonly pagination: FinancialTitlesPagination;
  readonly source: FinancialTitlesSource;
  readonly fallbackReason?: string;
  readonly directionForbidden?: boolean;
};

export type FinancialTitlesApiContext = {
  readonly screenPath?: import("../../../services/api/client").FinanceScreenPath;
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// B-LEG-M12-08bc — POST /financial-titles/:id/classification. O servidor exige os dois vínculos.
export type ClassifyFinancialTitlePayload = {
  readonly cost_center_id: string;
  readonly origin_category_id: string;
  readonly client_action_id: string;
};

export type ClassificationRef = { readonly id: string; readonly name: string };
export type ClassificationSuggestion = { readonly costCenter: ClassificationRef | null; readonly originCategory: ClassificationRef | null };

// direction é SEMPRE fixado pela tela (receivable → Cobranças, payable → Pagamentos). Os demais
// filtros são opcionais e viram query string (?status=&overdue=&party_type=&from=&to=).
export type FinancialTitlesFilters = {
  readonly direction: FinancialTitleDirection;
  readonly status?: FinancialTitleStatus;
  readonly partyType?: FinancialTitlePartyType;
  readonly search?: string;
  readonly overdue?: boolean;
  // B-LEG-M12-08bc — filtros de classificação, sempre aplicados no servidor.
  readonly costCenterId?: string;
  readonly originCategoryId?: string;
  readonly withoutCostCenter?: boolean;
  /** Só as contas que nasceram na Frota (filtro do servidor). */
  readonly sourceGroup?: "fleet";
  readonly from?: string;
  readonly to?: string;
  // Janela de busca (parâmetro `limit` do backend, 1..100). Mitiga a subcontagem dos KPIs/tabs (P-Ω4-2B-KPI-AGREGADO).
  readonly limit?: number;
  /** Início da página no servidor. A primeira carga usa 0 e as seguintes avançam pela quantidade já carregada. */
  readonly offset?: number;
};

// B-SAN3-12b — corpo da BAIXA (POST /financial-titles/:id/pay). Cheque NÃO é meio de baixa (D-SAN3-20: entra pela
// compensação do cheque vinculado). `client_action_id` nasce ao abrir o formulário e se repete em todo reenvio (F2).
export type BaixaPaymentMethod = "pix" | "transfer" | "boleto" | "cash" | "card";

export type PayFinancialTitlePayload = {
  readonly account_id: string;
  readonly yard_id?: string;
  readonly amount: number;
  readonly payment_method: BaixaPaymentMethod;
  readonly occurred_at: string;
  readonly client_action_id: string;
  // B-LEG-M12-08H — histórico bancário escolhido na baixa (obrigatório nas telas; opcional na API geral).
  readonly financial_category_id?: string;
  // B-LEG-M04-07 — abatimento concedido na baixa: os dois juntos, e só quando quitam o título.
  readonly abatement_amount?: number;
  readonly abatement_reason?: string;
};

// B-LEG-M04-07 (07c) — corpo comum da criação de título (POST /financial-titles, …/installments e a prévia).
export type CreateTitleBase = {
  readonly direction: FinancialTitleDirection;
  readonly party_type: FinancialTitlePartyType;
  readonly party_id?: string;
  readonly party_name: string;
  readonly document?: string;
  readonly description?: string;
  readonly issue_date: string;
  readonly account_id: string;
  readonly yard_id?: string;
  readonly cost_center_id?: string;
  readonly origin_category_id?: string;
  readonly financial_category_id?: string;
};
export type CreateFinancialTitlePayload = CreateTitleBase & { readonly amount: number; readonly due_date: string; readonly client_action_id: string };
export type PreviewInstallmentsPayload = CreateTitleBase & {
  readonly total_amount: number;
  readonly installments: { readonly count: number; readonly first_due_date: string; readonly interval_months: number };
};
/** A grade vai como a prévia a mostrou: vencimento e valor de cada parcela, calculados pelo servidor. */
export type CreateInstallmentsPayload = CreateTitleBase & {
  readonly total_amount: number;
  readonly installments: readonly { readonly due_date: string; readonly amount: number }[];
  readonly client_action_id: string;
};
export type InstallmentPreview = {
  readonly totalAmount: number;
  readonly installments: readonly { readonly number: number; readonly label: string; readonly dueDate: string; readonly amount: number }[];
};

// B-J4-FINANCEIRO-DIA — corpo do PATCH /financial-titles/:id (edição de título ABERTO). Só os campos editáveis viajam;
// os imutáveis (status/paid_amount/competencia/direction/party_type) NUNCA entram no payload (M-05). O servidor recusa
// título pago/abatido (422) e amount com baixa ativa (422 title_has_active_abatement / title_has_pending_cheque).
// Só o campo que mudou viaja: campo ausente = o servidor mantém o que está gravado.
export type PatchFinancialTitlePayload = {
  readonly party_name?: string;
  readonly document?: string | null;
  readonly category?: string | null;
  readonly description?: string | null;
  readonly amount?: number;
  readonly due_date?: string;
  readonly account_id?: string | null;
};

// B-LEG-M04-07 — GET /financial-titles/:id/history: o que mudou no título, quando e por quem.
export type FinancialTitleHistoryItem = {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly actorName: string | null;
  readonly changes: Readonly<Record<string, unknown>>;
};
