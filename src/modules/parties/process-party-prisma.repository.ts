import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type { ProcessPartyRoleRepository } from "./process-party.repository.js";
import type { PartyRoleSnapshot, ProcessPartyRole, RegisterProcessPartyRoleInput } from "./process-party.types.js";

type Executor = PrismaClient | Prisma.TransactionClient;

export class PrismaProcessPartyRoleRepository implements ProcessPartyRoleRepository {
  constructor(private readonly client: Executor) {}

  async create(input: RegisterProcessPartyRoleInput): Promise<ProcessPartyRole> {
    const row = await this.client.processPartyRole.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        party_id: input.partyId,
        role: input.role,
        snapshot: input.snapshot as unknown as Prisma.InputJsonValue,
        source: input.source,
        created_by: input.actorId ?? null,
      },
    });
    return map(row);
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly ProcessPartyRole[]> {
    const rows = await this.client.processPartyRole.findMany({ where: { tenant_id: tenantId, process_id: processId }, orderBy: { created_at: "asc" } });
    return rows.map(map);
  }

  async findActiveByParty(tenantId: string, processId: string, partyId: string): Promise<readonly ProcessPartyRole[]> {
    const rows = await this.client.processPartyRole.findMany({ where: { tenant_id: tenantId, process_id: processId, party_id: partyId, ended_at: null }, orderBy: { created_at: "asc" } });
    return rows.map(map);
  }

  async findActiveByRole(tenantId: string, processId: string, role: string): Promise<readonly ProcessPartyRole[]> {
    const rows = await this.client.processPartyRole.findMany({ where: { tenant_id: tenantId, process_id: processId, role, ended_at: null }, orderBy: { created_at: "asc" } });
    return rows.map(map);
  }

  async findById(tenantId: string, roleId: string): Promise<ProcessPartyRole | undefined> {
    const row = await this.client.processPartyRole.findFirst({ where: { tenant_id: tenantId, id: roleId } });
    return row ? map(row) : undefined;
  }

  async recordedByNames(tenantId: string, userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.client.user.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async listByParty(tenantId: string, partyId: string): Promise<readonly ProcessPartyRole[]> {
    const rows = await this.client.processPartyRole.findMany({ where: { tenant_id: tenantId, party_id: partyId }, orderBy: { created_at: "asc" } });
    return rows.map(map);
  }

  async end(tenantId: string, roleId: string, _actorId?: string): Promise<ProcessPartyRole | undefined> {
    // O trigger process_party_roles_snapshot_immutable barra qualquer escrita no retrato; aqui só ended_at muda.
    const updated = await this.client.processPartyRole.updateManyAndReturn({ where: { tenant_id: tenantId, id: roleId, ended_at: null }, data: { ended_at: new Date() } });
    if (updated[0]) return map(updated[0]);
    return this.findById(tenantId, roleId);
  }
}

export class RlsPrismaProcessPartyRoleRepository implements ProcessPartyRoleRepository {
  constructor(private readonly client: PrismaClient) {}
  create(i: RegisterProcessPartyRoleInput) { return withTenantRls(this.client, i.tenantId, (tx) => new PrismaProcessPartyRoleRepository(tx).create(i)); }
  listByProcess(t: string, p: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).listByProcess(t, p)); }
  findActiveByParty(t: string, p: string, id: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).findActiveByParty(t, p, id)); }
  findActiveByRole(t: string, p: string, role: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).findActiveByRole(t, p, role)); }
  findById(t: string, id: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).findById(t, id)); }
  recordedByNames(t: string, ids: readonly string[]) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).recordedByNames(t, ids)); }
  listByParty(t: string, p: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).listByParty(t, p)); }
  end(t: string, id: string, actorId?: string) { return withTenantRls(this.client, t, (tx) => new PrismaProcessPartyRoleRepository(tx).end(t, id, actorId)); }
}

export async function createPrismaProcessPartyRoleRepository() {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaProcessPartyRoleRepository(prisma);
}

function map(row: { id: string; tenant_id: string; process_id: string; party_id: string; role: string; snapshot: unknown; source: string; effective_at: Date; ended_at: Date | null; created_by: string | null; created_at: Date }): ProcessPartyRole {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    partyId: row.party_id,
    role: row.role,
    snapshot: row.snapshot as PartyRoleSnapshot,
    source: row.source,
    effectiveAt: row.effective_at,
    endedAt: row.ended_at ?? undefined,
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at,
  };
}
