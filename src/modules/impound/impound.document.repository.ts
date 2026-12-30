import { randomUUID } from "node:crypto";
import type { ProcessDocumentPrint } from "../parties/process-document.types.js";
import { isExitDocumentType } from "../parties/process-document.validators.js";
import type { ChecklistRepository, RepositoryRunDetails } from "../checklists/checklist.repository.js";
import { parseChecklistSignatureAnswer } from "../checklists/checklist.signature.js";
import { evaluateYardExitProof, latestAcknowledgementOf, proofInputFromRunDetails, type YardExitProofRelease } from "../checklists/yard-exit-proof.js";
import { AUCTION_RELEASE_TERM_TITLE, ImpoundDocumentError, assertSafeDocumentPayload, type ExitInspectionSnapshot } from "./impound.document.types.js";

import {
  EXIT_DOCUMENT_LOGO_RETENTION,
  type BranchDocumentLogoRetention,
} from "../attachments/attachment.repository.js";

import type {
  AuctionCommitmentDayData,
  AuctionCommitmentIssuance,
  AuctionDocumentSubject,
  AuctionReleaseAct,
  AuctionReleaseDayData,
  CreateDocumentActAuditInput,
  CreateDocumentPrintInput,
  CreateImpoundDocumentInput,
  CreateImpoundDocumentVersionInput,
  CreatePersonalDataAccessLogInput,
  DocumentPayload,
  DocumentVersionsPage,
  ImpoundProcessDocument,
  ImpoundDocumentProcessScope,
  ImpoundDocumentTransaction,
  JudicialReleaseDocumentSubject,
  ProcessDocumentPrintRecord,
  ReleaseDocumentSubject,
  RepairPresentationDocumentSubject,
} from "./impound.document.types.js";
import {
  buildAuctionCommitmentSnapshot,
  buildAuctionReleaseSnapshot,
  MEMORY_DEFAULT_COMMITMENT_DAY,
  MEMORY_DEFAULT_RELEASE_DAY,
  readAuctionReleaseAuthorization,
} from "./impound.document-auction-term.js";

export interface ImpoundDocumentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined>;
  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]>;
  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined>;
  // B-LEG-M06-06 (06b) — a versão EXATA presa a um ato; nunca a última.
  findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined>;
  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string, page?: DocumentVersionsPage): Promise<readonly ImpoundProcessDocument[]>;
  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument>;
  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument>;
  findCompletedReleaseSubject(tenantId: string, processId: string, releasedAt?: Date): Promise<ReleaseDocumentSubject | undefined>;
  findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined>;
  findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined>;
  findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined>;
  // B-LEG-M06-06 (06b · retrato) — o ato de entrega ao arrematante (retirada física da fatia 05) que ancora o
  // termo de liberação do leilão; sem o ato, o termo não nasce.
  findAuctionReleaseAct(tenantId: string, processId: string): Promise<AuctionReleaseAct | undefined>;
  // B-LEG-M06-06 (06b · retrato) — resolve o retrato do termo do leilão com os dados do dia. O serviço chama
  // SEMPRE pela transação (tx.resolveAuctionTermSnapshot); o método de repositório existe para simetria e para
  // a prova de atomicidade: o teste em memória registra o CONTEXTO de cada resolução ("tx" ou "repo") e a
  // mutação MU1 (gravar o retrato fora da transação) morre nesse registro.
  resolveAuctionTermSnapshot(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload>;
  // B-LEG-M02-12 (12a) — transação única snapshot + impressão + log de PII. O repositório é quem abre a
  // unidade (em memória: objeto delegando aos mesmos arrays; em Prisma: withTenantRls sobre um único $transaction).
  runInTransaction<T>(tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T>;

  reset?(): void;
}

export async function snapshotExitInspection(
  processId: string,
  source: RepositoryRunDetails | null,
  release: YardExitProofRelease | undefined,
  checklists: Pick<ChecklistRepository, "getRun">,
  isLinked?: (rootId: string) => boolean,
): Promise<ExitInspectionSnapshot> {
  const incomplete = () => new ImpoundDocumentError(
    409, "IMPOUND_DOCUMENT_PRECONDITION", "exit_inspection_not_completed",
    "A vistoria de saída ainda não foi concluída.",
  );
  if (!source || !release || source.run.role !== "custody_exit" ||
      source.run.relatedEntityType !== "impound_process" || source.run.relatedEntityId !== processId) throw incomplete();
  const proof = proofInputFromRunDetails(source, release);
  if (!evaluateYardExitProof(proof).satisfied) throw incomplete();

  const visited = new Set([source.run.id]);
  let root = source.run;
  while (root.reopenedFromRunId) {
    if (visited.has(root.reopenedFromRunId)) throw incomplete();
    const previous = await checklists.getRun(source.run.tenantId, root.reopenedFromRunId);
    if (!previous || previous.run.role !== "custody_exit") throw incomplete();
    root = previous.run;
    visited.add(root.id);
  }
  if (isLinked && !isLinked(root.id)) throw incomplete();

  const items = [];
  const signatures = [];
  const signatureAttachments = new Set<string>();
  for (const { componentId, value } of source.answers) {
    const signature = parseChecklistSignatureAnswer(value);
    if (signature) {
      const attachmentId = signature.attachmentId;
      if (attachmentId && !source.attachments.some((item) => item.id === attachmentId && item.componentId === componentId)) continue;
      if (attachmentId) signatureAttachments.add(attachmentId);
      signatures.push({ componentId, ...signature });
    } else if (isInspectionChoice(value) || (Array.isArray(value) && value.every(isInspectionChoice))) {
      items.push({ componentId, value });
    }
  }

  const acknowledgement = latestAcknowledgementOf(source);
  return {
    sourceAct: { kind: "EXIT_CHECKLIST_RUN", id: source.run.id, version: visited.size },
    documentFields: {
      status: source.run.status,
      startedAt: source.run.startedAt.toISOString(),
      completedAt: source.run.completedAt?.toISOString() ?? null,
      items,
      photos: source.attachments
        .filter(({ id, mimeType }) => !signatureAttachments.has(id) && mimeType?.startsWith("image/"))
        .map(({ id, componentId }) => ({ attachmentId: id, componentId })),
      signatures,
      acknowledgement: acknowledgement ? {
        acknowledgedAt: acknowledgement.acknowledgedAt.toISOString(),
        observation: proof.latestAcknowledgement?.observation ?? null,
        refused: proof.latestAcknowledgement?.refused ?? false,
        refusalReason: proof.latestAcknowledgement?.refusalReason ?? null,
        witnesses: proof.latestAcknowledgement?.witnesses ?? [],
      } : null,
    },
  };
}

function isInspectionChoice(value: unknown): value is string | number | boolean | null {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value));
}

export class InMemoryImpoundDocumentRepository implements ImpoundDocumentRepository {
  private readonly processes = new Set<string>(); // `${tenantId}:${processId}`
  private readonly processScopes = new Map<string, ImpoundDocumentProcessScope>();
  private readonly rows: ImpoundProcessDocument[] = [];
  private readonly releaseSubjects = new Map<string, ReleaseDocumentSubject[]>();
  private readonly saleSubjects = new Map<string, AuctionDocumentSubject>();
  private readonly presentationSubjects = new Map<string, RepairPresentationDocumentSubject>();
  private readonly presentationSubjectsById = new Map<string, RepairPresentationDocumentSubject>();
  private readonly judicialSubjects = new Map<string, JudicialReleaseDocumentSubject>();
  private readonly prints: ProcessDocumentPrintRecord[] = [];
  private readonly dataAccessLogs: CreatePersonalDataAccessLogInput[] = [];
  // B-LEG-M06-06 — trilha do compromisso: autorizações de retirada por rodada (fonte (a)) e trilhas de ato
  // sem vínculo a pessoa (fonte (b), audit_logs no Prisma).
  private readonly pickupWinnerAuthorizations: { tenantId: string; processId: string; soldRound: number; winnerPartyId: string; authorizedAt: Date }[] = [];
  private readonly actAuditLogs: CreateDocumentActAuditInput[] = [];
  // B-LEG-M06-06 (06b · retrato) — dados do dia dos termos do leilão (duplo de teste: o caminho real lê as
  // tabelas) e os atos de retirada que ancoram o termo de liberação.
  private readonly auctionTermDayData = new Map<string, { commitment?: AuctionCommitmentDayData; release?: AuctionReleaseDayData }>();
  private readonly auctionReleaseActs = new Map<string, AuctionReleaseAct>();
  private readonly auctionTermSnapshotContexts: string[] = [];

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return this.processes.has(`${tenantId}:${processId}`);
  }

  async findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    return this.processScopes.get(`${tenantId}:${processId}`);
  }

  async listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId)
      .sort((left, right) => right.version - left.version);
  }

  async findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    const versions = await this.listVersionsByDocumentId(tenantId, processId, documentId);
    return versions[0];
  }

  async findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined> {
    const versions = await this.listVersionsByDocumentId(tenantId, processId, documentId);
    return versions.find((row) => row.version === version);
  }

  async listVersionsByDocumentId(tenantId: string, processId: string, documentId: string, page?: DocumentVersionsPage): Promise<readonly ImpoundProcessDocument[]> {
    const beforeVersion = page?.beforeVersion;
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId && row.documentId === documentId &&
        (beforeVersion === undefined || row.version < beforeVersion))
      .sort((left, right) => right.version - left.version)
      .slice(0, page?.limit);
  }

  async createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument> {
    const row = createDocumentRecord(input);
    this.rows.push(row);
    return row;
  }

  async findCompletedReleaseSubject(tenantId: string, processId: string, releasedAt?: Date): Promise<ReleaseDocumentSubject | undefined> {
    const releases = this.releaseSubjects.get(`${tenantId}:${processId}`) ?? [];
    if (releasedAt === undefined) return releases.at(-1);
    const candidates = releases.filter((release) => release.releasedAt.getTime() === releasedAt.getTime());
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  async findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    return this.saleSubjects.get(`${tenantId}:${processId}`);
  }

  async findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined> {
    const processKey = `${tenantId}:${processId}`;
    if (presentationId !== undefined) {
      return this.presentationSubjectsById.get(`${processKey}:${presentationId}`);
    }
    return this.presentationSubjects.get(processKey);
  }

  async findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    return this.judicialSubjects.get(`${tenantId}:${processId}`);
  }

  async createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    const row: ImpoundProcessDocument = {
      id: randomUUID(),
      tenantId: input.tenantId,
      documentId: input.documentId,
      processId: input.processId,
      documentType: input.documentType,
      title: input.title,
      version: nextVersion,
      reason: input.reason,
      payload: input.payload,
      issuedBy: input.issuedBy,
      issuedAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  async createPrint(input: CreateDocumentPrintInput): Promise<ProcessDocumentPrintRecord> {
    const row = createPrintRecord(input);
    this.prints.push(row);
    return row;
  }

  async createPersonalDataAccessLog(input: CreatePersonalDataAccessLogInput): Promise<void> {
    this.dataAccessLogs.push(input);
  }

  // B-LEG-M06-06 — arrematante da autorização de retirada da MESMA rodada (a mais recente da cadeia).
  async findCommitmentWinnerParty(tenantId: string, processId: string, soldRound: number): Promise<string | undefined> {
    const match = this.pickupWinnerAuthorizations
      .filter((row) => row.tenantId === tenantId && row.processId === processId && row.soldRound === soldRound)
      .sort((left, right) => right.authorizedAt.getTime() - left.authorizedAt.getTime())[0];
    return match?.winnerPartyId;
  }

  async createActAuditLog(input: CreateDocumentActAuditInput): Promise<void> {
    this.actAuditLogs.push(input);
  }

  // B-LEG-M06-06 (06b · retrato) — o retrato dos termos do leilão. Em memória, os dados do dia vêm da semente do
  // teste (ausente → sujeito padrão do duplo de teste); no caminho real quem resolve é o Prisma, das tabelas.
  // A recusa por dado obrigatório ausente vem do builder PURO: mesma regra nos dois caminhos.
  async resolveAuctionTermSnapshot(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload> {
    // Chamada FORA da transação (caminho de repositório): registrada como "repo" para a prova de atomicidade.
    this.auctionTermSnapshotContexts.push("repo");
    return this.resolveAuctionTermSnapshotCore(tenantId, processId, issuedAt);
  }

  private async resolveAuctionTermSnapshotCore(tenantId: string, processId: string, issuedAt: Date): Promise<DocumentPayload> {
    const seeded = this.auctionTermDayData.get(`${tenantId}:${processId}`);
    return buildAuctionCommitmentSnapshot(seeded?.commitment ?? MEMORY_DEFAULT_COMMITMENT_DAY, issuedAt);
  }

  // G4 (dinheiro) — leitura ÚNICA do compromisso: venda efetiva (rodada, arrematante, valor) e retrato saem
  // juntos da mesma resolução; venda ausente recusa como no Prisma. O serviço compara com a prévia e recusa
  // com conflito (409 sale_changed) se a venda mudou entre as leituras — nunca papel misto.
  async resolveAuctionCommitmentIssuance(tenantId: string, processId: string, issuedAt: Date): Promise<AuctionCommitmentIssuance> {
    // Chamada FORA da transação (caminho de repositório): registrada como "repo" para a prova de atomicidade.
    this.auctionTermSnapshotContexts.push("repo");
    return this.resolveAuctionCommitmentIssuanceCore(tenantId, processId, issuedAt);
  }

  private async resolveAuctionCommitmentIssuanceCore(tenantId: string, processId: string, issuedAt: Date): Promise<AuctionCommitmentIssuance> {
    const sale = await this.findEffectiveSaleSubject(tenantId, processId);
    if (!sale) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "auction_not_sold", "Auction commitment term requires an effective sold round for this custody process.");
    }
    return { sale, snapshot: await this.resolveAuctionTermSnapshotCore(tenantId, processId, issuedAt) };
  }

  // Contexto de cada resolução de retrato ("tx" = dentro da transação; "repo" = fora). Prova do CA1/CA2:
  // a emissão resolve SEMPRE "tx"; a mutação MU1 (resolver fora) inverte o registro e o teste morre.
  readAuctionTermSnapshotContextsForTests(): readonly string[] {
    return [...this.auctionTermSnapshotContexts];
  }

  async findAuctionReleaseAct(tenantId: string, processId: string): Promise<AuctionReleaseAct | undefined> {
    return this.auctionReleaseActs.get(`${tenantId}:${processId}`);
  }

  async runInTransaction<T>(_tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    // Escritas ficam privadas até o callback completar. Uma falha não deixa documento órfão,
    // e o descarte de uma transação não remove os dados de outra chamada concorrente.
    const documents: ImpoundProcessDocument[] = [];
    const prints: ProcessDocumentPrintRecord[] = [];
    const logs: CreatePersonalDataAccessLogInput[] = [];
    const actLogs: CreateDocumentActAuditInput[] = [];
    let commitInspection: (() => void) | undefined;
    let commitLogo: (() => boolean) | undefined;
    let commitEntryMedia: (() => boolean) | undefined;
    const stageLogo = async (tenantId: string, branchId: string, attachmentId: string, key: BranchDocumentLogoRetention) => {
      const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
      const attachments = getMemoryAttachmentRepositoryForTests();
      const logo = await attachments.findById(tenantId, attachmentId);
      if (logo?.status !== "stored" || logo.entityType !== "branch" || logo.entityId !== branchId) return false;
      commitLogo = () => attachments.markRetainedForBranchDocument(tenantId, branchId, attachmentId, key);
      return true;
    };
    const assertEntryScope: ImpoundDocumentTransaction["assertEntryScope"] = async (actor, processId) => {
      const [{ getMemoryImpoundRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }, scope] = await Promise.all([
        import("./impound.service.js"), import("../core-saas/services/user-access-scope.service.js"),
        import("../core-saas/access-scope/user-access-scope.js"),
      ]);
      const process = await getMemoryImpoundRepositoryForTests().findProcessById(actor.tenantId, processId);
      const access = await scope.resolveEffectiveActorAccessScope(getMemoryUserAccessScopeStoreForTests(), actor);
      if (!process || !scope.canAccessScopedResource(access, { yardId: process.yardId, authorityId: process.profileId })) {
        const { ImpoundDocumentError } = await import("./impound.document.types.js");
        throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
      }
    };
    const result = await work({
      assertEntryScope,
      readEntryDocumentImage: async (document, slot) => {
        const [
          { readEntryDocumentImage }, { getMemoryImpoundRepositoryForTests },
          { getMemoryAttachmentRepositoryForTests }, { getMemoryChecklistRepositoryForTests },
          { getMemoryImpoundChecklistLinkRepositoryForTests },
        ] = await Promise.all([
          import("./impound.document-entry-image.js"), import("./impound.service.js"),
          import("../attachments/attachment.service.js"), import("../checklists/checklist.service.js"),
          import("./impound.checklist-link.service.js"),
        ]);
        return readEntryDocumentImage(document, slot, {
          attachments: getMemoryAttachmentRepositoryForTests(), inspectionPhotos: getMemoryImpoundRepositoryForTests(),
          checklists: getMemoryChecklistRepositoryForTests(), links: getMemoryImpoundChecklistLinkRepositoryForTests(),
        });
      },
      findStandaloneTransportPrint: async (tenantId, processId, printId) => {
        const print = this.prints.find((row) => row.tenantId === tenantId && row.processId === processId &&
          row.id === printId && row.documentType === "TRANSPORT_AUTHORIZATION" && row.partyId === null);
        return print && this.rows.find((row) => row.id === print.versionedDocumentId &&
          row.tenantId === tenantId && row.processId === processId);
      },
      findLatestByDocumentId: (tenantId, processId, documentId) => this.findLatestByDocumentId(tenantId, processId, documentId),
      findByDocumentIdAndVersion: (tenantId, processId, documentId, version) => this.findByDocumentIdAndVersion(tenantId, processId, documentId, version),
      findRepairPresentationSubject: (tenantId, processId, presentationId) => this.findRepairPresentationSubject(tenantId, processId, presentationId),
      resolveExitInspection: async (actor, processId) => {
        await assertEntryScope(actor, processId);
        const [{ getMemoryChecklistRepositoryForTests }, { getMemoryImpoundChecklistLinkRepositoryForTests },
          { getMemoryReleaseRepositoryForTests }, { coreSaasService }] = await Promise.all([
          import("../checklists/checklist.service.js"), import("./impound.checklist-link.service.js"),
          import("../release/release.service.js"), import("../core-saas/core-saas-singleton.js"),
        ]);
        const { tenantId, userId } = actor;
        const checklists = getMemoryChecklistRepositoryForTests();
        const links = getMemoryImpoundChecklistLinkRepositoryForTests();
        const [source, linked, release, context] = await Promise.all([
          checklists.getCurrentYardExitRun({ tenantId, processId }),
          links.listChecklistRunsForProcess(tenantId, processId),
          getMemoryReleaseRepositoryForTests().findLatestReleaseByProcess(tenantId, processId),
          links.getYardExitRecipientContext(tenantId, processId),
        ]);
        const releaseProof = release?.kind === "STANDARD" && ["IN_PROGRESS", "AUTHORIZED", "COMPLETED"].includes(release.status)
          ? { id: release.id, createdAt: release.createdAt, recipientPartyId: release.recipientPartyId ?? null, recipientVersion: release.recipientVersion ?? 0 }
          : !release && context?.releaseId && context.releaseCreatedAt
            ? { id: context.releaseId, createdAt: context.releaseCreatedAt, recipientPartyId: context.recipientPartyId ?? null, recipientVersion: context.recipientVersion ?? 0 }
            : undefined;
        const snapshot = await snapshotExitInspection(processId, source, releaseProof, checklists,
          (rootId) => linked.some(({ id, role }) => id === rootId && role === "custody_exit"));
        const [{ buildExitInspectionPrint }, { getMemoryYardRepositoryForTests }, { getMemoryBranchRepositoryForTests },
          { getMemoryImpoundRepositoryForTests }] = await Promise.all([
          import("./impound.document-exit-inspection-print.js"), import("../yard/yard.service.js"),
          import("../branches/branch.service.js"), import("./impound.service.js"),
        ]);
        const impound = getMemoryImpoundRepositoryForTests();
        const process = await impound.findProcessById(tenantId, processId);
        if (!process || !source) throw new Error("Exit inspection source disappeared during issuance.");
        const print = await buildExitInspectionPrint(process, source, {
          yards: getMemoryYardRepositoryForTests(), branches: getMemoryBranchRepositoryForTests(), checklists,
          readPlatform: async (tenantId, processId) => (await impound.getOperationalProfile(tenantId, processId))?.removalPlatformType,
          retainLogo: (tenantId, branchId, attachmentId) =>
            stageLogo(tenantId, branchId, attachmentId, EXIT_DOCUMENT_LOGO_RETENTION.EXIT_INSPECTION_TERM),
        });
        return { ...snapshot, issuerDisplayLabel: coreSaasService.getUserForTenant(userId, tenantId).name, documentFields: { ...snapshot.documentFields, print } };
      },
      resolveEntryInspection: async (actor, processId) => {
        await assertEntryScope(actor, processId);
        const [
          { getMemoryImpoundRepositoryForTests }, { coreSaasService }, { buildEntryInspectionPrint },
          { getMemoryYardRepositoryForTests }, { getMemoryBranchRepositoryForTests },
          { getMemoryImpoundChecklistLinkRepositoryForTests }, { getMemoryChecklistRepositoryForTests },
          { getMemoryAttachmentRepositoryForTests },
        ] = await Promise.all([
          import("./impound.service.js"), import("../core-saas/core-saas-singleton.js"),
          import("./impound.document-entry-print.js"), import("../yard/yard.service.js"),
          import("../branches/branch.service.js"), import("./impound.checklist-link.service.js"),
          import("../checklists/checklist.service.js"), import("../attachments/attachment.service.js"),
        ]);
        const source = getMemoryImpoundRepositoryForTests();
        const prepared = await source.prepareInspectionVersionForDocument(actor.tenantId, processId);
        const process = await source.findProcessById(actor.tenantId, processId);
        if (!process) throw new Error("process disappeared while resolving document");
        const issuerDisplayLabel = coreSaasService.getUserForTenant(actor.userId, actor.tenantId).name;
        const attachments = getMemoryAttachmentRepositoryForTests();
        const print = await buildEntryInspectionPrint(process, prepared.version.snapshot, {
          yards: getMemoryYardRepositoryForTests(), branches: getMemoryBranchRepositoryForTests(),
          checklistLinks: getMemoryImpoundChecklistLinkRepositoryForTests(),
          checklists: getMemoryChecklistRepositoryForTests(), attachments,
          retainImages: async (tenantId, references) => {
            commitEntryMedia = () => attachments.markRetainedForEntryInspection(tenantId, references);
            return true;
          },
        });
        commitInspection = prepared.commit;
        return { version: prepared.version, issuerDisplayLabel, print };
      },
      resolveExitDocument: async (actor, processId, documentType, partyId) => {
        const [{ createMemoryProcessDocumentService }, { getMemoryImpoundRepositoryForTests }] = await Promise.all([
          import("../parties/process-document.service.js"), import("./impound.service.js"),
        ]);
        const service = createMemoryProcessDocumentService();
        const fields = documentType === "TRANSPORT_AUTHORIZATION" && partyId !== null
          ? await service.resolveTransportAuthorization(actor, processId, partyId)
          : await service.issue(actor, processId, documentType, {}, (tenantId, branchId, attachmentId) =>
            stageLogo(tenantId, branchId, attachmentId, EXIT_DOCUMENT_LOGO_RETENTION[documentType]));
        const process = await getMemoryImpoundRepositoryForTests().findProcessById(actor.tenantId, processId);
        if (!process) throw new Error("process disappeared while resolving document");
        return { fields, sourceVersion: process.custodySeqHead };
      },
      createVersionedDocument: async (input) => { const row = createDocumentRecord(input); documents.push(row); return row; },
      createDocumentVersion: async (input, nextVersion) => {
        const row: ImpoundProcessDocument = {
          id: randomUUID(), tenantId: input.tenantId, documentId: input.documentId, processId: input.processId,
          documentType: input.documentType, title: input.title, version: nextVersion, reason: input.reason,
          payload: input.payload, issuedBy: input.issuedBy, issuedAt: new Date(),
        };
        documents.push(row);
        return row;
      },
      createPrint: async (input) => {
        const row = createPrintRecord(input);
        const last = prints.at(-1) ?? this.prints.at(-1);
        const record = last && row.printedAt <= last.printedAt
          ? { ...row, printedAt: new Date(last.printedAt.getTime() + 1) }
          : row;
        prints.push(record);
        return record;
      },
      createPersonalDataAccessLog: async (input) => { logs.push(input); },
      findCommitmentWinnerParty: (tenantId, processId, soldRound) => this.findCommitmentWinnerParty(tenantId, processId, soldRound),
      createActAuditLog: async (input) => { actLogs.push(input); },
      resolveAuctionTermSnapshot: (tenantId, processId, issuedAt) => {
        this.auctionTermSnapshotContexts.push("tx");
        return this.resolveAuctionTermSnapshotCore(tenantId, processId, issuedAt);
      },
      resolveAuctionCommitmentIssuance: (tenantId, processId, issuedAt) => {
        this.auctionTermSnapshotContexts.push("tx");
        return this.resolveAuctionCommitmentIssuanceCore(tenantId, processId, issuedAt);
      },
    });
    if (commitLogo && !commitLogo()) {
      const { ImpoundDocumentError } = await import("./impound.document.types.js");
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "exit_document_logo_changed", "O logo da filial mudou durante a emissão.");
    }
    if (commitEntryMedia && !commitEntryMedia()) {
      throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "entry_term_media_changed",
        "Uma imagem da vistoria mudou durante a emissão. Releia os dados e tente de novo.");
    }
    commitInspection?.();
    this.rows.push(...documents);
    this.prints.push(...prints);
    this.dataAccessLogs.push(...logs);
    this.actAuditLogs.push(...actLogs);
    return result;
  }

  listExitTermPrints(tenantId: string, processId: string): readonly ProcessDocumentPrint[] {
    const versions = new Map(this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId)
      .map((row) => [row.id, row]));
    return this.prints.flatMap((print) => {
      const { documentType } = print;
      if (print.tenantId !== tenantId || print.processId !== processId || !isExitDocumentType(documentType)) return [];
      const version = versions.get(print.versionedDocumentId);
      if (!version || version.documentType !== documentType) return [];
      return [{
        id: print.id,
        tenantId,
        processId,
        documentType,
        partyId: print.partyId,
        partyRole: null,
        partyRoleId: null,
        withPersonalData: print.withPersonalData,
        printedBy: print.printedBy,
        printedAt: print.printedAt,
        versionedDocumentId: print.versionedDocumentId,
        term: { documentId: version.documentId, version: version.version },
      }];
    });
  }

  countDocumentVersionsForTests(): number {
    return this.rows.length;
  }

  countPrintsForTests(): number {
    return this.prints.length;
  }

  countDataAccessLogsForTests(): number {
    return this.dataAccessLogs.length;
  }

  dataAccessLogEntriesForTests(): readonly CreatePersonalDataAccessLogInput[] {
    return this.dataAccessLogs;
  }

  countActAuditLogsForTests(): number {
    return this.actAuditLogs.length;
  }

  actAuditLogEntriesForTests(): readonly CreateDocumentActAuditInput[] {
    return this.actAuditLogs;
  }

  registerPickupAuthorizationForTests(tenantId: string, processId: string, soldRound: number, winnerPartyId: string, authorizedAt: Date = new Date()): void {
    this.pickupWinnerAuthorizations.push({ tenantId, processId, soldRound, winnerPartyId, authorizedAt });
  }

  // B-LEG-M06-06 (06b · retrato) — semente dos dados do dia dos termos do leilão (parcial à vontade: campo
  // obrigatório ausente prova a recusa term_snapshot_incomplete).
  registerAuctionTermDayDataForTests(tenantId: string, processId: string, data: { commitment?: AuctionCommitmentDayData; release?: AuctionReleaseDayData }): void {
    this.auctionTermDayData.set(`${tenantId}:${processId}`, data);
  }

  // O ato de retirada gravado (fatia 05): ancora o termo de liberação (releasedAt e sourceAct saem dele).
  registerAuctionReleaseActForTests(tenantId: string, processId: string, act: AuctionReleaseAct): void {
    this.auctionReleaseActs.set(`${tenantId}:${processId}`, act);
  }

  async recordAuctionReleaseTermForTests(tenantId: string, processId: string, act: AuctionReleaseAct): Promise<void> {
    const day = this.auctionTermDayData.get(`${tenantId}:${processId}`)?.release ?? MEMORY_DEFAULT_RELEASE_DAY;
    const payload = assertSafeDocumentPayload({
      roundNumber: act.roundNumber,
      sourceAct: { kind: "AUCTION_PICKUP", id: act.pickupId },
      snapshot: buildAuctionReleaseSnapshot(day, act.pickedUpAt),
    });
    await this.createDocument({ tenantId, processId, documentType: "AUCTION_RELEASE_TERM", title: AUCTION_RELEASE_TERM_TITLE, payload });
    this.registerAuctionReleaseActForTests(tenantId, processId, act);
  }

  buildReleasePayloadAtPickup(
    tenantId: string,
    processId: string,
    act: AuctionReleaseAct,
    authorization: { readonly partySnapshot: unknown; readonly transport: unknown },
  ): DocumentPayload {
    const day = this.auctionTermDayData.get(`${tenantId}:${processId}`)?.release ?? MEMORY_DEFAULT_RELEASE_DAY;
    return assertSafeDocumentPayload({
      roundNumber: act.roundNumber,
      sourceAct: { kind: "AUCTION_PICKUP", id: act.pickupId },
      snapshot: buildAuctionReleaseSnapshot({
        ...day,
        ...readAuctionReleaseAuthorization(authorization.partySnapshot, authorization.transport),
      }, act.pickedUpAt),
    });
  }

  // Recebe o retrato validado antes da transição de custódia.
  createAuctionReleaseTermAtPickup(
    tenantId: string, processId: string, actorId: string, act: AuctionReleaseAct, payload: DocumentPayload,
  ): void {
    const row: ImpoundProcessDocument = {
      id: randomUUID(), tenantId, documentId: randomUUID(), processId,
      documentType: "AUCTION_RELEASE_TERM", title: AUCTION_RELEASE_TERM_TITLE, version: 1, reason: undefined,
      payload, issuedBy: actorId, issuedAt: act.pickedUpAt,
    };
    this.rows.push(row);
    this.registerAuctionReleaseActForTests(tenantId, processId, act);
    this.actAuditLogs.push({
      tenantId,
      actorUserId: actorId,
      action: "impound.document.auction_release_term.created",
      entity: "impound_process_document",
      entityId: row.documentId,
      metadata: { processId, pickupId: act.pickupId },
    });
  }

  registerProcessForTests(
    tenantId: string,
    processId: string,
    scope: { readonly yardId?: string | null; readonly authorityId?: string | null } = {},
  ): void {
    const key = `${tenantId}:${processId}`;
    this.processes.add(key);
    this.processScopes.set(key, {
      id: processId,
      yardId: scope.yardId ?? null,
      authorityId: scope.authorityId ?? null,
    });
  }

  registerCompletedReleaseForTests(tenantId: string, processId: string, subject: ReleaseDocumentSubject): void {
    const key = `${tenantId}:${processId}`;
    const releases = this.releaseSubjects.get(key) ?? [];
    releases.push(subject);
    this.releaseSubjects.set(key, releases);
  }

  registerEffectiveSaleForTests(tenantId: string, processId: string, subject: AuctionDocumentSubject): void {
    this.saleSubjects.set(`${tenantId}:${processId}`, subject);
  }

  registerRepairPresentationForTests(tenantId: string, processId: string, subject: RepairPresentationDocumentSubject): void {
    const processKey = `${tenantId}:${processId}`;
    this.presentationSubjects.set(processKey, subject);
    if (subject.id !== undefined) {
      this.presentationSubjectsById.set(`${processKey}:${subject.id.toLowerCase()}`, subject);
    }
  }

  registerJudicialReleaseForTests(tenantId: string, processId: string, subject: JudicialReleaseDocumentSubject): void {
    this.judicialSubjects.set(`${tenantId}:${processId}`, subject);
  }

  reset(): void {
    this.processes.clear();
    this.processScopes.clear();
    this.rows.length = 0;
    this.releaseSubjects.clear();
    this.saleSubjects.clear();
    this.presentationSubjects.clear();
    this.presentationSubjectsById.clear();
    this.judicialSubjects.clear();
    this.prints.length = 0;
    this.dataAccessLogs.length = 0;
    this.pickupWinnerAuthorizations.length = 0;
    this.actAuditLogs.length = 0;
    this.auctionTermDayData.clear();
    this.auctionReleaseActs.clear();
    this.auctionTermSnapshotContexts.length = 0;
  }
}

function createDocumentRecord(input: CreateImpoundDocumentInput): ImpoundProcessDocument {
  return { id: randomUUID(), tenantId: input.tenantId, documentId: randomUUID(), processId: input.processId,
    documentType: input.documentType, title: input.title, version: 1, reason: undefined,
    payload: input.payload, issuedBy: input.issuedBy, issuedAt: new Date() };
}

function createPrintRecord(input: CreateDocumentPrintInput): ProcessDocumentPrintRecord {
  return { id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
    documentType: input.documentType, partyId: input.partyId, partyRole: input.partyRole,
    partyRoleId: input.partyRoleId, withPersonalData: input.withPersonalData, printedBy: input.printedBy,
    printedAt: new Date(), versionedDocumentId: input.versionedDocumentId };
}
