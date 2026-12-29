import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { readAccountReachInTx } from "../financial-entries/financial-entry-prisma.repository.js";
import { NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import type {
  FinancialAccount,
  CreateFinancialAccountInput,
  ListFinancialAccountInput,
  ListFinancialAccountResult,
  UpdateFinancialAccountInput,
  ReplaceAccountYardsInput,
  AccountYardsWriteResult,
} from "./financial-account.types.js";
import { FinancialAccountError } from "./financial-account.types.js";
import {
  cashSessionOpenOnYardError,
  duplicateAccountError,
  yardNotFoundError,
  yardReceivingAccountError,
  type FinancialAccountRepository,
  type FinancialAccountWriteCheck,
} from "./financial-account.repository.js";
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

  /**
   * B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — substituição do conjunto de pátios de uma conta, numa transação só,
   * sob a trava FOR UPDATE da linha da conta (a mesma de update/softDelete): duas edições ao mesmo tempo se
   * serializam nela, e quem chega depois revalida TUDO (alcance, existência, cadastro e caixa) já destravado.
   * Organização inteira: o conjunto N:N vira exatamente o pedido. Restrito: só mexe nos pátios dele — os
   * vínculos fora do alcance ficam intactos (EV-3: "quem é restrito só mexe nos pátios dele").
   */
  async replaceLinkedYards(input: ReplaceAccountYardsInput): Promise<AccountYardsWriteResult | undefined> {
    try {
      const locked = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM financial_accounts
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.financialAccountId}::uuid AND is_active = true
        FOR UPDATE
      `);
      if (!locked[0]) return undefined;

      // Alcance EFETIVO resolvido DENTRO da transação (mesma leitura da trava por área e do accountReach).
      const scope = UUID_RE.test(input.actor.userId)
        ? await readEffectiveReachInTx(this.client as Prisma.TransactionClient, { tenantId: input.tenantId, userId: input.actor.userId })
        : NO_FINANCIAL_REACH;

      const currentRows = await this.client.$queryRaw<Array<{ yard_id: string }>>(Prisma.sql`
        SELECT yard_id FROM financial_account_yards
        WHERE tenant_id = ${input.tenantId}::uuid AND account_id = ${input.financialAccountId}::uuid
      `);
      const current = new Set(currentRows.map((row) => row.yard_id.toLowerCase()));
      // Pátios cuja conta CADASTRADA (yards.financial_account_id) é esta conta: o vínculo sobrevive sem a linha N:N.
      const registeredRows = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND financial_account_id = ${input.financialAccountId}::uuid
      `);
      const registered = new Set(registeredRows.map((row) => row.id.toLowerCase()));

      // B-SEG-FINANCEIRO-PATIO (§4.5-1), revalidação SOB A TRAVA — conta que não serve a pátio nenhum do ator
      // é 404 como na leitura (undefined → account_not_found no serviço): sem isto, uma edição concorrente que
      // retirou o último pátio dele entre o fast-fail e a trava deixaria o restrito "pescar" conta alheia.
      if (!scope.organizationWide && ![...current, ...registered].some((yardId) => scope.yardIds.has(yardId))) {
        return undefined;
      }

      const requested = [...new Set(input.yardIds.map((yardId) => yardId.toLowerCase()))].sort();
      // Pátio fora do alcance do ator: o mesmo 404 do inexistente ou de outra organização (convenção do assertUsable).
      if (!scope.organizationWide) {
        for (const yardId of requested) if (!canAccessRequiredYard(scope, yardId)) throw yardNotFoundError();
      }
      // Só pátios desta organização: o filtro de tenant (e a RLS) separa o inexistente do alheio; os dois dão 404.
      if (requested.length > 0) {
        const existing = await this.client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM yards
          WHERE tenant_id = ${input.tenantId}::uuid AND id IN (${Prisma.join(requested.map((yardId) => Prisma.sql`${yardId}::uuid`))})
        `);
        if (existing.length !== requested.length) throw yardNotFoundError();
      }

      const inScope = (yardId: string): boolean => scope.organizationWide || scope.yardIds.has(yardId);
      const keptOut = [...current].filter((yardId) => !inScope(yardId));
      const next = new Set(scope.organizationWide ? requested : [...keptOut, ...requested]);
      const removals = [...current].filter((yardId) => !next.has(yardId)).sort();

      // Retirar pátio cujo cadastro aponta para esta conta não desvincula nada: recusa com motivo claro.
      for (const yardId of removals) {
        if (registered.has(yardId)) throw yardReceivingAccountError();
      }
      // Retirar pátio com caixa aberto nesta conta: o fechamento precisa do vínculo; recusa com motivo claro.
      if (removals.length > 0) {
        const open = await this.client.$queryRaw<Array<{ yard_id: string }>>(Prisma.sql`
          SELECT DISTINCT yard_id FROM financial_cash_sessions
          WHERE tenant_id = ${input.tenantId}::uuid AND account_id = ${input.financialAccountId}::uuid AND status = 'open'
            AND yard_id IN (${Prisma.join(removals.map((yardId) => Prisma.sql`${yardId}::uuid`))})
        `);
        if (open.length > 0) throw cashSessionOpenOnYardError();
      }

      const additions = [...next].filter((yardId) => !current.has(yardId)).sort();
      if (removals.length > 0) {
        await this.client.$executeRaw(Prisma.sql`
          DELETE FROM financial_account_yards
          WHERE tenant_id = ${input.tenantId}::uuid AND account_id = ${input.financialAccountId}::uuid
            AND yard_id IN (${Prisma.join(removals.map((yardId) => Prisma.sql`${yardId}::uuid`))})
        `);
      }
      if (additions.length > 0) {
        await this.client.financialAccountYard.createMany({
          data: additions.map((yardId) => ({
            tenant_id: input.tenantId,
            account_id: input.financialAccountId,
            yard_id: yardId,
            created_by: input.updatedBy ?? null,
          })),
        });
      }
      if (removals.length > 0 || additions.length > 0) {
        // Marca a edição na conta (updated_by/updated_at); sem mudança nenhuma, nada se mexe (idempotente).
        await this.client.$executeRaw(Prisma.sql`
          UPDATE financial_accounts SET updated_by = ${input.updatedBy ?? null}::uuid, updated_at = now()
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.financialAccountId}::uuid
        `);
      }

      return {
        linkedYardIds: [...next].sort(),
        effectiveYardIds: [...new Set([...next, ...registered])].sort(),
        organizationWide: scope.organizationWide,
        scopeYardIds: scope.organizationWide ? [] : [...scope.yardIds],
      };
    } catch (error) {
      throw translatePersistenceError(error);
    }
  }

  /** Vínculos efetivos (N:N ∪ cadastro do pátio), o mesmo alcance de linkedYardIdsTx, agrupado por conta. */
  async linkedYardsByAccount(tenantId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const result = new Map<string, readonly string[]>();
    const ids = [...new Set(accountIds.map((accountId) => accountId.toLowerCase()))];
    if (ids.length === 0) return result;
    const rows = await this.client.$queryRaw<Array<{ account_id: string; yard_id: string }>>(Prisma.sql`
      SELECT account_id, yard_id FROM financial_account_yards
      WHERE tenant_id = ${tenantId}::uuid AND account_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      UNION
      SELECT financial_account_id AS account_id, id AS yard_id FROM yards
      WHERE tenant_id = ${tenantId}::uuid AND financial_account_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    `);
    for (const row of rows) {
      const list = result.get(row.account_id) ?? [];
      result.set(row.account_id, [...list, row.yard_id]);
    }
    for (const [accountId, list] of [...result]) result.set(accountId, [...new Set(list)].sort());
    return result;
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

  replaceLinkedYards(input: ReplaceAccountYardsInput): Promise<AccountYardsWriteResult | undefined> {
    // ReadCommitted: quem espera a trava da conta precisa ver os vínculos e o caixa que a outra transação commitou.
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaFinancialAccountRepository(tx).replaceLinkedYards(input), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
  }

  linkedYardsByAccount(tenantId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaFinancialAccountRepository(tx).linkedYardsByAccount(tenantId, accountIds));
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
