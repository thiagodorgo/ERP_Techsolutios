import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  type FinancialTitleChange,
  type FinancialTitleChangeKind,
  type FinancialTitleChangeRepository,
  type FinancialTitleHistoryItem,
  type RecordFinancialTitleChangeInput,
} from "./financial-title-change.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type ChangeHistoryRecord = {
  readonly id: string;
  readonly kind: string;
  readonly changes: Prisma.JsonValue;
  readonly actor_user_id: string | null;
  readonly actor_name: string | null;
  readonly occurred_at: Date;
};

function asChanges(value: Prisma.JsonValue): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toDomain(row: { readonly id: string; readonly kind: string; readonly changes: Prisma.JsonValue; readonly actor_user_id: string | null; readonly occurred_at: Date }, tenantId: string, titleId: string): FinancialTitleChange {
  return {
    id: row.id,
    tenantId,
    titleId,
    kind: row.kind as FinancialTitleChangeKind,
    changes: asChanges(row.changes),
    actorUserId: row.actor_user_id,
    occurredAt: row.occurred_at,
  };
}

// B-LEG-M04-02c (§3.8) — implementação ligada à transação corrente (a unidade de trabalho financeira
// entrega `tx`): a linha de histórico commita JUNTO com a alteração que ela descreve, e o rollback da
// unidade desfaz as duas (A20). A leitura resolve o nome do ator por LEFT JOIN em `users` (molde
// `external-lookup-prisma.repository.ts`): o histórico é consultável também depois de o usuário sair.
export class PrismaFinancialTitleChangeRepository implements FinancialTitleChangeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async record(input: RecordFinancialTitleChangeInput): Promise<FinancialTitleChange> {
    const row = await this.client.financialTitleChange.create({
      data: {
        tenant_id: input.tenantId,
        title_id: input.titleId,
        kind: input.kind,
        changes: input.changes as Prisma.InputJsonValue,
        actor_user_id: input.actorUserId,
      },
    });
    return toDomain(
      { id: row.id, kind: row.kind, changes: row.changes, actor_user_id: row.actor_user_id, occurred_at: row.occurred_at },
      row.tenant_id,
      row.title_id,
    );
  }

  async listByTitle(tenantId: string, titleId: string, limit: number): Promise<FinancialTitleHistoryItem[]> {
    const rows = await this.client.$queryRaw<ChangeHistoryRecord[]>`
      SELECT c.id::text AS id, c.kind, c.changes, c.actor_user_id::text AS actor_user_id,
             u.name AS actor_name, c.occurred_at
        FROM financial_title_changes c
        LEFT JOIN users u ON u.tenant_id = ${tenantId}::uuid AND u.id = c.actor_user_id
       WHERE c.tenant_id = ${tenantId}::uuid AND c.title_id = ${titleId}::uuid
       ORDER BY c.occurred_at DESC, c.id DESC
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as FinancialTitleChangeKind,
      occurredAt: row.occurred_at,
      changes: asChanges(row.changes),
      actor: { userId: row.actor_user_id, name: row.actor_name },
    }));
  }
}

// Wrapper RLS de POOL (mesmo idioma do RlsPrismaFinancialTitleLaunchRepository): cada operação abre a
// própria transação com o GUC do tenant. É a leitura do histórico fora da unidade de trabalho.
export class RlsPrismaFinancialTitleChangeRepository implements FinancialTitleChangeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  record(input: RecordFinancialTitleChangeInput): Promise<FinancialTitleChange> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleChangeRepository(tx).record(input));
  }

  listByTitle(tenantId: string, titleId: string, limit: number): Promise<FinancialTitleHistoryItem[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleChangeRepository(tx).listByTitle(tenantId, titleId, limit));
  }
}

export async function createPrismaFinancialTitleChangeRepository(): Promise<RlsPrismaFinancialTitleChangeRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialTitleChangeRepository(prisma);
}
