import type { FinancialTitle } from "../financial-titles/financial-title.types.js";

/** B-FROTA-INTERLIGADA F3 — cartão da frota. O número do cartão nunca entra no sistema: só os últimos dígitos. */
export type FleetCard = {
  readonly id: string;
  readonly tenantId: string;
  readonly label: string;
  readonly operatorName: string;
  readonly lastDigits?: string;
  readonly closingDay: number;
  readonly dueDay: number;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type FleetCardFields = Pick<FleetCard, "label" | "operatorName" | "lastDigits" | "closingDay" | "dueDay" | "isActive">;
export type CreateFleetCardInput = FleetCardFields & { readonly tenantId: string; readonly userId: string };
/** `lastDigits: null` limpa; campo ausente mantém. */
export type UpdateFleetCardInput = Partial<Omit<FleetCardFields, "lastDigits">> & {
  readonly lastDigits?: string | null;
  readonly tenantId: string;
  readonly userId: string;
  readonly fleetCardId: string;
};

export type FleetCardReader = { readonly tenantId: string; readonly userId: string };

export const FLEET_CARD_INVOICE_STATUSES = ["open", "overdue", "paid"] as const;
export type FleetCardInvoiceStatus = (typeof FLEET_CARD_INVOICE_STATUSES)[number];

/** Fatura = as contas do cartão com o mesmo vencimento e o mesmo pátio (a baixa agrupada paga um pátio por vez). */
export type FleetCardInvoiceKey = { readonly fleetCardId: string; readonly dueDate: string; readonly yardId?: string };
export type FleetCardInvoice = FleetCardInvoiceKey & {
  readonly cardLabel: string;
  readonly operatorName: string;
  readonly lastDigits?: string;
  readonly yardName?: string;
  readonly purchases: number;
  readonly totalCents: number;
  readonly openCents: number;
  readonly status: FleetCardInvoiceStatus;
};

export type ListFleetCardInvoicesInput = {
  readonly reader: FleetCardReader;
  readonly today: string;
  readonly fleetCardId?: string;
  readonly status?: FleetCardInvoiceStatus;
  readonly limit: number;
  readonly offset: number;
};

export type FleetCardInvoicePage = {
  readonly items: readonly FleetCardInvoice[];
  readonly total: number;
  /** Os indicadores respeitam o cartão escolhido, mas não a situação: são eles que trocam a situação na tela. */
  readonly summary: Readonly<Record<FleetCardInvoiceStatus, { readonly invoices: number; readonly cents: number }>>;
};

export type FleetCardInvoiceTitles = { readonly items: readonly FinancialTitle[]; readonly total: number };

export class FleetCardError extends Error {
  constructor(readonly statusCode: number, readonly code: string, readonly reason: string, message: string, readonly field?: string) {
    super(message);
    this.name = "FleetCardError";
  }
}

export function fleetCardNotFoundError(): FleetCardError {
  return new FleetCardError(404, "FLEET_CARD_NOT_FOUND", "not_found", "Cartão da frota não encontrado.");
}

export function duplicateFleetCardError(): FleetCardError {
  return new FleetCardError(409, "FLEET_CARD_CONFLICT", "duplicate_fleet_card", "Já existe um cartão com este apelido.", "label");
}
