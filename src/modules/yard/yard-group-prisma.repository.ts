import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  CreateYardGroupInput,
  DeactivateOutcome,
  YardGroup,
  YardGroupReach,
  YardGroupRepository,
  YardGroupResolver,
} from "./yard-group.service.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type YardGroupRow = {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

// B-CADASTROS-COMPLETOS (F3, M-07) — filtro EXPLÍCITO de organização (além da RLS): grupo de outra organização
// = transparente (não encontrado). `groupWhere` espalha este escopo em toda consulta do repositório; a mutação
// `void 0 && yardGroupTenantScope(` remove o filtro (âncora única: 1 ocorrência neste arquivo).
function yardGroupTenantScope(tenantId: string): { readonly tenant_id: string } {
  return { tenant_id: tenantId };
}

function groupWhere(tenantId: string, extra: Prisma.YardGroupWhereInput = {}): Prisma.YardGroupWhereInput {
  return { ...extra, ...yardGroupTenantScope(tenantId) };
}

function mapYardGroup(record: YardGroupRow): YardGroup {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    active: record.active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// Repositório "cru" (recebe PrismaClient OU TransactionClient). Toda consulta é escopada por `groupWhere`.
export class PrismaYardGroupRepository implements YardGroupRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async list(tenantId: string, reach?: YardGroupReach): Promise<readonly YardGroup[]> {
    const reachable: Prisma.YardGroupWhereInput = reach
      ? { active: true, yards: { some: { tenant_id: tenantId, OR: [{ id: { in: [...reach.yardIds] } }, { branch_id: { in: [...reach.branchIds] } }] } } }
      : {};
    const rows = await this.client.yardGroup.findMany({ where: groupWhere(tenantId, reachable), orderBy: [{ name: "asc" }] });
    return rows.map(mapYardGroup);
  }

  async findById(tenantId: string, groupId: string): Promise<YardGroup | undefined> {
    const row = await this.client.yardGroup.findFirst({ where: groupWhere(tenantId, { id: groupId }) });
    return row ? mapYardGroup(row) : undefined;
  }

  async findActiveByName(tenantId: string, name: string): Promise<YardGroup | undefined> {
    const row = await this.client.yardGroup.findFirst({ where: groupWhere(tenantId, { name, active: true }) });
    return row ? mapYardGroup(row) : undefined;
  }

  async create(input: CreateYardGroupInput): Promise<YardGroup> {
    const created = await this.client.yardGroup.create({
      data: {
        tenant_id: input.tenantId,
        name: input.name,
        active: true,
        created_by: input.createdBy ?? null,
        updated_by: input.updatedBy ?? null,
      },
    });
    return mapYardGroup(created);
  }

  async rename(tenantId: string, groupId: string, name: string, updatedBy?: string): Promise<YardGroup | undefined> {
    const updated = await this.client.yardGroup.updateMany({
      where: groupWhere(tenantId, { id: groupId }),
      data: { name, updated_by: updatedBy ?? null },
    });
    return updated.count > 0 ? this.findById(tenantId, groupId) : undefined;
  }

  // CA-F3-2 (TOCTOU) — FOR UPDATE no grupo + contagem de pátios ativos em SEGUNDO comando, na MESMA transação.
  // A escrita do pátio prende o grupo FOR SHARE na mesma transação: desativar espera e só então conta.
  async deactivateIfNoActiveYards(tenantId: string, groupId: string, updatedBy?: string): Promise<DeactivateOutcome> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yard_groups WHERE tenant_id = ${tenantId}::uuid AND id = ${groupId}::uuid FOR UPDATE`;
    if (rows.length === 0) return { status: "not_found" };
    const [{ n }] = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM yards WHERE tenant_id = ${tenantId}::uuid AND yard_group_id = ${groupId}::uuid AND active = true`;
    if (n > 0) return { status: "in_use" };
    const updated = await this.client.yardGroup.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: groupId } },
      data: { active: false, updated_by: updatedBy ?? null },
    });
    return { status: "deactivated", group: mapYardGroup(updated) };
  }
}

// Wrapper RLS: cada método abre uma transação com o contexto app.current_tenant_id (setTenantRlsContext).
export class RlsYardGroupRepository implements YardGroupRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  list(tenantId: string, reach?: YardGroupReach): Promise<readonly YardGroup[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardGroupRepository(tx).list(tenantId, reach));
  }

  findById(tenantId: string, groupId: string): Promise<YardGroup | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardGroupRepository(tx).findById(tenantId, groupId));
  }

  findActiveByName(tenantId: string, name: string): Promise<YardGroup | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardGroupRepository(tx).findActiveByName(tenantId, name));
  }

  create(input: CreateYardGroupInput): Promise<YardGroup> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaYardGroupRepository(tx).create(input));
  }

  rename(tenantId: string, groupId: string, name: string, updatedBy?: string): Promise<YardGroup | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardGroupRepository(tx).rename(tenantId, groupId, name, updatedBy));
  }

  deactivateIfNoActiveYards(tenantId: string, groupId: string, updatedBy?: string): Promise<DeactivateOutcome> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaYardGroupRepository(tx).deactivateIfNoActiveYards(tenantId, groupId, updatedBy));
  }
}

export async function createPrismaYardGroupRepository(): Promise<RlsYardGroupRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsYardGroupRepository(prisma);
}

// Resolvedor de DISPONIBILIDADE do grupo para a criação do pátio (POST /yards): mesmo tenant, existente e ativo.
// Esta leitura antecipa a recusa; a trava decisiva é refeita na transação que grava o pátio.
export async function createPrismaYardGroupResolver(): Promise<YardGroupResolver> {
  const { prisma } = await import("../../database/prisma.js");
  return async (tenantId: string, groupId: string, reach?: YardGroupReach) => {
    if (reach && !(await new RlsYardGroupRepository(prisma).list(tenantId, reach)).some((group) => group.id === groupId)) return false;
    return withTenantRls(prisma, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ active: boolean }>>`
        SELECT active FROM yard_groups WHERE tenant_id = ${tenantId}::uuid AND id = ${groupId}::uuid FOR SHARE`;
      return rows.length > 0 && rows[0]!.active;
    });
  };
}