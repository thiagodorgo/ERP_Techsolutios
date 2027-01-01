import { createHash, randomUUID } from "node:crypto";

import { deriveBusinessDate } from "../../config/business-time.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { roundMoney } from "../tariffs/financial-item.shape.js";
import type {
  AggregateFinancialEntryInput,
  CreateFinancialEntryInput,
  FinancialEntry,
  FinancialEntryAggregateItem,
  FinancialStatementInput,
  FinancialStatementItem,
  FinancialStatementPage,
  ListFinancialEntryInput,
  ListFinancialEntryResult,
  ReconcileFinancialEntryInput,
  UpdateFinancialEntryInput,
} from "./financial-entry.types.js";
import { FINANCIAL_ENTRY_PAYMENT_METHODS, FinancialEntryError } from "./financial-entry.types.js";

export interface FinancialEntryRepository {
  create(input: CreateFinancialEntryInput): Promise<FinancialEntry>;
  list(input: ListFinancialEntryInput): Promise<ListFinancialEntryResult>;
  findById(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined>;
  update(input: UpdateFinancialEntryInput): Promise<FinancialEntry | undefined>;
  softDelete(tenantId: string, financialEntryId: string, deletedBy?: string): Promise<FinancialEntry | undefined>;
  // Conciliação bancária (Ω4-5): grava reconciled + os 4 metadados. Lançamento deletado → undefined (→404).
  reconcile(input: ReconcileFinancialEntryInput): Promise<FinancialEntry | undefined>;
  // Estorno já feito? (existe contra-lançamento ATIVO apontando este original) — sustenta a idempotência
  // do estorno. B-O6R-02: a rede de banco passou a existir — índice único PARCIAL
  // financial_entries_reversal_of_active_key (migração 20260869000000), backstop do FOR UPDATE do estorno.
  findActiveReversalOf(tenantId: string, originalEntryId: string): Promise<FinancialEntry | undefined>;
  // B-GRV-ESTORNO-QUITACAO — este lançamento nasceu da quitação de um veículo no pátio? Obrigatória de propósito:
  // opcional, a ausência dela viraria passagem livre no estorno. Vive aqui (e não numa porta nova) para valer fora e
  // dentro da transação da exclusão sem abrir segunda conexão.
  hasYardSettlement(tenantId: string, entryId: string): Promise<boolean>;
  // B-O6R-02 F4 (Ω6R-DIN-002) — SELECT ... FOR UPDATE do lançamento ORIGINAL dentro da transação do
  // estorno: serializa estornos concorrentes do mesmo original (o 2º bloqueia aqui e o re-check de
  // reversão ativa, DENTRO da tx, o mata com 409 — inclusive concorrente). No InMemory é findById
  // (o mutex por tenant do runner de memória já serializa a unidade inteira).
  findByIdForUpdate(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined>;
  // Saldo/Extrato: soma dos lançamentos ATIVOS da conta por direção (deletados EXCLUÍDOS).
  sumByAccount(tenantId: string, accountId: string): Promise<{ readonly inflow: number; readonly outflow: number }>;
  reset?(): void;
}

// B-SAN3-12a (§4.5) — agregado do extrato. FORA do contrato `FinancialEntryRepository` de propósito: é leitura de
// relatório, não membro da unidade de trabalho (o journal da UoW classifica só o contrato). Implementado pelo
// InMemory e pelo Rls Prisma; no Prisma a soma é SQL sobre Decimal(12,2), `Number` só na borda + roundMoney.
export interface FinancialEntryAggregateReader {
  aggregate(input: AggregateFinancialEntryInput): Promise<readonly (FinancialEntryAggregateItem & { readonly currency: string })[]>;
}

// B-LEG-M04-03c (R6.2) — leitor do detentor da chave de idempotência da baixa. FORA do contrato
// `FinancialEntryRepository` de propósito, no molde do `FinancialEntryAggregateReader` (Ω4-4): a
// releitura roda DEPOIS do rollback da unidade, pelo repositório base (estado commitado), nunca pelo
// `ctx.entries` journalado. Implementado pelo InMemory e pelos dois Prisma.
export interface FinancialEntryReplayReader {
  findActiveEntryByTitleAndClientActionId(
    tenantId: string,
    titleId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined>;
  // B-GRV-AVULSO-REENVIO — leitor do avulso (title_id NULL) pela chave: espelho do novo índice
  // parcial unique (tenant_id, client_action_id) WHERE title_id IS NULL AND client_action_id IS
  // NOT NULL AND deleted_at IS NULL. Nunca atravessa organização.
  findActiveLooseEntryByClientActionId(
    tenantId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined>;
}

// B-LEG-M04-04 F1 — leitor do extrato com saldo corrente por linha (A2). FORA do contrato
// `FinancialEntryRepository` de propósito (leitura de relatório, não membro da unidade de trabalho), no
// molde do `FinancialEntryAggregateReader`. Devolve a página bruta: itens cronológicos com
// `saldoCorrenteCents` (acumulado ANTES de filtro/paginação), totais do recorte, `total` (COUNT separado,
// devolve linha mesmo em página vazia), `accountBalanceCents` (saldo COMPLETO da conta, E-4) e
// `boundaryBalanceCents` (saldo antes do limite inferior da janela — o serviço deriva `closing` com ele
// quando a página vem vazia). Implementado pelo InMemory e pelo Rls Prisma.
export interface FinancialStatementReader {
  listStatement(input: FinancialStatementInput, openingBalanceCents: number): Promise<FinancialStatementPage>;
  withAccountSnapshot?<T>(
    actor: { readonly tenantId: string; readonly userId: string },
    accountId: string,
    read: (snapshot: FinancialAccountReadSnapshot) => Promise<T>,
  ): Promise<T>;
}

export type FinancialAccountReadSnapshot = {
  readonly account: FinancialAccountRef;
  readonly consolidated: boolean;
  readonly visibleYardIds: readonly string[];
  readonly readStatement: FinancialStatementReader["listStatement"];
  readonly sumEntries: () => ReturnType<FinancialEntryRepository["sumByAccount"]>;
};

// Leitor da Conta financeira (surrogate da FK composta): resolve nome/moeda/atividade/saldo de abertura da
// conta que recebe/paga. InMemory lê o repositório de Contas (mesmo singleton do Ω4-1); Prisma consulta
// financial_accounts dentro da RLS. undefined ⇒ conta inexistente para o tenant.
export type FinancialAccountRef = {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
  readonly isActive: boolean;
  readonly openingBalance: number;
};

/** B-J4 — marca, entre os pátios envolvidos de uma conta, a existência de lançamento antigo sem pátio. */
export const LEGACY_WITHOUT_YARD = "" as const;

/**
 * B-SEG-FINANCEIRO-PATIO (§4.1) — o alcance do ator sobre as CONTAS, resolvido numa consulta só (C-10). `reachable`
 * são as contas que servem a algum pátio dele; `consolidated` são as cujos vínculos E lançamentos ativos são todos de pátios dele (saldo de abertura
 * visível por inteiro). Para quem vê a organização, os dois conjuntos equivalem a todas as contas.
 */
export type AccountReach = {
  readonly organizationWide: boolean;
  readonly reachable: ReadonlySet<string>;
  readonly consolidated: ReadonlySet<string>;
};

/**
 * B-J4 (F1) — o que o serviço precisa saber de pátio. Só as fábricas de memória ficam sem esta porta (a memória não
 * tem pátio nem concessão persistida); a de produção sempre a injeta.
 */
export type FinancialPostingYard = { readonly id: string; readonly name: string };

export interface FinancialYardAccess {
  postingYards?(actor: { readonly tenantId: string; readonly userId: string }, accountId: string): Promise<readonly FinancialPostingYard[]>;
  resolveScope(actor: { readonly tenantId: string; readonly userId: string }): Promise<EffectiveUserAccessScope>;
  /** Pátio inexistente, de outra organização ou fora do alcance do ator: 404 yard_not_found, sempre igual. */
  assertUsable(actor: { readonly tenantId: string; readonly userId: string }, yardId: string): Promise<void>;
  linkedYardIds(tenantId: string, accountId: string): Promise<readonly string[]>;
  /** Vinculados à conta ∪ carimbados nos lançamentos ativos dela (LEGACY_WITHOUT_YARD quando há lançamento sem pátio). */
  involvedYardIds(tenantId: string, accountId: string): Promise<readonly string[]>;
  /** O alcance do ator sobre todas as contas do tenant (uma consulta só), para contas e resumo (§4.4-2, §4.5-1). */
  accountReach(actor: { readonly tenantId: string; readonly userId: string }): Promise<AccountReach>;
}

export interface AccountReader {
  findAccount(tenantId: string, accountId: string): Promise<FinancialAccountRef | undefined>;
}

export function entryNotFoundError(): FinancialEntryError {
  return new FinancialEntryError(404, "FINANCIAL_ENTRY_NOT_FOUND", "entry_not_found", "Financial entry was not found.");
}

export function accountNotFoundError(): FinancialEntryError {
  return new FinancialEntryError(404, "FINANCIAL_ACCOUNT_NOT_FOUND", "account_not_found", "Financial account was not found.");
}

/** B-J4 — pátio fora do alcance do ator, de outra organização ou inexistente: a mesma resposta. */
export function yardNotFoundError(): FinancialEntryError {
  return new FinancialEntryError(404, "FINANCIAL_ENTRY_NOT_FOUND", "yard_not_found", "Yard was not found.");
}

export function yardRequiredError(): FinancialEntryError {
  return new FinancialEntryError(400, "FINANCIAL_ENTRY_INVALID", "yard_id_required", "yard_id is required for a new financial entry.");
}

export function accountNotLinkedToYardError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "account_not_linked_to_yard", "The financial account is not linked to the yard.");
}

export function assertEntryYardLinked(linked: boolean): void {
  if (!linked) throw accountNotLinkedToYardError();
}

/** D-DONO-2212-CINCO, item 3: receber em dinheiro exige caixa; a saída e o estorno entram no caixa se houver um aberto. */
export function requiresOpenCashSession(direction: string, reversalOf?: string): boolean {
  return direction === "in" && reversalOf === undefined; // receber no balcao
}

export function cashSessionRequiredError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "cash_session_required",
    "Cash movements require an open cash session for this yard and account.",
  );
}

export function cashSessionClosedError(): FinancialEntryError {
  return new FinancialEntryError(
    409,
    "FINANCIAL_ENTRY_CONFLICT",
    "cash_session_closed",
    "This money was already counted in a closed cash session. Correct it with a reversal.",
  );
}

export function invalidAccountReferenceError(): FinancialEntryError {
  return new FinancialEntryError(
    400,
    "FINANCIAL_ENTRY_INVALID",
    "invalid_account_reference",
    "The referenced financial account does not exist for this tenant.",
  );
}

export function invalidFinancialCategoryReferenceError(): FinancialEntryError {
  return new FinancialEntryError(
    400,
    "FINANCIAL_ENTRY_INVALID",
    "invalid_financial_category_reference",
    "The referenced financial category is not an active, visible HISTORICO category for this tenant.",
  );
}

export function accountInactiveError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "account_inactive", "The referenced financial account is inactive.");
}

// B-GRV-FIN-DEADLOCK F2 (decisão do dono, 22/12) — conta desativada aceita DESFAZER, só com o motivo escrito.
export function undoReasonRequiredError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "undo_reason_required",
    "Undoing an entry of an inactive financial account requires a written reason.",
  );
}

export function currencyMismatchError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "currency_mismatch", "currency must match the account currency.");
}

export function periodClosedError(competencia: string): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "period_closed",
    `The financial period ${competencia} is closed for new entries.`,
  );
}

// Replay do MESMO pagamento (mesmo client_action_id do título) → 409 (rede do índice parcial de idempotência).
export function duplicatePaymentError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "duplicate_payment", "A payment with this client action id already exists for this title.");
}

// B-LEG-M04-03c (R6.4/R6.5) — colisão que NÃO é a repetição do mesmo ator/ação (outro ator, outro
// valor/conta/meio/data, lançamento antigo sem created_by, ou leitura de classificação falha/ausente).
// O conflito é OPACO: nunca `details` (não revela lançamento, ator nem organização do detentor).
export function clientActionConflictError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "client_action_conflict", "This client action id was already used with different data.");
}

// Estornar o MESMO lançamento 2× → 409 (idempotência por reversal_of).
export function alreadyReversedError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "already_reversed", "This financial entry has already been reversed.");
}

// B-O6R-02 F4 — fail-closed do estorno de LIQUIDAÇÃO: o restore GUARDADO do título casou 0 linhas
// (título soft-deletado com pagamento — buraco DIN-004 até a F6 fechar o DELETE — ou paid_amount
// insuficiente por estado legado). Commitar só a contrapartida recriaria o DIN-002 (caixa devolvido,
// título ainda pago) → a unidade INTEIRA desfaz. Inalcançável nos fluxos íntegros; decisão desta
// fatia reportada no fechamento (o plano não nomeava o erro deste ramo).
export function titleRestoreConflictError(): FinancialEntryError {
  return new FinancialEntryError(
    409,
    "FINANCIAL_ENTRY_CONFLICT",
    "title_restore_conflict",
    "The linked financial title could not be restored; the reversal was aborted.",
  );
}

// Ω4-4 pós-análise (A1/B1) — um lançamento que faz parte de um PAR de estorno (o original já estornado OU o
// próprio contra-lançamento) é IMUTÁVEL: deletá-lo ou re-estorná-lo desbalancearia o saldo (o outro lado do
// par continua ativo). Para desfazer, estorna-se o par inteiro por um novo ajuste, nunca por delete.
export function reversalPairImmutableError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "reversal_pair_immutable", "An entry that is part of a reversal pair cannot be deleted or reversed.");
}

// B-O6R-02 ciclo 2 · C1 (Ω6R-DIN-010, reabre Ω6R-DIN-002) — LANÇAMENTO DE LIQUIDAÇÃO NÃO SE APAGA.
//
// A REGRA, que o `reversal_pair_immutable` acima já praticava e este erro estende: **lançamento
// vinculado a um agregado só se desfaz pelo fluxo do agregado**. O `delete` apagava o lançamento com
// `title_id` e o título ficava com `paid_amount` intacto — o caixa voltava, o título seguia quitado
// (o impacto declarado do DIN-002, agora pela outra porta), e o título resultante ainda ficava SEM
// ROTA DE SAÍDA, porque o CAS de softDelete do título exige `paid_amount = 0`.
//
// A cura NÃO é ensinar o `delete` a devolver: seria uma SEGUNDA semântica de desfazer (a classe do
// DIN-011), e apagaria o movimento sem contrapartida — o razão perderia a história (§2.8). O `reverse`
// já é a ÚNICA porta que devolve com contrapartida e trilha, na mesma unidade. Aqui só se RECUSA, e a
// mensagem aponta o remédio.
//
// Livre de corrida POR CONSTRUÇÃO: `title_id` é fixado no NASCIMENTO (payTitle cria o lançamento já
// com ele) e nenhuma API o muta depois — o pre-check no serviço lê um vínculo que ninguém move.
export function settlementEntryImmutableError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "settlement_entry_immutable",
    "A settlement entry cannot be deleted; reverse it instead so the payment returns to the title.",
  );
}

// B-O6R-02 ciclo 2 · C2 (Ω6R-DIN-011) — MOVIMENTO DE CHEQUE SÓ SE DESFAZ PELA MÁQUINA DO CHEQUE.
//
// Medido pela junta: cheque de +100 compensado → `reverse` do lançamento de compensação ACEITO → o
// cheque continuava `cleared` → `bounce` legal postava o contra-lançamento. Saldo: clear=100,
// reverse=0, bounce=−100. **200 devolvidos num cheque de 100**, com o estado do cheque divergindo do
// razão. Duas portas desfaziam o mesmo dinheiro e não se falavam.
//
// Vale para as DUAS pontas do vínculo (`cleared_entry_id` e `bounce_entry_id`) e para as DUAS
// operações da superfície de lançamentos (`delete` e `reverse`): desfazer um movimento de cheque é
// exclusividade do `bounce`, que posta um contra-lançamento NOVO — preservando a conciliação do
// lançamento compensado e a história no razão.
export function chequeEntryImmutableError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "cheque_entry_immutable",
    "An entry linked to a cheque cannot be deleted or reversed; use the cheque bounce flow instead.",
  );
}

// B-GRV-ESTORNO-QUITACAO — QUITAÇÃO DO PÁTIO NÃO SE DESFAZ PELO FINANCEIRO. Medido: o estorno era aceito, o caixa
// devolvia o dinheiro, o título reabria e a custódia seguia quitada, com a saída do veículo liberada. Vale nas duas
// rotas e para qualquer papel; a mensagem não aponta outra porta porque ainda não existe.
export function yardSettlementEntryImmutableError(): FinancialEntryError {
  return new FinancialEntryError(
    422,
    "FINANCIAL_ENTRY_UNPROCESSABLE",
    "yard_settlement_entry_immutable",
    "An entry created by a yard settlement cannot be deleted or reversed from the financial module.",
  );
}

export function cashOutEntryImmutableError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "cash_out_entry_immutable", "Estorne este lançamento pelo próprio caixa.");
}

export function cashOutReverseBlockedError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "cash_out_reverse_use_cashier", "Estorne este lançamento pelo próprio caixa.");
}

export function cashDrawerInsufficientError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "cash_drawer_insufficient", "Saldo insuficiente no caixa para esta operação.");
}

export function cashOutReasonInvalidError(): FinancialEntryError {
  return new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "cash_out_reason_invalid", "A cash-out reversal requires a reason of 3 to 500 characters.");
}

// B-SAN3-12a (§4.6) — o estado de conciliação mudou entre a leitura do cliente e a gravação (CAS de 0 linhas).
export function reconciliationStaleError(): FinancialEntryError {
  return new FinancialEntryError(
    409,
    "FINANCIAL_ENTRY_CONFLICT",
    "reconciliation_stale",
    "The reconciliation state changed since it was read; reload the entry and retry.",
  );
}

const STANDARD_PAYMENT_METHODS = new Set<string>(FINANCIAL_ENTRY_PAYMENT_METHODS);

export class InMemoryFinancialEntryRepository implements FinancialEntryRepository, FinancialEntryAggregateReader, FinancialEntryReplayReader, FinancialStatementReader {
  private readonly entries = new Map<string, FinancialEntry>();

  constructor(private readonly hasLinkedYard: (tenantId: string, accountId: string, yardId: string) => boolean = () => false) {}

  async create(input: CreateFinancialEntryInput): Promise<FinancialEntry> {
    // A consulta e a gravação são síncronas para que o PUT não possa intercalar outra edição.
    // G-03 (D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA): a correção de lançamento existente (undo —
    // contrapartida de estorno/devolução) usa a conta e o pátio do ORIGINAL e não exige vínculo
    // atual; dinheiro novo (sem undo) segue exigindo. Espelho do repositório prisma.
    if (input.yardId !== undefined && !input.undo) {
      assertEntryYardLinked(this.hasLinkedYard(input.tenantId, input.accountId.toLowerCase(), input.yardId.toLowerCase()));
    }
    // SIMULA o índice PARCIAL do Postgres (unique (tenant_id, title_id, client_action_id) WHERE
    // client_action_id IS NOT NULL AND deleted_at IS NULL): rejeita um replay do mesmo pagamento. NULLs são
    // distintos no índice → só vale para liquidação (title_id preenchido); avulso (title_id NULL) não colide.
    if (input.clientActionId != null && input.titleId != null && this.findActiveByClientAction(input.tenantId, input.titleId, input.clientActionId)) {
      throw duplicatePaymentError();
    }
    // B-GRV-AVULSO-REENVIO — SIMULA também o novo índice parcial unique (tenant_id, client_action_id)
    // WHERE title_id IS NULL. Conferência SÍNCRONA: nada pode entrar entre ela e a gravação abaixo.
    if (input.clientActionId != null && input.titleId == null && this.findActiveLoose(input.tenantId, input.clientActionId) !== undefined) {
      throw duplicatePaymentError();
    }

    const now = new Date();
    const { reserved, undo: _undo, ...fields } = input;
    const entry: FinancialEntry = {
      ...fields,
      cashSessionId: reserved?.cashSessionId,
      id: randomUUID(),
      titleId: input.titleId,
      category: input.category,
      description: input.description,
      reversalOf: input.reversalOf,
      // reconciled nasce SEMPRE false (conciliação é Ω4-5).
      reconciled: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: undefined,
    };
    this.entries.set(entry.id, entry);
    return entry;
  }

  async hasAnyEntries(tenantId: string, accountId: string): Promise<boolean> {
    return [...this.entries.values()].some((entry) => entry.tenantId === tenantId && entry.accountId === accountId);
  }

  async list(input: ListFinancialEntryInput): Promise<ListFinancialEntryResult> {
    const { paymentMethod } = input;
    const filtered = this.sorted()
      .filter((entry) => entry.tenantId === input.tenantId)
      .filter((entry) => (input.includeDeleted ? true : entry.deletedAt == null))
      .filter((entry) => input.accountId === undefined || entry.accountId === input.accountId)
      .filter((entry) => isInYards(entry, input.yardIds))
      .filter((entry) => input.direction === undefined || entry.direction === input.direction)
      .filter((entry) => input.category === undefined || entry.category === input.category)
      .filter((entry) => {
        if (paymentMethod === undefined) return true;
        return paymentMethod === "other"
          ? !STANDARD_PAYMENT_METHODS.has(entry.paymentMethod)
          : entry.paymentMethod === paymentMethod;
      })
      .filter((entry) => input.reconciled === undefined || entry.reconciled === input.reconciled)
      .filter((entry) => input.divergenceType === undefined || entry.divergenceType === input.divergenceType)
      .filter((entry) => input.occurredFrom === undefined || entry.occurredAt.getTime() >= input.occurredFrom.getTime())
      .filter((entry) => input.occurredTo === undefined || entry.occurredAt.getTime() <= input.occurredTo.getTime());

    const reversed = new Set(
      [...this.entries.values()]
        .filter((entry) => entry.tenantId === input.tenantId && entry.deletedAt == null)
        .map((entry) => entry.reversalOf),
    );
    return {
      items: filtered
        .slice(input.offset, input.offset + input.limit)
        .map((entry) => ({ ...entry, reversed: reversed.has(entry.id) })),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    const entry = this.entries.get(financialEntryId);
    return entry?.tenantId === tenantId ? entry : undefined;
  }

  async update(input: UpdateFinancialEntryInput): Promise<FinancialEntry | undefined> {
    const current = await this.findById(input.tenantId, input.financialEntryId);
    // PATCH em lançamento deletado → trata como inexistente (→404), simétrico ao re-delete.
    if (!current || current.deletedAt != null) return undefined;

    const updated: FinancialEntry = {
      ...current,
      ...definedFields({
        category: input.category,
        description: input.description,
        updatedBy: input.updatedBy,
      }),
      updatedAt: new Date(),
    };
    this.entries.set(updated.id, updated);
    return updated;
  }

  async softDelete(tenantId: string, financialEntryId: string, deletedBy?: string): Promise<FinancialEntry | undefined> {
    const current = await this.findById(tenantId, financialEntryId);
    if (!current || current.deletedAt != null) return undefined;

    const removed: FinancialEntry = {
      ...current,
      ...(deletedBy !== undefined ? { updatedBy: deletedBy } : {}),
      updatedAt: new Date(),
      deletedAt: new Date(),
    };
    this.entries.set(removed.id, removed);
    return removed;
  }

  async reconcile(input: ReconcileFinancialEntryInput): Promise<FinancialEntry | undefined> {
    // B-SAN3-12a (§4.6) — check-and-set SÍNCRONO (nenhum await entre ler e gravar), como o CAS do cheque.
    const found = this.entries.get(input.financialEntryId);
    const current = found?.tenantId === input.tenantId ? found : undefined;
    // reconcile em lançamento deletado → inexistente (→404), simétrico a update/softDelete.
    if (!current || current.deletedAt != null) return undefined;
    // CAS por ESTADO LÓGICO: o par (reconciled, reconciledAt) tem de ser o que o cliente leu.
    if (current.reconciled !== input.expectedReconciled) return undefined;
    if ((current.reconciledAt?.getTime() ?? null) !== (input.expectedReconciledAt?.getTime() ?? null)) return undefined;

    const updated: FinancialEntry = {
      ...current,
      reconciled: input.reconciled,
      // undefined (não null) para os opcionais quando limpo → some do objeto/DTO como os demais optionals.
      divergenceType: input.divergenceType ?? undefined,
      reconciliationRef: input.reconciliationRef ?? undefined,
      reconciledAt: input.reconciledAt ?? undefined,
      reconciledBy: input.reconciledBy ?? undefined,
      ...(input.updatedBy !== undefined ? { updatedBy: input.updatedBy } : {}),
      updatedAt: new Date(),
    };
    this.entries.set(updated.id, updated);
    return updated;
  }

  async findActiveReversalOf(tenantId: string, originalEntryId: string): Promise<FinancialEntry | undefined> {
    return [...this.entries.values()].find(
      (entry) => entry.tenantId === tenantId && entry.reversalOf === originalEntryId && entry.deletedAt == null,
    );
  }

  // B-GRV-ESTORNO-QUITACAO — importação na hora do uso (idioma de `cheque-link-reader.ts`): o módulo de cobrança
  // importa o financeiro, e um import estático fecharia ciclo. É o MESMO depósito que a quitação grava.
  async hasYardSettlement(tenantId: string, entryId: string): Promise<boolean> {
    const { getMemoryManualSettlementStoreForTests } = await import("../charging/charge.repository.js");
    const { getMemoryAuctionAccountingStoreForTests } = await import("../auction/auction-accounting.memory.js");
    return getMemoryManualSettlementStoreForTests().hasEntry(tenantId, entryId) || getMemoryAuctionAccountingStoreForTests().hasEntry(tenantId, entryId);
  }

  // B-O6R-02 F4 — no InMemory a leitura travada é o próprio findById (mutex por tenant do runner de
  // memória serializa a unidade; não há tupla mudando por baixo).
  async findByIdForUpdate(tenantId: string, financialEntryId: string): Promise<FinancialEntry | undefined> {
    return this.findById(tenantId, financialEntryId);
  }

  // Ω4-6 — leitura ESTREITA por competência (lançamentos ATIVOS do tenant) que alimenta o snapshot de
  // fechamento. tenant_id filtrado EXPLICITAMENTE (g/ataque).
  async findByCompetencia(tenantId: string, competencia: string): Promise<FinancialEntry[]> {
    return [...this.entries.values()].filter(
      (entry) => entry.tenantId === tenantId && entry.competencia === competencia && entry.deletedAt == null,
    );
  }

  async sumByAccount(tenantId: string, accountId: string): Promise<{ readonly inflow: number; readonly outflow: number }> {
    let inflow = 0;
    let outflow = 0;
    for (const entry of this.entries.values()) {
      if (entry.tenantId !== tenantId || entry.accountId !== accountId || entry.deletedAt != null) continue;
      if (entry.direction === "in") inflow += Math.round(entry.amount * 100);
      else if (entry.direction === "out") outflow += Math.round(entry.amount * 100);
    }
    return { inflow: inflow / 100, outflow: outflow / 100 };
  }

  // B-SAN3-12a (§4.5) — buckets no FUSO DO NEGÓCIO: mês = `competencia` (derivada no fuso ao gravar), dia =
  // deriveBusinessDate(occurred_at). Filtro de datas = datas civis do negócio, inclusivas. Só lançamentos ATIVOS.
  async aggregate(input: AggregateFinancialEntryInput) {
    const buckets = new Map<string, { bucket: string | null; currency: string; count: number; inflow: number; outflow: number }>();
    for (const entry of this.entries.values()) {
      if (entry.tenantId !== input.tenantId || entry.deletedAt != null) continue;
      if (input.accountId !== undefined && entry.accountId !== input.accountId) continue;
      if (!isInYards(entry, input.yardIds)) continue;
      if (input.direction !== undefined && entry.direction !== input.direction) continue;
      if (input.reconciled !== undefined && entry.reconciled !== input.reconciled) continue;
      if (input.divergenceType !== undefined && entry.divergenceType !== input.divergenceType) continue;
      const day = deriveBusinessDate(entry.occurredAt);
      if (input.fromDate !== undefined && day < input.fromDate) continue;
      if (input.toDate !== undefined && day > input.toDate) continue;
      const period = input.groupBy === "none" ? null : input.groupBy === "month" ? entry.competencia : day;
      const key = JSON.stringify([period, entry.currency]);
      const bucket = buckets.get(key) ?? { bucket: period, currency: entry.currency, count: 0, inflow: 0, outflow: 0 };
      bucket.count += 1;
      // Soma em centavos inteiros, como o DECIMAL do banco: somar reais em ponto flutuante perde centavo.
      const cents = Math.round(entry.amount * 100);
      if (entry.direction === "in") bucket.inflow += cents;
      else if (entry.direction === "out") bucket.outflow += cents;
      buckets.set(key, bucket);
    }
    return [...buckets.values()]
      .sort((left, right) => (left.bucket ?? "").localeCompare(right.bucket ?? "") || left.currency.localeCompare(right.currency))
      .map(({ bucket, currency, count, inflow, outflow }) => ({ ...toAggregateItem(bucket, count, inflow / 100, outflow / 100), currency }));
  }

  // B-LEG-M04-04 F1 (A2) — extrato com saldo corrente por linha. UMA passada cronológica (occurred_at ASC,
  // id ASC) calcula o acumulado sobre TODOS os ativos; os filtros decidem SÓ quais linhas voltam e os
  // totais, e a paginação é aplicada no fim. Centavos por entrada: Math.round(roundMoney(amount) * 100) —
  // componentes arredondados ANTES de somar (R1/R2, paridade com balance()).
  async listStatement(input: FinancialStatementInput, openingBalanceCents: number): Promise<FinancialStatementPage> {
    const centsOf = (amount: number): number => Math.round(roundMoney(amount) * 100);
    const signedOf = (entry: FinancialEntry): number => (entry.direction === "in" ? centsOf(entry.amount) : -centsOf(entry.amount));

    const chronological = [...this.entries.values()]
      .filter(
        (entry) => entry.tenantId === input.tenantId && entry.accountId === input.accountId && entry.deletedAt == null,
      )
      .sort(
        (left, right) =>
          left.occurredAt.getTime() - right.occurredAt.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      );

    let running = openingBalanceCents;
    const withSaldo: FinancialStatementItem[] = chronological.map((entry) => {
      running += signedOf(entry);
      return { entry, saldoCorrenteCents: running };
    });
    const accountBalanceCents = running;

    // Saldo imediatamente antes do limite inferior da janela: opening + Σsigned dos ativos com data civil
    // < from (monotônico na ordem cronológica → break no primeiro ≥ from é seguro). Sem `from` = opening.
    let boundaryBalanceCents = openingBalanceCents;
    if (input.from !== undefined) {
      for (const item of withSaldo) {
        if (deriveBusinessDate(item.entry.occurredAt) >= input.from) break;
        boundaryBalanceCents = item.saldoCorrenteCents;
      }
    }

    const filtered = withSaldo.filter((item) => {
      const entry = item.entry;
      if (!isInYards(entry, input.yardIds)) return false;
      if (input.direction !== undefined && entry.direction !== input.direction) return false;
      if (input.reconciled !== undefined && entry.reconciled !== input.reconciled) return false;
      if (input.divergenceType !== undefined && entry.divergenceType !== input.divergenceType) return false;
      if (input.paymentMethod !== undefined && entry.paymentMethod !== input.paymentMethod) return false;
      if (input.category !== undefined && entry.category !== input.category) return false;
      const day = deriveBusinessDate(entry.occurredAt);
      if (input.from !== undefined && day < input.from) return false;
      if (input.to !== undefined && day > input.to) return false;
      return true;
    });

    const total = filtered.length;
    let inflowCents = 0;
    let outflowCents = 0;
    for (const item of filtered) {
      if (item.entry.direction === "in") inflowCents += centsOf(item.entry.amount);
      else outflowCents += centsOf(item.entry.amount);
    }

    const ordered = input.ordering === "desc" ? [...filtered].reverse() : filtered;
    return {
      revision: input.print ? undefined : createHash("sha256")
        .update(JSON.stringify(chronological.filter((entry) => isInYards(entry, input.yardIds)))).digest("hex"),
      items: ordered.slice(input.offset, input.offset + input.limit),
      totals: { inflowCents, outflowCents, netCents: inflowCents - outflowCents, count: total },
      total,
      accountBalanceCents,
      boundaryBalanceCents,
    };
  }

  reset(): void {
    this.entries.clear();
  }

  // B-O6R-02 — par snapshot/restore do UNDO-LOG do runner de memória (financial-uow). Dublê honesto:
  // NÃO é evidência de atomicidade (a prova real é a suíte -db contra Postgres); existe só para o
  // rollback dos fluxos multi-write manter as provas de memória vivas. Escopo por tenant, cópia rasa
  // por linha (as linhas são tratadas como imutáveis pelos writers InMemory — sempre `set` de objeto novo).
  snapshotTenantForUow(tenantId: string): FinancialEntry[] {
    return [...this.entries.values()].filter((entry) => entry.tenantId === tenantId).map((entry) => ({ ...entry }));
  }

  restoreTenantForUow(tenantId: string, rows: readonly FinancialEntry[]): void {
    for (const [id, entry] of [...this.entries]) {
      if (entry.tenantId === tenantId) this.entries.delete(id);
    }
    for (const row of rows) this.entries.set(row.id, { ...row });
  }

  // B-LEG-M04-03c (R6.2) — o leitor devolve o LANÇAMENTO (o privado abaixo devolve booleano), com o
  // MESMO filtro: organização + título + chave + lançamento ativo. Nunca atravessa organização.
  async findActiveEntryByTitleAndClientActionId(
    tenantId: string,
    titleId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    return [...this.entries.values()].find(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.titleId === titleId &&
        entry.clientActionId === clientActionId &&
        entry.deletedAt == null,
    );
  }

  // B-GRV-AVULSO-REENVIO — o detentor do avulso (title_id NULL) pela chave, com o MESMO filtro do
  // índice parcial: organização + avulso + chave + ativo. Nunca atravessa organização.
  async findActiveLooseEntryByClientActionId(
    tenantId: string,
    clientActionId: string,
  ): Promise<FinancialEntry | undefined> {
    return this.findActiveLoose(tenantId, clientActionId);
  }

  private findActiveLoose(tenantId: string, clientActionId: string): FinancialEntry | undefined {
    return [...this.entries.values()].find(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.titleId == null &&
        entry.clientActionId === clientActionId &&
        entry.deletedAt == null,
    );
  }

  private findActiveByClientAction(tenantId: string, titleId: string, clientActionId: string): boolean {
    return [...this.entries.values()].some(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.titleId === titleId &&
        entry.clientActionId === clientActionId &&
        entry.deletedAt == null,
    );
  }

  private sorted(): FinancialEntry[] {
    // Extrato ordenado por occurred_at desc, desempate por id: paginação determinística e paridade com o
    // Postgres (que sem desempate devolve ordem arbitrária). Espelha o InMemory dos vizinhos Ω4.
    return [...this.entries.values()].sort(
      (left, right) =>
        right.occurredAt.getTime() - left.occurredAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0),
    );
  }
}

// B-J4 — sem recorte passa tudo; com recorte, lançamento sem pátio nunca passa.
function isInYards(entry: FinancialEntry, yardIds: readonly string[] | undefined): boolean {
  return yardIds === undefined || (entry.yardId !== undefined && yardIds.includes(entry.yardId));
}

// Arredonda os componentes ANTES e deriva o líquido deles (paridade com balance(): in − out == net, sem drift).
export function toAggregateItem(bucket: string | null, count: number, inflow: number, outflow: number): FinancialEntryAggregateItem {
  const roundedIn = roundMoney(inflow);
  const roundedOut = roundMoney(outflow);
  return { bucket, count, inflow: roundedIn, outflow: roundedOut, net: roundMoney(roundedIn - roundedOut) };
}

/** B-GRV-FIN-DEADLOCK — o banco desfez a gravação por conflito em todas as tentativas (`runLedgerWrite`). */
export function ledgerConflictError(): FinancialEntryError {
  return new FinancialEntryError(409, "FINANCIAL_ENTRY_CONFLICT", "ledger_conflict_retry", "Outra pessoa movimentou este título ou esta conta ao mesmo tempo. Nada foi gravado; tente de novo.");
}

/** B-GRV-AVULSO-REENVIO — falha sem resposta de negócio num avulso COM chave: 500 ("não deu para confirmar"), e o reenvio da mesma chave resolve. */
export function ledgerWriteFailureError(): FinancialEntryError {
  return new FinancialEntryError(500, "INTERNAL_SERVER_ERROR", "unknown_error", "Unexpected error.");
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
