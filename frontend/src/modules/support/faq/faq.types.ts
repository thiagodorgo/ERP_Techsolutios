// B-LEG-M12-10 — Dúvidas (FAQ). Espelho do padrão de Cadastros (tags). Dúvidas vivas e
// pesquisáveis no ERP; manuais ficam como documentos estáticos (módulo documents).

export type FaqItem = {
  readonly id: string;
  readonly topic: string;
  readonly subject: string;
  readonly answer: string;
  // true = item global, disponível a todas as organizações (nunca criado pela tela de organização).
  readonly isGlobal: boolean;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type FaqPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type FaqSource = "api" | "mock" | "fallback";

export type FaqData = {
  readonly items: FaqItem[];
  readonly pagination: FaqPagination;
  readonly source: FaqSource;
  readonly fallbackReason?: string;
};

// Situação de cadastro — mesmo vocabulário da dense-list ("all"/"active"/"inactive").
export type FaqActiveFilter = "all" | "active" | "inactive";

export type FaqFilters = {
  readonly search: string;
  readonly isActive: FaqActiveFilter;
  readonly limit?: number;
};

export type FaqApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type FaqCreatePayload = {
  readonly topic: string;
  readonly subject: string;
  readonly answer: string;
};

export type FaqUpdatePayload = Partial<FaqCreatePayload> & {
  readonly isActive?: boolean;
};

export type FaqField = keyof FaqCreatePayload;

export type FaqFieldError = {
  readonly field: FaqField;
  readonly message: string;
};
