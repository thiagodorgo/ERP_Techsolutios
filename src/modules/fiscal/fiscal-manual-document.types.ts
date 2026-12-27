import type { Prisma } from "@prisma/client";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";

export type FiscalManualDocumentType = "NFSE" | "CTE";
export type FiscalManualDocumentStatus = "REGISTERED" | "VOIDED";

export type FiscalManualProcessScope = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly yardId: string | null;
};

export interface FiscalManualDocumentAuthorization {
  // A implementação Prisma do autorizador usa este mesmo tx para conferir e travar
  // o pátio e as concessões do ator. Na memória, tx é undefined.
  authorize(scope: FiscalManualProcessScope, tx?: Prisma.TransactionClient): Promise<void>;
}

type FiscalManualActionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly now: Date;
};

export type RegisterFiscalManualDocumentInput = FiscalManualActionInput & {
  readonly documentType: FiscalManualDocumentType;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly accessKey?: string | null;
  readonly documentUrl?: string | null;
  readonly notes?: string | null;
  readonly justification: string;
};

export type VoidFiscalManualDocumentInput = FiscalManualActionInput & {
  readonly documentId: string;
  readonly reason: string;
};

export type FiscalManualDocument = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly yardId: string;
  readonly documentType: FiscalManualDocumentType;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly accessKey: string | null;
  readonly documentUrl: string | null;
  readonly notes: string | null;
  readonly justification: string;
  readonly origin: "MANUAL";
  readonly status: FiscalManualDocumentStatus;
  readonly voidReason: string | null;
  readonly voidedAt: Date | null;
  readonly voidedBy: string | null;
  readonly voidClientActionId: string | null;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly payloadDigest: string;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type FiscalManualDocumentResult = {
  readonly document: FiscalManualDocument;
  readonly replayed: boolean;
};

export type FiscalManualDocumentAudit = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly entityId: string;
} & ({
  readonly action: "fiscal.manual_document.registered";
  readonly metadata: {
    readonly status: "REGISTERED";
    readonly documentType: FiscalManualDocumentType;
    readonly justification: string;
  };
} | {
  readonly action: "fiscal.manual_document.voided";
  readonly metadata: { readonly status: "VOIDED"; readonly justification: string };
});

const errorCodes = {
  400: "BAD_REQUEST",
  404: "NOT_FOUND",
  409: "FISCAL_MANUAL_DOCUMENT_CONFLICT",
  422: "VALIDATION_ERROR",
} as const;

export class FiscalManualDocumentError extends CoreSaasError {
  constructor(statusCode: keyof typeof errorCodes, reason: string) {
    super(statusCode, errorCodes[statusCode], reason, reason);
  }
}
