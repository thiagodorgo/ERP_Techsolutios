import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import type { ProcessesApiContext } from "./processes.types";

const TYPE = "ENTRY_INSPECTION_TERM";

export type EntryTermVersion = {
  readonly documentId: string;
  readonly version: number;
  readonly issuedAt: string;
};

type Point = { readonly x: number; readonly y: number };
type ImageBox = Point & { readonly width: number; readonly height: number };
type Field = Point & { readonly label: string; readonly value: string; readonly valueX: number };
type Photo = ImageBox & { readonly available: boolean; readonly page: 1 | 2 };
type Signature = {
  readonly label: string;
  readonly name?: string;
  readonly image: ImageBox;
  readonly available: boolean;
};
export type EntryInspectionSheetData = {
  readonly title: string;
  readonly historical: boolean;
  readonly header: readonly string[];
  readonly logo: ImageBox;
  readonly hasLogo: boolean;
  readonly vehicleTitle: string;
  readonly vehicle: readonly Field[];
  readonly inspectionTitle: string;
  readonly legend: string;
  readonly inspection: readonly Field[];
  readonly observations: string;
  readonly observationsLabel: string;
  readonly photos: readonly Photo[];
  readonly signatures: readonly Signature[];
  readonly hasCard: boolean;
};
export type EntryInspectionIssue = EntryTermVersion & { readonly print: EntryInspectionSheetData };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function printable(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "S" : "N";
  return "";
}

function point(value: unknown): Point | null {
  const row = record(value);
  return typeof row?.x === "number" && typeof row.y === "number" ? { x: row.x, y: row.y } : null;
}

function imageBox(value: unknown): ImageBox | null {
  const row = record(value);
  const at = point(row);
  return at && typeof row?.width === "number" && typeof row.height === "number"
    ? { ...at, width: row.width, height: row.height }
    : null;
}

function fields(value: unknown, length: number): readonly Field[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  const rows: Field[] = [];
  for (const item of value) {
    const row = record(item);
    const at = point(row);
    if (!at || typeof row?.label !== "string" || typeof row.valueX !== "number") return null;
    rows.push({ ...at, label: row.label, value: printable(row.value), valueX: row.valueX });
  }
  return rows;
}

// As emissões anteriores à grade fixa guardaram os rótulos e as respostas em ordem,
// sem coordenadas. A folha histórica compõe essas listas com os dados da própria emissão.
function historicalFields(value: unknown, columns: number, top: number, height: number): readonly Field[] | null {
  if (!Array.isArray(value)) return null;
  const rowsPerColumn = Math.max(1, Math.ceil(value.length / columns));
  const line = Math.min(12, height / rowsPerColumn);
  const columnWidth = 540 / columns;
  const result: Field[] = [];
  for (const [index, item] of value.entries()) {
    const row = record(item);
    if (typeof row?.label !== "string") return null;
    const x = 30 + Math.floor(index / rowsPerColumn) * columnWidth;
    result.push({ label: row.label, value: printable(row.value), x, valueX: x, y: top + (index % rowsPerColumn) * line });
  }
  return result;
}

function versionOf(value: unknown): EntryTermVersion | null {
  const row = record(value);
  const version = row?.version;
  if (row?.documentType !== TYPE || typeof row.documentId !== "string" || !row.documentId ||
    typeof version !== "number" || !Number.isInteger(version) || version < 1 || typeof row.issuedAt !== "string" || !row.issuedAt) return null;
  return { documentId: row.documentId, version, issuedAt: row.issuedAt };
}

export function adaptEntryInspectionIssue(value: unknown): EntryInspectionIssue | null {
  const version = versionOf(value);
  const payload = record(record(value)?.payload);
  const data = record(record(payload?.documentFields)?.print);
  const header = record(data?.header);
  const vehicle = record(data?.vehicle);
  const inspection = record(data?.inspection);
  const logo = imageBox(header?.logoPosition);
  const historical = Boolean(inspection && !Object.hasOwn(inspection, "legacyItems") && Array.isArray(inspection.items));
  const vehicleFields = historical ? historicalFields(vehicle?.fields, 4, 150, 56) : fields(vehicle?.fields, 19);
  const inspectionFields = historical ? historicalFields(inspection?.items, 3, 255, 132) : fields(inspection?.legacyItems, 62);
  if (!version || data?.paper !== "A4" || data.pages !== 2 || !logo || !vehicleFields || !inspectionFields) return null;
  if (!Array.isArray(data.photos) || data.photos.length !== 11 || !Array.isArray(data.signatures) || data.signatures.length !== 2) return null;
  const photos: Photo[] = [];
  for (const item of data.photos) {
    const row = record(item);
    const box = imageBox(row);
    if (!box || (row?.page !== 1 && row?.page !== 2)) return null;
    photos.push({ ...box, page: row.page, available: Boolean(row.attachmentId) });
  }
  const signatures: Signature[] = [];
  for (const item of data.signatures) {
    const row = record(item);
    const box = imageBox(row?.position);
    if (!box || typeof row?.label !== "string") return null;
    signatures.push({ label: row.label, image: box, available: Boolean(row.attachmentId),
      ...(historical ? { name: printable(row.name) } : {}) });
  }
  return {
    ...version,
    print: {
      title: printable(data.title),
      historical,
      header: [printable(header?.company), header?.cnpj ? `CNPJ: ${printable(header.cnpj)}` : "", printable(header?.address),
        printable(header?.phone), printable(header?.email)],
      logo, hasLogo: Boolean(header?.logoAttachmentId),
      vehicleTitle: printable(vehicle?.title), vehicle: vehicleFields,
      inspectionTitle: printable(inspection?.title), legend: printable(inspection?.legend),
      inspection: inspectionFields, observations: printable(inspection?.observations),
      observationsLabel: historical ? printable(inspection?.observationsLabel) : "Observação",
      photos, signatures, hasCard: Boolean(record(data.signatures[0])?.functionalCardAttachmentId),
    },
  };
}

const documentsPath = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/documents`;
const versionPath = (processId: string, { documentId, version }: EntryTermVersion) =>
  `${documentsPath(processId)}/${encodeURIComponent(documentId)}/versions/${version}`;

export async function listEntryTerms(context: ProcessesApiContext, processId: string, signal: AbortSignal): Promise<readonly EntryTermVersion[]> {
  const raw = await apiRequest<unknown>(documentsPath(processId), { ...context, signal });
  const items = record(raw)?.items;
  if (!Array.isArray(items)) throw new Error("Não foi possível ler os termos de vistoria.");
  return items.filter((item) => record(item)?.documentType === TYPE).map((item) => {
    const version = versionOf(item);
    if (!version) throw new Error("Há um termo de vistoria com registro incompleto.");
    return version;
  }).sort((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt) || b.version - a.version);
}

export async function issueEntryInspectionTerm(context: ProcessesApiContext, processId: string, previous?: EntryTermVersion) {
  const raw = await apiRequest<unknown>(`${documentsPath(processId)}/${TYPE}/issue-and-print`, {
    ...context, method: "POST", expectedStatus: 201,
    body: previous ? { documentId: previous.documentId, version: previous.version } : {},
  });
  const data = record(record(raw)?.data);
  const issue = adaptEntryInspectionIssue(data?.document);
  if (!issue || typeof record(data?.print)?.id !== "string" ||
    (previous && (issue.documentId !== previous.documentId || issue.version !== previous.version))) {
    throw new Error("O registro da impressão voltou sem a folha ou com uma versão diferente. Confira o histórico antes de emitir de novo.");
  }
  return issue;
}

export async function loadEntryTermImage(
  context: ProcessesApiContext, processId: string, version: EntryTermVersion, slot: string, signal: AbortSignal,
): Promise<Blob> {
  const file = await apiBlobRequest(`${versionPath(processId, version)}?imagem_entrada=${encodeURIComponent(slot)}`, { ...context, signal });
  if (!["image/jpeg", "image/png", "image/webp", ...(slot === "timbre" ? ["image/svg+xml"] : [])].includes(file.blob.type)) {
    throw new Error("Uma das imagens da vistoria veio em formato inesperado.");
  }
  return file.blob;
}

export async function getEntryInspectionTerm(context: ProcessesApiContext, processId: string, version: EntryTermVersion, signal: AbortSignal) {
  const raw = await apiRequest<unknown>(versionPath(processId, version), { ...context, signal });
  const issue = adaptEntryInspectionIssue(record(raw)?.data);
  if (!issue || issue.documentId !== version.documentId || issue.version !== version.version) {
    throw new Error("A folha desta versão não está disponível.");
  }
  return issue;
}
