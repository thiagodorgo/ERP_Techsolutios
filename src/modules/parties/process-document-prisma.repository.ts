import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { PartyDataAccess } from "./party.types.js";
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
  party_id: string | null;
  party_role: string | null;
  party_role_id: string | null;
  with_personal_data: boolean;
  printed_by: string;
  printed_at: Date;
  term_id?: string | null;
  term_version?: number | null;
  versioned_document_id: string | null;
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
    ...(row.term_id && row.term_version != null
      ? { term: { documentId: row.term_id, version: row.term_version } }
      : {}),
    versionedDocumentId: row.versioned_document_id,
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

  // NG-1 (junta do PR #828): impressão + trilha de acesso na MESMA transação. O chamador RLS abaixo
  // abre UM withTenantRls; se o INSERT da trilha falhar, o rollback leva a impressão junto.
  async createWithAccessLog(
    input: RegisterProcessDocumentPrintInput,
    access: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">,
  ): Promise<ProcessDocumentPrint> {
    const record = await this.create(input);
    await this.client.partyDataAccessLog.create({
      data: {
        tenant_id: access.tenantId,
        party_id: access.partyId,
        actor_id: access.actorId,
        field_class: access.fieldClass,
        purpose: access.purpose,
      },
    });
    return record;
  }

  async listByProcess(input: ListProcessDocumentPrintsInput): Promise<ListProcessDocumentPrintsResult> {
    // NG-2 (junta do PR #828): keyset por (printed_at, id) com a precisão INTEIRA do timestamptz(6).
    // O Date de JS truncaria para milissegundo e esconderia impressões do mesmo milissegundo; o
    // to_char devolve o microssegundo exato e a comparação de linha casa com a ordem da consulta.
    const cursor = input.before;
    const sql = `SELECT p.id, p.tenant_id, p.process_id, p.document_type, p.party_id, p.party_role, p.party_role_id,
                        p.with_personal_data, p.printed_by, p.printed_at, p.versioned_document_id,
                        d.document_id AS term_id, d.version AS term_version,
                        to_char(p.printed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' AS printed_at_exact
                   FROM process_document_prints p
                   LEFT JOIN impound_process_documents d
                     ON d.tenant_id = p.tenant_id AND d.process_id = p.process_id
                    AND d.id = p.versioned_document_id AND d.document_type = p.document_type
                    AND p.document_type IN ('TRANSPORT_AUTHORIZATION', 'DRIVER_TERM', 'REPAIR_SHOP_TERM')
                  WHERE p.tenant_id = $1::uuid AND p.process_id = $2::uuid
                  ${cursor ? "AND (p.printed_at, p.id) < ($3::timestamptz, $4::uuid)" : ""}
                  ORDER BY p.printed_at DESC, p.id DESC
                  LIMIT $${cursor ? 5 : 3}`;
    const params = cursor
      ? [input.tenantId, input.processId, cursor.printedAt, cursor.id, input.limit]
      : [input.tenantId, input.processId, input.limit];
    const rows = (await this.client.$queryRawUnsafe(sql, ...params)) as Array<Row & { printed_at_exact: string }>;
    const mapped = rows.map(map);
    const last = rows[rows.length - 1];
    return {
      rows: mapped,
      nextBefore:
        mapped.length === input.limit && last ? { printedAt: last.printed_at_exact, id: last.id } : null,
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

  createWithAccessLog(
    input: RegisterProcessDocumentPrintInput,
    access: Omit<PartyDataAccess, "id" | "accessedAt" | "legalBasis" | "retentionUntil">,
  ): Promise<ProcessDocumentPrint> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaProcessDocumentPrintRepository(tx).createWithAccessLog(input, access),
    );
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
