import type { IssuingLetterhead } from "./impound.types.js";

// B-LEG-M01-07 — Atos versionados do processo de custódia (termo de liberação e termo de compromisso do
// arrematante; recibo de pagamento adiado para a quitação — M03-04). Tabela NOVA "impound_process_documents" (migration 20261130000000). Cada versão é
// IMUTÁVEL: correção = nova versão com reason obrigatório; reimprimir lê a versão congelada. document_type é
// validado na APP (enum pequeno e aditivo-friendly — M03/M06 acrescentam tipos sem mexer na tabela).

// B-LEG-M01-01b — JUDICIAL_RELEASE_TERM: termo de liberação judicial (status 18 do velho), emitido na saída
// judicial dedicada. Aditivo ao enum validado na APP (M01-07): não mexe na tabela nem nos tipos existentes.
// B-LEG-M06-06 (06b · retrato) — AUCTION_RELEASE_TERM: termo de liberação de veículo leiloado, o segundo termo do
// leilão. Aditivo ao enum validado na APP; no banco, só o CHECK de process_document_prints exige a migração de
// acréscimo (20270110135800). Mesmo recorte e mesmas chaves do compromisso (D-DONO-2712-TERMOS-LEILAO).
export const DOCUMENT_TYPES = ["RELEASE_RECEIPT", "AUCTION_COMMITMENT_TERM", "REPAIR_PRESENTATION_TERM", "JUDICIAL_RELEASE_TERM", "DRIVER_TERM", "REPAIR_SHOP_TERM", "TRANSPORT_AUTHORIZATION", "ENTRY_INSPECTION_TERM", "EXIT_INSPECTION_TERM", "AUCTION_RELEASE_TERM"] as const;
export type ImpoundDocumentType = (typeof DOCUMENT_TYPES)[number];
export type AuctionTermDocumentType = "AUCTION_COMMITMENT_TERM" | "AUCTION_RELEASE_TERM";

export const AUCTION_RELEASE_TERM_TITLE = "Termo de liberação de veículo leiloado";

// §2.8/allowlist — o payload congelado é um JSONB-objeto e NUNCA carrega chave de segredo/infraestrutura
// (token/path/bucket/storage key/base64/tenant_id), em nenhum nível. Mesma lista do CHECK da migração
// (espelha mobile_evidences.metadata_keys_chk). Dado de domínio do ato (quem retirou, valor, data/hora)
// é permitido — é servido só a operador autenticado com impound:read, nunca em resposta pública.
const FORBIDDEN_PAYLOAD_KEY_PATTERN =
  /^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|tenant[_-]?id)$/i;

export type DocumentPayload = Record<string, unknown>;

export type ImpoundDocumentProcessScope = {
  readonly id: string;
  readonly yardId: string | null;
  readonly authorityId: string | null;
};

export type ImpoundProcessDocument = {
  readonly id: string;
  readonly tenantId: string;
  readonly documentId: string;
  readonly processId: string;
  readonly documentType: ImpoundDocumentType;
  readonly title: string;
  readonly version: number;
  readonly reason: string | undefined;
  readonly payload: DocumentPayload;
  readonly issuedBy: string | undefined;
  readonly issuedAt: Date;
};

// B-LEG-M01-07 (conserto V1) — o servidor é a autoridade do dado do ato formal. Para os três tipos de documento,
// o payload é DERIVADO do estado do processo (liberação COMPLETED ou rodada SOLD efetiva do leilão), nunca do corpo do
// cliente. Estes são os retratos autoritativos que o repositório expõe ao serviço.
export type ReleaseDocumentSubject = {
  readonly recipientName: string;
  readonly releasedAt: Date;
  readonly settledTotal: string;
  // B-LEG-M02-12 — vínculo opcional com a pessoa (Party) destinatária do termo. Só quando presente a impressão
  // do RELEASE_RECEIPT carrega dado pessoal (with_personal_data=true) e registra o acesso de PII.
  readonly recipientPartyId?: string;
};

export type AuctionDocumentSubject = {
  readonly winnerRef: string;
  readonly soldAmount: string;
  readonly roundNumber: number;
  readonly saleNoteReference?: string;
};

// B-LEG-M06-06 (G4 · dinheiro) — leitura ÚNICA do retrato do compromisso dentro da transação de emissão: a
// venda efetiva (rodada, arrematante, valor) e o assinante da MESMA rodada saem de uma só leitura sob a trava
// do lote/processo. O serviço compara com a prévia e recusa com conflito (409) se a venda mudou no meio:
// nunca papel misturando rodada/valor de uma leitura com assinante de outra.
export type AuctionCommitmentIssuance = {
  readonly sale: AuctionDocumentSubject;
  readonly snapshot: DocumentPayload;
};

// B-LEG-M06-06 (06b · retrato) — dados do DIA do ato dos dois termos do leilão, resolvidos DENTRO da transação de
// emissão (nunca do corpo do cliente). `null` = ausência legítima gravada como null (a folha deixa a célula vazia);
// campo OBRIGATÓRIO do molde antigo ausente → o builder recusa com a lista do que falta, nunca branco.
export type AuctionTermIssuerDayData = {
  readonly legalName: string | null;
  readonly matrixDocument: string | null;
  readonly address: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly logo: { readonly branchId: string; readonly attachmentId: string } | null;
  readonly timeZone: string | null;
};

export type AuctionCommitmentDayData = {
  readonly issuer: AuctionTermIssuerDayData;
  readonly byProxy: boolean;
  readonly signer: {
    readonly name: string | null; readonly document: string | null;
    readonly street: string | null; readonly number: string | null; readonly complement: string | null;
    readonly district: string | null; readonly city: string | null; readonly state: string | null;
  };
  readonly vehicle: { readonly brand: string | null; readonly model: string | null; readonly plate: string | null };
  readonly yard: { readonly city: string | null; readonly state: string | null };
};

export type AuctionReleaseDayData = {
  readonly issuer: AuctionTermIssuerDayData;
  readonly auctioneerName: string | null;
  readonly retriever: { readonly name: string | null; readonly document: string | null; readonly foreign: boolean; readonly phone: string | null };
  readonly transport: { readonly modality: string | null; readonly plate: string | null; readonly carrierName: string | null };
  readonly vehicle: {
    readonly enteredAt: Date | null; readonly origin: string | null; readonly drv: string | null; readonly type: string | null;
    readonly plate: string | null; readonly brand: string | null; readonly model: string | null; readonly color: string | null;
    readonly chassis: string | null; readonly renavam: string | null; readonly ownerName: string | null; readonly ownerDocument: string | null;
  };
  readonly yard: {
    readonly street: string | null; readonly number: string | null; readonly complement: string | null;
    readonly district: string | null; readonly city: string | null; readonly state: string | null;
  };
};

// O ato de entrega ao arrematante (retirada física gravada pela fatia 05) que ancora o termo de liberação.
export type AuctionReleaseAct = {
  readonly pickupId: string;
  readonly authorizationId: string;
  readonly collectorPartyId: string;
  readonly roundNumber: number;
  readonly pickedUpAt: Date;
};

type RepairPresentationPrintSnapshot = {
  readonly vehicle: {
    readonly plate: string | null;
    readonly brand: string | null;
    readonly model: string | null;
    readonly color: string | null;
  };
  readonly issuer: Pick<IssuingLetterhead, "displayName" | "cnpj" | "phone" | "address"> | null;
  readonly originLabel: string | null;
};

export type RepairPresentationDocumentSubject = {
  readonly printSnapshot?: RepairPresentationPrintSnapshot;
  readonly id?: string;
  readonly version?: number;
  readonly dueAt: Date;
  readonly presentedAt?: Date;
  readonly historicalActs?: readonly {
    readonly kind: string;
    readonly occurredAt: string | null;
    readonly originLabel: string;
  }[];
};

// B-LEG-M01-01b — retrato autoritativo do ato judicial para o termo. Derivado do ProcessExit(kind=JUDICIAL) +
// processo + pátio (findJudicialReleaseSubject), nunca do corpo do cliente. O payload congelado reproduz a
// variante judicial do termo velho (A-imp): títulos/textos fixos + dados do ato na ordem do molde.
export type JudicialReleaseDocumentSubject = {
  readonly yardName?: string;
  readonly timeZone?: string;
  readonly vehiclePlate?: string;
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly enteredAt?: Date;
  readonly entryNotice?: string;
  readonly exitAt: Date;
  readonly courtCaseNumber: string;
  readonly courtName: string;
  readonly officerName: string;
  readonly officerFunctionalId?: string;
  readonly orderReference: string;
  readonly debtOpenAmount: string;
};

export type CreateImpoundDocumentInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ImpoundDocumentType;
  readonly title: string;
  readonly payload: DocumentPayload;
  readonly issuedBy?: string;
};

export type CreateImpoundDocumentVersionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentId: string;
  readonly documentType: ImpoundDocumentType;
  readonly title: string;
  readonly payload: DocumentPayload;
  readonly reason: string;
  readonly issuedBy?: string;
};

export type DocumentVersionsPage = {
  readonly limit: number;
  readonly beforeVersion?: number;
};

// B-LEG-M02-12 (12a) — seleção de fonte da emissão. `documentId` ausente = emissão NOVA (nova versão v1 com
// payload derivado); presente = reimpressão da versão congelada daquele documento (nenhum recálculo). A allowlist
// é exata: qualquer outra chave do corpo é ignorada.
export type DocumentSourceSelectors = {
  readonly documentId?: string;
  readonly version?: unknown;
  // Só para o termo de reapresentação: identifica a obrigação da tela na emissão e no retrato congelado.
  readonly presentationId?: string;
  readonly partyId?: unknown;
};

// Registro de impressão do termo, vinculado à versão imutável que prova o conteúdo (§2). Sem tenant_id no DTO;
// o versioned_document_id é interno (prova), nunca exposto.
export type ProcessDocumentPrintRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ImpoundDocumentType;
  readonly partyId: string | null;
  readonly partyRole: string | null;
  readonly partyRoleId: string | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
  readonly printedAt: Date;
  readonly versionedDocumentId: string;
};

export type CreateDocumentPrintInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ImpoundDocumentType;
  readonly partyId: string | null;
  readonly partyRole: string | null;
  readonly partyRoleId: string | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
  readonly versionedDocumentId: string;
};

export type CreatePersonalDataAccessLogInput = {
  readonly tenantId: string;
  readonly partyId: string;
  readonly actorId: string;
  readonly fieldClass: string;
  readonly purpose: string;
};

// B-LEG-M06-06 (06b) — trilha de ato do termo de compromisso SEM vínculo a pessoa (fonte (b) da decisão de
// 27/12): linha em audit_logs com autor, processo, documento e motivo. §2.8: metadata só com ids opacos e o
// motivo — nunca nome, documento pessoal ou valor.
export type CreateDocumentActAuditInput = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly action: string;
  readonly entity: string;
  readonly entityId: string | null;
  readonly metadata: Record<string, unknown>;
};

export type IssuedDocumentPrint = {
  readonly document: ImpoundProcessDocument;
  readonly print: ProcessDocumentPrintRecord;
  readonly qrCode?: string;
};

// Transação opaca da emissão: snapshot (versão), impressão e log de PII sob o MESMO cliente transacional.
// O serviço só fala com esta interface; os repositórios (memória e Prisma) são quem abrem/envolvem a transação.
export type VersionedExitDocumentType = "DRIVER_TERM" | "REPAIR_SHOP_TERM";

export type ExitInspectionSnapshot = {
  readonly sourceAct: { readonly kind: "EXIT_CHECKLIST_RUN"; readonly id: string; readonly version: number };
  readonly documentFields: DocumentPayload;
};

export interface ImpoundDocumentTransaction {
  findStandaloneTransportPrint(tenantId: string, processId: string, printId: string): Promise<ImpoundProcessDocument | undefined>;
  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined>;
  findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined>;
  resolveExitInspection(actor: import("./impound.types.js").ImpoundActorContext, processId: string): Promise<ExitInspectionSnapshot & { issuerDisplayLabel: string }>;
  assertEntryScope(actor: import("./impound.types.js").ImpoundActorContext, processId: string): Promise<void>;
  readEntryDocumentImage(document: ImpoundProcessDocument, slot: unknown): Promise<import("../attachments/attachment.storage.js").AttachmentDownload | undefined>;
  findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined>;
  resolveEntryInspection(actor: import("./impound.types.js").ImpoundActorContext, processId: string): Promise<{ version: import("./impound.intake.types.js").IntakeInspectionVersion; issuerDisplayLabel: string; print: Awaited<ReturnType<typeof import("./impound.document-entry-print.js").buildEntryInspectionPrint>> }>;
  resolveExitDocument(actor: import("./impound.types.js").ImpoundActorContext, processId: string, documentType: VersionedExitDocumentType | "TRANSPORT_AUTHORIZATION", partyId?: string | null): Promise<{
    fields: import("../parties/process-document.types.js").ExitDocumentPayload | import("../parties/process-document.service.js").TransportAuthorizationPayload;
    sourceVersion: number;
  }>;
  createVersionedDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument>;
  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument>;
  createPrint(input: CreateDocumentPrintInput): Promise<ProcessDocumentPrintRecord>;
  createPersonalDataAccessLog(input: CreatePersonalDataAccessLogInput): Promise<void>;
  // B-LEG-M06-06 — leitura auditada do termo de compromisso na mesma transação da entrega: o arrematante
  // vinculado por autorização de retirada da MESMA rodada do retrato (fonte (a)) e a trilha de ato sem
  // vínculo a pessoa (fonte (b)). Falha de qualquer gravação aborta a transação: o conteúdo não sai.
  findCommitmentWinnerParty(tenantId: string, processId: string, soldRound: number): Promise<string | undefined>;
  createActAuditLog(input: CreateDocumentActAuditInput): Promise<void>;
  // O compromisso registra o retrato na transação de emissão. A liberação o registra na transação da retirada.
  resolveAuctionTermSnapshot(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload>;
  // G4 (dinheiro) — a emissão/reemissão/issue-and-print do compromisso lê rodada, arrematante, valor E
  // assinante numa leitura ÚNICA nesta transação (Prisma: sob FOR UPDATE do processo, a mesma trava dos atos
  // de venda/retirada). O serviço compara com a prévia e recusa com conflito se a venda efetiva mudou.
  resolveAuctionCommitmentIssuance(tenantId: string, processId: string, issuedAt: Date): Promise<AuctionCommitmentIssuance>;
}

export class ImpoundDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ImpoundDocumentError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Rejeita chave proibida em qualquer nível do payload congelado. 400 antes de gravar: o dado nunca chega ao banco.
export function assertSafeDocumentPayload(value: unknown): DocumentPayload {
  if (!isPlainObject(value)) {
    throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "payload_not_object", "document payload must be a JSON object.");
  }

  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry, path);
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (FORBIDDEN_PAYLOAD_KEY_PATTERN.test(key)) {
        throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "forbidden_payload_key", `document payload key is not allowed: ${path}${key}`);
      }
      visit(child, `${path}${key}.`);
    }
  };
  visit(value, "");

  return value;
}

export function isImpoundDocumentType(value: unknown): value is ImpoundDocumentType {
  return typeof value === "string" && (DOCUMENT_TYPES as readonly string[]).includes(value);
}
