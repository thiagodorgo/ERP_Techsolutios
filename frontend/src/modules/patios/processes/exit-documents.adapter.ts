import type {
  ExitDocumentIssue,
  IssuedExitDocument,
  ExitDocumentPayload,
  ExitDocumentPrintList,
  ExitDocumentPrintRecord,
  ExitDocumentSlug,
  ExitDocumentType,
  VersionedExitDocumentType,
} from "./exit-documents.types";

// B-LEG-M08-06b — leitura do contrato dos documentos de saída. Lê SÓ as chaves do contrato (allowlist): o que não está
// nele não entra na tela. `party` e `personalData` são fixados em null/false aqui: mesmo que um servidor antigo mande
// pessoa, nada dela chega à folha (decisão do dono de 12/12). Carga sem os blocos obrigatórios → null (a tela mostra o
// erro; nunca fabrica um documento).

export const EXIT_DOCUMENT_TYPES: readonly ExitDocumentType[] = ["TRANSPORT_AUTHORIZATION", "DRIVER_TERM", "REPAIR_SHOP_TERM"];

export const EXIT_DOCUMENT_LABELS: Record<ExitDocumentType, string> = {
  TRANSPORT_AUTHORIZATION: "Autorização de transporte",
  DRIVER_TERM: "Termo do condutor",
  REPAIR_SHOP_TERM: "Termo da oficina",
};

const SLUGS: Record<ExitDocumentType, ExitDocumentSlug> = {
  TRANSPORT_AUTHORIZATION: "transport-authorization",
  DRIVER_TERM: "driver-term",
  REPAIR_SHOP_TERM: "repair-shop-term",
};

export function exitDocumentSlug(type: ExitDocumentType): ExitDocumentSlug {
  return SLUGS[type];
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function readType(value: unknown): ExitDocumentType | null {
  return value === "TRANSPORT_AUTHORIZATION" || value === "DRIVER_TERM" || value === "REPAIR_SHOP_TERM" ? value : null;
}

export function adaptExitDocument(response: unknown): ExitDocumentPayload | null {
  const data = readRecord(readRecord(response)?.data);
  const process = readRecord(data?.process);
  const print = readRecord(data?.print);
  const issuer = readRecord(print?.issuer);
  const letterhead = readRecord(print?.letterhead);
  const yard = readRecord(print?.yard);
  const ombudsman = readRecord(print?.ombudsman);
  const documentType = readType(data?.documentType);
  if (!data || !process || !print || !issuer || !letterhead || !yard || !ombudsman || !documentType) return null;
  return {
    documentType,
    documentTypeLabel: text(data, "documentTypeLabel"),
    issuedAt: text(data, "issuedAt"),
    personalData: false,
    process: {
      id: text(process, "id"),
      status: text(process, "status"),
      statusLabel: text(process, "statusLabel"),
      vehiclePlate: text(process, "vehiclePlate"),
      vehicleChassis: text(process, "vehicleChassis"),
      vehicleRenavam: text(process, "vehicleRenavam"),
      vehicleBrand: text(process, "vehicleBrand"),
      vehicleModel: text(process, "vehicleModel"),
      vehicleColor: text(process, "vehicleColor"),
      vehicleYear: text(process, "vehicleYear"),
      authorityCaseNumber: text(process, "authorityCaseNumber"),
      yardId: typeof process.yardId === "string" && process.yardId ? process.yardId : null,
    },
    party: null,
    print: {
      issuer: { legalName: text(issuer, "legalName"), document: text(issuer, "document") },
      letterhead: {
        branchId: typeof letterhead.branchId === "string" && letterhead.branchId ? letterhead.branchId : null,
        hasLogo: letterhead.hasLogo === true,
        ...(Object.hasOwn(letterhead, "logoAttachmentId")
          ? { logoAttachmentId: text(letterhead, "logoAttachmentId").trim() || null }
          : {}),
        address: text(letterhead, "address"),
        phone: text(letterhead, "phone"),
        email: text(letterhead, "email"),
      },
      yard: {
        name: text(yard, "name"),
        street: text(yard, "street"),
        number: text(yard, "number"),
        neighborhood: text(yard, "neighborhood"),
        city: text(yard, "city"),
        state: text(yard, "state"),
        timezone: text(yard, "timezone"),
      },
      vehicleTypeName: text(print, "vehicleTypeName"),
      issuedDateLong: text(print, "issuedDateLong"),
      ombudsman: { phone: text(ombudsman, "phone"), email: text(ombudsman, "email") },
    },
  };
}

function adaptRecord(value: unknown): ExitDocumentPrintRecord | null {
  const row = readRecord(value);
  const documentType = readType(row?.documentType);
  if (!row || !documentType || typeof row.id !== "string" || !row.id) return null;
  const term = readRecord(row.term);
  const documentId = term?.documentId;
  const version = term?.version;
  if (row.term !== undefined && (typeof documentId !== "string" || !documentId ||
      typeof version !== "number" || !Number.isInteger(version) || version < 1)) return null;
  return {
    id: row.id,
    processId: text(row, "processId"),
    documentType,
    documentTypeLabel: text(row, "documentTypeLabel") || EXIT_DOCUMENT_LABELS[documentType],
    withPersonalData: row.withPersonalData === true,
    printedBy: text(row, "printedBy"),
    printedAt: text(row, "printedAt"),
    ...(typeof documentId === "string" && typeof version === "number" ? { term: { documentId, version } } : {}),
  };
}

/** Resposta do POST …/prints (201). Sem o registro no contrato → null (a tela trata como falha e NÃO imprime). */
export function adaptPrintRecord(response: unknown): ExitDocumentPrintRecord | null {
  return adaptRecord(readRecord(response)?.data);
}

export function adaptPrintList(response: unknown): ExitDocumentPrintList | null {
  const root = readRecord(response);
  if (!root || !Array.isArray(root.data)) return null;
  const exitRows = root.data.filter((value) => readType(readRecord(value)?.documentType) !== null);
  const adapted = exitRows.map(adaptRecord);
  if (adapted.some((item) => item === null)) return null;
  const meta = readRecord(root.meta);
  const snapshotIds = new Set(Array.isArray(meta?.snapshotPrintIds) ? meta.snapshotPrintIds : []);
  const items = adapted.filter((item): item is ExitDocumentPrintRecord => item !== null)
    .map((item) => snapshotIds.has(item.id) ? { ...item, hasSnapshot: true } : item);
  const nextBefore = typeof meta?.nextBefore === "string" && meta.nextBefore ? meta.nextBefore : null;
  return { items, nextBefore };
}

/** Documentos de saída que o servidor guarda ao emitir. */
export function isVersionedExitDocument(type: ExitDocumentType): type is VersionedExitDocumentType {
  return type === "TRANSPORT_AUTHORIZATION" || type === "DRIVER_TERM" || type === "REPAIR_SHOP_TERM";
}

function readIssueMetadata<T extends TermHistoryItem["documentType"]>(row: Record<string, unknown>, documentType: T) {
  const { documentId, issuedAt } = row;
  if (typeof documentId !== "string" || !documentId || typeof issuedAt !== "string" || !issuedAt) return null;
  const version = typeof row.version === "number" && Number.isInteger(row.version) && row.version > 0 ? row.version : undefined;
  if (row.version !== undefined && version === undefined) return null;
  return { documentId, documentType, issuedAt, ...(version !== undefined ? { version } : {}) };
}

/** A folha sai do retrato guardado (`payload.documentFields`). */
function adaptIssue(row: Record<string, unknown>, documentType: VersionedExitDocumentType): IssuedExitDocument["issue"] | null {
  const metadata = readIssueMetadata(row, documentType);
  const payload = adaptExitDocument({ data: readRecord(row.payload)?.documentFields });
  if (!metadata || !payload || payload.documentType !== documentType) return null;
  return { ...metadata, payload };
}

/**
 * GET …/documents → os termos já emitidos deste tipo, do mais recente ao mais antigo. Emissão ilegível → null: a tela
 * mostra o erro; nunca a esconde nem a troca pelos dados de hoje. Cada par documento/versão aparece uma vez.
 */
export function adaptIssuedDocuments(response: unknown, documentType: VersionedExitDocumentType): readonly ExitDocumentIssue[] | null {
  const items = readRecord(response)?.items;
  if (!Array.isArray(items)) return null;
  const rows = items.map(readRecord).filter((row) => row?.documentType === documentType);
  const issues = rows.map((row): ExitDocumentIssue | null => {
    if (!row) return null;
    const metadata = readIssueMetadata(row, documentType);
    return metadata ? { ...metadata, payload: null } : null;
  });
  if (issues.some((issue) => issue === null)) return null;
  const byVersion = new Map((issues as ExitDocumentIssue[]).map((issue) => [exitDocumentIssueKey(issue), issue]));
  return [...byVersion.values()].sort(compareExitsByIssueDate);
}

export function exitDocumentIssueKey(issue: Pick<ExitDocumentIssue, "documentId" | "version">): string {
  return issue.version === undefined ? issue.documentId : `${issue.documentId}:${issue.version}`;
}

type ExitIssueMetadata = Omit<TermHistoryItem, "withPersonalData">;

function compareExitsByIssueDate(a: ExitIssueMetadata, b: ExitIssueMetadata): number {
  return Date.parse(b.issuedAt) - Date.parse(a.issuedAt)
    || (b.version ?? 0) - (a.version ?? 0)
    || a.documentId.localeCompare(b.documentId);
}

/** Lista resumida: uma linha por documento, na maior versão. */
export function latestExitDocuments<T extends ExitIssueMetadata>(items: readonly T[]): readonly T[] {
  const byDocument = new Map<string, T>();
  for (const item of items) {
    const known = byDocument.get(item.documentId);
    if (!known || (item.version ?? 0) > (known.version ?? 0)) byDocument.set(item.documentId, item);
  }
  return [...byDocument.values()].sort(compareExitsByIssueDate);
}

/** Lê o retrato da emissão escolhida. */
export function adaptIssuedDocumentDetail(
  response: unknown, documentType: VersionedExitDocumentType, documentId: string, version?: number,
): IssuedExitDocument["issue"] | null {
  const row = readRecord(readRecord(response)?.data);
  if (row?.documentType !== documentType || row.documentId !== documentId || (version !== undefined && row.version !== version)) return null;
  return adaptIssue(row, documentType);
}

/** O POST devolve o retrato guardado e o registro da impressão. */
export function adaptIssuedPrint(response: unknown, documentType: VersionedExitDocumentType): IssuedExitDocument | null {
  const data = readRecord(readRecord(response)?.data);
  const row = readRecord(data?.document);
  const issue = row?.documentType === documentType ? adaptIssue(row, documentType) : null;
  const record = adaptRecord(data?.print);
  if (!issue || !record) return null;
  const qrCode = documentType === "TRANSPORT_AUTHORIZATION" && typeof data?.qrCode === "string" && data.qrCode
    ? data.qrCode
    : undefined;
  return { issue: qrCode === undefined ? issue : { ...issue, qrCode }, record };
}

const SERVER_ERROR_MESSAGES: Record<string, string> = {
  entry_not_confirmed: "A entrada do veículo ainda não foi confirmada; o documento não pode ser emitido.",
  process_not_found: "O processo não foi encontrado.",
  authorization_context_busy: "O sistema está ocupado. Tente de novo em instantes.",
  transporter_not_authorized:
    "Falta um transportador autorizado neste processo. No cadastro, a pessoa precisa estar no processo como Transportador, ativa, marcada como transportador autorizado e com autorização de transporte dentro da validade.",
  transport_authorization_ambiguous: "Há mais de uma autorização vigente para este transportador. Deixe só uma no cadastro e tente de novo.",
  transporter_choice_required: "Há mais de um transportador autorizado ativo. É preciso selecionar um transportador para emitir.",
};

// Espelho de `src/modules/parties/process-document.ts` (o servidor recusa estas situações); paridade presa por teste.
const NEVER_ISSUED_IN: readonly string[] = [
  "IN_REMOVAL", "RECEPTION", "JUDICIAL_HOLD", "DIRECT_RECYCLING", "TRANSFERRED_OUT", "CLOSED", "RELEASED_BY_COURT", "CANCELLED",
];
const NOT_ISSUED_IN: Record<ExitDocumentType, readonly string[]> = {
  TRANSPORT_AUTHORIZATION: ["RELEASED_FOR_REPAIR"],
  DRIVER_TERM: ["RELEASED_FOR_REPAIR", "RELEASED", "AUCTIONED", "AUCTION_CLOSED"],
  REPAIR_SHOP_TERM: ["RELEASED", "AUCTIONED", "AUCTION_CLOSED"],
};

/** Emissão NOVA: só o que o servidor aceita na situação do processo. O já emitido se reimprime sempre. */
export function exitDocumentOffered(type: ExitDocumentType, processStatus: string, enteredAt?: string | null): boolean {
  // Sem entrada confirmada o servidor não emite nenhum (`entry_not_confirmed`).
  if (enteredAt === null) return false;
  return !NEVER_ISSUED_IN.includes(processStatus) && !NOT_ISSUED_IN[type].includes(processStatus);
}

/** Mensagem PT-BR para a falha de leitura ou de registro (nunca o corpo cru do servidor). */
export function exitDocumentErrorMessage(reason: string | null, status: number): string {
  if (reason && SERVER_ERROR_MESSAGES[reason]) return SERVER_ERROR_MESSAGES[reason];
  if (reason?.startsWith("status_")) return "A situação atual do processo não permite emitir este documento.";
  if (status === 403) return "O seu perfil não pode emitir este documento.";
  if (status === 0) return "Sem conexão com o servidor. Tente de novo.";
  return "Não foi possível registrar a impressão. Tente de novo.";
}

export type TermHistoryItem = Pick<ExitDocumentIssue, "documentId" | "version" | "issuedAt"> & {
  readonly documentType: VersionedExitDocumentType | "EXIT_INSPECTION_TERM" | "JUDICIAL_RELEASE_TERM";
  readonly withPersonalData: boolean | null;
};

/** GET …/documents → histórico dos termos de saída, na última versão de cada documento. */
export function adaptTermHistory(response: unknown): readonly TermHistoryItem[] | null {
  const items = readRecord(response)?.items;
  if (!Array.isArray(items)) return null;
  const terms: TermHistoryItem[] = [];
  for (const row of items.map(readRecord)) {
    const documentType = row?.documentType === "EXIT_INSPECTION_TERM" || row?.documentType === "JUDICIAL_RELEASE_TERM"
      ? row.documentType : EXIT_DOCUMENT_TYPES.find((type) => type === row?.documentType);
    if (!row || !documentType) continue;
    const metadata = readIssueMetadata(row, documentType);
    if (!metadata) return null;
    terms.push({ ...metadata, withPersonalData: typeof row.withPersonalData === "boolean" ? row.withPersonalData : null });
  }
  return latestExitDocuments(terms);
}
