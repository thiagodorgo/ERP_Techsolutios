// B-LEG-M08-04 — fusão e desfusão em memória (suíte `memory` e rotas de teste). Usa as MESMAS linhas
// do `InMemoryPartyRepository` e guarda os papéis por processo e a trilha só de acréscimo.
import { randomUUID } from "node:crypto";
import { PartyError, type Party } from "../party.types.js";
import type { InMemoryPartyRepository } from "../party.repository.js";
import { isAutoMergeableDocument, isMerged, nameKey } from "./party-dedup.js";
import { assertMergeAllowed, notFound, unmergeConflict } from "./party-merge.rules.js";
import type {
  ActiveMerge,
  AttachEntryRoleInput,
  AttachEntryRoleResult,
  EntryRoleRecord,
  ListMergeEventsInput,
  MergePartiesInput,
  PartyMergeEventRecord,
  PartyMergeRepository,
  PartyMergeSnapshot,
  UnmergePartyInput,
} from "./party-merge.types.js";

type StoredEvent = PartyMergeEventRecord & { readonly snapshotBefore: Readonly<Record<string, unknown>> };

export class InMemoryPartyMergeRepository implements PartyMergeRepository {
  readonly roles: EntryRoleRecord[] = [];
  readonly events: StoredEvent[] = [];
  private readonly processes = new Set<string>();

  constructor(private readonly parties: InMemoryPartyRepository) {}

  // Só para testes: o processo existe na organização (o Prisma prova isso pela FK composta).
  registerProcessForTests(tenantId: string, processId: string): void {
    this.processes.add(`${tenantId}:${processId}`);
  }

  async duplicateCandidates(tenantId: string, limit: number): Promise<readonly Party[]> {
    const live = this.parties.rowsOfTenant(tenantId).filter((party) => !isMerged(party));
    const counts = new Map<string, number>();
    for (const party of live) counts.set(nameKey(party.displayName), (counts.get(nameKey(party.displayName)) ?? 0) + 1);
    return live
      .filter((party) => (counts.get(nameKey(party.displayName)) ?? 0) > 1)
      .sort((a, b) => nameKey(a.displayName).localeCompare(nameKey(b.displayName)) || a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  async sameName(tenantId: string, key: string, limit: number): Promise<readonly Party[]> {
    return this.parties
      .rowsOfTenant(tenantId)
      .filter((party) => !isMerged(party) && nameKey(party.displayName) === key)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  async merge(input: MergePartiesInput): Promise<PartyMergeEventRecord> {
    const rows = this.parties.rowsOfTenant(input.tenantId);
    const target = rows.find((party) => party.id === input.targetPartyId);
    const merged = rows.find((party) => party.id === input.mergedPartyId);
    const hasChildren = rows.some((party) => party.canonicalPartyId === input.mergedPartyId);
    assertMergeAllowed(target, merged, hasChildren);
    const mergedRow = merged as Party;
    const moved = this.roles.filter((role) => role.tenantId === input.tenantId && role.partyId === mergedRow.id);
    const snapshot: PartyMergeSnapshot = {
      version: 1,
      merged: {
        identityConfidence: mergedRow.identityConfidence as "CONFIRMED" | "PROVISIONAL",
        updatedAt: mergedRow.updatedAt.toISOString(),
        updatedBy: mergedRow.updatedBy ?? null,
      },
      movedRoleIds: moved.map((role) => role.id).sort(),
    };
    for (const role of moved) this.roles[this.roles.indexOf(role)] = { ...role, partyId: target.id };
    this.parties.replaceRow({ ...mergedRow, canonicalPartyId: target.id, identityConfidence: "MERGED", updatedBy: input.actorId, updatedAt: new Date() });
    return this.record("MERGE", input.tenantId, target.id, mergedRow.id, input.reason, input.actorId, snapshot, snapshot.movedRoleIds);
  }

  async unmerge(input: UnmergePartyInput): Promise<PartyMergeEventRecord> {
    const rows = this.parties.rowsOfTenant(input.tenantId);
    const merged = rows.find((party) => party.id === input.mergedPartyId);
    if (!merged) notFound();
    if (!merged.canonicalPartyId) unmergeConflict("not_merged");
    const targetId = merged.canonicalPartyId;
    const last = this.openMerge(input.tenantId, merged.id);
    if (!last || last.targetPartyId !== targetId) unmergeConflict("merge_state_changed");
    const before = last.snapshotBefore as unknown as PartyMergeSnapshot;
    const moved = new Set(before.movedRoleIds);
    const current = this.roles.filter((role) => role.tenantId === input.tenantId && moved.has(role.id));
    if (current.length !== moved.size || current.some((role) => role.partyId !== targetId)) unmergeConflict("merge_state_changed");
    for (const role of current) this.roles[this.roles.indexOf(role)] = { ...role, partyId: merged.id };
    const { canonicalPartyId: _canonical, updatedBy: _updatedBy, ...rest } = merged;
    this.parties.replaceRow({
      ...rest,
      identityConfidence: before.merged.identityConfidence,
      updatedAt: new Date(before.merged.updatedAt),
      ...(before.merged.updatedBy ? { updatedBy: before.merged.updatedBy } : {}),
    });
    return this.record(
      "UNMERGE",
      input.tenantId,
      targetId,
      merged.id,
      input.reason,
      input.actorId,
      { version: 1, mergeEventId: last.id, merged: { identityConfidence: "MERGED", canonicalPartyId: targetId }, restoredRoleIds: [...moved].sort() },
      [...moved].sort(),
    );
  }

  async activeMerges(input: ListMergeEventsInput): Promise<readonly ActiveMerge[]> {
    const rows = this.parties.rowsOfTenant(input.tenantId);
    const active: ActiveMerge[] = [];
    for (const merged of rows.filter((party) => party.canonicalPartyId)) {
      if (input.partyId && merged.id !== input.partyId && merged.canonicalPartyId !== input.partyId) continue;
      const event = this.openMerge(input.tenantId, merged.id);
      if (!event) continue;
      active.push({ event, merged, target: rows.find((party) => party.id === merged.canonicalPartyId) });
    }
    return active.sort((a, b) => b.event.createdAt.getTime() - a.event.createdAt.getTime()).slice(0, input.limit);
  }

  async attachEntryRole(input: AttachEntryRoleInput): Promise<AttachEntryRoleResult> {
    if (!this.processes.has(`${input.tenantId}:${input.processId}`)) throw new PartyError(404, "PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    const auto = isAutoMergeableDocument(input.identity.documentType, input.identity.documentKey);
    let party = auto
      ? this.parties.rowsOfTenant(input.tenantId).find((row) => row.documentType === input.identity.documentType && row.documentKey === input.identity.documentKey)
      : undefined;
    const partyCreated = !party;
    if (!party) {
      party = await this.parties.create({
        tenantId: input.tenantId,
        kind: input.identity.kind,
        displayName: input.identity.displayName,
        documentType: auto ? (input.identity.documentType as "CPF" | "CNPJ") : "NONE",
        ...(auto ? { documentKey: input.identity.documentKey } : {}),
        identityConfidence: auto ? "CONFIRMED" : "PROVISIONAL",
        isActive: true,
        documents: [],
        contacts: input.identity.contacts,
        kinds: [],
        createdBy: input.actorId,
        updatedBy: input.actorId,
      });
    }
    const role: EntryRoleRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      partyId: party.id,
      role: input.role,
      snapshot: structuredClone(input.snapshot),
      source: input.source,
    };
    this.roles.push(role);
    return { party, role, partyCreated };
  }

  reset(): void {
    this.roles.length = 0;
    this.events.length = 0;
    this.processes.clear();
  }

  // A fusão vigente é a MERGE que nenhuma UNMERGE desfez (mesma regra do Prisma; não depende de ordem).
  private openMerge(tenantId: string, mergedPartyId: string): StoredEvent | undefined {
    const history = this.events.filter((event) => event.tenantId === tenantId && event.mergedPartyId === mergedPartyId);
    const undone = new Set(history.filter((event) => event.action === "UNMERGE").map((event) => event.snapshotBefore.mergeEventId));
    const open = history.filter((event) => event.action === "MERGE" && !undone.has(event.id));
    return open.length === 1 ? open[0] : undefined;
  }

  private record(
    action: "MERGE" | "UNMERGE",
    tenantId: string,
    targetPartyId: string,
    mergedPartyId: string,
    reason: string,
    actorId: string,
    snapshotBefore: unknown,
    movedRoleIds: readonly string[],
  ): PartyMergeEventRecord {
    const event: StoredEvent = {
      id: randomUUID(),
      tenantId,
      action,
      targetPartyId,
      mergedPartyId,
      reason,
      actorId,
      movedRoleIds,
      createdAt: new Date(),
      snapshotBefore: structuredClone(snapshotBefore) as Record<string, unknown>,
    };
    this.events.push(event);
    const { snapshotBefore: _hidden, ...record } = event;
    return record;
  }
}
