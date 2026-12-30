import { env } from "../../config/env.js";
import { createDefaultAttachmentService } from "../attachments/attachment.service.js";
import { USER_TERM_IDENTITY_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { createCoreSaasService } from "../core-saas/core-saas-runtime.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import {
  canAccessRequiredYard,
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import type { ExitDocumentPayload } from "../parties/process-document.types.js";
import { DOCUMENT_TYPE_LABELS } from "./impound.document.dto.js";
import { InMemoryImpoundDocumentRepository, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import {
  ImpoundDocumentError,
  assertSafeDocumentPayload,
  isImpoundDocumentType,
  type AuctionCommitmentIssuance,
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

function exitDocumentSnapshot(
  processId: string,
  { fields, sourceVersion }: Awaited<ReturnType<ImpoundDocumentTransaction["resolveExitDocument"]>>,
  standaloneTransport = false,
): DocumentPayload {
  return assertSafeDocumentPayload({
    schemaVersion: 1,
    legacyTemplateId: fields.documentType,
    issuedAt: fields.issuedAt,
    issuerDisplayLabel: fields.print.issuer.legalName,
    sourceAct: { kind: "CUSTODY_PROCESS", id: processId, version: sourceVersion },
    documentFields: fields,
    ...(standaloneTransport ? { standaloneTransport: true } : {}),
  });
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
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const rows = (await this.repository.listDocumentsForProcess(actor.tenantId, validProcessId))
      .filter((document) => document.payload.standaloneTransport !== true);
    const documents = inYard ? rows : rows.filter((document) => !isAuctionTermType(document.documentType));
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
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const document = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    return this.deliverDocument(actor, validProcessId, document, inYard);
  }

  // B-LEG-M06-06 (06b) — a versão EXATA presa ao ato: a reimpressão nunca troca o retrato pelo da correção posterior.
  // Mesmas portas e mesma trilha de `getDocument`; versão que não existe responde o mesmo 404. Só lê.
  async getDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, version: string): Promise<ImpoundProcessDocument> {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const validVersion = parseDocumentVersion(version);
    const document = await this.repository.findByDocumentIdAndVersion(actor.tenantId, validProcessId, validDocumentId, validVersion);
    return this.deliverDocument(actor, validProcessId, document, inYard);
  }

  async getEntryDocumentImage(actor: ImpoundActorContext, processId: string, documentId: string, version: string, slot: unknown) {
    this.assertRestrictedDocumentAccess(actor, "ENTRY_INSPECTION_TERM");
    const { processId: scopedId } = await this.requireScopedProcess(actor, processId, "process");
    const id = parseRequiredUuid(documentId, "documentId");
    const number = parseDocumentVersion(version);
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      await tx.assertEntryScope(actor, scopedId);
      const document = await tx.findByDocumentIdAndVersion(actor.tenantId, scopedId, id, number);
      const file = document?.documentType === "ENTRY_INSPECTION_TERM"
        ? await tx.readEntryDocumentImage(document, slot)
        : undefined;
      if (!file) {
        throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_image_not_found", "Imagem do termo não encontrada.");
      }
      return file;
    });
  }

  /** Porta única da entrega de UM documento: existência, perfil, chaves do tipo e trilha ANTES de devolver. */
  private async deliverDocument(
    actor: ImpoundActorContext,
    validProcessId: string,
    document: ImpoundProcessDocument | undefined,
    inYard: boolean,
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
      this.assertAuctionTermAccess(actor, inYard);
      await this.repository.runInTransaction(actor.tenantId, async (tx) => {
        await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, document.payload, "read");
      });
    }
    return document;
  }

  async listDocumentVersionHistory(actor: ImpoundActorContext, processId: string, documentId: string, query: {
    readonly limit: unknown;
    readonly beforeVersion: unknown;
  }) {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const limit = query.limit === undefined ? 20 : parseDocumentVersion(query.limit);
    if (limit > 100) {
      throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "invalid_limit", "Informe um limite entre 1 e 100.");
    }
    const beforeVersion = query.beforeVersion === undefined ? undefined : parseDocumentVersion(query.beforeVersion);

    const latest = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!latest) return { latest: null, versions: [], nextBeforeVersion: null };
    if (isAuctionTermType(latest.documentType)) this.assertAuctionTermAccess(actor, inYard);
    const rows = await this.repository.listVersionsByDocumentId(actor.tenantId, validProcessId, validDocumentId, {
      limit: limit + 1,
      beforeVersion,
    });
    const versions = rows.slice(0, limit);
    const nextBeforeVersion = rows.length > limit ? versions[limit - 1]!.version : null;
    return { latest, versions, nextBeforeVersion };
  }

  async listDocumentVersions(actor: ImpoundActorContext, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const versions = await this.repository.listVersionsByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    const head = versions[0];
    if (head && isAuctionTermType(head.documentType)) {
      this.assertAuctionTermAccess(actor, inYard);
      await this.repository.runInTransaction(actor.tenantId, async (tx) => {
        for (const version of versions) {
          await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, version.documentId, version.payload, "read");
        }
      });
    }
    return versions;
  }

  async createDocument(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const documentType = parseDocumentType(body.documentType);
    // B-LEG-M06-06 — nas escritas, o predicado vale ANTES do primeiro efeito: 403 não deriva payload nem grava.
    const commitment = documentType === "AUCTION_COMMITMENT_TERM";
    // As duas chaves valem para os DOIS termos do leilão (D-DONO-2712-TERMOS-LEILAO): 403 antes de qualquer
    // outra resposta, inclusive da recusa estrutural do POST genérico para a liberação.
    if (isAuctionTermType(documentType)) this.assertAuctionTermAccess(actor, inYard);
    // O termo de liberação nasce ao registrar a retirada.
    if (documentType === "AUCTION_RELEASE_TERM") {
      throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "pickup_act_required",
        "O termo de liberação do leilão é gerado ao registrar a retirada.");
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
    // G4 (dinheiro) — leitura ÚNICA DENTRO da transação (dados do dia sob o mesmo lock/RLS): rodada,
    // arrematante, valor e assinante saem juntos; venda mudou desde a prévia → 409, nada é gravado.
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      const fullPayload = this.commitmentPayloadFromIssuance(payload,
        await tx.resolveAuctionCommitmentIssuance(actor.tenantId, validProcessId, new Date()));
      const document = await tx.createVersionedDocument({ ...input, payload: fullPayload });
      await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, fullPayload, "create");
      return document;
    });
  }

  async createDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    const validDocumentId = parseRequiredUuid(documentId, "documentId");

    const head = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!head) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }

    // B-LEG-M06-06 — nova versão dos termos do leilão exige as duas chaves ANTES do primeiro efeito (zero versão na recusa).
    const commitment = head.documentType === "AUCTION_COMMITMENT_TERM";
    const release = head.documentType === "AUCTION_RELEASE_TERM";
    if (isAuctionTermType(head.documentType)) this.assertAuctionTermAccess(actor, inYard);
    // Imutabilidade na prática: nunca UPDATE — correção é uma NOVA versão com motivo escrito obrigatório.
    const reason = assertNonEmptyString(body.reason, "reason", 500);
    if (release) this.assertPickupSnapshot(head);
    const payload = release ? head.payload : await this.resolveDocumentPayload(actor, validProcessId, head.documentType);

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
    // A reemissão da liberação mantém o retrato do ato. Para o compromisso, a nova assinatura tem seu próprio
    // retrato — G4: leitura ÚNICA na transação; venda mudou desde a prévia → 409, nenhuma versão nova.
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      const fullPayload = release ? payload : this.commitmentPayloadFromIssuance(payload,
        await tx.resolveAuctionCommitmentIssuance(actor.tenantId, validProcessId, new Date()));
      const document = await tx.createDocumentVersion({ ...input, payload: fullPayload }, head.version + 1);
      await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, fullPayload, "version");
      return document;
    });
  }

  // ── B-LEG-M02-12 (12a): emissão + impressão do termo ────────────────────────────────────────────────────
  // FRESH (sem documentId): snapshot v1 derivado do ato no servidor + impressão + log de PII, tudo numa transação.
  async getStandaloneTransportPrint(actor: ImpoundActorContext, processId: string, printId: string): Promise<ExitDocumentPayload> {
    const validProcessId = this.standaloneTransportProcessId(actor, processId);
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      await tx.assertEntryScope(actor, validProcessId);
      return (await this.readStandaloneTransportPrint(tx, actor.tenantId, validProcessId, printId)).snapshot;
    });
  }

  async printStandaloneTransport(actor: ImpoundActorContext, processId: string, printId?: string) {
    const validProcessId = this.standaloneTransportProcessId(actor, processId);
    const documentType = "TRANSPORT_AUTHORIZATION";
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      await tx.assertEntryScope(actor, validProcessId);
      if (printId !== undefined) {
        const { document } = await this.readStandaloneTransportPrint(tx, actor.tenantId, validProcessId, printId);
        return (await this.registerPrint(tx, actor, validProcessId, documentType, document, null, false)).print;
      }
      const source = await tx.resolveExitDocument(actor, validProcessId, documentType, null);
      const snapshot = { ...source.fields, documentType, party: null, personalData: false } as const;
      const document = await tx.createVersionedDocument({
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentType,
        title: DOCUMENT_TYPE_LABELS[documentType],
        payload: exitDocumentSnapshot(validProcessId, { ...source, fields: snapshot }, true),
        issuedBy: actor.userId,
      });
      return (await this.registerPrint(tx, actor, validProcessId, documentType, document, null, false)).print;
    });
  }

  private standaloneTransportProcessId(actor: ImpoundActorContext, processId: string): string {
    if (!actor.permissions.includes("release:process")) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "permission_required", "Seu perfil não pode imprimir esta autorização.");
    }
    return parseRequiredUuid(processId, "processId");
  }

  private async readStandaloneTransportPrint(tx: ImpoundDocumentTransaction, tenantId: string, processId: string, printId: string) {
    const document = await tx.findStandaloneTransportPrint(tenantId, processId, printId);
    const fields = document?.payload.documentFields as ExitDocumentPayload | undefined;
    if (!document || document.documentType !== "TRANSPORT_AUTHORIZATION" || document.payload.standaloneTransport !== true ||
        fields?.documentType !== "TRANSPORT_AUTHORIZATION" || fields.party !== null || fields.personalData !== false) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "print_snapshot_not_found",
        "O retrato desta impressão não está disponível.");
    }
    return { document, snapshot: fields };
  }

  // REPRINT: o conteúdo e o vínculo de pessoa vêm da mesma versão congelada.
  async issueAndRegisterDocumentPrint(
    actor: ImpoundActorContext,
    processId: string,
    documentType: ImpoundDocumentType,
    selectors: DocumentSourceSelectors,
  ): Promise<IssuedDocumentPrint> {
    const { processId: validProcessId, inYard } = await this.requireScopedProcess(actor, processId, "process");
    this.assertRestrictedDocumentAccess(actor, documentType);
    const expectedPresentationId = documentType === "REPAIR_PRESENTATION_TERM" && selectors.presentationId !== undefined
      ? parseRequiredUuid(selectors.presentationId, "presentation_id").toLowerCase()
      : undefined;
    // B-LEG-M06-06 — emissão/reimpressão dos termos do leilão exige as duas chaves ANTES do primeiro efeito:
    // recusa não cria documento, não imprime e não grava trilha (D-DONO-2712-TERMOS-LEILAO vale para os dois).
    const commitment = documentType === "AUCTION_COMMITMENT_TERM";
    const release = documentType === "AUCTION_RELEASE_TERM";
    if (isAuctionTermType(documentType)) this.assertAuctionTermAccess(actor, inYard);

    let requestedVersion: number | undefined;
    if (selectors.version !== undefined) {
      if (selectors.documentId === undefined || typeof selectors.version !== "number") {
        throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_VERSION_INVALID", "invalid_document_version",
          "Informe o documento e o número inteiro positivo da versão para reimprimir.");
      }
      requestedVersion = parseDocumentVersion(String(selectors.version));
    }
    const findReprintVersion = (
      reader: Pick<ImpoundDocumentRepository, "findLatestByDocumentId" | "findByDocumentIdAndVersion">,
      documentId: string,
    ) => requestedVersion === undefined
      ? reader.findLatestByDocumentId(actor.tenantId, validProcessId, documentId)
      : reader.findByDocumentIdAndVersion(actor.tenantId, validProcessId, documentId, requestedVersion);

    if (release) {
      const act = await this.repository.findAuctionReleaseAct(actor.tenantId, validProcessId);
      if (!act) {
        throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "pickup_not_recorded",
          "O termo de liberação do leilão exige o registro da retirada física.");
      }
      const frozen = selectors.documentId === undefined
        ? (await this.repository.listDocumentsForProcess(actor.tenantId, validProcessId))
            .find((document) => document.documentType === "AUCTION_RELEASE_TERM")
        : await findReprintVersion(this.repository, parseRequiredUuid(selectors.documentId, "documentId"));
      if (selectors.documentId !== undefined && frozen?.documentType !== documentType) {
        throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
      }
      this.assertPickupSnapshot(frozen);
      return this.repository.runInTransaction(actor.tenantId, async (tx) => {
        await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, frozen.documentId, frozen.payload, "reprint");
        return this.registerPrint(tx, actor, validProcessId, documentType, frozen, act.collectorPartyId, true);
      });
    }

    if (selectors.documentId !== undefined) {
      const validDocumentId = parseRequiredUuid(selectors.documentId, "documentId");
      if (documentType === "EXIT_INSPECTION_TERM" || documentType === "TRANSPORT_AUTHORIZATION") {
        return this.repository.runInTransaction(actor.tenantId, async (tx) => {
          await tx.assertEntryScope(actor, validProcessId);
          const frozen = await findReprintVersion(tx, validDocumentId);
          if (!frozen || frozen.documentType !== documentType) {
            throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
          }
          const person = documentType === "TRANSPORT_AUTHORIZATION"
            ? this.readFrozenTransporter(actor, frozen)
            : { partyId: null, withPersonalData: false };
          return this.registerPrint(tx, actor, validProcessId, documentType, frozen, person.partyId, person.withPersonalData);
        });
      }
      const frozen = await findReprintVersion(this.repository, validDocumentId);
      if (!frozen || frozen.documentType !== documentType) {
        throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
      }
      const people = await this.resolveReprintPerson(actor, validProcessId, frozen);
      return this.repository.runInTransaction(actor.tenantId, async (tx) => {
        if (documentType === "ENTRY_INSPECTION_TERM") await tx.assertEntryScope(actor, validProcessId);
        if (expectedPresentationId !== undefined) {
          const subject = await tx.findRepairPresentationSubject(actor.tenantId, validProcessId, expectedPresentationId);
          // A reimpressão usa a versão congelada da obrigação pedida, inclusive após correções.
          const origin = frozen.payload.sourceAct as { readonly kind?: unknown; readonly id?: unknown; readonly version?: unknown } | undefined;
          // ACHADO-CONSERTO (clcadast-2812): version é opcional no sujeito; `?? Infinity` preserva EXATAMENTE
          // o comportamento de antes (comparação com undefined dava false): versão desconhecida não barra a reimpressão.
          if (!subject || origin?.kind !== "REPAIR_PRESENTATION" || origin.id !== subject.id ||
              typeof origin.version !== "number" || origin.version < 1 || origin.version > (subject.version ?? Infinity)) {
            throw presentationChanged();
          }
        }
        // Reimpressão: retrato CONGELADO (payload nunca recomputado) + leitura auditada na mesma transação.
        if (commitment) await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, frozen.documentId, frozen.payload, "reprint");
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
    const title = DOCUMENT_TYPE_LABELS[documentType];
    return this.repository.runInTransaction(actor.tenantId, async (tx) => {
      let payload: DocumentPayload;
      let printPerson: { partyId: string | null; withPersonalData: boolean } = { partyId: null, withPersonalData: false };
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
        payload = exitDocumentSnapshot(validProcessId, source);
      } else if (expectedPresentationId !== undefined) {
        // A comparação e o retrato saem da mesma leitura, antes de qualquer escrita.
        payload = repairTermPayload(await this.requireSamePresentation(tx, actor.tenantId, validProcessId, expectedPresentationId));
      } else {
        if (!legacyPayload) throw new Error("missing document payload");
        payload = legacyPayload;
        printPerson = this.readFrozenPrintPerson(documentType, payload);
      }
      if (commitment) {
        // G4 (dinheiro) — leitura ÚNICA na transação; venda mudou desde a prévia → 409, zero documento/impressão.
        payload = this.commitmentPayloadFromIssuance(payload,
          await tx.resolveAuctionCommitmentIssuance(actor.tenantId, validProcessId, new Date()));
      }
      const document = await tx.createVersionedDocument({
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentType,
        title,
        payload,
        issuedBy: actor.userId,
      });
      if (commitment) await this.writeCommitmentTermAccessTrail(tx, actor, validProcessId, document.documentId, payload, "issue");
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
    const { processId: validProcessId } = await this.requireScopedProcess(actor, processId, "process");
    return signImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), validProcessId);
  }

  async resolveQrCode(actor: ImpoundActorContext, code: string): Promise<string> {
    const processId = verifyImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), code);
    if (!processId) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_INVALID", "qr_invalid", "QR code is invalid or was not issued by this server.");
    }
    return (await this.requireScopedProcess(actor, processId, "qr")).processId;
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
          recipientPartyId: release.recipientPartyId ?? null,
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
      case "TRANSPORT_AUTHORIZATION":
      case "ENTRY_INSPECTION_TERM":
      case "EXIT_INSPECTION_TERM":
      case "AUCTION_RELEASE_TERM":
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

  // G4 (dinheiro, achado da junta 28/12) — o termo de compromisso não pode misturar leituras: rodada,
  // arrematante, valor e assinante vêm de UMA leitura única DENTRO da transação que grava o documento (Prisma:
  // sob a trava do lote/processo). A prévia (leitura fora da transação) é só a expectativa de quem emite; se a
  // venda efetiva mudou no meio, recusa com conflito (409) e nada é gravado — nunca papel com a rodada/valor de
  // uma venda e o assinante de outra. O payload gravado sai da leitura da transação, não da prévia.
  private commitmentPayloadFromIssuance(preview: DocumentPayload, issued: AuctionCommitmentIssuance): DocumentPayload {
    const sale = issued.sale;
    if (preview.winnerRef !== sale.winnerRef || preview.soldAmount !== sale.soldAmount ||
        preview.roundNumber !== sale.roundNumber || (preview.saleNoteReference ?? null) !== (sale.saleNoteReference ?? null)) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "sale_changed",
        "A venda efetiva mudou durante a emissão do termo do leilão; nada foi gravado. Confira a rodada vigente e emita novamente.");
    }
    return assertSafeDocumentPayload({
      ...preview,
      winnerRef: sale.winnerRef,
      soldAmount: sale.soldAmount,
      roundNumber: sale.roundNumber,
      ...(sale.saleNoteReference !== undefined ? { saleNoteReference: sale.saleNoteReference } : {}),
      snapshot: issued.snapshot,
    });
  }

  private async resolveReprintPerson(actor: ImpoundActorContext, processId: string, document: ImpoundProcessDocument) {
    const { documentType, payload } = document;
    if (documentType !== "RELEASE_RECEIPT" || payload.recipientPartyId !== undefined) {
      return this.readFrozenPrintPerson(documentType, payload);
    }

    // Recibos anteriores ao vínculo no retrato só usam o ato concluído que corresponde à versão.
    const { releasedAt, recipientName, settledTotal } = payload;
    if (typeof releasedAt === "string") {
      const instant = new Date(releasedAt);
      if (Number.isFinite(instant.getTime()) && instant.toISOString() === releasedAt) {
        const release = await this.repository.findCompletedReleaseSubject(actor.tenantId, processId, instant);
        if (release?.releasedAt.toISOString() === releasedAt &&
            release.recipientName === recipientName && release.settledTotal === settledTotal) {
          return this.readFrozenPrintPerson(documentType, { recipientPartyId: release.recipientPartyId ?? null });
        }
      }
    }
    return this.readFrozenPrintPerson(documentType, payload);
  }

  private readFrozenPrintPerson(
    documentType: ImpoundDocumentType,
    payload: DocumentPayload,
  ): { partyId: string | null; withPersonalData: boolean } {
    if (documentType !== "RELEASE_RECEIPT") return { partyId: null, withPersonalData: false };
    const partyId = payload.recipientPartyId;
    if (partyId !== null && typeof partyId !== "string") {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "receipt_recipient_snapshot_unavailable",
        "Esta versão do recibo não registra o vínculo com o destinatário.");
    }
    return { partyId, withPersonalData: partyId !== null };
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
    if (documentType === "TRANSPORT_AUTHORIZATION" && partyId !== null) {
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
  private assertAuctionTermAccess(actor: ImpoundActorContext, inYard: boolean): void {
    if (!inYard) throw processNotFound();
    if (!actor.permissions.includes("impound:read") || !canReadAuctionCommitmentTerm(actor)) {
      throw new ImpoundDocumentError(403, "FORBIDDEN", "commitment_term_permission_required",
        "Os termos do leilão exigem permissão de leitura do processo, dos dados pessoais e do valor da venda.");
    }
  }

  private assertPickupSnapshot(document: ImpoundProcessDocument | undefined): asserts document is ImpoundProcessDocument {
    const snapshot = document?.payload.snapshot;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "pickup_term_snapshot_missing",
        "A retirada foi registrada sem o retrato do termo. Não é possível imprimir ou reemitir esse termo.");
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
  private async requireScopedProcess(
    actor: ImpoundActorContext,
    processId: string,
    notFoundKind: "process" | "qr",
  ): Promise<{ processId: string; inYard: boolean }> {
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
      throw processNotFound();
    }
    return { processId: process.id, inYard: canAccessRequiredYard(scope, process.yardId) };
  }
}

function processNotFound(): ImpoundDocumentError {
  return new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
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
    ...(presentation.printSnapshot ? { printSnapshot: presentation.printSnapshot } : {}),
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
function parseDocumentVersion(value: unknown): number {
  const version = typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : 0;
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
