import { Prisma, type FiscalManualDocument as DocumentRow, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { uniqueViolationConstraintName } from "../inventory/inventory-prisma.repository.js";
import {
  authorizeFiscalManualProcess,
  manualFiscalPayloadDigest,
  registrationAudit,
  replayFiscalManualRegistration,
  replayFiscalManualVoid,
  voidAudit,
  type FiscalManualDocumentRepository,
  type FiscalManualListScope,
  type ManualFiscalProcess,
} from "./fiscal-manual-document.repository.js";
import {
  FiscalManualDocumentError,
  type FiscalManualDocument,
  type FiscalManualDocumentAudit,
  type FiscalManualDocumentAuthorization,
  type FiscalManualDocumentResult,
  type RegisterFiscalManualDocumentInput,
  type VoidFiscalManualDocumentInput,
} from "./fiscal-manual-document.types.js";

import { normalizeFiscalManualRegistration, normalizeFiscalManualVoid } from "./fiscal-manual-document.validators.js";

type Tx = Prisma.TransactionClient;
type Registration = ReturnType<typeof normalizeFiscalManualRegistration>;

function mapDocument(row: DocumentRow): FiscalManualDocument {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    yardId: row.yard_id,
    documentType: row.document_type as FiscalManualDocument["documentType"],
    documentNumber: row.document_number,
    issueDate: row.issue_date.toISOString().slice(0, 10),
    accessKey: row.access_key,
    documentUrl: row.document_url,
    notes: row.notes,
    justification: row.justification,
    origin: row.origin as FiscalManualDocument["origin"],
    status: row.status as FiscalManualDocument["status"],
    voidReason: row.void_reason,
    voidedAt: row.voided_at,
    voidedBy: row.voided_by,
    voidClientActionId: row.void_client_action_id,
    actorId: row.actor_id,
    clientActionId: row.client_action_id,
    payloadDigest: row.payload_digest,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const uniqueConstraints = [
  {
    index: "fiscal_manual_documents_tenant_actor_action_key",
    fields: ["tenant_id", "actor_id", "client_action_id"],
    reason: "idempotency_conflict",
  },
  {
    index: "fiscal_manual_documents_active_access_key",
    fields: ["tenant_id", "access_key"],
    reason: "duplicate_access_key",
  },
  {
    index: "fiscal_manual_documents_active_number",
    fields: ["tenant_id", "process_id", "document_type", "document_number", "issue_date"],
    reason: "duplicate_document_number",
  },
] as const;

class RegistrationRace extends Error {
  constructor(readonly reason: typeof uniqueConstraints[number]["reason"], cause: unknown) {
    super(reason, { cause });
  }
}

function registrationRace(error: unknown): RegistrationRace | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return undefined;
  const driver = error.meta?.driverAdapterError as {
    cause?: { constraint?: { index?: string; fields?: string[] } };
  } | undefined;
  const constraint = driver?.cause?.constraint;
  const target = error.meta?.target;
  const fields = constraint?.fields ?? target;
  // PrismaPg 7.8 entrega só os campos; engines que entregam o nome usam o índice literal.
  const index = constraint?.index ?? uniqueViolationConstraintName(error) ?? (typeof target === "string" ? target : undefined);
  const match = uniqueConstraints.find((candidate) => index !== undefined ? index === candidate.index :
    Array.isArray(fields) && fields.length === candidate.fields.length &&
      candidate.fields.every((field, offset) => field === fields[offset]));
  return match && new RegistrationRace(match.reason, error);
}

export async function lockProcess(tx: Tx, tenantId: string, processId: string): Promise<ManualFiscalProcess | undefined> {
  const [row] = await tx.$queryRaw<Array<{ id: string; yard_id: string | null; status: string }>>`
    SELECT id, yard_id, status FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    FOR SHARE
  `;
  return row && { id: row.id, tenantId, yardId: row.yard_id, status: row.status };
}

async function findRegistration(tx: Tx, input: Registration): Promise<DocumentRow | null> {
  return tx.fiscalManualDocument.findFirst({
    where: { tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId },
  });
}

async function assertNoDuplicate(tx: Tx, input: Registration): Promise<void> {
  if (input.accessKey !== null) {
    const manual = await tx.fiscalManualDocument.findFirst({
      where: { tenant_id: input.tenantId, status: "REGISTERED", access_key: input.accessKey },
      select: { id: true },
    });
    if (manual) throw new FiscalManualDocumentError(409, "duplicate_access_key");
    const issued = await tx.fiscalDocument.findFirst({
      where: { tenant_id: input.tenantId, access_key: input.accessKey, status: { not: "CANCELLED" } },
      select: { id: true },
    });
    if (issued) throw new FiscalManualDocumentError(409, "duplicate_access_key");
  }
  const sameNumber = await tx.fiscalManualDocument.findFirst({
    where: {
      tenant_id: input.tenantId, process_id: input.processId, status: "REGISTERED",
      document_type: input.documentType, document_number: input.documentNumber,
      issue_date: new Date(input.issueDate + "T00:00:00.000Z"),
    },
    select: { id: true },
  });
  if (sameNumber) throw new FiscalManualDocumentError(409, "duplicate_document_number");
}

async function insertDocument(tx: Tx, input: Registration, yardId: string, digest: string): Promise<DocumentRow> {
  try {
    return await tx.fiscalManualDocument.create({
      data: {
        tenant_id: input.tenantId, process_id: input.processId, yard_id: yardId,
        document_type: input.documentType, document_number: input.documentNumber,
        issue_date: new Date(input.issueDate + "T00:00:00.000Z"),
        access_key: input.accessKey, document_url: input.documentUrl, notes: input.notes, justification: input.justification,
        actor_id: input.actorId, client_action_id: input.clientActionId, payload_digest: digest,
        created_by: input.actorId, updated_by: input.actorId, created_at: input.now, updated_at: input.now,
      },
    });
  } catch (error) {
    throw registrationRace(error) ?? error;
  }
}

async function writeAudit(tx: Tx, entry: FiscalManualDocumentAudit): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenant_id: entry.tenantId,
      actor_user_id: entry.actorId,
      action: entry.action,
      entity: "fiscal_manual_document",
      entity_id: entry.entityId,
      metadata: entry.metadata,
    },
  });
}

export async function findManualFiscalAttachmentTarget(tx: Tx, tenantId: string, documentId: string) {
  const row = await tx.fiscalManualDocument.findFirst({
    where: { tenant_id: tenantId, id: documentId },
    select: { id: true, process_id: true },
  });
  return row && { id: row.id, processId: row.process_id };
}

export class PrismaFiscalManualDocumentRepository implements FiscalManualDocumentRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async register(raw: RegisterFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult> {
    const input = normalizeFiscalManualRegistration(raw);
    const digest = manualFiscalPayloadDigest(input);
    try {
      return await withTenantRls(this.prisma, input.tenantId, async (tx) => {
        const process = await lockProcess(tx, input.tenantId, input.processId);
        const yardId = await authorizeFiscalManualProcess(input, process, context, "process_not_found", tx);
        const existing = await findRegistration(tx, input);
        if (existing) return replayFiscalManualRegistration(mapDocument(existing), digest);
        try {
          await assertNoDuplicate(tx, input);
        } catch (error) {
          if (!(error instanceof FiscalManualDocumentError)) throw error;
          // A pré-checagem pode ter visto um lançamento concorrente depois da leitura da ação.
          const winner = await findRegistration(tx, input);
          if (winner) return replayFiscalManualRegistration(mapDocument(winner), digest);
          throw error;
        }
        const document = mapDocument(await insertDocument(tx, input, yardId, digest));
        await writeAudit(tx, registrationAudit(document));
        return { document, replayed: false };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (!(error instanceof RegistrationRace)) throw error;
      // O índice de chave/número pode arbitrar antes do índice de ação.
      // Depois do rollback, a chave de ação tem precedência.
      return withTenantRls(this.prisma, input.tenantId, async (tx) => {
        const process = await lockProcess(tx, input.tenantId, input.processId);
        await authorizeFiscalManualProcess(input, process, context, "process_not_found", tx);
        const existing = await findRegistration(tx, input);
        if (existing) return replayFiscalManualRegistration(mapDocument(existing), digest);
        throw new FiscalManualDocumentError(409, error.reason);
      });
    }
  }

  async void(input: VoidFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult> {
    const { reason, clientActionId } = normalizeFiscalManualVoid(input);
    return withTenantRls(this.prisma, input.tenantId, async (tx) => {
      const process = await lockProcess(tx, input.tenantId, input.processId);
      await authorizeFiscalManualProcess(input, process, context, "document_not_found", tx);
      const [row] = await tx.$queryRaw<DocumentRow[]>`
        SELECT * FROM fiscal_manual_documents
        WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND id = ${input.documentId}::uuid
        FOR UPDATE
      `;
      if (!row) throw new FiscalManualDocumentError(404, "document_not_found");
      if (row.status === "VOIDED") return replayFiscalManualVoid(mapDocument(row), reason);
      const updated = await tx.fiscalManualDocument.update({
        where: { id: input.documentId, tenant_id: input.tenantId, process_id: input.processId, status: "REGISTERED" },
        data: {
          status: "VOIDED", void_reason: reason, void_client_action_id: clientActionId,
          voided_at: input.now, voided_by: input.actorId, updated_by: input.actorId, updated_at: input.now,
        },
      });
      await writeAudit(tx, voidAudit(input, reason));
      return { document: mapDocument(updated), replayed: false };
    });
  }

  async listByProcess(tenantId: string, processId: string, scope?: FiscalManualListScope): Promise<readonly FiscalManualDocument[]> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      if (scope) {
        const process = await lockProcess(tx, tenantId, processId);
        await authorizeFiscalManualProcess(
          { tenantId, processId, actorId: scope.actorId }, process, scope.authorization, "process_not_found", tx,
        );
      }
      const rows = await tx.fiscalManualDocument.findMany({
        where: { tenant_id: tenantId, process_id: processId },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
      });
      return rows.map(mapDocument);
    });
  }

  async findAttachmentTarget(tenantId: string, documentId: string) {
    return (await withTenantRls(this.prisma, tenantId, (tx) => findManualFiscalAttachmentTarget(tx, tenantId, documentId))) ?? undefined;
  }

  async findById(tenantId: string, processId: string, documentId: string): Promise<FiscalManualDocument | undefined> {
    const row = await withTenantRls(this.prisma, tenantId, (tx) => tx.fiscalManualDocument.findFirst({
      where: { tenant_id: tenantId, process_id: processId, id: documentId },
    }));
    return row ? mapDocument(row) : undefined;
  }
}
