import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { findActiveSoldRound } from "../auction/auction.repository.js";
import type { AuctionAttempt, AuctionOutcome } from "../auction/auction.types.js";
import { withTenantRls } from "../../database/rls.js";
import { PrismaAttachmentRepository } from "../attachments/attachment-prisma.repository.js";
import { ENTRY_INSPECTION_LOGO_RETENTION, EXIT_DOCUMENT_LOGO_RETENTION } from "../attachments/attachment.repository.js";
import { PrismaPresentationRepository } from "./impound.presentation-prisma.repository.js";
import { toPresentationActs } from "./impound.presentation.dto.js";
import { entryCorrectedNotice } from "./impound-billing-entry.js";
import { snapshotExitInspection, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import type {
  AuctionDocumentSubject,
  CreateDocumentActAuditInput,
  CreateDocumentPrintInput,
  CreateImpoundDocumentInput,
  CreateImpoundDocumentVersionInput,
  CreatePersonalDataAccessLogInput,
  ImpoundDocumentTransaction,
  ImpoundDocumentProcessScope,
  ImpoundDocumentType,
  ImpoundProcessDocument,
  JudicialReleaseDocumentSubject,
  ProcessDocumentPrintRecord,
  ReleaseDocumentSubject,
  RepairPresentationDocumentSubject,
} from "./impound.document.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaImpoundDocumentRepository implements ImpoundDocumentRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { id: true } });
    return process !== null;
  }

  async findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { id: true, yard_id: true, profile_id: true },
    });
    if (!process) return undefined;
    return {
      id: process.id,
      yardId: process.yard_id,
      authorityId: process.profile_id,
    };
  }

  async findCompletedReleaseSubject(tenantId: string, processId: string): Promise<ReleaseDocumentSubject | undefined> {
    const release = await this.client.impoundRelease.findFirst({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        status: "COMPLETED",
        recipient_name: { not: null },
        released_at: { not: null },
        settled_total: { not: null },
      },
      orderBy: { released_at: "desc" },
      select: { recipient_name: true, released_at: true, settled_total: true, recipient_party_id: true },
    });
    if (!release || release.recipient_name === null || release.released_at === null || release.settled_total === null) {
      return undefined;
    }
    return {
      recipientName: release.recipient_name,
      releasedAt: release.released_at,
      settledTotal: release.settled_total.toFixed(2),
      ...(release.recipient_party_id !== null ? { recipientPartyId: release.recipient_party_id } : {}),
    };
  }

  async findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    const rows = await this.client.auctionAttempt.findMany({
      where: { tenant_id: tenantId, process_id: processId, outcome: { in: ["SOLD", "NO_PAYMENT"] } },
      select: {
        round_number: true,
        outcome: true,
        defaulted_sale_round: true,
        winner_ref: true,
        sold_amount: true,
        sale_note_reference: true,
      },
    });
    const activeRound = findActiveSoldRound(
      rows.map((row) => ({
        roundNumber: row.round_number,
        outcome: row.outcome as AuctionOutcome,
        defaultedSaleRound: row.defaulted_sale_round ?? undefined,
      })) as unknown as AuctionAttempt[],
    );
    if (activeRound === undefined) return undefined;
    const sold = rows.find((row) => row.outcome === "SOLD" && row.round_number === activeRound);
    if (!sold || sold.winner_ref === null || sold.sold_amount === null) return undefined;
    return {
      winnerRef: sold.winner_ref,
      soldAmount: sold.sold_amount.toFixed(2),
      roundNumber: sold.round_number,
      ...(sold.sale_note_reference !== null ? { saleNoteReference: sold.sale_note_reference } : {}),
    };
  }

  async findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined> {
    const row = await this.client.impoundPresentation.findFirst({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        voided_at: null,
        ...(presentationId !== undefined ? { id: presentationId } : {}),
      },
      orderBy: { created_at: "desc" },
      select: {
        id: true, version: true, due_at: true, presented_at: true,
        legacy_notice_version_id: true, legacy_closure_version_id: true,
      },
    });
    if (!row) return undefined;
    const evidence = row.legacy_notice_version_id || row.legacy_closure_version_id
      ? await new PrismaPresentationRepository(this.client).history(tenantId, processId, row.id)
      : undefined;
    const historicalActs = evidence && toPresentationActs(evidence)
      .flatMap(({ kind, occurredAt, originLabel }) =>
        originLabel === undefined ? [] : [{ kind, occurredAt, originLabel }]);
    const presentedAt = evidence?.legacyClosure?.kind === "PRESENTED"
      ? evidence.legacyClosure.occurredAt
      : row.presented_at;
    return {
      id: row.id, version: row.version, dueAt: row.due_at,
      presentedAt: presentedAt === null ? undefined : new Date(presentedAt),
      historicalActs,
    };
  }

  // B-LEG-M01-01b — subject judicial derivado do ato persistido (ProcessExit kind=JUDICIAL, 1 por processo) +
  // processo (veículo/entrada/pátio). A identificação funcional do oficial vive em destination_ref (opaca).
  async findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    const exit = await this.client.processExit.findFirst({
      where: { tenant_id: tenantId, process_id: processId, kind: "JUDICIAL" },
      select: {
        exit_at: true, court_case_number: true, court_name: true, officer_name: true,
        order_reference: true, destination_ref: true, debt_open_amount: true,
      },
    });
    if (!exit || exit.court_case_number === null || exit.court_name === null || exit.officer_name === null || exit.order_reference === null || exit.debt_open_amount === null) {
      return undefined;
    }
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { vehicle_plate: true, vehicle_brand: true, vehicle_model: true, entered_at: true, billing_entry_locked_at: true, billing_entered_at: true, yard_id: true },
    });
    const yard = process?.yard_id
      ? await this.client.yard.findFirst({ where: { tenant_id: tenantId, id: process.yard_id }, select: { name: true } })
      : null;
    return {
      yardName: yard?.name ?? undefined,
      vehiclePlate: process?.vehicle_plate ?? undefined,
      vehicleBrand: process?.vehicle_brand ?? undefined,
      vehicleModel: process?.vehicle_model ?? undefined,
      enteredAt: process?.entered_at ?? undefined,
      entryNotice: entryCorrectedNotice({
        enteredAt: process?.entered_at ?? undefined,
        billingEntryLockedAt: process?.billing_entry_locked_at ?? undefined,
        billingEnteredAt: process?.billing_entered_at ?? undefined,
      }),
      exitAt: exit.exit_at,
      courtCaseNumber: exit.court_case_number,
      courtName: exit.court_name,
      officerName: exit.officer_name,
      officerFunctionalId: exit.destination_ref ?? undefined,
      orderReference: exit.order_reference,
      debtOpenAmount: exit.debt_open_amount.toFixed(2),
    };
  }

  async listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    const rows = await this.client.impoundProcessDocument.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ document_type: "asc" }, { version: "desc" }],
    });
    return rows.map(mapDocument);
  }

  async findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    const row = await this.client.impoundProcessDocument.findFirst({
      where: { tenant_id: tenantId, process_id: processId, document_id: documentId },
      orderBy: { version: "desc" },
    });
    return row ? mapDocument(row) : undefined;
  }

  // B-LEG-M06-06 (06b) — a versão exata, com a organização primeiro; versão que não existe é ausência, nunca a última.
  async findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined> {
    const row = await this.client.impoundProcessDocument.findFirst({
      where: { tenant_id: tenantId, process_id: processId, document_id: documentId, version },
    });
    return row ? mapDocument(row) : undefined;
  }

  async listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    const rows = await this.client.impoundProcessDocument.findMany({
      where: { tenant_id: tenantId, process_id: processId, document_id: documentId },
      orderBy: { version: "desc" },
    });
    return rows.map(mapDocument);
  }

  async createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument> {
    const created = await this.client.impoundProcessDocument.create({
      data: {
        tenant_id: input.tenantId,
        document_id: randomUUID(),
        process_id: input.processId,
        document_type: input.documentType,
        title: input.title,
        version: 1,
        reason: null,
        payload: input.payload as Prisma.InputJsonValue,
        issued_by: input.issuedBy ?? null,
        issued_at: new Date(),
      },
    });
    return mapDocument(created);
  }

  async createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    const created = await this.client.impoundProcessDocument.create({
      data: {
        tenant_id: input.tenantId,
        document_id: input.documentId,
        process_id: input.processId,
        document_type: input.documentType,
        title: input.title,
        version: nextVersion,
        reason: input.reason,
        payload: input.payload as Prisma.InputJsonValue,
        issued_by: input.issuedBy ?? null,
        issued_at: new Date(),
      },
    });
    return mapDocument(created);
  }

  async createPrint(input: CreateDocumentPrintInput): Promise<ProcessDocumentPrintRecord> {
    const created = await this.client.processDocumentPrint.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        document_type: input.documentType,
        party_id: input.partyId,
        party_role: input.partyRole,
        party_role_id: input.partyRoleId,
        with_personal_data: input.withPersonalData,
        printed_by: input.printedBy,
        printed_at: new Date(),
        versioned_document_id: input.versionedDocumentId,
      },
    });
    return mapPrint(created);
  }

  async createPersonalDataAccessLog(input: CreatePersonalDataAccessLogInput): Promise<void> {
    await this.client.partyDataAccessLog.create({
      data: {
        tenant_id: input.tenantId,
        party_id: input.partyId,
        actor_id: input.actorId,
        field_class: input.fieldClass,
        purpose: input.purpose,
        accessed_at: new Date(),
      },
    });
  }

  // B-LEG-M06-06 — arrematante da autorização de retirada da MESMA rodada do retrato (fonte (a) da trilha):
  // a autorização mais recente da rodada (cadeia de substituição). O vínculo é SÓ pelo winner_party_id
  // persistido no ato — nunca por semelhança de nome com o winner_ref textual.
  async findCommitmentWinnerParty(tenantId: string, processId: string, soldRound: number): Promise<string | undefined> {
    const row = await this.client.auctionPickupAuthorization.findFirst({
      where: { tenant_id: tenantId, process_id: processId, sold_round: soldRound },
      orderBy: { authorized_at: "desc" },
      select: { winner_party_id: true },
    });
    return row?.winner_party_id;
  }

  // B-LEG-M06-06 — trilha de ato sem vínculo a pessoa (fonte (b)): audit_logs com autor, processo, documento
  // e motivo. Molde de appendReplacementAudit (auction-prisma): metadado só com ids opacos, sem nome/valor.
  async createActAuditLog(input: CreateDocumentActAuditInput): Promise<void> {
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        action: input.action,
        entity: input.entity,
        entity_id: input.entityId,
        metadata: input.metadata as Prisma.InputJsonValue,
      },
    });
  }

  // Interface completa: o caminho RLS usa RlsPrismaImpoundDocumentRepository.runInTransaction (withTenantRls).
  // Este método cobre o executor direto (PrismaClient) com o mesmo contrato transacional.
  runInTransaction<T>(_tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    return this.client.$transaction((tx) => work(prismaTransactionForwarders(tx)));
  }
}

export class RlsPrismaImpoundDocumentRepository implements ImpoundDocumentRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).processExists(tenantId, processId));
  }

  findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findProcessScope(tenantId, processId));
  }

  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).listDocumentsForProcess(tenantId, processId));
  }

  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findLatestByDocumentId(tenantId, processId, documentId));
  }

  findByDocumentIdAndVersion(tenantId: string, processId: string, documentId: string, version: number): Promise<ImpoundProcessDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findByDocumentIdAndVersion(tenantId, processId, documentId, version));
  }

  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).listVersionsByDocumentId(tenantId, processId, documentId));
  }

  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).createDocument(input));
  }

  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).createDocumentVersion(input, nextVersion));
  }

  // B-LEG-M02-12 (12a) — UMA transação para snapshot + impressão + log de PII. withTenantRls abre um único
  // $transaction e fixa o GUC do tenant (RLS FORCE); o objeto opaco expõe só as 3 escritas permitidas no ato.
  runInTransaction<T>(tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => work(prismaTransactionForwarders(tx)));
  }

  findCompletedReleaseSubject(tenantId: string, processId: string): Promise<ReleaseDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findCompletedReleaseSubject(tenantId, processId));
  }

  findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findEffectiveSaleSubject(tenantId, processId));
  }

  findRepairPresentationSubject(tenantId: string, processId: string, presentationId?: string): Promise<RepairPresentationDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findRepairPresentationSubject(tenantId, processId, presentationId));
  }

  findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findJudicialReleaseSubject(tenantId, processId));
  }
}

export async function createPrismaImpoundDocumentRepository(): Promise<RlsPrismaImpoundDocumentRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaImpoundDocumentRepository(prisma);
}

function mapDocument(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly document_id: string;
  readonly process_id: string;
  readonly document_type: string;
  readonly title: string;
  readonly version: number;
  readonly reason: string | null;
  readonly payload: Prisma.JsonValue;
  readonly issued_by: string | null;
  readonly issued_at: Date;
}): ImpoundProcessDocument {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    documentId: record.document_id,
    processId: record.process_id,
    documentType: record.document_type as ImpoundDocumentType,
    title: record.title,
    version: record.version,
    reason: record.reason ?? undefined,
    payload: (record.payload ?? {}) as Record<string, unknown>,
    issuedBy: record.issued_by ?? undefined,
    issuedAt: record.issued_at,
  };
}

function prismaTransactionForwarders(executor: Prisma.TransactionClient): ImpoundDocumentTransaction {
  const repo = new PrismaImpoundDocumentRepository(executor);
  const attachments = new PrismaAttachmentRepository(executor);
  const assertEntryScope: ImpoundDocumentTransaction["assertEntryScope"] = async (actor, processId) => {
    const locked = await executor.$queryRawUnsafe<Array<{ yard_id: string | null; profile_id: string | null }>>(
      'SELECT yard_id, profile_id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
      actor.tenantId, processId,
    );
    const { readEffectiveReachInTx } = await import("../core-saas/access-scope/effective-reach.js");
    const { canAccessScopedResource } = await import("../core-saas/access-scope/user-access-scope.js");
    const access = await readEffectiveReachInTx(executor, actor);
    if (!locked[0] || !canAccessScopedResource(access, { yardId: locked[0].yard_id, authorityId: locked[0].profile_id })) {
      const { ImpoundDocumentError } = await import("./impound.document.types.js");
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
  };
  return {
    assertEntryScope,
    findLatestByDocumentId: (tenantId, processId, documentId) => repo.findLatestByDocumentId(tenantId, processId, documentId),
    findRepairPresentationSubject: (tenantId, processId, presentationId) => repo.findRepairPresentationSubject(tenantId, processId, presentationId),
    resolveExitInspection: async (actor, processId) => {
      await assertEntryScope(actor, processId);
      const [{ PrismaChecklistRepository }, { PrismaReleaseRepository }] = await Promise.all([
        import("../checklists/checklist-prisma.repository.js"), import("../release/release-prisma.repository.js"),
      ]);
      const { tenantId, userId } = actor;
      const checklists = new PrismaChecklistRepository(executor);
      const releases = new PrismaReleaseRepository(executor);
      const release = await releases.findLatestReleaseByProcess(tenantId, processId);
      const releaseProof = release?.kind === "STANDARD" && ["IN_PROGRESS", "AUTHORIZED", "COMPLETED"].includes(release.status)
        ? { id: release.id, createdAt: release.createdAt, recipientPartyId: release.recipientPartyId ?? null,
            recipientVersion: await releases.readRecipientVersion(tenantId, processId, release.id) }
        : undefined;
      const source = await checklists.getCurrentYardExitRun({ tenantId, processId });
      const snapshot = await snapshotExitInspection(processId, source, releaseProof, checklists);
      const issuer = await executor.user.findFirstOrThrow({
        where: { tenant_id: tenantId, id: userId }, select: { name: true },
      });
      return { ...snapshot, issuerDisplayLabel: issuer.name };
    },
    resolveEntryInspection: async (actor, processId) => {
      await assertEntryScope(actor, processId);
      const [
        { PrismaImpoundRepository }, { buildInspectionVersionSnapshot }, { buildEntryInspectionPrint },
        { PrismaYardRepository }, { PrismaBranchRepository }, { PrismaImpoundChecklistLinkRepository },
        { PrismaChecklistRepository },
      ] = await Promise.all([
        import("./impound-prisma.repository.js"), import("./impound.repository.js"),
        import("./impound.document-entry-print.js"), import("../yard/yard-prisma.repository.js"),
        import("../branches/branch-prisma.repository.js"), import("./impound.checklist-link-prisma.repository.js"),
        import("../checklists/checklist-prisma.repository.js"),
      ]);
      const source = new PrismaImpoundRepository(executor);
      const inspection = await source.findInspectionByProcess(actor.tenantId, processId);
      if (!inspection?.completedAt) {
        const { ImpoundDocumentError } = await import("./impound.document.types.js");
        throw new ImpoundDocumentError(409, "IMPOUND_DOCUMENT_PRECONDITION", "inspection_not_completed", "A vistoria de entrada ainda não foi concluída.");
      }
      const issuer = await executor.user.findFirstOrThrow({
        where: { tenant_id: actor.tenantId, id: actor.userId }, select: { name: true },
      });
      const versions = await source.listInspectionVersions(actor.tenantId, processId);
      let version = versions.at(-1);
      if (!version) {
        const photos = await source.listInspectionPhotos(actor.tenantId, inspection.id);
        const snapshot = buildInspectionVersionSnapshot(inspection, photos);
        const row = await executor.intakeInspectionVersion.create({ data: {
          tenant_id: actor.tenantId, process_id: processId, inspection_id: inspection.id,
          version: 1, state: "ORIGINAL", snapshot: snapshot as unknown as Prisma.InputJsonValue,
          author_id: inspection.completedBy ?? null,
        } });
        version = { id: row.id, tenantId: row.tenant_id, processId: row.process_id,
          inspectionId: row.inspection_id, version: row.version, state: "ORIGINAL",
          snapshot, authorId: row.author_id ?? undefined, createdAt: row.created_at };
      }
      const process = await source.findProcessById(actor.tenantId, processId);
      if (!process) throw new Error("process disappeared while resolving document");
      const print = await buildEntryInspectionPrint(process, version.snapshot, {
        yards: new PrismaYardRepository(executor), branches: new PrismaBranchRepository(executor),
        checklistLinks: new PrismaImpoundChecklistLinkRepository(executor),
        checklists: new PrismaChecklistRepository(executor), attachments,
        retainLogo: (tenantId, branchId, attachmentId) =>
          attachments.markRetainedForBranchDocument(tenantId, branchId, attachmentId, ENTRY_INSPECTION_LOGO_RETENTION),
      });
      return { version, issuerDisplayLabel: issuer.name, print };
    },
    resolveExitDocument: async (actor, processId, documentType, partyId) => {
      // O status e o contador da cadeia só são lidos depois da trava da linha do processo.
      const rows = await executor.$queryRawUnsafe<Array<{ custody_seq_head: number }>>(
        'SELECT custody_seq_head FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
        actor.tenantId, processId,
      );
      if (!rows[0]) throw new Error("process disappeared while resolving document");
      const { buildTransactionalProcessDocumentService } = await import("../parties/process-document.service.js");
      const service = await buildTransactionalProcessDocumentService(executor);
      const fields = documentType === "TRANSPORT_AUTHORIZATION"
        ? await service.resolveTransportAuthorization(actor, processId, partyId)
        : await service.issue(actor, processId, documentType, {}, (tenantId, branchId, attachmentId) =>
          attachments.markRetainedForBranchDocument(tenantId, branchId, attachmentId, EXIT_DOCUMENT_LOGO_RETENTION[documentType]));
      return { fields, sourceVersion: rows[0].custody_seq_head };
    },
    createVersionedDocument: (input) => repo.createDocument(input),
    createDocumentVersion: (input, nextVersion) => repo.createDocumentVersion(input, nextVersion),
    createPrint: (input) => repo.createPrint(input),
    createPersonalDataAccessLog: (input) => repo.createPersonalDataAccessLog(input),
    findCommitmentWinnerParty: (tenantId, processId, soldRound) => repo.findCommitmentWinnerParty(tenantId, processId, soldRound),
    createActAuditLog: (input) => repo.createActAuditLog(input),
  };
}

function mapPrint(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly document_type: string;
  readonly party_id: string | null;
  readonly party_role: string | null;
  readonly party_role_id: string | null;
  readonly with_personal_data: boolean;
  readonly printed_by: string;
  readonly printed_at: Date;
  readonly versioned_document_id: string | null;
}): ProcessDocumentPrintRecord {
  if (record.versioned_document_id === null) {
    // Invariante da emissão 12a: toda nova impressão aponta para a versão imutável que prova o conteúdo.
    throw new Error("process_document_print without versioned_document_id is not supported by the 12a emission path");
  }
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    documentType: record.document_type as ImpoundDocumentType,
    partyId: record.party_id,
    partyRole: record.party_role,
    partyRoleId: record.party_role_id,
    withPersonalData: record.with_personal_data,
    printedBy: record.printed_by,
    printedAt: record.printed_at,
    versionedDocumentId: record.versioned_document_id,
  };
}
