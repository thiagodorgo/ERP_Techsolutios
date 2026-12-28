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
import { deriveImpoundQrKey, signImpoundQrCode, signTransportAuthorizationQrCode, verifyImpoundQrCode } from "./impound.qr-code.js";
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

// B-LEG-M06-06 (06b · D-DONO-2712-TERMOS-LEILAO) — predicado COMPARTILHADO do termo de compromisso do
// arrematante: além do alcance do pátio do processo (F06, requireProcess) e do portão de cada rota
// (impound:read / release:process, preservados), o conteúdo integral (winnerRef + soldAmount) exige a chave
// de dados pessoais E a chave do valor da venda. Consumido pelo serviço (403 nas portas, trilha auditada) e
// pelo DTO (metadados seguros na coleção mista): uma só decisão, um só lugar.
export function canReadAuctionCommitmentTerm(actor: { readonly permissions: readonly string[] }): boolean {
  return (
    actor.permissions.includes("parties:read_personal") // compromisso:PREDICADO-PESSOAL
    && actor.permissions.includes("reports:money:read") // compromisso:PREDICADO-VALOR
  );
}

export class ImpoundDocumentService {
  constructor(
    private readonly repository: ImpoundDocumentRepository,
    private readonly resolveResponsibleAgentIdentity: ResponsibleAgentTermIdentityResolver = resolveDefaultResponsibleAgentIdentity,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  // ── Documentos versionados ────────────────────────────────────────────────────────────────────────────────
  // B-LEG-M06-06 — coleção mista: sem as duas chaves o compromisso sai com metadados seguros (payload vazio;
  // o DTO completa o contrato com payload null) e os demais documentos seguem a própria política (E-03). Com
  // as duas chaves, cada versão entregue é auditada ANTES da entrega.
  async listDocuments(actor: ImpoundActorContext, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    const documents = await this.repository.listDocumentsForProcess(actor.tenantId, validProcessId);
    // B-LEG-M06-06 (06b · retrato) — os DOIS termos do leilão (compromisso e liberação) carregam dado pessoal e
    // valor: mesmo predicado compartilhado e mesma trilha (D-DONO-2712-TERMOS-LEILAO).
    const commitments = documents.filter((document) => isAuctionTermType(document.documentType));
    if (commitments.length === 0) return documents;
    if (!canReadAuctionCommitmentTerm(actor)) {
      return documents.map((document) => isAuctionTermType(document.documentType) ? { ...document, payload: {} } : document);
    }
    await this.repository.runInTransaction(actor.tenantId, async (tx) => {
      for (const document of commitments) {
        await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, document.payload, "read");
      }
    });
    return documents;
  }

  async getDocument(actor: ImpoundActorContext, processId: string, documentId: string): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const document = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    return this.deliverDocument(actor, validProcessId, document);
  }

  // B-LEG-M06-06 (06b) — a versão EXATA presa ao ato: a reimpressão nunca troca o retrato pelo da correção posterior.
  // Mesmas portas e mesma trilha de `getDocument`; versão que não existe responde o mesmo 404. Só lê.
  async getDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, version: string): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const validVersion = parseDocumentVersion(version);
    const document = await this.repository.findByDocumentIdAndVersion(actor.tenantId, validProcessId, validDocumentId, validVersion);
    return this.deliverDocument(actor, validProcessId, document);
  }

  /** Porta única da entrega de UM documento: existência, perfil, chaves do tipo e trilha ANTES de devolver. */
  private async deliverDocument(
    actor: ImpoundActorContext,
    validProcessId: string,
    document: ImpoundProcessDocument | undefined,
  ): Promise<ImpoundProcessDocument> {
    if (!document) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }
    this.assertRestrictedDocumentAccess(actor, document.documentType);
    if (document.documentType === "TRANSPORT_AUTHORIZATION") {
      const { partyId, withPersonalData } = this.readFrozenTransporter(actor, document);
      if (withPersonalData) {
        await this.repository.runInTransaction(actor.tenantId, (tx) => this.logDocumentPersonalAccess(tx, actor, partyId));
      }
    }
    if (isAuctionTermType(document.documentType)) {
      this.assertCommitmentTermCapability(actor); // 403 antes de qualquer gravação
      await this.repository.runInTransaction(actor.tenantId, async (tx) => {
        await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, document.payload, "read");
      });
    }
    return document;
  }

  async listDocumentVersions(actor: ImpoundActorContext, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const versions = await this.repository.listVersionsByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    const head = versions[0];
    if (head && isAuctionTermType(head.documentType)) {
      this.assertCommitmentTermCapability(actor); // 403 antes de qualquer gravação
      await this.repository.runInTransaction(actor.tenantId, async (tx) => {
        for (const version of versions) {
          await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, version.documentId, version.payload, "read");
        }
      });
    }
    return versions;
  }

  async createDocument(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const documentType = parseDocumentType(body.documentType);
    // B-LEG-M06-06 — nas escritas, o predicado vale ANTES do primeiro efeito: 403 não deriva payload nem grava.
    const commitment = documentType === "AUCTION_COMMITMENT_TERM";
    // As duas chaves valem para os DOIS termos do leilão (D-DONO-2712-TERMOS-LEILAO): 403 antes de qualquer
    // outra resposta, inclusive da recusa estrutural do POST genérico para a liberação.
    if (commitment || documentType === "AUCTION_RELEASE_TERM") this.assertCommitmentTermCapability(actor);
    // B-LEG-M06-06 (06b · retrato) — o termo de liberação do leilão é preso ao ato de retirada: nasce na emissão
    // do ato de entrega (issue-and-print com o ato gravado), nunca pelo POST genérico de documentos.
    if (documentType === "AUCTION_RELEASE_TERM") {
      throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "pickup_act_required",
        "O termo de liberação do leilão exige o ato de retirada gravado; use a emissão/impressão do termo.");
    }
    const title = assertNonEmptyString(body.title, "title", 200);
    // V1 — o servidor é a autoridade do dado do ato formal: o payload é DERIVADO do estado do processo
    // (liberação COMPLETED / rodada SOLD efetiva), nunca do corpo do cliente.
    const payload = await this.resolveDocumentPayload(actor, validProcessId, documentType);

    const input = {
      tenantId: actor.tenantId,
      processId: validProcessId,
      documentType,
      title,
      payload,
      issuedBy: actor.userId,
    };
    if (!commitment) return this.repository.createDocument(input);
    // Compromisso: documento + retrato + trilha auditada na MESMA transação; falha de trilha não cria nem entrega.
    // O retrato é resolvido DENTRO da transação (dados do dia sob o mesmo lock/RLS), nunca fora dela.
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      const snapshot = await tx.resolveAuctionTermSnapshot(actor.tenantId, validProcessId, "AUCTION_COMMITMENT_TERM", new Date());
      const fullPayload = assertSafeDocumentPayload({ ...payload, snapshot });
      const document = await tx.createVersionedDocument({ ...input, payload: fullPayload });
      await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, fullPayload, "create");
      return document;
    });
  }

  async createDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");

    const head = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!head) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }

    // B-LEG-M06-06 — nova versão dos termos do leilão exige as duas chaves ANTES do primeiro efeito (zero versão na recusa).
    const commitment = head.documentType === "AUCTION_COMMITMENT_TERM";
    const release = head.documentType === "AUCTION_RELEASE_TERM";
    if (commitment || release) this.assertCommitmentTermCapability(actor);
    // Imutabilidade na prática: nunca UPDATE — correção é uma NOVA versão com motivo escrito obrigatório.
    const reason = assertNonEmptyString(body.reason, "reason", 500);
    // V1 — a correção também é um retrato DERIVADO do estado atual do processo; o cliente nunca injeta valor.
    const payload = await this.resolveDocumentPayload(actor, validProcessId, head.documentType);

    const input = {
      tenantId: actor.tenantId,
      processId: validProcessId,
      documentId: validDocumentId,
      documentType: head.documentType,
      title: head.title,
      payload,
      reason,
      issuedBy: actor.userId,
    };
    if (!commitment && !release) return this.repository.createDocumentVersion(input, head.version + 1);
    // Reemissão: a versão nova ganha o retrato resolvido na transação; a versão antiga NÃO muda (CA4/CA5).
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      const snapshot = await tx.resolveAuctionTermSnapshot(actor.tenantId, validProcessId, head.documentType as import("./impound.document.types.js").AuctionTermDocumentType, new Date());
      const fullPayload = assertSafeDocumentPayload({ ...payload, snapshot });
      const document = await tx.createDocumentVersion({ ...input, payload: fullPayload }, head.version + 1);
      await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, fullPayload, "version");
      return document;
    });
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
    this.assertRestrictedDocumentAccess(actor, documentType);
    const expectedPresentationId = documentType === "REPAIR_PRESENTATION_TERM" && selectors.presentationId !== undefined
      ? parseRequiredUuid(selectors.presentationId, "presentation_id").toLowerCase()
      : undefined;
    // B-LEG-M06-06 — emissão/reimpressão dos termos do leilão exige as duas chaves ANTES do primeiro efeito:
    // recusa não cria documento, não imprime e não grava trilha (D-DONO-2712-TERMOS-LEILAO vale para os dois).
    const commitment = documentType === "AUCTION_COMMITMENT_TERM";
    const release = documentType === "AUCTION_RELEASE_TERM";
    if (commitment || release) this.assertCommitmentTermCapability(actor);
    // Liberação: UM documento por processo — o retrato é preso ao ato de retirada; com termo já emitido, a
    // reimpressão (documentId) ou a nova versão (reason) são o caminho, nunca um segundo documento solto.
    if (release && selectors.documentId === undefined) {
      const existing = await this.repository.listDocumentsForProcess(actor.tenantId, validProcessId);
      if (existing.some((document) => document.documentType === "AUCTION_RELEASE_TERM")) {
        throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "release_term_exists",
          "O termo de liberação do leilão já foi emitido para este processo; reimprima a versão do ato ou crie nova versão.");
      }
    }

    if (selectors.documentId !== undefined) {
      const validDocumentId = parseRequiredUuid(selectors.documentId, "documentId");
      if (documentType === "EXIT_INSPECTION_TERM" || documentType === "TRANSPORT_AUTHORIZATION") {
        return this.repository.runInTransaction(actor.tenantId, async (tx) => {
          await tx.assertEntryScope(actor, validProcessId);
          const frozen = await tx.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
          if (!frozen || frozen.documentType !== documentType) {
            throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
          }
          const person = documentType === "TRANSPORT_AUTHORIZATION"
            ? this.readFrozenTransporter(actor, frozen)
            : { partyId: null, withPersonalData: false };
          return this.registerPrint(tx, actor, validProcessId, documentType, frozen, person.partyId, person.withPersonalData);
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
          const subject = await tx.findRepairPresentationSubject(actor.tenantId, validProcessId, expectedPresentationId);
          // O retrato congelado tem de pertencer à obrigação pedida e à versão atual dela.
          const origin = frozen.payload.sourceAct as { readonly kind?: unknown; readonly id?: unknown; readonly version?: unknown } | undefined;
          if (!subject || origin?.kind !== "REPAIR_PRESENTATION" || origin.id !== subject.id ||
              typeof origin.version !== "number" || origin.version !== subject.version) {
            throw presentationChanged();
          }
        }
        // Reimpressão: retrato CONGELADO (payload nunca recomputado) + leitura auditada na mesma transação.
        if (commitment || release) await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, frozen.documentId, frozen.payload, "reprint");
        return this.registerPrint(tx, actor, validProcessId, documentType, frozen, people.partyId, people.withPersonalData);
      });
    }

    const resolvesInTransaction = documentType === "DRIVER_TERM" || documentType === "REPAIR_SHOP_TERM" ||
      documentType === "ENTRY_INSPECTION_TERM" || documentType === "EXIT_INSPECTION_TERM" ||
      documentType === "TRANSPORT_AUTHORIZATION";
    const transportPartyId = documentType === "TRANSPORT_AUTHORIZATION" && selectors.partyId !== undefined
      ? parseRequiredUuid(selectors.partyId, "partyId").toLowerCase()
      : undefined;
    const legacyPayload = resolvesInTransaction ? undefined : await this.resolveDocumentPayload(actor, validProcessId, documentType);
    const people = await this.resolvePrintPersonalData(actor, validProcessId, documentType);
    const title = DOCUMENT_TYPE_LABELS[documentType];
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      let payload: DocumentPayload;
      let printPerson = people;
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
      } else if (documentType === "DRIVER_TERM" || documentType === "REPAIR_SHOP_TERM" || documentType === "TRANSPORT_AUTHORIZATION") {
        const source = await tx.resolveExitDocument(actor, validProcessId, documentType, transportPartyId);
        if (source.fields.party) {
          printPerson = { partyId: source.fields.party.id, withPersonalData: source.fields.personalData };
        }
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
      // B-LEG-M06-06 (06b · retrato) — os termos do leilão gravam payload.snapshot resolvido DENTRO desta
      // transação (dados do dia / dados congelados do ato); fora dela o retrato não vale (mutação MU1).
      if (commitment || release) {
        const snapshot = await tx.resolveAuctionTermSnapshot(actor.tenantId, validProcessId, documentType as import("./impound.document.types.js").AuctionTermDocumentType, new Date());
        payload = assertSafeDocumentPayload({ ...payload, snapshot });
      }
      const document = await tx.createVersionedDocument({
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentType,
        title,
        payload,
        issuedBy: actor.userId,
      });
      if (commitment || release) await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, payload, "issue");
      return this.registerPrint(tx, actor, validProcessId, documentType, document, printPerson.partyId, printPerson.withPersonalData);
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
      // B-LEG-M06-06 (06b · retrato) — a liberação do leilão é presa ao ato de retirada (fatia 05): sem o ato,
      // 409 claro. O payload base ancora a trilha (roundNumber) e a origem do retrato (sourceAct opaco); o
      // snapshot em si é resolvido na transação da emissão/reemissão (tx.resolveAuctionTermSnapshot).
      case "AUCTION_RELEASE_TERM": {
        const act = await this.repository.findAuctionReleaseAct(tenantId, processId);
        if (!act) {
          throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "pickup_not_recorded", "Auction release term requires the recorded physical pickup act for this custody process.");
        }
        return assertSafeDocumentPayload({
          roundNumber: act.roundNumber,
          sourceAct: { kind: "AUCTION_PICKUP", id: act.pickupId },
        });
      }
      // Estes termos só nascem pela emissão transacional, nunca pelo POST genérico de documentos.
      case "DRIVER_TERM":
      case "REPAIR_SHOP_TERM":
      case "TRANSPORT_AUTHORIZATION":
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

  // Fonte da pessoa no recibo legado; o transportador é resolvido na transação, junto com seu retrato.
  private async resolvePrintPersonalData(
    actor: ImpoundActorContext,
    processId: string,
    documentType: ImpoundDocumentType,
  ): Promise<{ readonly partyId: string | null; readonly withPersonalData: boolean }> {
    // B-LEG-M06-06 (06b · retrato) — a impressão da liberação do leilão carrega o dado pessoal do retirante
    // PRESO AO ATO (picked_up_by do ato de retirada), nunca do cadastro vivo: classificação + log de PII.
    if (documentType === "AUCTION_RELEASE_TERM") {
      const act = await this.repository.findAuctionReleaseAct(actor.tenantId, processId);
      return act ? { partyId: act.collectorPartyId, withPersonalData: true } : { partyId: null, withPersonalData: false };
    }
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
      await this.logDocumentPersonalAccess(tx, actor, partyId);
    }
    if (documentType === "TRANSPORT_AUTHORIZATION") {
      const qrCode = signTransportAuthorizationQrCode(env.PORTAL_LOG_SECRET, print.versionedDocumentId);
      return { document, print, qrCode };
    }
    return { document, print };
  }

  private logDocumentPersonalAccess(tx: ImpoundDocumentTransaction, actor: ImpoundActorContext, partyId: string): Promise<void> {
    return tx.createPersonalDataAccessLog({
      tenantId: actor.tenantId,
      partyId,
      actorId: actor.userId,
      fieldClass: "PERSONAL_DATA",
      purpose: "impound_document",
    });
  }

  private readFrozenTransporter(actor: ImpoundActorContext, document: ImpoundProcessDocument) {
    const fields = document.payload.documentFields as Partial<import("../parties/process-document.service.js").TransportAuthorizationPayload> | undefined;
    if (!fields?.party?.id || typeof fields.personalData !== "boolean") {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "transporter_snapshot_unavailable",
        "O retrato do transportador não está disponível nesta versão.");
    }
    if (fields.personalData && !actor.permissions.includes("parties:read_personal")) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "permission_required", "Permissão de leitura de dados pessoais é obrigatória.");
    }
    return { partyId: fields.party.id, withPersonalData: fields.personalData };
  }

  private assertRestrictedDocumentAccess(actor: ImpoundActorContext, documentType: ImpoundDocumentType): void {
    if (documentType !== "ENTRY_INSPECTION_TERM" && documentType !== "EXIT_INSPECTION_TERM" &&
        documentType !== "TRANSPORT_AUTHORIZATION") return;
    const permission = documentType === "ENTRY_INSPECTION_TERM" ? "impound:inspect" : "release:process";
    if (!actor.permissions.includes(permission) || !actor.permissions.includes("screen:patios:termos:imprimir")) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "permission_required", "Permissão para emitir ou ler este documento é obrigatória.");
    }
  }

  // B-LEG-M06-06 — portão das duas chaves dos termos do leilão, compromisso E liberação
  // (D-DONO-2712-TERMOS-LEILAO). O 403 não grava nada. Reason estável do contrato vigente.
  private assertCommitmentTermCapability(actor: ImpoundActorContext): void {
    if (!canReadAuctionCommitmentTerm(actor)) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "commitment_term_permission_required",
        "Os termos do leilão (compromisso e liberação) exigem permissão de dados pessoais e do valor da venda.");
    }
  }

  // B-LEG-M06-06 — leitura auditada do compromisso (E-03, falha fechada): a trilha é gravada na MESMA
  // transação e ANTES da entrega do conteúdo; se falhar, o conteúdo não sai. Fonte de auditoria (decisão de
  // 27/12): (a) existe autorização de retirada da MESMA rodada do retrato, com winner_party_id → log de
  // acesso a dado pessoal, como o recibo já faz; (b) sem vínculo a pessoa (compromisso anterior à
  // autorização) → linha em audit_logs com autor, processo, documento e motivo — SEM nome, documento pessoal
  // ou valor no metadado. Pessoa nunca é vinculada por semelhança de nome: só pelo id persistido no ato.
  private async writeCommitmentTermAccessTrail(
    tx: ImpoundDocumentTransaction,
    actor: ImpoundActorContext,
    processId: string,
    documentId: string,
    payload: DocumentPayload,
    purpose: "read" | "create" | "version" | "issue" | "reprint",
  ): Promise<void> {
    const roundNumber = typeof payload.roundNumber === "number" ? payload.roundNumber : undefined;
    const winnerPartyId = roundNumber === undefined
      ? undefined
      : await tx.findCommitmentWinnerParty(actor.tenantId, processId, roundNumber);
    if (winnerPartyId !== undefined) {
      await tx.createPersonalDataAccessLog({
        tenantId: actor.tenantId,
        partyId: winnerPartyId,
        actorId: actor.userId,
        fieldClass: "PERSONAL_DATA",
        purpose: "impound_document",
      });
      return;
    }
    await tx.createActAuditLog({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: "impound.document.commitment_term.access",
      entity: "impound_process_document",
      entityId: documentId,
      metadata: { processId, purpose },
    });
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

// B-LEG-M06-06 (06b · retrato) — os dois termos do leilão compartilham predicado, trilha e metadados seguros.
export function isAuctionTermType(documentType: ImpoundDocumentType): documentType is import("./impound.document.types.js").AuctionTermDocumentType {
  return documentType === "AUCTION_COMMITMENT_TERM" || documentType === "AUCTION_RELEASE_TERM";
}

function repairTermPayload(presentation: RepairPresentationDocumentSubject): DocumentPayload {
  return assertSafeDocumentPayload({
    dueAt: presentation.dueAt.toISOString(),
    presentedAt: presentation.presentedAt?.toISOString() ?? null,
    ...(presentation.historicalActs?.length ? { historicalActs: presentation.historicalActs } : {}),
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

// Inteiro positivo no limite da coluna (int4): "1", nunca "01", "1.0", "-1" ou "última".
function parseDocumentVersion(value: string): number {
  const version = /^[1-9]\d{0,9}$/.test(value) ? Number(value) : 0;
  if (version < 1 || version > 2_147_483_647) {
    throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_VERSION_INVALID", "invalid_document_version", "Document version must be a positive integer.");
  }
  return version;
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
