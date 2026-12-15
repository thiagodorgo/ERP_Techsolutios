import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type { AuthenticatedActor } from "../../auth/types/auth.types.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../../core-saas/access-scope/user-access-scope.js";

export type M08PartyWrite = {
  readonly kind: string;
  readonly displayName: string;
  readonly documentType: string;
  readonly documentKey: string | null;
  readonly documentCountry?: string | null;
  readonly identityConfidence: string;
};

export type M08TableContext = {
  readonly branchId?: string | null;
  readonly yardId?: string | null;
};

export type M08AtomicWriter = {
  ensureParty(input: M08PartyWrite): Promise<{ readonly id: string; readonly created: boolean }>;
  createContact(data: Prisma.PartyContactUncheckedCreateInput): Promise<string>;
  createDocument(data: Prisma.PartyDocumentUncheckedCreateInput): Promise<string>;
  createKind(data: Prisma.PartyKindUncheckedCreateInput): Promise<string>;
  createRole(data: Prisma.ProcessPartyRoleUncheckedCreateInput): Promise<string>;
  createHistoricalRecord(data: Prisma.HistoricalRecordUncheckedCreateInput): Promise<string>;
  createRecordMap(data: Prisma.LegacyRecordMapUncheckedCreateInput): Promise<string>;
  createIssue(data: Prisma.LegacyImportIssueUncheckedCreateInput): Promise<string>;
  commitBatch(data: Prisma.LegacyImportBatchUncheckedUpdateInput): Promise<void>;
};

export type PrismaM08ProjectionTarget = {
  readonly tenantId: string;
  readonly actorUserId: string;
  runTable<T>(context: M08TableContext, work: (writer: M08AtomicWriter) => Promise<T>): Promise<T>;
};

type FactoryContext = {
  readonly actor: AuthenticatedActor;
  readonly importBatchId: string;
  readonly accessScopeReader: UserAccessScopeReader;
};

type PartyCreateInput = M08PartyWrite & {
  readonly tenantId: string;
  readonly actorUserId: string;
};

async function createPartyRow(
  tx: Prisma.TransactionClient,
  partyData: Prisma.PartyUncheckedCreateInput,
): Promise<{ readonly id: string }> {
  const row = await tx.party.create({ data: partyData });
  return row;
}

async function createProvisionalParty(
  tx: Prisma.TransactionClient,
  input: PartyCreateInput,
): Promise<{ readonly id: string; readonly created: true }> {
  const partyData: Prisma.PartyUncheckedCreateInput = {
    tenant_id: input.tenantId,
    kind: input.kind,
    display_name: input.displayName,
    document_type: input.documentType,
    document_key: null,
    document_country: input.documentCountry ?? null,
    identity_confidence: "PROVISIONAL",
    created_by: input.actorUserId,
    updated_by: input.actorUserId,
  };
  const party = await createPartyRow(tx, partyData);
  return { id: party.id, created: true };
}

function assertScopedResource(
  accessScope: Awaited<ReturnType<typeof resolveActorAccessScope>>,
  context: M08TableContext,
): void {
  if (!canAccessScopedResource(accessScope, context)) {
    throw new Error("legacy_m08_scope_denied");
  }
}

export async function createPrismaM08ProjectionTarget(
  client: PrismaClient,
  { actor, importBatchId, accessScopeReader }: FactoryContext,
): Promise<PrismaM08ProjectionTarget> {
  const accessScope = await resolveActorAccessScope(accessScopeReader, actor);

  const batch = await withTenantRls(client, actor.tenantId, (tx) =>
    tx.legacyImportBatch.findFirst({
      where: { id: importBatchId, tenant_id: actor.tenantId },
      select: { id: true, tenant_id: true, operator_id: true, created_by: true },
    }),
  );
  if (!batch || batch.tenant_id !== actor.tenantId) throw new Error("legacy_m08_batch_actor_mismatch");
  if (batch.operator_id && batch.operator_id !== actor.userId) throw new Error("legacy_m08_batch_actor_mismatch");

  return {
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    async runTable<T>(context: M08TableContext, work: (writer: M08AtomicWriter) => Promise<T>): Promise<T> {
      assertScopedResource(accessScope, context);
      return withTenantRls(client, actor.tenantId, async (tx) => {
        const ensureParty = async (party: M08PartyWrite): Promise<{ readonly id: string; readonly created: boolean }> => {
          const input: PartyCreateInput = {
            ...party,
            tenantId: actor.tenantId,
            actorUserId: actor.userId,
          };
          if (input.documentKey === null) return createProvisionalParty(tx, input);

          const existing = await tx.party.findFirst({
            where: {
              tenant_id: actor.tenantId,
              document_type: input.documentType,
              document_key: input.documentKey,
            },
            select: { id: true, display_name: true },
          });
          if (existing) {
            if (existing.display_name !== input.displayName) {
              await tx.party.update({
                where: { id: existing.id },
                data: { display_name: input.displayName, updated_by: actor.userId },
              });
            }
            return { id: existing.id, created: false };
          }

          const partyData: Prisma.PartyUncheckedCreateInput = {
            tenant_id: actor.tenantId,
            kind: input.kind,
            display_name: input.displayName,
            document_type: input.documentType,
            document_key: input.documentKey,
            document_country: input.documentCountry ?? null,
            identity_confidence: input.identityConfidence,
            created_by: actor.userId,
            updated_by: actor.userId,
          };
          const created = await createPartyRow(tx, partyData);
          return { id: created.id, created: true };
        };

        const writer: M08AtomicWriter = {
          ensureParty,
          async createContact(contactData) {
            await tx.partyContact.updateMany({
              where: {
                tenant_id: actor.tenantId,
                party_id: contactData.party_id,
                kind: contactData.kind,
                is_current: true,
              },
              data: { is_current: false },
            });
            const row = await tx.partyContact.create({ data: contactData });
            return row.id;
          },
          async createDocument(documentData) {
            const row = await tx.partyDocument.create({ data: documentData });
            return row.id;
          },
          async createKind(kindData) {
            const row = await tx.partyKind.create({ data: kindData });
            return row.id;
          },
          async createRole(roleData) {
            const row = await tx.processPartyRole.create({ data: roleData });
            return row.id;
          },
          async createHistoricalRecord(recordData) {
            const row = await tx.historicalRecord.create({ data: recordData });
            return row.id;
          },
          async createRecordMap(mapData) {
            const row = await tx.legacyRecordMap.create({ data: mapData });
            return row.id;
          },
          async createIssue(issueData) {
            const row = await tx.legacyImportIssue.create({ data: issueData });
            return row.id;
          },
          async commitBatch(checkpointData) {
            const batchWhere = { id: importBatchId };
            await tx.legacyImportBatch.update({ where: batchWhere, data: checkpointData });
          },
        };

        return work(writer);
      });
    },
  };
}
