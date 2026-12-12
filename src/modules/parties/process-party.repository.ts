import { randomUUID } from "node:crypto";
import type { PartyRoleSnapshot, ProcessPartyRole, RegisterProcessPartyRoleInput } from "./process-party.types.js";

export interface ProcessPartyRoleRepository {
  create(input: RegisterProcessPartyRoleInput): Promise<ProcessPartyRole>;
  listByProcess(tenantId: string, processId: string): Promise<readonly ProcessPartyRole[]>;
  findActiveByParty(tenantId: string, processId: string, partyId: string): Promise<readonly ProcessPartyRole[]>;
  findActiveByRole(tenantId: string, processId: string, role: string): Promise<readonly ProcessPartyRole[]>;
  findById(tenantId: string, roleId: string): Promise<ProcessPartyRole | undefined>;
  // Encerrar é o ÚNICO caminho de escrita depois do registro: marca ended_at e NUNCA toca o retrato.
  end(tenantId: string, roleId: string, actorId?: string): Promise<ProcessPartyRole | undefined>;
  reset?(): void;
  // B-LEG-M08-03b — nome de quem registrou (created_by -> User.name, mesmo tenant) e papéis da pessoa.
  recordedByNames(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  listByParty(tenantId: string, partyId: string): Promise<readonly ProcessPartyRole[]>;
}

function freezeSnapshot(snapshot: PartyRoleSnapshot): PartyRoleSnapshot {
  return Object.freeze({
    ...snapshot,
    documents: Object.freeze(snapshot.documents.map((d) => Object.freeze({ ...d }))),
    contacts: Object.freeze(snapshot.contacts.map((c) => Object.freeze({ ...c }))),
  });
}

export class InMemoryProcessPartyRoleRepository implements ProcessPartyRoleRepository {
  private readonly rows: ProcessPartyRole[] = [];
  private readonly userNames = new Map<string, string>();

  async create(input: RegisterProcessPartyRoleInput): Promise<ProcessPartyRole> {
    const now = new Date();
    const row: ProcessPartyRole = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      partyId: input.partyId,
      role: input.role,
      snapshot: freezeSnapshot(input.snapshot),
      source: input.source,
      effectiveAt: now,
      createdBy: input.actorId,
      createdAt: now,
    };
    this.rows.push(row);
    return row;
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly ProcessPartyRole[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.processId === processId);
  }

  async findActiveByParty(tenantId: string, processId: string, partyId: string): Promise<readonly ProcessPartyRole[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.processId === processId && r.partyId === partyId && !r.endedAt);
  }

  async findActiveByRole(tenantId: string, processId: string, role: string): Promise<readonly ProcessPartyRole[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.processId === processId && r.role === role && !r.endedAt);
  }

  async findById(tenantId: string, roleId: string): Promise<ProcessPartyRole | undefined> {
    return this.rows.find((r) => r.tenantId === tenantId && r.id === roleId);
  }

  async end(tenantId: string, roleId: string, _actorId?: string): Promise<ProcessPartyRole | undefined> {
    const index = this.rows.findIndex((r) => r.tenantId === tenantId && r.id === roleId);
    if (index < 0) return undefined;
    const current = this.rows[index];
    if (current.endedAt) return current;
    const ended: ProcessPartyRole = { ...current, endedAt: new Date() };
    this.rows[index] = ended;
    return ended;
  }

  async recordedByNames(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const names = new Map<string, string>();
    for (const userId of userIds) {
      const name = this.userNames.get(tenantId + ":" + userId);
      if (name !== undefined) names.set(userId, name);
    }
    return names;
  }

  async listByParty(tenantId: string, partyId: string): Promise<readonly ProcessPartyRole[]> {
    return this.rows.filter((r) => r.tenantId === tenantId && r.partyId === partyId);
  }

  seedUserNameForTests(tenantId: string, userId: string, name: string): void {
    this.userNames.set(tenantId + ":" + userId, name);
  }

  reset(): void {
    this.rows.length = 0;
    this.userNames.clear();
  }
}
