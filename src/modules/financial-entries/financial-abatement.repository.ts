import { randomUUID } from "node:crypto";

import type { CreateFinancialAbatementInput, FinancialAbatement } from "./financial-abatement.types.js";

export interface FinancialAbatementRepository {
  create(input: CreateFinancialAbatementInput): Promise<FinancialAbatement>;
  findActiveBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined>;
  findActiveByTitle(tenantId: string, titleId: string): Promise<FinancialAbatement | undefined>;
  reset?(): void;
}

export interface FinancialAbatementReplayReader {
  findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined>;
}

export class InMemoryFinancialAbatementRepository implements FinancialAbatementRepository, FinancialAbatementReplayReader {
  private rows: FinancialAbatement[] = [];

  async create(input: CreateFinancialAbatementInput): Promise<FinancialAbatement> {
    const row: FinancialAbatement = { ...input, id: randomUUID(), createdAt: new Date() };
    this.rows.push(row);
    return { ...row };
  }

  async findActiveBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    return this.activeRows(tenantId).find((row) => row.settlementEntryId === settlementEntryId);
  }

  async findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<FinancialAbatement | undefined> {
    return this.rows.find(
      (row) => row.tenantId === tenantId && row.settlementEntryId === settlementEntryId && row.reversesAbatementId == null,
    );
  }

  async findActiveByTitle(tenantId: string, titleId: string): Promise<FinancialAbatement | undefined> {
    return this.activeRows(tenantId).find((row) => row.titleId === titleId);
  }

  snapshotTenantForUow(tenantId: string): FinancialAbatement[] {
    return this.rows.filter((row) => row.tenantId === tenantId).map((row) => ({ ...row }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly FinancialAbatement[]): void {
    this.rows = [...this.rows.filter((row) => row.tenantId !== tenantId), ...rows.map((row) => ({ ...row }))];
  }

  reset(): void {
    this.rows = [];
  }

  private activeRows(tenantId: string): FinancialAbatement[] {
    const reversals = new Set(
      this.rows.filter((row) => row.tenantId === tenantId && row.reversesAbatementId != null).map((row) => row.reversesAbatementId),
    );
    return this.rows.filter((row) => row.tenantId === tenantId && row.reversesAbatementId == null && !reversals.has(row.id));
  }
}
