import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { findActiveSoldRound } from "../auction/auction.repository.js";
import type { AuctionAttempt, AuctionOutcome } from "../auction/auction.types.js";
import { withTenantRls } from "../../database/rls.js";
import { entryCorrectedNotice } from "./impound-billing-entry.js";
import type { ImpoundDocumentRepository } from "./impound.document.repository.js";
import type {
  AuctionDocumentSubject,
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

  async findRepairPresentationSubject(tenantId: string, processId: string): Promise<RepairPresentationDocumentSubject | undefined> {
    const row = await this.client.impoundPresentation.findFirst({
      where: { tenant_id: tenantId, process_id: processId, voided_at: null },
      orderBy: { created_at: "desc" },
      select: { due_at: true, presented_at: true },
    });
    return row ? { dueAt: row.due_at, presentedAt: row.presented_at ?? undefined } : undefined;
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

  findRepairPresentationSubject(tenantId: string, processId: string): Promise<RepairPresentationDocumentSubject | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundDocumentRepository(tx).findRepairPresentationSubject(tenantId, processId));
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

function prismaTransactionForwarders(executor: PrismaExecutor): ImpoundDocumentTransaction {
  const repo = new PrismaImpoundDocumentRepository(executor);
  return {
    createVersionedDocument: (input) => repo.createDocument(input),
    createPrint: (input) => repo.createPrint(input),
    createPersonalDataAccessLog: (input) => repo.createPersonalDataAccessLog(input),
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
