import { env } from "../../config/env.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { AccountReach, FinancialYardAccess } from "../financial-entries/financial-entry.repository.js";
import {
  InMemoryFinancialAccountRepository,
  accountNotFoundError,
  accountScopeForbiddenError,
  organizationScopeRequiredError,
  type FinancialAccountRepository,
} from "./financial-account.repository.js";
import type {
  AccountYardsSlice,
  CreateFinancialAccountInput,
  FinancialAccount,
  FinancialAccountActorContext,
  FinancialAccountView,
  FinancialAccountYardsView,
  ListFinancialAccountInput,
  ListFinancialAccountView,
  ReplaceAccountYardsInput,
  UpdateFinancialAccountInput,
} from "./financial-account.types.js";
import {
  parseCurrency,
  parseKind,
  parseKindFilter,
  parseLimit,
  parseName,
  parseOffset,
  parseOpeningBalance,
  parseOptionalAccountNumber,
  parseOptionalAgency,
  parseOptionalBankName,
  parseOptionalDocument,
  parseOptionalNotes,
  parseOptionalSearch,
  parseRequiredUuid,
  parseYardIdList,
  readOptionalBoolean,
  accountHasMovementsError,
} from "./financial-account.validators.js";

type RawRecord = Record<string, unknown>;

/**
 * B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — o recorte público dos pátios vinculados a uma conta: só os que o ator
 * alcança, com o sinal de que há outros vínculos fora do alcance. Quem vê a organização vê todos e o sinal é falso.
 */
export function accountYardsSlice(
  organizationWide: boolean,
  scopeYardIds: ReadonlySet<string> | undefined,
  linkedYardIds: readonly string[],
): AccountYardsSlice {
  if (organizationWide) return { yardIds: [...linkedYardIds].sort(), hasMoreYards: false };
  const yardIds = linkedYardIds.filter((yardId) => scopeYardIds?.has(yardId)).sort();
  return { yardIds, hasMoreYards: yardIds.length < linkedYardIds.length };
}

export class FinancialAccountService {
  constructor(
    private readonly repository: FinancialAccountRepository,
    private readonly yardAccess?: Pick<FinancialYardAccess, "accountReach" | "resolveScope">,
  ) {}

  async hasOrganizationReach(actor: FinancialAccountActorContext): Promise<boolean> {
    return (await this.accountReach(actor)).organizationWide;
  }

  async list(actor: FinancialAccountActorContext, query: RawRecord): Promise<ListFinancialAccountView> {
    const reach = await this.accountReach(actor);
    const input: ListFinancialAccountInput = {
      tenantId: actor.tenantId,
      includeInactive: readOptionalBoolean(query.include_inactive ?? query.includeInactive) ?? false,
      kind: parseKindFilter(query.kind),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
      // B-SEG-FINANCEIRO-PATIO (§4.5-1) — restrito lista só as contas que servem a um pátio dele; ausente = todas.
      ...(reach.organizationWide ? {} : { reachableIds: [...reach.reachable] }),
    };
    const result = await this.repository.list(input);
    // B-J4 (f4) — vínculos efetivos da página numa consulta só, recortados pelo alcance do ator.
    const links = await this.repository.linkedYardsByAccount(actor.tenantId, result.items.map((account) => account.id));
    const scope = await this.scopeFor(reach, actor);
    return {
      ...result,
      items: result.items.map((account) =>
        this.viewAccount(reach, account, accountYardsSlice(reach.organizationWide, scope?.yardIds, links.get(account.id) ?? [])),
      ),
    };
  }

  async create(actor: FinancialAccountActorContext, body: RawRecord): Promise<FinancialAccount> {
    // B-SEG-FINANCEIRO-PATIO (§4.5-2) — criar conta é da organização inteira.
    if (!(await this.accountReach(actor)).organizationWide) throw organizationScopeRequiredError();
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const input: CreateFinancialAccountInput = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      kind: parseKind(body.kind),
      currency: parseCurrency(body.currency),
      openingBalance: parseOpeningBalance(body.opening_balance ?? body.openingBalance),
      bankName: parseOptionalBankName(body.bank_name ?? body.bankName),
      agency: parseOptionalAgency(body.agency),
      accountNumber: parseOptionalAccountNumber(body.account_number ?? body.accountNumber),
      document: parseOptionalDocument(body.document),
      notes: parseOptionalNotes(body.notes),
      status: "active",
      isActive: true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (input.kind === "bank") {
      assertCreationRequirements("financialAccount", {
        bank: input.bankName,
        agency: input.agency,
        number: input.accountNumber,
      });
    }
    return this.repository.create(input);
  }

  async get(actor: FinancialAccountActorContext, financialAccountId: string): Promise<FinancialAccountView> {
    const account = await this.repository.findById(actor.tenantId, parseRequiredUuid(financialAccountId, "financialAccountId"));
    if (!account) {
      throw accountNotFoundError();
    }
    const reach = await this.accountReach(actor);
    // B-SEG-FINANCEIRO-PATIO (§4.5-1) — conta que não serve a pátio nenhum do ator responde 404, igual à inexistente.
    if (!reach.organizationWide && !reach.reachable.has(account.id)) throw accountNotFoundError();
    const links = await this.repository.linkedYardsByAccount(actor.tenantId, [account.id]);
    const scope = await this.scopeFor(reach, actor);
    return this.viewAccount(reach, account, accountYardsSlice(reach.organizationWide, scope?.yardIds, links.get(account.id) ?? []));
  }

  /**
   * B-J4 (P-J4-ROTA-CONTA-PATIOS, f4) — substituição atômica e idempotente do conjunto de pátios de uma conta
   * (EV-3: a segunda conta do pátio). Permissão financial_accounts:update (a chave já protege a edição da conta;
   * nenhuma chave nova). O repositório persistente revalida tudo sob a trava da conta; conta inexistente, de outra
   * organização ou inativa responde 404, igual à leitura.
   */
  async replaceYards(actor: FinancialAccountActorContext, financialAccountId: string, body: RawRecord): Promise<FinancialAccountYardsView> {
    const input: ReplaceAccountYardsInput = {
      tenantId: actor.tenantId,
      financialAccountId: parseRequiredUuid(financialAccountId, "financialAccountId").toLowerCase(),
      yardIds: parseYardIdList(body.yard_ids ?? body.yardIds),
      actor: { tenantId: actor.tenantId, userId: actor.userId },
      updatedBy: actor.userId,
    };
    const current = await this.repository.findById(input.tenantId, input.financialAccountId);
    if (!current?.isActive) {
      throw accountNotFoundError();
    }
    // B-SEG-FINANCEIRO-PATIO (§4.5-1) — conta que não serve a pátio nenhum do ator responde 404, igual à
    // leitura, à edição e à inativação: o restrito não pode "pescar" conta alheia vinculando-a ao próprio
    // pátio para passar a enxergá-la. O repositório persistente revalida sob a trava da conta (corrida).
    const reach = await this.accountReach(actor);
    if (!reach.organizationWide && !reach.reachable.has(input.financialAccountId)) {
      throw accountNotFoundError();
    }
    const result = await this.repository.replaceLinkedYards(input, this.yardAccess);
    if (!result) {
      throw accountNotFoundError();
    }
    return {
      id: input.financialAccountId,
      ...accountYardsSlice(result.organizationWide, new Set(result.scopeYardIds), result.effectiveYardIds),
    };
  }

  async update(actor: FinancialAccountActorContext, financialAccountId: string, body: RawRecord): Promise<FinancialAccount> {
    const rawOpeningBalance = body.opening_balance ?? body.openingBalance;
    const input: UpdateFinancialAccountInput = {
      tenantId: actor.tenantId,
      financialAccountId: parseRequiredUuid(financialAccountId, "financialAccountId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      kind: body.kind === undefined ? undefined : parseKind(body.kind),
      currency: body.currency === undefined ? undefined : parseCurrency(body.currency),
      openingBalance: rawOpeningBalance === undefined ? undefined : parseOpeningBalance(rawOpeningBalance),
      bankName: parseOptionalBankName(body.bank_name ?? body.bankName),
      agency: parseOptionalAgency(body.agency),
      accountNumber: parseOptionalAccountNumber(body.account_number ?? body.accountNumber),
      document: parseOptionalDocument(body.document),
      notes: parseOptionalNotes(body.notes),
      updatedBy: actor.userId,
    };
    // Precedência pública (§5.2): 400/404 antes de 422 — conta inexistente, de outra organização ou inativa
    // responde 404 mesmo que tenha histórico. O fast-fail é atalho; a verdade é o re-check sob o row lock.
    const current = await this.repository.findById(input.tenantId, input.financialAccountId);
    if (!current?.isActive) {
      throw accountNotFoundError();
    }
    await this.assertAccountConsolidated(actor, current);
    const hasMovements = await this.repository.hasAnyEntries(input.tenantId, input.financialAccountId);
    if (hasMovements && (input.openingBalance !== undefined || input.currency !== undefined)) {
      throw accountHasMovementsError();
    }
    const updated = await this.repository.update(input, this.yardAccess && ((readReach) =>
      this.assertAccountConsolidated(actor, current, readReach)
    ));
    if (!updated) {
      throw accountNotFoundError();
    }
    return updated;
  }

  async delete(actor: FinancialAccountActorContext, financialAccountId: string): Promise<FinancialAccount> {
    const parsedId = parseRequiredUuid(financialAccountId, "financialAccountId");
    const current = await this.repository.findById(actor.tenantId, parsedId);
    if (!current?.isActive) {
      throw accountNotFoundError();
    }
    await this.assertAccountConsolidated(actor, current);
    // Delete LÓGICO: is_active=false + status='inactive'. Inexistente/já inativa/cross-tenant → 404.
    const removed = await this.repository.softDelete(actor.tenantId, parsedId, actor.userId, this.yardAccess && ((readReach) =>
      this.assertAccountConsolidated(actor, current, readReach)
    ));
    if (!removed) {
      throw accountNotFoundError();
    }
    return removed;
  }

  // B-SEG-FINANCEIRO-PATIO (§4.5-1/§4.5-2) — conta que não serve a pátio nenhum do ator responde como a
  // inexistente (404); conta que ele vê em parte não se altera nem inativa (403).
  private async assertAccountConsolidated(
    actor: FinancialAccountActorContext,
    account: { readonly id: string },
    readReach?: FinancialYardAccess["accountReach"],
  ): Promise<void> {
    const reach = await (readReach ? readReach(actor) : this.accountReach(actor));
    if (reach.organizationWide) return; // a organização inteira altera qualquer conta dela
    if (!reach.reachable.has(account.id)) throw accountNotFoundError(); // conta alheia = inexistente
    if (!reach.consolidated.has(account.id)) throw accountScopeForbiddenError(); // conta dividida
  }

  private async accountReach(actor: FinancialAccountActorContext): Promise<AccountReach> {
    if (this.yardAccess === undefined) return { organizationWide: true, reachable: new Set(), consolidated: new Set() };
    return this.yardAccess.accountReach(actor);
  }

  // B-J4 (f4) — os pátios do ator, só quando ele não vê a organização inteira (memória: sem yardAccess = organização).
  private async scopeFor(reach: AccountReach, actor: FinancialAccountActorContext): Promise<EffectiveUserAccessScope | undefined> {
    if (reach.organizationWide || this.yardAccess === undefined) return undefined;
    return this.yardAccess.resolveScope(actor);
  }

  private viewAccount(reach: AccountReach, account: FinancialAccount, yards: AccountYardsSlice): FinancialAccountView {
    // B-SEG-FINANCEIRO-PATIO (§4.5-1) — saldo de abertura nulo quando o ator não vê a conta inteira.
    const openingBalance = reach.organizationWide || reach.consolidated.has(account.id) ? account.openingBalance : null;
    return { ...account, openingBalance, ...yards };
  }
}

const memoryRepository = new InMemoryFinancialAccountRepository();
let defaultServicePromise: Promise<FinancialAccountService> | undefined;

export function createMemoryFinancialAccountService(): FinancialAccountService {
  return new FinancialAccountService(memoryRepository);
}

export function getMemoryFinancialAccountRepositoryForTests(): InMemoryFinancialAccountRepository {
  return memoryRepository;
}

export async function createDefaultFinancialAccountService(): Promise<FinancialAccountService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const { memoryFinancialYardAccess } = await import("../financial-entries/financial-yard-memory.repository.js");
    return new FinancialAccountService(memoryRepository, memoryFinancialYardAccess);
  }
  defaultServicePromise ??= createPrismaFinancialAccountService();
  return defaultServicePromise;
}

export function resetFinancialAccountRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaFinancialAccountService(): Promise<FinancialAccountService> {
  const [{ createPrismaFinancialAccountRepository }, { RlsPrismaFinancialYardAccess }, { prisma }] = await Promise.all([
    import("./financial-account-prisma.repository.js"),
    import("../financial-entries/financial-entry-prisma.repository.js"),
    import("../../database/prisma.js"),
  ]);
  const repository = await createPrismaFinancialAccountRepository();
  return new FinancialAccountService(repository, new RlsPrismaFinancialYardAccess(prisma));
}
