import { apiRequest } from "../../../services/api/client";
import type { ExitDocumentsApiContext } from "./exit-documents.types";

type Field = { readonly label: string; readonly value: string | number | null };
type Photo = { readonly label: string; readonly attachmentId: string };
type Signature = { readonly label: string; readonly name: string | null; readonly status: string | null; readonly attachmentId: string | null };

export type ExitInspectionTerm = {
  readonly documentId: string;
  readonly runId: string;
  readonly title: string;
  readonly branchId: string | null;
  readonly logoAttachmentId: string | null;
  readonly company: readonly Field[];
  readonly vehicle: readonly Field[];
  readonly inspection: readonly Field[];
  readonly photos: readonly Photo[];
  readonly signatures: readonly Signature[];
};

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const list = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const fields = (value: unknown): Field[] => list(value).flatMap(({ label, value: content }) =>
  typeof label === "string" ? [{ label, value: typeof content === "number" ? content : text(content) }] : []);

export function adaptExitInspectionTerm(response: unknown): ExitInspectionTerm | null {
  const document = record(record(record(response).data).document);
  const payload = record(document.payload);
  const source = record(payload.sourceAct);
  const saved = record(payload.documentFields);
  const print = record(saved.print);
  const header = record(print.header);
  const documentId = text(document.documentId);
  const runId = text(source.id);
  if (document.documentType !== "EXIT_INSPECTION_TERM" || !documentId || source.kind !== "EXIT_CHECKLIST_RUN" || !runId) return null;

  const legacySignatures = list(saved.signatures);
  const signatures = text(print.title) ? list(print.signatures) : [
    { ...legacySignatures.find(({ role }) => role === "inspector" || role === "agent"), label: "Assinatura do Vistoriador" },
    { ...legacySignatures.find(({ role }) => role === "responsible" || role === "driver"), label: "Assinatura do Condutor" },
  ];

  return {
    documentId,
    runId,
    title: text(print.title) ?? "Termo de vistoria de saída",
    branchId: text(header.branchId),
    logoAttachmentId: text(header.logoAttachmentId),
    company: fields(header.fields),
    vehicle: fields(record(print.vehicle).fields),
    inspection: text(print.title) ? fields(record(print.inspection).fields) : list(saved.items).map(({ value }, index) => ({
      label: `Item ${index + 1}`,
      value: typeof value === "number" ? value : text(value),
    })),
    photos: list(print.photos ?? saved.photos).slice(0, 9).flatMap(({ label, attachmentId }, index) =>
      typeof attachmentId === "string" ? [{ label: text(label) ?? `Foto ${index + 1}`, attachmentId }] : []),
    signatures: signatures.map(({ label, name, status, attachmentId }) => ({
      label: text(label) ?? "Assinatura", name: text(name), status: text(status), attachmentId: text(attachmentId),
    })),
  };
}

export async function issueExitInspectionTerm(context: ExitDocumentsApiContext, processId: string, source?: { documentId: string; version: number | null }) {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/documents/EXIT_INSPECTION_TERM/issue-and-print`, {
    ...context,
    method: "POST",
    expectedStatus: 201,
    body: source ? { documentId: source.documentId, ...(source.version ? { version: source.version } : {}) } : {},
  });
  const term = adaptExitInspectionTerm(response);
  if (!term || (source && term.documentId !== source.documentId)) throw new Error("Resposta inesperada do termo.");
  return term;
}
