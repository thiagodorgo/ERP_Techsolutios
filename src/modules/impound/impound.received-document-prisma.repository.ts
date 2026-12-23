import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { compareReceivedDocuments, type ReceivedDocumentRepository } from "./impound.received-document.repository.js";
import {
  ReceivedDocumentError,
  type CreateReceivedDocumentInput,
  type ImpoundReceivedDocument,
  type VoidReceivedDocumentInput,
} from "./impound.received-document.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// B-LEG-M01-08 — ofícios recebidos. Toda leitura/escrita roda dentro do RLS da organização (withTenantRls) e ainda filtra
// tenant_id no WHERE. Anular é UPDATE guardado por voided_at IS NULL (0 linhas ⇒ 404 ou 409); nunca DELETE.
export class PrismaReceivedDocumentRepository implements ReceivedDocumentRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    const row = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { id: true } });
    return row !== null;
  }

  async listForProcess(tenantId: string, processId: string, includeVoided: boolean): Promise<readonly ImpoundReceivedDocument[]> {
    const rows = await this.client.impoundReceivedDocument.findMany({
      where: { tenant_id: tenantId, process_id: processId, ...(includeVoided ? {} : { voided_at: null }) },
    });
    return rows.map(mapReceivedDocument).sort(compareReceivedDocuments);
  }

  async findById(tenantId: string, documentId: string): Promise<ImpoundReceivedDocument | undefined> {
    const row = await this.client.impoundReceivedDocument.findFirst({ where: { tenant_id: tenantId, id: documentId } });
    return row ? mapReceivedDocument(row) : undefined;
  }

  async create(input: CreateReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    const row = await this.client.impoundReceivedDocument.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        received_on: toDbDate(input.receivedOn),
        description: input.description,
        sender: input.sender ?? null,
        response_due_on: input.responseDueOn ? toDbDate(input.responseDueOn) : null,
        created_by: input.createdBy ?? null,
      },
    });
    return mapReceivedDocument(row);
  }

  async voidDocument(input: VoidReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    const updated = await this.client.impoundReceivedDocument.updateManyAndReturn({
      where: { tenant_id: input.tenantId, process_id: input.processId, id: input.documentId, voided_at: null },
      data: { voided_at: input.voidedAt, voided_by: input.voidedBy ?? null, void_reason: input.reason },
    });
    if (updated.length > 0) return mapReceivedDocument(updated[0]);
    const existing = await this.client.impoundReceivedDocument.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, id: input.documentId },
      select: { id: true },
    });
    if (!existing) {
      throw new ReceivedDocumentError(404, "RECEIVED_DOCUMENT_NOT_FOUND", "received_document_not_found", "Received document was not found for this process.");
    }
    throw new ReceivedDocumentError(409, "RECEIVED_DOCUMENT_CONFLICT", "already_voided", "Received document is already voided.");
  }
}

export class RlsPrismaReceivedDocumentRepository implements ReceivedDocumentRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReceivedDocumentRepository(tx).processExists(tenantId, processId));
  }

  listForProcess(tenantId: string, processId: string, includeVoided: boolean): Promise<readonly ImpoundReceivedDocument[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReceivedDocumentRepository(tx).listForProcess(tenantId, processId, includeVoided));
  }

  findById(tenantId: string, documentId: string): Promise<ImpoundReceivedDocument | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReceivedDocumentRepository(tx).findById(tenantId, documentId));
  }

  create(input: CreateReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReceivedDocumentRepository(tx).create(input));
  }

  voidDocument(input: VoidReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReceivedDocumentRepository(tx).voidDocument(input));
  }
}

export async function createPrismaReceivedDocumentRepository(): Promise<RlsPrismaReceivedDocumentRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaReceivedDocumentRepository(prisma);
}

type ReceivedDocumentRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly received_on: Date;
  readonly description: string;
  readonly sender: string | null;
  readonly response_due_on: Date | null;
  readonly created_by: string | null;
  readonly created_at: Date;
  readonly voided_at: Date | null;
  readonly voided_by: string | null;
  readonly void_reason: string | null;
};

// Coluna DATE ⇄ AAAA-MM-DD sem fuso: o Prisma lê/grava DATE como meia-noite UTC daquele dia.
function toDbDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function fromDbDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function mapReceivedDocument(record: ReceivedDocumentRecord): ImpoundReceivedDocument {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    receivedOn: fromDbDate(record.received_on),
    description: record.description,
    sender: record.sender ?? undefined,
    responseDueOn: record.response_due_on ? fromDbDate(record.response_due_on) : undefined,
    createdBy: record.created_by ?? undefined,
    createdAt: record.created_at,
    voidedAt: record.voided_at ?? undefined,
    voidedBy: record.voided_by ?? undefined,
    voidReason: record.void_reason ?? undefined,
  };
}
