import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readAccountReachInTx } from "../financial-entries/financial-entry-prisma.repository.js";
import type {
  FinancialAccount,
  CreateFinancialAccountInput,
  ListFinancialAccountInput,
  ListFinancialAccountResult,
  UpdateFinancialAccountInput,
} from "./financial-account.types.js";
import { FinancialAccountError } from "./financial-account.types.js";
import { duplicateAccountError, type FinancialAccountRepository, type FinancialAccountWriteCheck } from "./financial-account.repository.js";
import { accountHasMovementsError } from "./financial-account.validators.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaFinancialAccountRepository implements FinancialAccountRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateFinancialAccountInput): Promise<FinancialAccount> {
    try {
      const account = await this.client.financialAccount.create({
        data: {
          tenant_id: input.tenantId,
          name: input.name,
          kind: input.kind,
          currency: input.currency,
          opening_balance: input.openingBalance,
          bank_name: input.bankName ?? null,
          agency: input.agency ?? null,
          account_number: input.accountNumber ?? null,
          document: input.document ?? null,
          notes: input.notes ?? null,
          status: input.status,
          is_active: input.isActive ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapRecord(account);
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async list(input: ListFinancialAccountInput): Promise<ListFinancialAccountResult> {
    const where = buildWhere(input);
    const [items, total] = await Promise.all([
      this.client.financialAccount.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.financialAccount.count({ where }),
    ]);
    return { items: items.map(mapRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, financialAccountId: string): Promise<FinancialAccount | undefined> {
    const account = await this.client.financialAccount.findFirst({ where: { tenant_id: tenantId, id: financialAccountId } });
    return account ? mapRecord(account) : undefined;
  }

  // Guarda do saldo de abertura (B-LEG-M04-04 F2, R3-3): "a conta JÁ TEVE lançamento", em qualquer estado
  // (ativo, estornado, estorno ou apagado logicamente) — por isso SEM filtro de deleted_at. Decisão do dono
  // D-DONO-2112-PERGUNTAS-FINANCEIRO item 2: o lançamento apagado também trava. O fast-fail do serviço e o
  // re-check sob o row lock (update) chamam ESTE método — nunca um "ativo" num lado e um "qualquer" no outro.
  async hasAnyEntries(tenantId: string, accountId: string): Promise<boolean> {
    const tx = this.client;
    const rows = await tx.$queryRaw<Array<{ found: boolean }>>(Prisma.sql`SELECT EXISTS(SELECT 1 FROM financial_entries WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid) AS found`);
    return rows[0]?.found === true;
  }

  async update(input: UpdateFinancialAccountInput, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    try {
      const locked = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM financial_accounts
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.financialAccountId}::uuid AND is_active = true
        FOR UPDATE
      `);
      if (!locked[0]) return undefined;
      await check?.((actor) => readAccountReachInTx(this.client, actor));
      // Re-check SOB o row lock da conta (A1): um create concorrente que reservou a conta antes já commitou
      // quando este SELECT FOR UPDATE destrava, e o lançamento dele é visto aqui.
      const hasMovementsUnderLock = await this.hasAnyEntries(input.tenantId, input.financialAccountId);
      if (hasMovementsUnderLock && (input.openingBalance !== undefined || input.currency !== undefined)) {
        throw accountHasMovementsError();
      }
      const updated = await this.client.financialAccount.updateManyAndReturn({
        // is_active:true → PATCH em conta arquivada casa 0 linhas → 404 (pós-análise M1, simétrico ao softDelete).
        where: { tenant_id: input.tenantId, id: input.financialAccountId, is_active: true },
        data: compactRecord({
          name: input.name,
          kind: input.kind,
          currency: input.currency,
          opening_balance: input.openingBalance,
          bank_name: nullable(input.bankName),
          agency: nullable(input.agency),
          account_number: nullable(input.accountNumber),
          document: nullable(input.document),
          notes: nullable(input.notes),
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapRecord(updated[0]) : undefined;
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  async softDelete(tenantId: string, financialAccountId: string, deletedBy?: string, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    const locked = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM financial_accounts
      WHERE tenant_id = ${tenantId}::uuid AND id = ${financialAccountId}::uuid AND is_active = true
      FOR UPDATE
    `);
    if (!locked[0]) return undefined;
    await check?.((actor) => readAccountReachInTx(this.client, actor));
    const activeYard = await this.client.yard.findFirst({
      where: { tenant_id: tenantId, financial_account_id: financialAccountId, active: true },
      select: { id: true },
    });
    if (activeYard) {
      throw new FinancialAccountError(409, "ACCOUNT_IN_USE_BY_YARD", "account_in_use_by_yard", "A conta financeira está vinculada a um pátio ativo.");
    }
    // Delete LÓGICO: só age em conta ATIVA (is_active=true no WHERE → re-delete casa 0 linhas → 404).
    const updated = await this.client.financialAccount.updateManyAndReturn({
      where: { tenant_id: tenantId, id: financialAccountId, is_active: true },
      data: compactRecord({ is_active: false, status: "inactive", updated_by: deletedBy }),
    });
    return updated[0] ? mapRecord(updated[0]) : undefined;
  }
}

export class RlsPrismaFinancialAccountRepository implements FinancialAccountRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateFinancialAccountInput): Promise<FinancialAccount> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialAccountRepository(tx).create(input));
  }

  list(input: ListFinancialAccountInput): Promise<ListFinancialAccountResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialAccountRepository(tx).list(input));
  }

  findById(tenantId: string, financialAccountId: string): Promise<FinancialAccount | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialAccountRepository(tx).findById(tenantId, financialAccountId));
  }

  hasAnyEntries(tenantId: string, financialAccountId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialAccountRepository(tx).hasAnyEntries(tenantId, financialAccountId));
  }

  update(input: UpdateFinancialAccountInput, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    // A leitura após a espera pela trava precisa ver o vínculo confirmado pela outra transação.
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialAccountRepository(tx).update(input, check), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
  }

  softDelete(tenantId: string, financialAccountId: string, deletedBy?: string, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialAccountRepository(tx).softDelete(tenantId, financialAccountId, deletedBy, check), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
  }
}

export async function createPrismaFinancialAccountRepository(): Promise<RlsPrismaFinancialAccountRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaFinancialAccountRepository(prisma);
}

function buildWhere(input: ListFinancialAccountInput): Prisma.FinancialAccountWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.includeInactive ? {} : { is_active: true }),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    // B-SEG-FINANCEIRO-PATIO — ausente = organização inteira; `in: []` falha fechado.
    ...(input.reachableIds !== undefined ? { id: { in: [...input.reachableIds] } } : {}),
    // B-LEG-M04-01 — "procurar" (financeiro-014): nome/banco/número/documento, case-insensitive.
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { bank_name: { contains: input.search, mode: "insensitive" } },
            { account_number: { contains: input.search, mode: "insensitive" } },
            { document: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly kind: string;
  readonly currency: string;
  readonly opening_balance: Prisma.Decimal;
  readonly bank_name: string | null;
  readonly agency: string | null;
  readonly account_number: string | null;
  readonly document: string | null;
  readonly notes: string | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): FinancialAccount {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    kind: record.kind,
    currency: record.currency,
    openingBalance: Number(record.opening_balance),
    bankName: record.bank_name ?? undefined,
    agency: record.agency ?? undefined,
    accountNumber: record.account_number ?? undefined,
    document: record.document ?? undefined,
    notes: record.notes ?? undefined,
    status: record.status,
    isActive: record.is_active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// P2002 (unique PARCIAL de nome ativo) → 409 duplicate_account. No caminho Prisma, o índice único parcial
// (WHERE is_active=true) é o ÚNICO detector de nome duplicado — não há pre-check no service (o pre-check por
// nome existe só no repositório InMemory). P2003 (FK do tenant inválida) → 400.
function translatePersistenceError(error: unknown): unknown {
  if (isPrismaError(error, "P2002")) {
    return duplicateAccountError();
  }
  if (isPrismaError(error, "P2003")) {
    return new FinancialAccountError(400, "FINANCIAL_ACCOUNT_INVALID", "invalid_tenant_reference", "The referenced tenant does not exist.");
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
