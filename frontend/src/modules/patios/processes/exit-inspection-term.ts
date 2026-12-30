import { apiRequest } from "../../../services/api/client";
import type { ExitDocumentsApiContext } from "./exit-documents.types";

type Field = {
  readonly label: string;
  readonly value: string | number | null;
  readonly x?: number;
  readonly y?: number;
  readonly valueX?: number;
};
type Photo = {
  readonly label: string;
  readonly attachmentId: string | null;
  readonly page?: number;
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly movedToAppendix?: boolean;
};
type Signature = { readonly label: string; readonly name: string | null; readonly status: string | null; readonly attachmentId: string | null };

export type ExitInspectionTerm = {
  readonly documentId: string;
  readonly runId: string;
  readonly legacyLayout: boolean;
  readonly title: string;
  readonly branchId: string | null;
  readonly logoAttachmentId: string | null;
  readonly company: readonly Field[];
  readonly vehicle: readonly Field[];
  readonly inspection: readonly Field[];
  readonly observation: string | null;
  readonly refusal: {
    readonly reason: string | null;
    readonly witnesses: readonly string[];
    readonly observation: string | null;
  } | null;
  readonly photos: readonly Photo[];
  readonly signatures: readonly Signature[];
};

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : null;
const list = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const fields = (value: unknown): Field[] => list(value).flatMap(({ label, value: content, x, y, valueX }) =>
  typeof label === "string" ? [{ label, value: typeof content === "number" ? content : text(content), x: number(x), y: number(y), valueX: number(valueX) }] : []);

function historicalAnswer(value: unknown): string | number | null {
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return value;
  if (Array.isArray(value)) {
    const answers = value.map(historicalAnswer).filter((answer) => answer !== null);
    return answers.length > 0 ? answers.join(", ") : null;
  }
  return text(value);
}

function readPhotos(value: unknown): Photo[] {
  return list(value).map(({ label, attachmentId, page, x, y, width, height }, index) => ({
    label: text(label) ?? `Foto ${index + 1}`, attachmentId: text(attachmentId),
    page: number(page), x: number(x), y: number(y), width: number(width), height: number(height),
  }));
}

function restoreHistoricalPhotos(positioned: Photo[], frozen: Photo[]): Photo[] {
  const printed = new Map(positioned.flatMap((photo) => photo.attachmentId ? [[photo.attachmentId, photo] as const] : []));
  const omitted = frozen.findIndex(({ attachmentId }) => attachmentId && !printed.has(attachmentId));
  if (omitted === -1) return positioned;

  // O retrato antigo podia perder fotos ao sobrepor o encaixe. A partir da primeira omissão, a ordem
  // congelada prevalece no anexo, sem atribuir uma posição que o retrato não guardou.
  const appendix = frozen.slice(omitted).flatMap(({ attachmentId, label }) => attachmentId
    ? [{ attachmentId, label: printed.get(attachmentId)?.label ?? label }] : []);
  const moved = new Set(appendix.map(({ attachmentId }) => attachmentId));
  return [
    ...positioned.map((photo) => photo.attachmentId && moved.has(photo.attachmentId)
      ? { ...photo, attachmentId: null, movedToAppendix: true } : photo),
    ...appendix,
  ];
}

export function adaptExitInspectionTerm(response: unknown): ExitInspectionTerm | null {
  const document = record(record(record(response).data).document);
  const payload = record(document.payload);
  const source = record(payload.sourceAct);
  const saved = record(payload.documentFields);
  const print = record(saved.print);
  const header = record(print.header);
  const acknowledgement = record(saved.acknowledgement);
  const documentId = text(document.documentId);
  const runId = text(source.id);
  if (document.documentType !== "EXIT_INSPECTION_TERM" || !documentId || source.kind !== "EXIT_CHECKLIST_RUN" || !runId) return null;

  const legacySignatures = list(saved.signatures);
  const signatures = text(print.title) ? list(print.signatures) : [
    { ...legacySignatures.find(({ role }) => role === "inspector" || role === "agent"), label: "Assinatura do Vistoriador" },
    { ...legacySignatures.find(({ role }) => role === "responsible" || role === "driver"), label: "Assinatura do Condutor" },
  ];

  const positioned = print.pages === 2;
  const photos = readPhotos(print.photos ?? saved.photos);

  return {
    documentId,
    runId,
    legacyLayout: positioned,
    title: text(print.title) ?? "Termo de vistoria de saída",
    branchId: text(header.branchId),
    logoAttachmentId: text(header.logoAttachmentId),
    company: fields(header.fields),
    vehicle: fields(record(print.vehicle).fields),
    inspection: text(print.title) ? fields(record(print.inspection).fields) : list(saved.items).map(({ value }, index) => ({
      label: `Item ${index + 1}`,
      value: historicalAnswer(value),
    })),
    observation: text(print.title) ? text(record(print.inspection).observation) : text(acknowledgement.observation),
    refusal: acknowledgement.refused === true ? {
      reason: text(acknowledgement.refusalReason),
      witnesses: (Array.isArray(acknowledgement.witnesses) ? acknowledgement.witnesses : []).flatMap((witness) => {
        const name = text(witness);
        return name ? [name] : [];
      }),
      observation: text(acknowledgement.observation),
    } : null,
    photos: positioned ? restoreHistoricalPhotos(photos, readPhotos(saved.photos)) : photos,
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
