// Ω2-b — Filiais (cadastro denso, multi-tenant). Espelho de price-tables/tariffs (Ω2-a),
// com a diferença-chave de que NÃO há isActive: a situação vem do enum `status`
// ('active' | 'inactive'), e o `code` é chave natural IMUTÁVEL após a criação (lição do
// veto B2 de Tarifas — nunca dar falso sucesso editando campo que o backend ignora).

// Situação da filial — enum do backend. Rótulo PT-BR FEMININO ("Ativa"/"Inativa") no adapter.
export type BranchStatus = "active" | "inactive";

// B-LEG-M12-11 — dados cadastrais da empresa legada (= filial, D-M02-7). Todos opcionais/nulos.
// B-LEG-M12-11b — entram CNPJ (14 dígitos; o servidor valida os dígitos verificadores) e o e-mail
// da empresa. O logo vive no storage único de anexos; a filial carrega só `logoAttachmentId`.
export type BranchCompanyFields = {
  readonly cnpj: string | null;
  readonly tradeName: string | null;
  readonly stateRegistration: string | null;
  readonly phone: string | null;
  readonly companyEmail: string | null;
  readonly postalCode: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly cityIbge: string | null;
  readonly state: string | null;
  readonly contactName: string | null;
  readonly contactEmail: string | null;
  readonly contactPhone: string | null;
  readonly accountantName: string | null;
  readonly accountantEmail: string | null;
  readonly accountantPhone: string | null;
};

/** Timbre textual estreito devolvido pelo processo, sem identificadores do cadastro da filial. */
export type IssuingLetterhead = {
  readonly source: "BRANCH";
  readonly displayName: string;
  readonly cnpj: string | null;
  readonly phone: string | null;
  readonly companyEmail: string | null;
  readonly address: {
    readonly postalCode: string | null;
    readonly street: string | null;
    readonly number: string | null;
    readonly district: string | null;
    readonly city: string | null;
    readonly state: string | null;
  };
};

// F3 (B-FECHA-CADASTROS-USUARIO) — o setor é uma filial tipada (M12 pergunta 1 = A): `kind` separa Filial, Setor e UOP.
export type BranchKind = "FILIAL" | "SETOR" | "UOP";

export const BRANCH_KINDS: readonly BranchKind[] = ["FILIAL", "SETOR", "UOP"];

/** Modelo do termo de liberação impresso pela filial (e pelo pátio que ainda não tem filial). */
export type TermTemplate = "DEFAULT" | "PRF";

export type BranchItem = {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly kind: BranchKind;
  /** Filial-mãe (setor) ou setor-mãe (UOP); `null` na filial. */
  readonly parentBranchId: string | null;
  readonly status: BranchStatus;
  /** B-LEG-M12-11b — id do anexo com o logo (gerenciado pelas rotas de logo; nunca editável no form). */
  readonly logoAttachmentId: string | null;
  readonly receitaStatus?: string | null;
  readonly receitaStatusDate?: string | null;
  readonly receitaCheckedAt?: string | null;
  /** Ausente = o servidor não informou; a tela não afirma o termo comum no lugar dele. */
  readonly termTemplate?: TermTemplate;
  readonly createdAt: string;
  readonly updatedAt: string;
} & BranchCompanyFields;

export type BranchesPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type BranchesSource = "api" | "mock" | "fallback";

export type BranchesData = {
  /** O servidor recusou a leitura (401/403). */
  readonly refused?: boolean;
  readonly items: BranchItem[];
  readonly pagination: BranchesPagination;
  readonly source: BranchesSource;
  readonly fallbackReason?: string;
};

// Situação de cadastro — mesmo vocabulário da dense-list ("all"/"active"/"inactive");
// no servidor mapeia para o query param `status` (não existe `is_active` em Filiais).
export type BranchActiveFilter = "all" | "active" | "inactive";

export type BranchesFilters = {
  readonly search: string;
  readonly isActive: BranchActiveFilter;
  /** F3 — tipo pedido ao servidor (`kind`); sem ele o servidor devolve todos os tipos. */
  readonly kind?: BranchKind;
  // Janela de busca (parâmetro `limit` do backend); ordenação/paginação são client-side.
  readonly limit?: number;
  readonly offset?: number;
};

export type BranchesApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Criação — nome e código obrigatórios. O código é a chave natural (409 se duplicado).
export type BranchCreatePayload = {
  readonly name: string;
  readonly code: string;
  /** F3 — só `SETOR` é cadastrado pela tela (UOP pede setor e pátio e fica para o fluxo de UOP). */
  readonly kind?: BranchKind;
  readonly parentBranchId?: string;
  readonly termTemplate?: TermTemplate;
  readonly receitaLookupId?: string;
} & Partial<BranchCompanyFields>;

// Atualização — `code` é IMUTÁVEL (fica fora do payload na edição; input desabilitado com
// dica). Desativar/reativar acontece pela transição de `status` no próprio modal.
export type BranchUpdatePayload = {
  readonly name?: string;
  readonly status?: BranchStatus;
  readonly termTemplate?: TermTemplate;
  readonly receitaLookupId?: string;
} & Partial<BranchCompanyFields>;

export type BranchField = Exclude<keyof BranchCreatePayload, "receitaLookupId">;

export type BranchReceitaFields = {
  readonly name: string | null;
  readonly tradeName: string | null;
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly postalCode: string | null;
  readonly cityIbge: string | null;
};

export type BranchReceitaLookup = {
  readonly lookupId: string;
  readonly cnpj: string;
  readonly checkedAt: string;
  readonly nearLimit: boolean;
  readonly fields: BranchReceitaFields;
  readonly primaryCnae: { readonly code: string | null; readonly description: string | null };
  readonly situation: { readonly status: string; readonly statusDate: string };
};

export type BranchFieldError = {
  readonly field: BranchField;
  readonly message: string;
};
