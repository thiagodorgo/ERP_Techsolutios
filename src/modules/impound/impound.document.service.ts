import { env } from "../../config/env.js";
import { createDefaultAttachmentService } from "../attachments/attachment.service.js";
import { USER_TERM_IDENTITY_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { createCoreSaasService } from "../core-saas/core-saas-runtime.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import {
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { DOCUMENT_TYPE_LABELS } from "./impound.document.dto.js";
import { InMemoryImpoundDocumentRepository, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import {
  ImpoundDocumentError,
  assertSafeDocumentPayload,
  isImpoundDocumentType,
  type DocumentPayload,
  type DocumentSourceSelectors,
  type ImpoundDocumentTransaction,
  type ImpoundDocumentType,
  type ImpoundProcessDocument,
  type RepairPresentationDocumentSubject,
  type IssuedDocumentPrint,
  type JudicialReleaseDocumentSubject,
} from "./impound.document.types.js";
import { deriveImpoundQrKey, signImpoundQrCode, verifyImpoundQrCode } from "./impound.qr-code.js";
import type { ImpoundActorContext } from "./impound.types.js";
import { assertNonEmptyString, parseRequiredUuid } from "./impound.validators.js";

type RawRecord = Record<string, unknown>;

export type ResponsibleAgentTermIdentity = {
  readonly name: string;
  readonly signatureRegistered: boolean;
  readonly functionalCardRegistered: boolean;
};

type ResponsibleAgentTermIdentityResolver = (
  actor: ImpoundActorContext,
) => Promise<ResponsibleAgentTermIdentity | undefined>;

// B-LEG-M01-01b (A-imp/T-imp/M-imp) — declaração fixa do termo, transcrição literal do velho (§1.3 do plano
// IMPRESSOS-F2; a linha 1 termina com espaço). Seis linhas, na ordem, sem alteração.
const JUDICIAL_RELEASE_DECLARATION: readonly string[] = [
  "Para os devidos fins, DECLARO ter recebido o veículo mencionado nas mesmas condições no momento de seu ",
  "recolhimento, e ainda, declaro ter vistoriado o veículo e constatado não haver qualquer outra situação que",
  "desabone a empresa responsável pela guarda e segurança do veículo.",
  "Em caso de anomalias ou avarias de qualquer espécie no bem, o mesmo deve ser imediatamente relatado para",
  "a empresa responsável pela guarda no momento de sua retirada, sendo que, não feito no momento da retirada,",
  "compreende-se a fidelidade de condições, como no momento de seu recolhimento.",
];

// B-LEG-M01-01b — builder PURO do payload congelado do termo judicial, na ordem/textos do molde velho (variante
// judicial: subtítulo "(Liberado por Ordem Judicial)", "Saldo Devedor: R$ ", "Data da Saída: ", SEM rodapé de
// recibo). COMPARTILHADO pela emissão na saída (repositório do ato) e pelo case de resolveDocumentPayload
// (reemissão via mecanismo versionado) — um só código, para que M-imp aqui mate T-imp por qualquer caminho.
// Letterhead/itens cobrados são da folha (F2b, frontend), não do retrato do ato.
export function buildJudicialReleaseTermPayload(subject: JudicialReleaseDocumentSubject): DocumentPayload {
  return {
    title: "TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO",
    subtitle: "(Liberado por Ordem Judicial)",
    vehiclePlate: subject.vehiclePlate ?? null,
    vehicleBrand: subject.vehicleBrand ?? null,
    vehicleModel: subject.vehicleModel ?? null,
    enteredAt: subject.enteredAt ? subject.enteredAt.toISOString() : null,
    ...(subject.entryNotice ? { entryNotice: subject.entryNotice } : {}),
    officerName: subject.officerName,
    officerFunctionalId: subject.officerFunctionalId ?? null,
    yardName: subject.yardName ?? null,
    courtCaseNumber: subject.courtCaseNumber,
    courtName: subject.courtName,
    orderReference: subject.orderReference,
    amountLabel: "Saldo Devedor: R$ ",
    debtOpenAmount: subject.debtOpenAmount,
    dateLabel: "Data da Saída: ",
    exitAt: subject.exitAt.toISOString(),
    declaration: [...JUDICIAL_RELEASE_DECLARATION],
    signatureLeft: "Responsável pela Retirada",
    signatureRight: "Responsável pela Entrega",
  };
}

export class ImpoundDocumentService {
  constructor(
    private readonly repository: ImpoundDocumentRepository,
    private readonly resolveResponsibleAgentIdentity: ResponsibleAgentTermIdentityResolver = resolveDefaultResponsibleAgentIdentity,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  // ── Documentos versionados ────────────────────────────────────────────────────────────────────────────────
  async listDocuments(actor: ImpoundActorContext, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    return this.repository.listDocumentsForProcess(actor.tenantId, validProcessId);
  }

  async getDocument(actor: ImpoundActorContext, processId: string, documentId: string): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const document = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!document) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }
    this.assertInspectionDocumentAccess(actor, document.documentType);
    return document;
  }

  async listDocumentVersions(actor: ImpoundActorContext, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    return this.repository.listVersionsByDocumentId(actor.tenantId, validProcessId, validDocumentId);
  }

  async createDocument(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const documentType = parseDocumentType(body.documentType);
    const title = assertNonEmptyString(body.title, "title", 200);
    // V1 — o servidor é a autoridade do dado do ato formal: o payload é DERIVADO do estado do processo
    // (liberação COMPLETED / rodada SOLD efetiva), nunca do corpo do cliente.
    const payload = await this.resolveDocumentPayload(actor, validProcessId, documentType);

    return this.repository.createDocument({
      tenantId: actor.tenantId,
      processId: validProcessId,
      documentType,
      title,
      payload,
      issuedBy: actor.userId,
    });
  }

  async createDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");

    const head = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!head) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }

    // Imutabilidade na prática: nunca UPDATE — correção é uma NOVA versão com motivo escrito obrigatório.
    const reason = assertNonEmptyString(body.reason, "reason", 500);
    // V1 — a correção também é um retrato DERIVADO do estado atual do processo; o cliente nunca injeta valor.
    const payload = await this.resolveDocumentPayload(actor, validProcessId, head.documentType);

    return this.repository.createDocumentVersion(
      {
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentId: validDocumentId,
        documentType: head.documentType,
        title: head.title,
        payload,
        reason,
        issuedBy: actor.userId,
      },
      head.version + 1,
    );
  }

  // ── B-LEG-M02-12 (12a): emissão + impressão do termo ────────────────────────────────────────────────────
  // FRESH (sem documentId): snapshot v1 derivado do ato no servidor + impressão + log de PII, tudo numa transação.
  // REPRINT (com documentId): a fonte é a VERSÃO CONGELADA (payload nunca recomputado do estado vivo); a
  // classificação de PII continua derivada do destinatário atual do ato (único lugar onde vive o vínculo de pessoa).
  async issueAndRegisterDocumentPrint(
    actor: ImpoundActorContext,
    processId: string,
    documentType: ImpoundDocumentType,
    selectors: DocumentSourceSelectors,
  ): Promise<IssuedDocumentPrint> {
    const validProcessId = await this.requireProcess(actor, processId);
    this.assertInspectionDocumentAccess(actor, documentType);
    const expectedPresentationId = documentType === "REPAIR_PRESENTATION_TERM" && selectors.presentationId !== undefined
      ? parseRequiredUuid(selectors.presentationId, "presentation_id").toLowerCase()
      : undefined;

    if (selectors.documentId !== undefined) {
      const validDocumentId = parseRequiredUuid(selectors.documentId, "documentId");
      if (documentType === "EXIT_INSPECTION_TERM") {
        return this.repository.runInTransaction(actor.tenantId, async (tx) => {
          await tx.assertEntryScope(actor, validProcessId);
          const frozen = await tx.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
          if (!frozen || frozen.documentType !== documentType) {
            throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
          }
          return this.registerPrint(tx, actor, validProcessId, documentType, frozen, null, false);
        });
      }
      const frozen = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
      if (!frozen || frozen.documentType !== documentType) {
        throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
      }
      const people = await this.resolvePrintPersonalData(actor, validProcessId, documentType);
      return this.repository.runInTransaction(actor.tenantId, async (tx) => {
        if (documentType === "ENTRY_INSPECTION_TERM") await tx.assertEntryScope(actor, validProcessId);
        if (expectedPresentationId !== undefined) {
          const subject = await this.requireSamePresentation(tx, actor.tenantId, validProcessId, expectedPresentationId);
          // O pedido certo não basta: o documento guardado também tem de ser desta obrigação, na versão atual dela.
          const origin = frozen.payload.sourceAct as { readonly id?: unknown; readonly version?: unknown } | undefined;
          if (origin?.id !== subject.id || origin?.version !== subject.version) throw presentationChanged();
        }
        return this.registerPrint(tx, actor, validProcessId, documentType, frozen, people.partyId, people.withPersonalData);
      });
    }

    const resolvesInTransaction = documentType === "DRIVER_TERM" || documentType === "REPAIR_SHOP_TERM" ||
      documentType === "ENTRY_INSPECTION_TERM" || documentType === "EXIT_INSPECTION_TERM";
    const legacyPayload = resolvesInTransaction ? undefined : await this.resolveDocumentPayload(actor, validProcessId, documentType);
    const people = await this.resolvePrintPersonalData(actor, validProcessId, documentType);
    const title = DOCUMENT_TYPE_LABELS[documentType];
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      let payload: DocumentPayload;
      if (documentType === "ENTRY_INSPECTION_TERM") {
        const source = await tx.resolveEntryInspection(actor, validProcessId);
        payload = assertSafeDocumentPayload({
          schemaVersion: 1, legacyTemplateId: documentType, issuedAt: new Date().toISOString(),
          issuerDisplayLabel: source.issuerDisplayLabel,
          sourceAct: { kind: "INTAKE_INSPECTION_VERSION", id: source.version.id, version: source.version.version },
          documentFields: { ...source.version.snapshot, print: source.print },
        });
      } else if (documentType === "EXIT_INSPECTION_TERM") {
        const source = await tx.resolveExitInspection(actor, validProcessId);
        payload = assertSafeDocumentPayload({
          schemaVersion: 1, legacyTemplateId: documentType, issuedAt: new Date().toISOString(),
          issuerDisplayLabel: source.issuerDisplayLabel,
          sourceAct: source.sourceAct,
          documentFields: source.documentFields,
        });
      } else if (documentType === "DRIVER_TERM" || documentType === "REPAIR_SHOP_TERM") {
        const source = await tx.resolveExitDocument(actor, validProcessId, documentType);
        payload = assertSafeDocumentPayload({
          schemaVersion: 1,
          legacyTemplateId: documentType,
          issuedAt: source.fields.issuedAt,
          issuerDisplayLabel: source.fields.print.issuer.legalName,
          sourceAct: { kind: "CUSTODY_PROCESS", id: validProcessId, version: source.sourceVersion },
          documentFields: source.fields,
        });
      } else if (expectedPresentationId !== undefined) {
        // A comparação e o retrato saem da mesma leitura, antes de qualquer escrita.
        payload = repairTermPayload(await this.requireSamePresentation(tx, actor.tenantId, validProcessId, expectedPresentationId));
      } else {
        if (!legacyPayload) throw new Error("missing document payload");
        payload = legacyPayload;
      }
      const document = await tx.createVersionedDocument({
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentType,
        title,
        payload,
        issuedBy: actor.userId,
      });
      return this.registerPrint(tx, actor, validProcessId, documentType, document, people.partyId, people.withPersonalData);
    });
  }

  private async requireSamePresentation(
    tx: ImpoundDocumentTransaction,
    tenantId: string,
    processId: string,
    expectedId: string,
  ): Promise<RepairPresentationDocumentSubject> {
    const subject = await tx.findRepairPresentationSubject(tenantId, processId);
    if (subject?.id?.toLowerCase() !== expectedId) {
      throw presentationChanged();
    }
    return subject;
  }

  // ── Etiqueta QR assinada e opaca ───────────────────────────────────────────────────────────────────────────
  async issueQrCode(actor: ImpoundActorContext, processId: string): Promise<string> {
    const validProcessId = await this.requireScopedProcess(actor, processId, "process");
    return signImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), validProcessId);
  }

  async resolveQrCode(actor: ImpoundActorContext, code: string): Promise<string> {
    const processId = verifyImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), code);
    if (!processId) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_INVALID", "qr_invalid", "QR code is invalid or was not issued by this server.");
    }
    return this.requireScopedProcess(actor, processId, "qr");
  }

  // V1 — retrato autoritativo por tipo de ato. 409 quando o processo não está no estado que o ato formal exige
  // (liberado para o termo de liberação; arrematado para o termo do arrematante). O payload passa pela allowlist
  // (§2.8) mesmo sendo construído pelo servidor: backstop estrutural contra chave proibida chegar ao banco.
  private async resolveDocumentPayload(actor: ImpoundActorContext, processId: string, documentType: ImpoundDocumentType): Promise<DocumentPayload> {
    const tenantId = actor.tenantId;
    switch (documentType) {
      case "RELEASE_RECEIPT": {
        const [release, responsibleAgent] = await Promise.all([
          this.repository.findCompletedReleaseSubject(tenantId, processId),
          this.resolveResponsibleAgentIdentity(actor),
        ]);
        if (!release) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "process_not_released", "Release receipt requires a completed release for this custody process.");
        }
        return assertSafeDocumentPayload({
          recipientName: release.recipientName,
          releasedAt: release.releasedAt.toISOString(),
          settledTotal: release.settledTotal,
          ...(responsibleAgent ? { responsibleAgent } : {}),
        });
      }
      case "AUCTION_COMMITMENT_TERM": {
        const sale = await this.repository.findEffectiveSaleSubject(tenantId, processId);
        if (!sale) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "auction_not_sold", "Auction commitment term requires an effective sold round for this custody process.");
        }
        return assertSafeDocumentPayload({
          winnerRef: sale.winnerRef,
          soldAmount: sale.soldAmount,
          roundNumber: sale.roundNumber,
          ...(sale.saleNoteReference !== undefined ? { saleNoteReference: sale.saleNoteReference } : {}),
        });
      }
      case "REPAIR_PRESENTATION_TERM": {
        const presentation = await this.repository.findRepairPresentationSubject(tenantId, processId);
        if (!presentation) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "repair_presentation_not_found", "Repair presentation term requires a for-repair presentation obligation.");
        }
        return repairTermPayload(presentation);
      }
      // Estes termos só nascem pela emissão transacional, nunca pelo POST genérico de documentos.
      case "DRIVER_TERM":
      case "REPAIR_SHOP_TERM":
      case "ENTRY_INSPECTION_TERM":
      case "EXIT_INSPECTION_TERM":
        throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "issue_and_print_required", "Use issue-and-print for this document type.");
      case "JUDICIAL_RELEASE_TERM": {
        const judicial = await this.repository.findJudicialReleaseSubject(tenantId, processId);
        if (!judicial) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "process_not_judicially_released", "Judicial release term requires a judicial exit act for this custody process.");
        }
        return assertSafeDocumentPayload(buildJudicialReleaseTermPayload(judicial));
      }
    }
  }

  // Só o termo de liberação carrega dado pessoal, e apenas quando o ato vincula a PESSOA destinatária
  // (release.recipient_party_id). Os outros três tipos saem sem pessoa e sem log de acesso.
  private async resolvePrintPersonalData(
    actor: ImpoundActorContext,
    processId: string,
    documentType: ImpoundDocumentType,
  ): Promise<{ readonly partyId: string | null; readonly withPersonalData: boolean }> {
    if (documentType !== "RELEASE_RECEIPT") {
      return { partyId: null, withPersonalData: false };
    }
    const release = await this.repository.findCompletedReleaseSubject(actor.tenantId, processId);
    if (!release) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "process_not_released", "Release receipt requires a completed release for this custody process.");
    }
    if (release.recipientPartyId === undefined) {
      return { partyId: null, withPersonalData: false };
    }
    return { partyId: release.recipientPartyId, withPersonalData: true };
  }

  private async registerPrint(
    tx: ImpoundDocumentTransaction,
    actor: ImpoundActorContext,
    processId: string,
    documentType: ImpoundDocumentType,
    document: ImpoundProcessDocument,
    partyId: string | null,
    withPersonalData: boolean,
  ): Promise<IssuedDocumentPrint> {
    const print = await tx.createPrint({
      tenantId: actor.tenantId,
      processId,
      documentType,
      partyId,
      partyRole: null,
      partyRoleId: null,
      withPersonalData,
      printedBy: actor.userId,
      versionedDocumentId: document.id,
    });
    if (withPersonalData && partyId !== null) {
      await tx.createPersonalDataAccessLog({
        tenantId: actor.tenantId,
        partyId,
        actorId: actor.userId,
        fieldClass: "PERSONAL_DATA",
        purpose: "impound_document",
      });
    }
    return { document, print };
  }

  private assertInspectionDocumentAccess(actor: ImpoundActorContext, documentType: ImpoundDocumentType): void {
    if (documentType !== "ENTRY_INSPECTION_TERM" && documentType !== "EXIT_INSPECTION_TERM") return;
    const permission = documentType === "ENTRY_INSPECTION_TERM" ? "impound:inspect" : "release:process";
    if (!actor.permissions.includes(permission) || !actor.permissions.includes("screen:patios:termos:imprimir")) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "permission_required", "Permissão para o termo de vistoria é obrigatória.");
    }
  }

  // B-SEG-RECORTE-PATIO (F06) — portão das rotas de documento: organização + pátio/autoridade do ator. Fora do recorte
  // responde o mesmo 404 do processo inexistente, antes de consulta, escrita, impressão ou registro de acesso.
  private async requireProcess(actor: ImpoundActorContext, processId: string): Promise<string> {
    return this.requireScopedProcess(actor, processId, "process");
  }

  private async requireScopedProcess(
    actor: ImpoundActorContext,
    processId: string,
    notFoundKind: "process" | "qr",
  ): Promise<string> {
    // Sem leitor de escopo o serviço não sabe o recorte do ator: falha fechada, nunca organização inteira.
    if (!this.accessScopes) {
      throw new ImpoundDocumentError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const validProcessId = parseRequiredUuid(processId, "processId");
    const process = await this.repository.findProcessScope(actor.tenantId, validProcessId);
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    const inScope = process !== undefined && canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.authorityId }); // segrecorte:F06 predicate
    if (!process || !inScope) {
      if (notFoundKind === "qr") {
        throw new ImpoundDocumentError(404, "IMPOUND_QR_NOT_FOUND", "qr_process_not_found", "QR code does not match any custody process in this organization.");
      }
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return process.id;
  }
}

function presentationChanged(): ImpoundDocumentError {
  return new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "presentation_changed", "The repair presentation changed. Reload before printing.");
}

function repairTermPayload(presentation: RepairPresentationDocumentSubject): DocumentPayload {
  return assertSafeDocumentPayload({
    dueAt: presentation.dueAt.toISOString(),
    presentedAt: presentation.presentedAt?.toISOString() ?? null,
    // De qual obrigação, e de qual versão dela, este retrato saiu. Não vai para o papel.
    ...(presentation.id ? { sourceAct: { kind: "REPAIR_PRESENTATION", id: presentation.id, version: presentation.version } } : {}),
  });
}

async function resolveDefaultResponsibleAgentIdentity(
  actor: ImpoundActorContext,
): Promise<ResponsibleAgentTermIdentity | undefined> {
  try {
    const [coreService, attachmentService] = await Promise.all([
      createCoreSaasService(),
      createDefaultAttachmentService(),
    ]);
    const [user, attachments] = await Promise.all([
      coreService.getUserForTenant(actor.userId, actor.tenantId),
      attachmentService.listAttachments(actor, USER_TERM_IDENTITY_ENTITY_TYPE, actor.userId),
    ]);
    const documentTypes = new Set(
      attachments.map((attachment) => attachment.metadata.documentType),
    );
    const signatureRegistered = documentTypes.has("signature");
    const functionalCardRegistered = documentTypes.has("functional_card");
    if (!signatureRegistered && !functionalCardRegistered) return undefined;
    return {
      name: user.name,
      signatureRegistered,
      functionalCardRegistered,
    };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      (error as { readonly statusCode?: unknown }).statusCode === 404
    ) {
      return undefined;
    }
    throw error;
  }
}

function parseDocumentType(value: unknown) {
  if (!isImpoundDocumentType(value)) {
    throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "invalid_document_type", "documentType is not allowed.");
  }
  return value;
}

const memoryRepository = new InMemoryImpoundDocumentRepository();
let defaultServicePromise: Promise<ImpoundDocumentService> | undefined;

export function createMemoryImpoundDocumentService(): ImpoundDocumentService {
  const scopeReader: UserAccessScopeReader = getMemoryUserAccessScopeStoreForTests();
  return new ImpoundDocumentService(memoryRepository, undefined, scopeReader);
}

export function getMemoryImpoundDocumentRepositoryForTests(): InMemoryImpoundDocumentRepository {
  return memoryRepository;
}

export async function createDefaultImpoundDocumentService(): Promise<ImpoundDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundDocumentService();
  }
  defaultServicePromise ??= import("../../database/prisma.js").then(({ prisma }) => buildPrismaImpoundDocumentService(prisma));
  return defaultServicePromise;
}

export function resetImpoundDocumentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

export async function buildPrismaImpoundDocumentService(client: import("@prisma/client").PrismaClient): Promise<ImpoundDocumentService> {
  const [{ RlsPrismaImpoundDocumentRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("./impound.document-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F06 wire
  return new ImpoundDocumentService(new RlsPrismaImpoundDocumentRepository(client), undefined, scopeReader);
}
