// B-LEG-M08-04 — fusão e desfusão no Postgres, sob RLS da organização do ator e em UMA transação.
//
// Fusão: trava as duas pessoas (FOR UPDATE, em ordem de id — sem impasse entre fusões cruzadas), relê o
// estado, confere as pré-condições (`party-merge.rules.ts`), move SÓ os papéis de processo da pessoa
// fundida para a que fica, marca a fundida (canonical_party_id + MERGED) e grava `party_merge_events`
// com o retrato do antes (ids e estado de controle; nunca dado pessoal).
// Desfusão: trava as mesmas duas, acha a fusão vigente (a MERGE que nenhuma UNMERGE desfez), confere que
// os papéis movidos continuam na pessoa que ficou, devolve EXATAMENTE esses papéis e restaura a linha da
// fundida como estava (inclusive updated_at/updated_by); grava a UNMERGE. Se algo não bate, nada muda.
//
// A trava FOR UPDATE da pessoa fundida também impede papel novo apontando para ela durante a fusão: a FK
// composta de process_party_roles pede FOR KEY SHARE na linha-mãe, que conflita com FOR UPDATE.
import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";
import { mapPartyRow } from "../party-prisma.repository.js";
import { PartyError, type Party } from "../party.types.js";
import { isAutoMergeableDocument, NAME_ACCENTS_FROM, NAME_ACCENTS_TO } from "./party-dedup.js";
import { assertMergeAllowed, notFound, unmergeConflict } from "./party-merge.rules.js";
import type {
  ActiveMerge,
  AttachEntryRoleInput,
  AttachEntryRoleResult,
  ListMergeEventsInput,
  MergePartiesInput,
  PartyMergeEventRecord,
  PartyMergeRepository,
  PartyMergeSnapshot,
  PartyUnmergeSnapshot,
  ProcessPartyRoleKind,
  UnmergePartyInput,
} from "./party-merge.types.js";

type Executor = PrismaClient | Prisma.TransactionClient;
const includes = { documents: true, contacts: true, kinds: true } as const;

// Mesma normalização de `nameKey` (party-dedup.ts): trim, espaços colapsados, minúsculas, sem acento.
const NAME_KEY_SQL = Prisma.raw(
  `translate(lower(regexp_replace(btrim(p.display_name), '\\s+', ' ', 'g')), '${NAME_ACCENTS_FROM}${NAME_ACCENTS_FROM.toUpperCase()}', '${NAME_ACCENTS_TO}${NAME_ACCENTS_TO}')`,
);

type EventRow = {
  id: string;
  tenant_id: string;
  action: string;
  target_party_id: string;
  merged_party_id: string;
  reason: string;
  actor_id: string | null;
  snapshot_before: Prisma.JsonValue;
  created_at: Date;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

function mergeSnapshot(value: Prisma.JsonValue): PartyMergeSnapshot | undefined {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.merged)) return undefined;
  const merged = value.merged;
  const moved = stringList(value.movedRoleIds);
  if (!moved) return undefined;
  if (merged.identityConfidence !== "CONFIRMED" && merged.identityConfidence !== "PROVISIONAL") return undefined;
  if (typeof merged.updatedAt !== "string" || Number.isNaN(Date.parse(merged.updatedAt))) return undefined;
  if (merged.updatedBy !== null && typeof merged.updatedBy !== "string") return undefined;
  return { version: 1, merged: { identityConfidence: merged.identityConfidence, updatedAt: merged.updatedAt, updatedBy: merged.updatedBy }, movedRoleIds: moved };
}

function unmergedMergeEventIds(rows: readonly EventRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.action !== "UNMERGE" || !isRecord(row.snapshot_before)) continue;
    const id = row.snapshot_before.mergeEventId;
    if (typeof id === "string") ids.add(id);
  }
  return ids;
}

function toRecord(row: EventRow): PartyMergeEventRecord {
  const snapshot = isRecord(row.snapshot_before) ? row.snapshot_before : {};
  const moved = stringList(row.action === "MERGE" ? snapshot.movedRoleIds : snapshot.restoredRoleIds) ?? [];
  return {
    id: row.id,
    tenantId: row.tenant_id,
    action: row.action === "UNMERGE" ? "UNMERGE" : "MERGE",
    targetPartyId: row.target_party_id,
    mergedPartyId: row.merged_party_id,
    reason: row.reason,
    ...(row.actor_id ? { actorId: row.actor_id } : {}),
    movedRoleIds: moved,
    createdAt: row.created_at,
  };
}

function prismaCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : undefined;
}

export class PrismaPartyMergeRepository implements PartyMergeRepository {
  constructor(private readonly client: Executor) {}

  async duplicateCandidates(tenantId: string, limit: number): Promise<readonly Party[]> {
    const rows = await this.client.$queryRaw<{ id: string }[]>`
      WITH keyed AS (
        SELECT p.id, ${NAME_KEY_SQL} AS name_key
          FROM parties p
         WHERE p.tenant_id = ${tenantId}::uuid
           AND p.canonical_party_id IS NULL
           AND p.identity_confidence <> 'MERGED'
      ), repeated AS (
        SELECT name_key FROM keyed GROUP BY name_key HAVING count(*) > 1
      )
      SELECT keyed.id::text AS id FROM keyed JOIN repeated USING (name_key)
       ORDER BY keyed.name_key, keyed.id
       LIMIT ${limit}`;
    return this.loadParties(tenantId, rows.map((row) => row.id));
  }

  async sameName(tenantId: string, key: string, limit: number): Promise<readonly Party[]> {
    const rows = await this.client.$queryRaw<{ id: string }[]>`
      SELECT p.id::text AS id
        FROM parties p
       WHERE p.tenant_id = ${tenantId}::uuid
         AND p.canonical_party_id IS NULL
         AND p.identity_confidence <> 'MERGED'
         AND ${NAME_KEY_SQL} = ${key}
       ORDER BY p.id
       LIMIT ${limit}`;
    return this.loadParties(tenantId, rows.map((row) => row.id));
  }

  async merge(input: MergePartiesInput): Promise<PartyMergeEventRecord> {
    await this.lockParties(input.tenantId, [input.targetPartyId, input.mergedPartyId]);
    const rows = await this.loadParties(input.tenantId, [input.targetPartyId, input.mergedPartyId]);
    const target = rows.find((party) => party.id === input.targetPartyId);
    const merged = rows.find((party) => party.id === input.mergedPartyId);
    const children = await this.client.party.count({ where: { tenant_id: input.tenantId, canonical_party_id: input.mergedPartyId } });
    assertMergeAllowed(target, merged, children > 0);
    const mergedRow = merged as Party;
    const moved = await this.client.processPartyRole.findMany({
      where: { tenant_id: input.tenantId, party_id: mergedRow.id },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const movedRoleIds = moved.map((role) => role.id);
    if (movedRoleIds.length > 0) {
      const result = await this.client.processPartyRole.updateMany({
        where: { tenant_id: input.tenantId, id: { in: movedRoleIds }, party_id: mergedRow.id },
        data: { party_id: target.id },
      });
      if (result.count !== movedRoleIds.length) unmergeConflict("merge_state_changed");
    }
    const snapshot: PartyMergeSnapshot = {
      version: 1,
      merged: {
        identityConfidence: mergedRow.identityConfidence as "CONFIRMED" | "PROVISIONAL",
        updatedAt: mergedRow.updatedAt.toISOString(),
        updatedBy: mergedRow.updatedBy ?? null,
      },
      movedRoleIds,
    };
    const marked = await this.client.party.updateMany({
      where: { tenant_id: input.tenantId, id: mergedRow.id, canonical_party_id: null },
      data: { canonical_party_id: target.id, identity_confidence: "MERGED", updated_by: input.actorId },
    });
    if (marked.count !== 1) unmergeConflict("merge_state_changed");
    const event = await this.client.partyMergeEvent.create({
      data: {
        tenant_id: input.tenantId,
        target_party_id: target.id,
        merged_party_id: mergedRow.id,
        action: "MERGE",
        reason: input.reason,
        actor_id: input.actorId,
        snapshot_before: snapshot as unknown as Prisma.InputJsonValue,
      },
    });
    return toRecord(event);
  }

  async unmerge(input: UnmergePartyInput): Promise<PartyMergeEventRecord> {
    const first = await this.client.party.findFirst({ where: { tenant_id: input.tenantId, id: input.mergedPartyId }, select: { canonical_party_id: true } });
    if (!first) notFound();
    if (!first.canonical_party_id) unmergeConflict("not_merged");
    const targetId = first.canonical_party_id;
    await this.lockParties(input.tenantId, [input.mergedPartyId, targetId]);
    const merged = await this.client.party.findFirst({ where: { tenant_id: input.tenantId, id: input.mergedPartyId } });
    if (!merged) notFound();
    if (merged.canonical_party_id !== targetId) unmergeConflict("merge_state_changed");

    const history = await this.client.partyMergeEvent.findMany({ where: { tenant_id: input.tenantId, merged_party_id: input.mergedPartyId } });
    const undone = unmergedMergeEventIds(history);
    const open = history.filter((row) => row.action === "MERGE" && !undone.has(row.id));
    const current = open.length === 1 ? open[0] : undefined;
    if (!current || current.target_party_id !== targetId) unmergeConflict("merge_state_changed");
    const before = mergeSnapshot(current.snapshot_before);
    if (!before) unmergeConflict("merge_state_changed");

    const movedRoleIds = [...before.movedRoleIds];
    if (movedRoleIds.length > 0) {
      const stillThere = await this.client.processPartyRole.count({ where: { tenant_id: input.tenantId, id: { in: movedRoleIds }, party_id: targetId } });
      if (stillThere !== movedRoleIds.length) unmergeConflict("merge_state_changed");
      await this.client.processPartyRole.updateMany({
        where: { tenant_id: input.tenantId, id: { in: movedRoleIds }, party_id: targetId },
        data: { party_id: input.mergedPartyId },
      });
    }
    const restored = await this.client.party.updateMany({
      where: { tenant_id: input.tenantId, id: input.mergedPartyId, canonical_party_id: targetId },
      data: {
        canonical_party_id: null,
        identity_confidence: before.merged.identityConfidence,
        updated_by: before.merged.updatedBy,
        updated_at: new Date(before.merged.updatedAt),
      },
    });
    if (restored.count !== 1) unmergeConflict("merge_state_changed");
    const snapshot: PartyUnmergeSnapshot = {
      version: 1,
      mergeEventId: current.id,
      merged: { identityConfidence: "MERGED", canonicalPartyId: targetId },
      restoredRoleIds: movedRoleIds,
    };
    const event = await this.client.partyMergeEvent.create({
      data: {
        tenant_id: input.tenantId,
        target_party_id: targetId,
        merged_party_id: input.mergedPartyId,
        action: "UNMERGE",
        reason: input.reason,
        actor_id: input.actorId,
        snapshot_before: snapshot as unknown as Prisma.InputJsonValue,
      },
    });
    return toRecord(event);
  }

  async activeMerges(input: ListMergeEventsInput): Promise<readonly ActiveMerge[]> {
    const mergedRows = await this.client.party.findMany({
      where: {
        tenant_id: input.tenantId,
        canonical_party_id: { not: null },
        ...(input.partyId ? { OR: [{ id: input.partyId }, { canonical_party_id: input.partyId }] } : {}),
      },
      include: includes,
      orderBy: [{ updated_at: "desc" }, { id: "asc" }],
      take: input.limit,
    });
    if (mergedRows.length === 0) return [];
    const merged = mergedRows.map(mapPartyRow);
    const history = await this.client.partyMergeEvent.findMany({ where: { tenant_id: input.tenantId, merged_party_id: { in: merged.map((party) => party.id) } } });
    const undone = unmergedMergeEventIds(history);
    const targets = await this.loadParties(input.tenantId, [...new Set(merged.map((party) => party.canonicalPartyId).filter((id): id is string => Boolean(id)))]);
    const active: ActiveMerge[] = [];
    for (const party of merged) {
      const open = history.filter((row) => row.merged_party_id === party.id && row.action === "MERGE" && !undone.has(row.id));
      if (open.length !== 1) continue;
      active.push({ event: toRecord(open[0]!), merged: party, target: targets.find((target) => target.id === party.canonicalPartyId) });
    }
    return active.sort((a, b) => b.event.createdAt.getTime() - a.event.createdAt.getTime());
  }

  async attachEntryRole(input: AttachEntryRoleInput): Promise<AttachEntryRoleResult> {
    const auto = isAutoMergeableDocument(input.identity.documentType, input.identity.documentKey);
    let found = auto
      ? await this.client.party.findFirst({
          where: { tenant_id: input.tenantId, document_type: input.identity.documentType, document_key: input.identity.documentKey ?? null },
          include: includes,
        })
      : null;
    if (found?.canonical_party_id) {
      found = await this.client.party.findFirst({ where: { tenant_id: input.tenantId, id: found.canonical_party_id }, include: includes });
    }
    let party: Party;
    let partyCreated = false;
    if (found) {
      party = mapPartyRow(found);
    } else {
      try {
        const created = await this.client.party.create({
          data: {
            tenant_id: input.tenantId,
            kind: input.identity.kind,
            display_name: input.identity.displayName,
            document_type: auto ? input.identity.documentType : "NONE",
            document_key: auto ? (input.identity.documentKey ?? null) : null,
            identity_confidence: auto ? "CONFIRMED" : "PROVISIONAL",
            is_active: true,
            created_by: input.actorId,
            updated_by: input.actorId,
            contacts: {
              create: input.identity.contacts.map((contact) => ({
                tenant_id: input.tenantId,
                kind: contact.kind,
                source: contact.source,
                street: contact.street ?? null,
                number: contact.number ?? null,
                complement: contact.complement ?? null,
                neighborhood: contact.neighborhood ?? null,
                city: contact.city ?? null,
                state: contact.state ?? null,
                postal_code: contact.postalCode ?? null,
                ibge_code: contact.ibgeCode ?? null,
                phone: contact.phone ?? null,
                email: contact.email ?? null,
                created_by: input.actorId,
              })),
            },
          },
          include: includes,
        });
        party = mapPartyRow(created);
        partyCreated = true;
      } catch (error) {
        if (prismaCode(error) === "P2002") throw new PartyError(409, "PARTY_CONFLICT", "concurrent_identity", "The same document was registered at the same time; retry.");
        throw error;
      }
    }
    try {
      const role = await this.client.processPartyRole.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          party_id: party.id,
          role: input.role,
          snapshot: input.snapshot as Prisma.InputJsonValue,
          source: input.source,
          created_by: input.actorId,
        },
      });
      return {
        party,
        partyCreated,
        role: {
          id: role.id,
          tenantId: role.tenant_id,
          processId: role.process_id,
          partyId: role.party_id,
          role: role.role as ProcessPartyRoleKind,
          snapshot: isRecord(role.snapshot) ? role.snapshot : {},
          source: role.source,
        },
      };
    } catch (error) {
      if (prismaCode(error) === "P2003") throw new PartyError(404, "PROCESS_NOT_FOUND", "not_found", "Process was not found.");
      throw error;
    }
  }

  private async lockParties(tenantId: string, ids: readonly string[]): Promise<void> {
    const ordered = [...new Set(ids)].sort();
    await this.client.$queryRaw`
      SELECT p.id FROM parties p
       WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ANY(${ordered}::uuid[])
       ORDER BY p.id
       FOR UPDATE`;
  }

  private async loadParties(tenantId: string, ids: readonly string[]): Promise<Party[]> {
    if (ids.length === 0) return [];
    const rows = await this.client.party.findMany({ where: { tenant_id: tenantId, id: { in: [...ids] } }, include: includes });
    const order = new Map(ids.map((id, index) => [id, index] as const));
    return rows.map(mapPartyRow).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }
}

export class RlsPrismaPartyMergeRepository implements PartyMergeRepository {
  constructor(private readonly client: PrismaClient) {}
  duplicateCandidates(tenantId: string, limit: number) {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPartyMergeRepository(tx).duplicateCandidates(tenantId, limit));
  }
  sameName(tenantId: string, key: string, limit: number) {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPartyMergeRepository(tx).sameName(tenantId, key, limit));
  }
  merge(input: MergePartiesInput) {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaPartyMergeRepository(tx).merge(input));
  }
  unmerge(input: UnmergePartyInput) {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaPartyMergeRepository(tx).unmerge(input));
  }
  activeMerges(input: ListMergeEventsInput) {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaPartyMergeRepository(tx).activeMerges(input));
  }
  attachEntryRole(input: AttachEntryRoleInput) {
    return withTenantRls(this.client, input.tenantId, (tx) => new PrismaPartyMergeRepository(tx).attachEntryRole(input));
  }
}

export async function createPrismaPartyMergeRepository(): Promise<PartyMergeRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new RlsPrismaPartyMergeRepository(prisma);
}
