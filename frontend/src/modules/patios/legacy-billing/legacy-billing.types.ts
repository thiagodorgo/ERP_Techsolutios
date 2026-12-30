// B-LEG-M03-CONFERENCIA-PERIODO (F3) — conferência do que o sistema antigo já cobrou. Contrato: a fila, a revisão e o
// registro de `/impound-processes/**/legacy-billed-period(s)`. Datas de cobrança são dias civis "AAAA-MM-DD" (texto,
// nunca convertidos por fuso); dinheiro é a string canônica do servidor. A tela não calcula diária nem total.

/** `promoted` = veio do arquivo antigo e ainda aguarda decisão: aparece na fila, sem ação. */
export type LegacyCheckStatus = "pending" | "divergent" | "confirmed" | "promoted";
export type LegacyOtherChargesAnswer = "none" | "posted";

export type LegacyQueueRow = {
  readonly processId: string;
  readonly vehiclePlate: string | null;
  readonly vehicleModel: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly enteredAt: string | null;
  /** Data do pagamento que consta no sistema antigo. NÃO é o último dia cobrado. */
  readonly paidOn: string | null;
  readonly status: LegacyCheckStatus;
  readonly billedThrough: string | null;
};

export type LegacyQueueYard = { readonly yardId: string | null; readonly yardName: string | null; readonly pending: number };

export type LegacyQueueData = {
  readonly items: readonly LegacyQueueRow[];
  readonly batchCount: number | null;
  readonly batchCandidates: readonly LegacyBatchCandidate[];
  readonly summary: Readonly<Record<LegacyCheckStatus, number>>;
  readonly byYard: readonly LegacyQueueYard[];
  readonly total: number;
  readonly offset: number;
};

export type LegacyQueueQuery = {
  readonly status: LegacyCheckStatus | "all";
  readonly batchPreview?: boolean;
  readonly batchOnly?: boolean;
  readonly yardId: string | null;
  readonly search: string;
  readonly limit: number;
  readonly offset: number;
};

export const EMPTY_LEGACY_QUEUE: LegacyQueueData = {
  items: [],
  batchCount: null,
  batchCandidates: [],
  summary: { pending: 0, divergent: 0, confirmed: 0, promoted: 0 },
  byYard: [],
  total: 0,
  offset: 0,
};

export type LegacyCheckRecord = {
  readonly id: string;
  readonly status: "confirmed" | "divergent";
  readonly billedThrough: string | null;
  readonly otherCharges: LegacyOtherChargesAnswer | null;
  readonly note: string | null;
  readonly checkedAt: string | null;
  readonly checkedByName: string | null;
};

export type LegacyErpCharge = {
  readonly id: string;
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly description: string;
  /** Valor líquido (já descontado o estorno), do servidor. */
  readonly netAmount: string;
  readonly settled: boolean;
};

/** Pagou tudo no sistema antigo: a diária parou nesse dia. Sempre calculado pelo servidor. */
export type LegacyPaidStop = {
  readonly paidStopDay: string | null;
  /** Pararia, mas ainda há cobrança em aberto no ERP. */
  readonly stopBlockedByOpenCharges: boolean;
  /** O que está em aberto no ERP fora as diárias. */
  readonly openAmount: string | null;
};

export type LegacyEffect = LegacyPaidStop & {
  readonly firstErpDay: string | null;
  readonly dailies: number;
  /** Diárias do ERP que este registro estornaria. */
  readonly reversedDailies: number;
  /** Dias já pagos também no ERP: enquanto houver, o servidor recusa o registro. */
  readonly settledDays: readonly string[];
  readonly unitAmount: string | null;
  readonly total: string | null;
  readonly capRemaining: number | null;
  /** Falta tarifa vigente na data de entrada: o ERP não consegue lançar as diárias. */
  readonly blocked: boolean;
};

/** Por onde o sistema antigo pode ter recebido. */
export type LegacyEvidenceSignal = "paid_date" | "title_settled" | "gateway_paid" | "invoice";

export type LegacyEvidenceItem = {
  /** Nulo: o sistema antigo não diz se é reboque ou outra cobrança. */
  readonly kind: "REMOVAL" | "ADDITIONAL" | null;
  readonly description: string;
  /** Nulo: sem valor comprovado. Nunca vira zero. */
  readonly amount: string | null;
};

/** O resumo do sistema antigo. `hash` identifica exatamente o que a pessoa viu. */
export type LegacyEvidence = {
  readonly hash: string;
  readonly signals: readonly LegacyEvidenceSignal[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
  readonly items: readonly LegacyEvidenceItem[];
};

export type LegacyReview = {
  /** Nulo: sem resumo carregado ou sem acesso ao financeiro antigo. */
  readonly evidence: LegacyEvidence | null;
  /** `person` = o servidor não sugere nada: quem decide é a pessoa. */
  readonly suggestion: "nothing_received" | "person";
  readonly current: LegacyCheckRecord | null;
  readonly history: readonly LegacyCheckRecord[];
  /** Por que não dá para registrar agora (código do servidor); nulo quando dá. */
  readonly blockedReason: string | null;
  /** Dia da entrada e hoje, no fuso do pátio. */
  readonly entryDay: string | null;
  readonly today: string | null;
  readonly paidOn: string | null;
  /** A data do sistema antigo não serve: dia que não existe ou no futuro. */
  readonly paidOnIssue: "invalid" | "future" | null;
  readonly charges: readonly LegacyErpCharge[];
  readonly effect: LegacyEffect | null;
  /** A parada que vale hoje pelo registro atual; nulo sem conferência válida. */
  readonly currentPaidStop: LegacyPaidStop | null;
  /** O servidor diz se a pessoa pode lançar cobrança nova com valor digitado (charging:create + organização inteira). */
  readonly canPostNewItems: boolean;
};

export type LegacyNewCharge = {
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly description: string;
  readonly amount: string;
  /** A pessoa confirmou que esta cobrança digitada é de outro serviço, diante da lista de serviços que leu. */
  readonly distinct_from_catalog?: true;
  readonly confirmed_catalog_services?: readonly { readonly id: string; readonly name: string }[];
};

/** Corpo do POST, em snake_case, igual ao contrato. */
export type LegacyCheckBody = {
  readonly status: "confirmed" | "divergent";
  readonly legacy_billed_through: string | null;
  readonly nothing_billed: boolean;
  readonly prepaid: boolean;
  readonly other_charges?: {
    readonly answer: LegacyOtherChargesAnswer;
    readonly new_items: readonly LegacyNewCharge[];
    readonly existing_charge_ids: readonly string[];
  };
  readonly note: string | null;
  readonly expected_check_id: string | null;
  /** O resumo que a pessoa viu; ausente quando não há resumo. */
  readonly evidence_hash?: string;
};

export type LegacyCheckResult = {
  readonly reversedDailies: number;
  readonly postedDailies: number;
  readonly postingBlocked: boolean;
};

export type LegacyGate = { readonly applies: boolean; readonly status: "not_applicable" | "pending" | "confirmed" | "divergent" };

export type LegacyBillingApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// B-LEG-M03-CONFERENCIA-PERIODO (F5) — janela do lote. Um candidato é um processo que "bate exatamente" com o antigo
// (nada cobrado, ou cobrado e recebido por inteiro) e ainda não tem registro. A lista vem de quem abre a janela; o
// servidor reconfere cada hash NA HORA de gravar, e o que mudou volta recusado. `evidenceHash` é o sha256 do resumo
// (64 hex), igual ao que o servidor gravou na carga.
export type LegacyBatchVerdict = "nothing_billed" | "billed_and_received";

export type LegacyBatchCandidate = {
  readonly processId: string;
  readonly evidenceHash: string;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly yardName: string | null;
  readonly enteredAt: string | null;
  readonly verdict: LegacyBatchVerdict;
  readonly billedThrough: string | null;
};

export type LegacyBatchResultItem =
  | { readonly processId: string; readonly accepted: true; readonly verdict: LegacyBatchVerdict; readonly status: string }
  | { readonly processId: string; readonly accepted: false; readonly reason: string | null; readonly message: string };

export type LegacyBatchResult = {
  readonly acceptedCount: number;
  readonly refusedCount: number;
  readonly results: readonly LegacyBatchResultItem[];
};

export const EMPTY_LEGACY_BATCH_RESULT: LegacyBatchResult = { acceptedCount: 0, refusedCount: 0, results: [] };
