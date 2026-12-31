import type { Permission, Role } from "../core-saas/permissions/catalog.js";

// B-LEG-M04-03a (§5.1) — LIQUIDAÇÕES: as listas do dinheiro que já andou (Recebidos, tela
// financeiro-008, e Pagos, financeiro-012 do sistema antigo). Uma linha por LANÇAMENTO de título, nunca
// por título: o mesmo título aparece enquanto houver baixas. O período é a DATA DO PAGAMENTO (R9), não
// o vencimento. Só leitura — nada aqui escreve dinheiro.
//
// Liquidação = lançamento com title_id, não apagado, que NÃO é contra-lançamento (reversal_of nulo) e
// NÃO tem estorno ativo (nenhum contra-lançamento vivo apontando para ele). Estornado e contra-lançamento
// ficam FORA das duas listas (A3): o dinheiro voltou.

export const FINANCIAL_SETTLEMENT_LIST_VIEWS = ["received", "paid"] as const;

export type FinancialSettlementListView = (typeof FINANCIAL_SETTLEMENT_LIST_VIEWS)[number];

// A vista decide o LADO do título: recebido = a receber; pago = a pagar (§5.1).
export const FINANCIAL_SETTLEMENT_VIEW_DIRECTIONS = {
  received: "receivable",
  paid: "payable",
} as const satisfies Record<FinancialSettlementListView, string>;

export type FinancialSettlementActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  // B-LEG-M04-02a (§3.1) — negações individuais VIGENTES do ator (a regra por lado as lê).
  readonly deniedPermissions?: readonly Permission[];
};

// A linha da lista (contrato §5.1): dinheiro em CENTAVOS (R1), sem tenant_id, sem valor nominal do título.
export type FinancialSettlementItem = {
  readonly entryId: string;
  readonly titleId: string;
  readonly occurredAt: Date;
  readonly amountCents: number;
  readonly abatementCents: number;
  /** O abatimento da linha é a diferença trazida do sistema antigo, não um desconto dado aqui. */
  readonly legacyDifference?: true;
  /** Essa diferença veio sem quem a registrou. */
  readonly authorMissing?: true;
  readonly paymentMethod: string;
  readonly accountId: string;
  readonly partyName: string;
  readonly document?: string;
};

// R8 — o total do RECORTE INTEIRO (só dinheiro, R2: o abatimento entra na fatia 03d).
export type FinancialSettlementAggregate = {
  readonly count: number;
  readonly amountCents: number;
};

export type ListFinancialSettlementInput = {
  readonly searchDocumentOnly?: boolean;
  readonly tenantId: string;
  readonly view: FinancialSettlementListView;
  // B-LEG-M04-02a (§3.1) — recorte por lados permitidos: vale nas linhas E no total (M9). O serviço
  // sempre o resolve (a vista já fixa o lado); ausente = sem recorte, e só a mutação o remove.
  readonly directions?: readonly string[];
  // B-SEG-FINANCEIRO-PATIO (§4.4-1) — a linha aparece quando o lançamento E o título são visíveis.
  // Ausente = organização inteira; lista vazia falha fechado (nada casa). Vale em linhas E no total.
  readonly yardIds?: readonly string[];
  // Filtros do TÍTULO (a linha é um lançamento, mas o recorte é o do título dele).
  readonly partyId?: string;
  readonly partyName?: string;
  readonly search?: string;
  readonly costCenterId?: string;
  readonly financialCategoryId?: string;
  readonly originCategoryId?: string;
  readonly documentTypeId?: string;
  // Filtros do LANÇAMENTO: a conta onde o dinheiro andou e a forma REALIZADA (a prevista é a do título).
  readonly accountId?: string;
  readonly paymentMethod?: string;
  // R9 — período pela data do pagamento, em datas civis inclusivas no fuso do negócio.
  readonly occurredCivilFrom?: string;
  readonly occurredCivilTo?: string;
  readonly limit: number;
  readonly offset: number;
};

// A página (sem total): os totais vêm do `aggregate`, calculado pelo MESMO predicado.
export type ListFinancialSettlementPage = {
  readonly items: readonly FinancialSettlementItem[];
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialSettlementResult = ListFinancialSettlementPage & {
  readonly aggregate: FinancialSettlementAggregate;
};

export class FinancialSettlementError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialSettlementError";
  }
}

function invalid(reason: string, message: string): FinancialSettlementError {
  return new FinancialSettlementError(400, "FINANCIAL_SETTLEMENT_FILTER_INVALID", reason, message);
}

function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

// `view` é OBRIGATÓRIA e ESTRITA: o contrato só define ?view=received|paid (§5.1). Ausente ou fora da
// lista fechada é erro de contrato (400), não lista vazia.
export function parseSettlementListView(value: unknown): FinancialSettlementListView {
  const normalized = optionalString(value);
  if (normalized === undefined || !(FINANCIAL_SETTLEMENT_LIST_VIEWS as readonly string[]).includes(normalized)) {
    throw invalid("invalid_view", `view is required and must be one of: ${FINANCIAL_SETTLEMENT_LIST_VIEWS.join(", ")}.`);
  }
  return normalized as FinancialSettlementListView;
}

// R9 — datas CIVIS inclusivas ('YYYY-MM-DD'); formato ou dia fora de range é 400.
export function parseSettlementCivilDate(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (parts === null) {
    throw invalid(`invalid_${field}`, `${field} must be a civil date in the YYYY-MM-DD format.`);
  }
  const roundTrip = new Date(`${normalized}T00:00:00.000Z`);
  if (Number.isNaN(roundTrip.getTime()) || roundTrip.toISOString().slice(0, 10) !== normalized) {
    throw invalid(`invalid_${field}`, `${field} must be a civil date in the YYYY-MM-DD format.`);
  }
  return normalized;
}

export function parseSettlementToken(value: unknown): string | undefined {
  return optionalString(value)?.toLowerCase();
}

// Mesmo intervalo da lista de títulos (1..100, padrões 20 e 0), com o erro do próprio módulo.
export function parseSettlementLimit(value: unknown): number {
  const raw = optionalString(value);
  if (raw === undefined) return 20;
  const parsed = /^[0-9]+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw invalid("invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseSettlementOffset(value: unknown): number {
  const raw = optionalString(value);
  if (raw === undefined) return 0;
  const parsed = /^[0-9]+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw invalid("invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

// O lado pedido e não permitido é 403 (a ordem dos códigos do §4.2: nada de objeto de outra
// organização aqui — a lista é sempre da organização do ator).
export function settlementDirectionForbiddenError(): FinancialSettlementError {
  return new FinancialSettlementError(
    403,
    "FINANCIAL_SETTLEMENT_FORBIDDEN",
    "direction_forbidden",
    "The actor is not allowed to read this side of the financial settlements.",
  );
}
