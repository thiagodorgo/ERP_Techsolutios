import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { ProcessDocumentPrintRepository } from "./process-document.repository.js";
import type {
  ExitDocumentType,
  DocumentPrintPartyRole,
  ListProcessDocumentPrintsInput,
  ListProcessDocumentPrintsResult,
  ProcessDocumentPrint,
  RegisterProcessDocumentPrintInput,
} from "./process-document.types.js";

type Executor = PrismaClient | Prisma.TransactionClient;

type Row = {
  id: string;
  tenant_id: string;
  process_id: string;
  document_type: string;
  party_id: string;
  party_role: string | null;
  party_role_id: string | null;
  with_personal_data: boolean;
  printed_by: string;
  printed_at: Date;
};

function map(row: Row): ProcessDocumentPrint {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    documentType: row.document_type as ExitDocumentType,
    partyId: row.party_id,
    partyRole: row.party_role as DocumentPrintPartyRole | null,
    partyRoleId: row.party_role_id,
    withPersonalData: row.with_personal_data,
    printedBy: row.printed_by,
    printedAt: row.printed_at,
  };
}

// B-LEG-M08-06 — TODO where leva tenant_id (isolamento por aplicação, além da RLS forçada no banco).
export class PrismaProcessDocumentPrintRepository implements ProcessDocumentPrintRepository {
  constructor(private readonly client: Executor) {}

  async create(input: RegisterProcessDocumentPrintInput): Promise<ProcessDocumentPrint> {
    const row = (await this.client.processDocumentPrint.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        document_type: input.documentType,
        party_id: input.partyId,
        party_role: input.partyRole,
        party_role_id: input.partyRoleId,
        with_personal_data: input.withPersonalData,
        printed_by: input.printedBy,
      },
    })) as unknown as Row;
    return map(row);
  }

  async listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult> {
    const where: Prisma.ProcessDocumentPrintWhereInput = {
      tenant_id: input.tenantId,
      process_id: input.processId,
      ...(input.before ? { printed_at: { lt: input.before } } : {}),
    };
    const rows = (await this.client.processDocumentPrint.findMany({
      where,
      orderBy: [{ printed_at: "desc" }, { id: "desc" }],
      take: input.limit,
    })) as unknown as Row[];
    const mapped = rows.map(map);
    return {
      rows: mapped,
      nextBefore: mapped.length === input.limit ? mapped[mapped.length - 1]!.printedAt : null,
    };
  }

  async countByProcess(tenantId: string, processId: string): Promise<number> {
    return this.client.processDocumentPrint.count({ where: { tenant_id: tenantId, process_id: processId } });
  }
}

export class RlsPrismaProcessDocumentPrintRepository implements ProcessDocumentPrintRepository {
  constructor(private readonly client: PrismaClient) {}

  create(input: RegisterProcessDocumentPrintInput): Promise<ProcessDocumentPrint> {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaProcessDocumentPrintRepository(tx).create(input));
  }

  listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult> {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaProcessDocumentPrintRepository(tx).listByProcess(input));
  }

  countByProcess(tenantId: string, processId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaProcessDocumentPrintRepository(tx).countByProcess(tenantId, processId));
  }
}

export async function createPrismaProcessDocumentPrintRepository(): Promise<ProcessDocumentPrintRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaProcessDocumentPrintRepository(prisma);
}
