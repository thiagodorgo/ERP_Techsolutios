import { env } from "../../config/env.js";
import { createDefaultAttachmentService } from "../attachments/attachment.service.js";
import { USER_TERM_IDENTITY_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { createCoreSaasService } from "../core-saas/core-saas-runtime.js";
import { InMemoryImpoundDocumentRepository, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import {
  ImpoundDocumentError,
  assertSafeDocumentPayload,
  isImpoundDocumentType,
  type DocumentPayload,
  type ImpoundDocumentType,
  type ImpoundProcessDocument,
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

  // ── Etiqueta QR assinada e opaca ───────────────────────────────────────────────────────────────────────────
  async issueQrCode(actor: ImpoundActorContext, processId: string): Promise<string> {
    const validProcessId = await this.requireProcess(actor, processId);
    return signImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), validProcessId);
  }

  async resolveQrCode(actor: ImpoundActorContext, code: string): Promise<string> {
    const processId = verifyImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), code);
    if (!processId) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_INVALID", "qr_invalid", "QR code is invalid or was not issued by this server.");
    }
    // O processId decodificado pertence ao tenant do ator? Fora dele → 404 (nunca vaza existência cross-tenant).
    const exists = await this.repository.processExists(actor.tenantId, processId);
    if (!exists) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_NOT_FOUND", "qr_process_not_found", "QR code does not match any custody process in this organization.");
    }
    return processId;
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
        return assertSafeDocumentPayload({
          dueAt: presentation.dueAt.toISOString(),
          presentedAt: presentation.presentedAt?.toISOString() ?? null,
        });
      }
      case "JUDICIAL_RELEASE_TERM": {
        const judicial = await this.repository.findJudicialReleaseSubject(tenantId, processId);
        if (!judicial) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "process_not_judicially_released", "Judicial release term requires a judicial exit act for this custody process.");
        }
        return assertSafeDocumentPayload(buildJudicialReleaseTermPayload(judicial));
      }
    }
  }

  private async requireProcess(actor: ImpoundActorContext, processId: string): Promise<string> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const exists = await this.repository.processExists(actor.tenantId, validProcessId);
    if (!exists) {
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return validProcessId;
  }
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
  return new ImpoundDocumentService(memoryRepository);
}

export function getMemoryImpoundDocumentRepositoryForTests(): InMemoryImpoundDocumentRepository {
  return memoryRepository;
}

export async function createDefaultImpoundDocumentService(): Promise<ImpoundDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundDocumentService();
  }
  defaultServicePromise ??= createPrismaImpoundDocumentService();
  return defaultServicePromise;
}

export function resetImpoundDocumentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaImpoundDocumentService(): Promise<ImpoundDocumentService> {
  const { createPrismaImpoundDocumentRepository } = await import("./impound.document-prisma.repository.js");
  return new ImpoundDocumentService(await createPrismaImpoundDocumentRepository());
}
