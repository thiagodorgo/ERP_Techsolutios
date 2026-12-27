import type { FiscalManualDocument } from "./fiscal-manual-document.types.js";
import type { FiscalDocument, FiscalDocumentStatus } from "./fiscal-document.types.js";

type Attachments = { readonly attachmentIds: readonly string[] };
type ManualHeader = Pick<FiscalManualDocument, "id" | "documentType" | "documentNumber" | "issueDate" | "createdAt" | "status" | "documentUrl"> & Attachments;
type IssuedHeader = Pick<FiscalDocument, "id" | "documentType" | "number" | "issuedAt" | "createdAt" | "status"> & Attachments;
export type LegacyFiscalHeader = {
  readonly id: string;
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly createdAt: Date;
  readonly status: string | null;
} & Attachments;

export type FiscalDocumentReadItem = {
  readonly id: string;
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  readonly issueDate: string | null;
  readonly createdAt: string;
  readonly origin: "MANUAL" | "ISSUED" | "LEGACY";
  readonly status: string | null;
  readonly documentUrl: string | null;
  readonly attachmentIds: readonly string[];
};

export function projectFiscalDocuments(input: {
  readonly manual: readonly ManualHeader[];
  readonly issued: readonly IssuedHeader[];
  readonly legacy: readonly LegacyFiscalHeader[];
}): { readonly detail: readonly FiscalDocumentReadItem[]; readonly column: { readonly documents: readonly FiscalDocumentReadItem[]; readonly count: number } } {
  const detail: FiscalDocumentReadItem[] = [
    ...input.manual.map(row => ({ id: row.id, documentType: row.documentType, documentNumber: row.documentNumber, issueDate: row.issueDate, createdAt: row.createdAt.toISOString(), origin: "MANUAL" as const, status: row.status, documentUrl: row.documentUrl, attachmentIds: [...row.attachmentIds] })),
    ...input.issued.map(row => ({ id: row.id, documentType: row.documentType, documentNumber: row.number ?? null, issueDate: row.issuedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(), origin: "ISSUED" as const, status: row.status as FiscalDocumentStatus, documentUrl: null, attachmentIds: [...row.attachmentIds] })),
    ...input.legacy.map(row => ({ id: row.id, documentType: row.documentType, documentNumber: row.documentNumber, issueDate: row.issueDate, createdAt: row.createdAt.toISOString(), origin: "LEGACY" as const, status: row.status, documentUrl: null, attachmentIds: [...row.attachmentIds] })),
  ];
  const compare = (a: string, b: string) => a < b ? 1 : a > b ? -1 : 0;
  detail.sort((a, b) => Date.parse(b.issueDate ?? b.createdAt) - Date.parse(a.issueDate ?? a.createdAt) || compare(a.createdAt, b.createdAt) || compare(a.id, b.id) || compare(a.origin, b.origin));
  const active = detail.filter(row => row.status !== "VOIDED" && row.status !== "CANCELLED");
  return { detail, column: { documents: active.slice(0, 4), count: active.length } };
}

