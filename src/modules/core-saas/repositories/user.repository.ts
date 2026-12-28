import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "../../../database/prisma.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type CreateUserData = {
  readonly id?: string;
  readonly personal_data_origin?: "legacy";
  readonly tenant_id: string;
  readonly branch_id?: string | null;
  readonly name: string;
  readonly email: string;
  readonly status?: string;
  // B-USUARIOS-POR-PATIO F2 — CPF do cadastro novo (só dígitos); ausente quando o console cria o primeiro admin.
  readonly document_key?: string | null;
};

export class UserRepository {
  constructor(private readonly client: PrismaExecutor = prisma) {}

  listByTenant(tenantId: string) {
    return this.client.user.findMany({
      where: {
        tenant_id: tenantId,
      },
      include: {
        role_assignments: {
          include: {
            branch: true,
            role: true,
          },
          orderBy: {
            created_at: "asc",
          },
        },
        team_memberships: {
          include: { team: { select: { id: true, name: true, type: true } } },
          orderBy: { created_at: "asc" },
        },
      },
      orderBy: {
        created_at: "asc",
      },
    });
  }

  findByIdForTenant(userId: string, tenantId: string) {
    return this.client.user.findFirst({
      where: {
        id: userId,
        tenant_id: tenantId,
      },
      include: {
        role_assignments: {
          include: {
            branch: true,
            role: true,
          },
          orderBy: {
            created_at: "asc",
          },
        },
        team_memberships: {
          include: { team: { select: { id: true, name: true, type: true } } },
          orderBy: { created_at: "asc" },
        },
      },
    });
  }

  findByIdWithRoleAssignmentsForTenant(userId: string, tenantId: string) {
    return this.client.user.findFirst({
      where: {
        id: userId,
        tenant_id: tenantId,
      },
      include: {
        role_assignments: {
          include: {
            branch: true,
            role: true,
          },
          orderBy: {
            created_at: "asc",
          },
        },
        team_memberships: {
          include: { team: { select: { id: true, name: true, type: true } } },
          orderBy: { created_at: "asc" },
        },
      },
    });
  }

  create(data: CreateUserData) {
    return this.client.user.create({
      data: {
        ...(data.id === undefined ? {} : { id: data.id }),
        ...(data.personal_data_origin === undefined ? {} : { personal_data_origin: data.personal_data_origin }),
        tenant_id: data.tenant_id,
        branch_id: data.branch_id ?? null,
        name: data.name,
        email: data.email.toLowerCase(),
        status: data.status ?? "active",
        ...(data.document_key !== undefined ? { document_key: data.document_key } : {}),
      },
    });
  }

  updateProfile(
    userId: string,
    data: { readonly name?: string; readonly status?: string },
  ) {
    return this.client.user.update({
      where: {
        id: userId,
      },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
      },
    });
  }

  createWithRoleAssignments(data: CreateUserData) {
    return this.client.user.create({
      data: {
        tenant_id: data.tenant_id,
        branch_id: data.branch_id ?? null,
        name: data.name,
        email: data.email.toLowerCase(),
        status: data.status ?? "active",
        ...(data.document_key !== undefined ? { document_key: data.document_key } : {}),
      },
      include: {
        role_assignments: {
          include: {
            branch: true,
            role: true,
          },
          orderBy: {
            created_at: "asc",
          },
        },
        team_memberships: {
          include: { team: { select: { id: true, name: true, type: true } } },
          orderBy: { created_at: "asc" },
        },
      },
    });
  }

  // B-USUARIOS-POR-PATIO F2 — grava o alcance INICIAL da pessoa recém-criada, na MESMA transação da criação. Vive no
  // repositório que as duas criações (createUser e grantAccess) já instanciam, para a guarda T13 não contar uma chave
  // nova de acesso: mesma linha `new UserRepository(tx)`, mesma contagem de classes.
  createInitialAccessScopes(rows: Prisma.UserAccessScopeCreateManyInput[]): Promise<void> {
    if (rows.length === 0) return Promise.resolve();
    return this.client.userAccessScope.createMany({ data: rows }).then(() => undefined);
  }
}
