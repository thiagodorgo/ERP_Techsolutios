import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { FinancialAbatementReplayReader, FinancialAbatementRepository } from "./financial-abatement.repository.js";
import type { CreateFinancialAbatementInput, FinancialAbatement } from "./financial-abatement.types.js";

type Db = Prisma.TransactionClient | PrismaClient;

function mapRow(row: {
  id: string; tenant_id: string; title_id: string; settlement_entry_id: string; amount: Prisma.Decimal;
  reason: string; reverses_abatement_id: string | null; created_by: string | null; created_at: Date; origin: string;
}): FinancialAbatement {
  return {
    id: row.id, tenantId: row.tenant_id, titleId: row.title_id, settlementEntryId: row.settlement_entry_id,
    amount: Number(row.amount), reason: row.reason,
    reversesAbatementId: row.reverses_abatement_id ?? undefined, createdBy: row.created_by ?? undefined,
    // Só a origem normal perde a proteção: valor que ninguém previu fica como o do sistema antigo.
    origin: row.origin === "standard" ? "standard" : "legacy", createdAt: row.created_at,
  };
}

export class PrismaFinancialAbatementRepository implements FinancialAbatementRepository, FinancialAbatementReplayReader {
  constructor(private readonly db: Db) {}

  async create(input: CreateFinancialAbatementInput): Promise<FinancialAbatement> {
    return mapRow(await this.db.financialTitleAbatement.create({ data: {
      tenant_id: input.tenantId, title_id: input.titleId, settlement_entry_id: input.settlementEntryId,
      amount: input.amount, reason: input.reason, reverses_abatement_id: input.reversesAbatementId,
      created_by: input.createdBy, origin: input.origin,
    } }));
  }

  async findActiveBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    return this.findActive(tenantId, { settlement_entry_id: settlementEntryId });
  }

  async findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    const row = await this.db.financialTitleAbatement.findFirst({
      where: { tenant_id: tenantId, settlement_entry_id: settlementEntryId, reverses_abatement_id: null },
      orderBy: { created_at: "asc" },
    });
    return row ? mapRow(row) : undefined;
  }

  async findActiveByTitle(tenantId: string, titleId: string): Promise<FinancialAbatement | undefined> {
    return this.findActive(tenantId, { title_id: titleId });
  }

  private async findActive(tenantId: string, where: { settlement_entry_id?: string; title_id?: string }): Promise<FinancialAbatement | undefined> {
    const row = await this.db.financialTitleAbatement.findFirst({
      where: { tenant_id: tenantId, ...where, reverses_abatement_id: null, reversals: { none: {} } },
      orderBy: { created_at: "desc" },
    });
    return row ? mapRow(row) : undefined;
  }
}

export class RlsPrismaFinancialAbatementRepository implements FinancialAbatementRepository, FinancialAbatementReplayReader {
  constructor(private readonly prisma: PrismaClient) {}
  create(input: CreateFinancialAbatementInput): Promise<FinancialAbatement> {
    return withTenantRls(this.prisma, input.tenantId, (tx) => new PrismaFinancialAbatementRepository(tx).create(input));
  }
  findActiveBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFinancialAbatementRepository(tx).findActiveBySettlementEntry(tenantId, settlementEntryId));
  }
  findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFinancialAbatementRepository(tx).findBySettlementEntry(tenantId, settlementEntryId));
  }
  findActiveByTitle(tenantId: string, titleId: string): Promise<FinancialAbatement | undefined> {
    return withTenantRls(this.prisma, tenantId, (tx) => new PrismaFinancialAbatementRepository(tx).findActiveByTitle(tenantId, titleId));
  }
}
