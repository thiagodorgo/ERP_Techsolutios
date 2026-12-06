import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  ClaimFinancialTitleLaunchInput,
  FinancialTitleLaunch,
  FinancialTitleLaunchRepository,
} from "./financial-title-launch.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type LaunchRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly direction: string;
  readonly installments_count: number;
  readonly total_amount: Prisma.Decimal;
  readonly currency: string;
  readonly client_action_id: string;
  readonly request_fingerprint: string;
  readonly created_by: string;
  readonly created_at: Date;
};

function mapLaunchRecord(record: LaunchRecord): FinancialTitleLaunch {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    direction: record.direction,
    installmentsCount: record.installments_count,
    totalAmount: Number(record.total_amount),
    currency: record.currency,
    clientActionId: record.client_action_id,
    requestFingerprint: record.request_fingerprint,
    createdBy: record.created_by,
    createdAt: record.created_at,
  };
}

// B-LEG-M04-02b (§3.4, passo 5b) — implementação ligada à transação corrente (a unidade de trabalho
// financeira entrega `tx`). O claim é INSERT ... ON CONFLICT DO NOTHING RETURNING sobre o índice
// único (tenant_id, created_by, client_action_id): quando duas transações correm com a mesma chave,
// o INSERT da segunda ESPERA a primeira decidir (commit -> 0 linhas de volta -> o chamador relê e
// devolve replay/409; rollback -> a segunda insere). É a barreira REAL do duplo clique, sem relógio.
export class PrismaFinancialTitleLaunchRepository implements FinancialTitleLaunchRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async claim(input: ClaimFinancialTitleLaunchInput): Promise<FinancialTitleLaunch | undefined> {
    const rows = await this.client.$queryRaw<LaunchRecord[]>`
      INSERT INTO financial_title_launches
        (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
      VALUES
        (
          ${input.tenantId}::uuid,
          ${input.direction},
          ${input.installmentsCount},
          ${input.totalAmount}::numeric(12,2),
          ${input.currency},
          ${input.clientActionId},
          ${input.requestFingerprint},
          ${input.createdBy}::uuid
        )
      ON CONFLICT (tenant_id, created_by, client_action_id) DO NOTHING
      RETURNING id, tenant_id, direction, installments_count, total_amount, currency,
                client_action_id, request_fingerprint, created_by, created_at
    `;
    const row = rows[0];
    return row ? mapLaunchRecord(row) : undefined;
  }

  async findByKey(tenantId: string, createdBy: string, clientActionId: string): Promise<FinancialTitleLaunch | undefined> {
    const record = await this.client.financialTitleLaunch.findFirst({
      where: { tenant_id: tenantId, created_by: createdBy, client_action_id: clientActionId },
    });
    return record ? mapLaunchRecord(record) : undefined;
  }

  async findById(tenantId: string, launchId: string): Promise<FinancialTitleLaunch | undefined> {
    const record = await this.client.financialTitleLaunch.findFirst({
      where: { tenant_id: tenantId, id: launchId },
    });
    return record ? mapLaunchRecord(record) : undefined;
  }
}

// Wrapper RLS de POOL (mesmo idioma do RlsPrismaFinancialTitleRepository): cada operação abre a
// própria transação com o GUC do tenant. É a leitura RÁPIDA da chave do §3.4 passo 3 (fora da
// unidade; repetição não toma trava de período nem depende do mês estar aberto).
export class RlsPrismaFinancialTitleLaunchRepository implements FinancialTitleLaunchRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  claim(input: ClaimFinancialTitleLaunchInput): Promise<FinancialTitleLaunch | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialTitleLaunchRepository(tx).claim(input));
  }

  findByKey(tenantId: string, createdBy: string, clientActionId: string): Promise<FinancialTitleLaunch | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleLaunchRepository(tx).findByKey(tenantId, createdBy, clientActionId));
  }

  findById(tenantId: string, launchId: string): Promise<FinancialTitleLaunch | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialTitleLaunchRepository(tx).findById(tenantId, launchId));
  }
}

export async function createPrismaFinancialTitleLaunchRepository(): Promise<RlsPrismaFinancialTitleLaunchRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialTitleLaunchRepository(prisma);
}