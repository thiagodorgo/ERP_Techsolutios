import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import {
  FINANCIAL_ENTRY_PAYMENT_METHODS,
  type FinancialEntryPaymentMethod,
} from "../financial-entries/financial-entry.types.js";

export type DocumentTypeActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// B-LEG-M12-03 — forma/tipo de documento financeiro do velho (tipo_docto) mapeia para UM dos 6 meios
// fixos do ERP. A fonte única do domínio é FINANCIAL_ENTRY_PAYMENT_METHODS (financial-entry.types.ts);
// nada de meio inventado (decisão 3 = recomendação A: mapa direto + sobras na área de espera).
export const DOCUMENT_TYPE_PAYMENT_METHODS = FINANCIAL_ENTRY_PAYMENT_METHODS;
export type DocumentTypePaymentMethod = FinancialEntryPaymentMethod;

export const DOCUMENT_TYPE_PAYMENT_METHOD_LABELS: Readonly<Record<DocumentTypePaymentMethod, string>> = {
  cash: "Dinheiro",
  pix: "PIX",
  boleto: "Boleto",
  card: "Cartão",
  transfer: "Transferência",
  check: "Cheque",
};

export function isDocumentTypePaymentMethod(value: unknown): value is DocumentTypePaymentMethod {
  return typeof value === "string" && (DOCUMENT_TYPE_PAYMENT_METHODS as readonly string[]).includes(value);
}

// Cadastro de forma de pagamento. Chave natural [tenant_id, short_name] (sigla 2 letras — a chave que
// resolve a forma no mapa ct_tipdoc). Desativação lógica via is_active (sem delete físico). code preserva
// o dc_codigo legado (opcional para formas criadas no ERP; o original vai a LegacyRecordMap.legacy_code).
// payment_method é app-validado contra os 6 meios (nunca string livre).
export type DocumentType = {
  readonly id: string;
  readonly tenantId: string;
  readonly code?: number;
  readonly name: string;
  readonly shortName: string;
  readonly paymentMethod: DocumentTypePaymentMethod;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListDocumentTypeInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly paymentMethod?: DocumentTypePaymentMethod;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListDocumentTypeResult = {
  readonly items: readonly DocumentType[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateDocumentTypeInput = Omit<
  DocumentType,
  "id" | "isActive" | "createdAt" | "updatedAt"
> & {
  readonly isActive?: boolean;
};

export type UpdateDocumentTypeInput = Partial<
  Pick<DocumentType, "code" | "name" | "shortName" | "paymentMethod" | "isActive" | "updatedBy">
> & {
  readonly tenantId: string;
  readonly documentTypeId: string;
};

export class DocumentTypeError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "DocumentTypeError";
  }
}
