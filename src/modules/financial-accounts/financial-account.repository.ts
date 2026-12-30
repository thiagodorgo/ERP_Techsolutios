import { randomUUID } from "node:crypto";

import type { FinancialYardAccess } from "../financial-entries/financial-entry.repository.js";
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

// O repositório persistente fornece a leitura de alcance da própria transação de escrita.
export type FinancialAccountWriteCheck = (readReach?: FinancialYardAccess["accountReach"]) => Promise<void>;

export type FinancialAccountEntryReader = (tenantId: string, accountId: string) => Promise<boolean>;

let memoryEntryReader: FinancialAccountEntryReader = () => Promise.resolve(false);

export function registerMemoryFinancialAccountEntryReader(reader: FinancialAccountEntryReader): void {
  memoryEntryReader = reader;
}

export interface FinancialAccountRepository {
  create(input: CreateFinancialAccountInput): Promise<FinancialAccount>;
  list(input: ListFinancialAccountInput): Promise<ListFinancialAccountResult>;
  findById(tenantId: string, financialAccountId: string): Promise<FinancialAccount | undefined>;
  hasAnyEntries(tenantId: string, financialAccountId: string): Promise<boolean>;
  update(input: UpdateFinancialAccountInput, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined>;
  softDelete(tenantId: string, financialAccountId: string, deletedBy?: string, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined>;
  /** B-J4 (f4) — substitui o conjunto N:N de pátios da conta; undefined = conta inexistente/inativa (→404). */
  replaceLinkedYards(input: ReplaceAccountYardsInput, access?: Pick<FinancialYardAccess, "resolveScope">): Promise<AccountYardsWriteResult | undefined>;
  /** B-J4 (f4) — vínculos efetivos (N:N ∪ cadastro do pátio) por conta, numa consulta só, para a leitura. */
  linkedYardsByAccount(tenantId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
  reset?(): void;
}

export function duplicateAccountError(): FinancialAccountError {
  return new FinancialAccountError(
    409,
    "FINANCIAL_ACCOUNT_CONFLICT",
    "duplicate_account",
    "An active financial account with this name already exists.",
  );
}

export function accountNotFoundError(): FinancialAccountError {
  return new FinancialAccountError(404, "FINANCIAL_ACCOUNT_NOT_FOUND", "account_not_found", "Financial account was not found.");
}

// B-SEG-FINANCEIRO-PATIO (§4.5-2) — conta que o ator não vê por inteiro não se altera nem inativa.
export function accountScopeForbiddenError(): FinancialAccountError {
  return new FinancialAccountError(
    403,
    "FINANCIAL_ACCOUNT_FORBIDDEN",
    "account_scope_forbidden",
    "You can only change this account if you see all of its yards.",
  );
}

// B-SEG-FINANCEIRO-PATIO (§4.5-2) — criar conta é da organização inteira.
export function organizationScopeRequiredError(): FinancialAccountError {
  return new FinancialAccountError(
    403,
    "FINANCIAL_ACCOUNT_FORBIDDEN",
    "organization_scope_required",
    "Creating a financial account requires organization-wide access.",
  );
}

/** B-J4 (f4) — pátio inexistente, de outra organização ou fora do alcance do ator: a mesma resposta (convenção do assertUsable). */
export function yardNotFoundError(): FinancialAccountError {
  return new FinancialAccountError(404, "FINANCIAL_ACCOUNT_NOT_FOUND", "yard_not_found", "Yard was not found.");
}

/**
 * B-J4 (f4) — o cadastro do pátio (yards.financial_account_id) mantém o vínculo mesmo sem a linha N:N:
 * retirar esse pátio por aqui não o desvincularia. Troca-se a conta cadastrada do pátio, não o vínculo.
 */
export function yardReceivingAccountError(): FinancialAccountError {
  return new FinancialAccountError(
    409,
    "FINANCIAL_ACCOUNT_CONFLICT",
    "yard_receiving_account_linked",
    "The yard keeps this account as its receiving account; change the yard registration to unlink it.",
  );
}

/** B-J4 (f4) — o plano cala sobre retirar pátio com caixa aberto: recusa com motivo claro (mandato d1ncontapatiosrota-2712, item 3). */
export function cashSessionOpenOnYardError(): FinancialAccountError {
  return new FinancialAccountError(
    409,
    "FINANCIAL_ACCOUNT_CONFLICT",
    "cash_session_open",
    "A yard being unlinked has an open cash session on this account; close the session first.",
  );
}

export class InMemoryFinancialAccountRepository implements FinancialAccountRepository {
  private readonly accounts = new Map<string, FinancialAccount>();
  // B-J4 (f4) — vínculos N:N por conta. A memória não tem pátio, cadastro nem caixa (a fábrica de memória
  // não injeta FinancialYardAccess): guarda o conjunto pedido, como o repositório persistente guardaria.
  private readonly yardLinks = new Map<string, Set<string>>();

  async create(input: CreateFinancialAccountInput): Promise<FinancialAccount> {
    // Unicidade PARCIAL: só colide com conta ATIVA de mesmo nome (espelho do índice WHERE is_active=true).
    if (this.hasActiveName(input.tenantId, input.name)) {
      throw duplicateAccountError();
    }

    const now = new Date();
    const account: FinancialAccount = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.accounts.set(account.id, account);
    return account;
  }

  async list(input: ListFinancialAccountInput): Promise<ListFinancialAccountResult> {
    const filtered = this.sorted()
      .filter((account) => account.tenantId === input.tenantId)
      // Exclui inativos por is_active (NÃO por status); ?includeInactive=true traz todos.
      .filter((account) => (input.includeInactive ? true : account.isActive))
      .filter((account) => input.kind === undefined || account.kind === input.kind)
      .filter((account) => matchesSearch(account, input.search))
      // B-SEG-FINANCEIRO-PATIO — ausente = organização inteira; vazio falha fechado.
      .filter((account) => input.reachableIds === undefined || input.reachableIds.includes(account.id));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, financialAccountId: string): Promise<FinancialAccount | undefined> {
    return this.findAccount(tenantId, financialAccountId);
  }

  hasAnyEntries(tenantId: string, financialAccountId: string): Promise<boolean> {
    return memoryEntryReader(tenantId, financialAccountId);
  }

  async update(input: UpdateFinancialAccountInput, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    // Conta arquivada (soft-deleted) NÃO é editável — trata como inexistente (→404), simétrico ao re-delete.
    // Editar currency/opening_balance de uma conta "excluída" corromperia o saldo quando Título/Caixa a
    // referenciarem (Ω4-2/4-4). Reativar, se um dia existir, será endpoint dedicado. (pós-análise M1)
    if (check && this.findAccount(input.tenantId, input.financialAccountId)?.isActive) await check();
    const current = this.findAccount(input.tenantId, input.financialAccountId);
    if (!current?.isActive) return undefined;

    // Paridade com o índice PARCIAL (WHERE is_active=true): renomear só colide se ESTA conta está ativa —
    // renomear uma conta INATIVA para um nome de conta ativa não fura o índice (a linha inativa não é
    // indexada), então o Prisma permitiria; o InMemory precisa permitir também.
    if (input.name !== undefined && input.name !== current.name && current.isActive && this.hasActiveName(input.tenantId, input.name)) {
      throw duplicateAccountError();
    }

    const updated: FinancialAccount = {
      ...current,
      ...definedFields({
        name: input.name,
        kind: input.kind,
        currency: input.currency,
        openingBalance: input.openingBalance,
        bankName: input.bankName,
        agency: input.agency,
        accountNumber: input.accountNumber,
        document: input.document,
        notes: input.notes,
        updatedBy: input.updatedBy,
      }),
      updatedAt: new Date(),
    };
    this.accounts.set(updated.id, updated);
    return updated;
  }

  async softDelete(tenantId: string, financialAccountId: string, deletedBy?: string, check?: FinancialAccountWriteCheck): Promise<FinancialAccount | undefined> {
    // Já inativa → trata como inexistente (re-delete → 404).
    if (check && this.findAccount(tenantId, financialAccountId)?.isActive) await check();
    const current = this.findAccount(tenantId, financialAccountId);
    if (!current?.isActive) return undefined;

    // Delete LÓGICO (B1): is_active=false + status='inactive'.
    const removed: FinancialAccount = {
      ...current,
      isActive: false,
      status: "inactive",
      ...(deletedBy !== undefined ? { updatedBy: deletedBy } : {}),
      updatedAt: new Date(),
    };
    this.accounts.set(removed.id, removed);
    return removed;
  }

  async replaceLinkedYards(input: ReplaceAccountYardsInput, access?: Pick<FinancialYardAccess, "resolveScope">): Promise<AccountYardsWriteResult | undefined> {
    const account = this.findAccount(input.tenantId, input.financialAccountId);
    if (!account?.isActive) return undefined;
    const requested = new Set(input.yardIds.map((yardId) => yardId.toLowerCase()));
    const registered = new Set<string>();
    if (access) {
      const yards = await memoryYards(input.tenantId);
      if ([...requested].some((yardId) => !yards.some((yard) => yard.id === yardId))) throw yardNotFoundError();
      for (const yard of yards) {
        if (yard.financialAccountId === account.id) registered.add(yard.id);
      }
    }
    const scope = await access?.resolveScope(input.actor);
    if (!this.findAccount(input.tenantId, input.financialAccountId)?.isActive) return undefined;
    if (scope && !scope.organizationWide && [...requested].some((yardId) => !scope.yardIds.has(yardId))) {
      throw yardNotFoundError();
    }
    const current = this.yardLinks.get(account.id) ?? new Set<string>();
    const organizationWide = scope === undefined || scope.organizationWide;
    if (scope && !organizationWide && ![...current, ...registered].some((yardId) => scope.yardIds.has(yardId))) {
      return undefined;
    }
    const retained = scope && !organizationWide ? [...current].filter((yardId) => !scope.yardIds.has(yardId)) : [];
    const next = new Set([...retained, ...requested]);
    for (const yardId of current) {
      if (!next.has(yardId) && registered.has(yardId)) throw yardReceivingAccountError();
    }
    this.yardLinks.set(account.id, next);
    return {
      linkedYardIds: [...next].sort(),
      effectiveYardIds: [...new Set([...next, ...registered])].sort(),
      organizationWide,
      scopeYardIds: scope && !organizationWide ? [...scope.yardIds] : [],
    };
  }

  hasLinkedYard(tenantId: string, accountId: string, yardId: string): boolean {
    return this.findAccount(tenantId, accountId) !== undefined && this.yardLinks.get(accountId)?.has(yardId) === true;
  }

  async linkedYardsByAccount(tenantId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const result = new Map<string, readonly string[]>();
    const yards = await memoryYards(tenantId);
    for (const accountId of accountIds) {
      const account = this.findAccount(tenantId, accountId);
      if (!account) continue;
      const registered = yards.filter((yard) => yard.financialAccountId === accountId).map((yard) => yard.id);
      result.set(accountId, [...new Set([...(this.yardLinks.get(accountId) ?? []), ...registered])].sort());
    }
    return result;
  }

  reset(): void {
    this.accounts.clear();
    this.yardLinks.clear();
  }

  private findAccount(tenantId: string, financialAccountId: string): FinancialAccount | undefined {
    const account = this.accounts.get(financialAccountId);
    return account?.tenantId === tenantId ? account : undefined;
  }

  private hasActiveName(tenantId: string, name: string): boolean {
    return [...this.accounts.values()].some(
      (account) => account.tenantId === tenantId && account.name === name && account.isActive,
    );
  }

  private sorted(): FinancialAccount[] {
    // Desempate por id quando created_at empata (mesmo ms): paginação determinística e paridade com o
    // Postgres (que sem desempate devolve ordem arbitrária). (pós-análise B2)
    return [...this.accounts.values()].sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
    );
  }
}

async function memoryYards(tenantId: string) {
  const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
  return (await getMemoryYardRepositoryForTests().listYards({ tenantId, limit: Number.MAX_SAFE_INTEGER, offset: 0 })).items;
}

// B-LEG-M04-01 — busca textual de contas (nome/banco/número/documento), espelho do OR insensitive do Prisma.
function matchesSearch(account: FinancialAccount, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [account.name, account.bankName, account.accountNumber, account.document]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
