import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import { getMemoryChequeRepositoryForTests, resetChequeRuntimeForTests } from "../src/modules/cheques/index.js";
import {
  getMemoryFinancialEntryRepositoryForTests,
  getMemoryFinancialAbatementRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
} from "../src/modules/financial-entries/index.js";
import {
  getMemoryFinancialPeriodCloseRepositoryForTests,
  getMemoryFinancialTitleChangeRepositoryForTests,
  getMemoryFinancialTitleLaunchRepositoryForTests,
  getMemoryFinancialTitleRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/index.js";
import {
  getMemoryWorkOrderFinancialRepositoryForTests,
  resetWorkOrderFinancialRuntimeForTests,
} from "../src/modules/work-order-financials/work-order-financial.service.js";
import {
  CHEQUE_REPO_KIND,
  ABATEMENT_REPO_KIND,
  ENTRY_REPO_KIND,
  LAUNCH_REPO_KIND,
  TITLE_CHANGE_REPO_KIND,
  TITLE_REPO_KIND,
  WORK_ORDER_ITEM_REPO_KIND,
  createMemoryFinancialUnitOfWork,
  resetFinancialUowRuntimeForTests,
  type FinancialUowContext,
  type UowMemberKind,
} from "../src/modules/financial-uow/index.js";

// -----------------------------------------------------------------------------------------------
// B-O6R-02 ciclo 3 · C3 (P7) — A CLASSIFICAÇÃO JULGADA POR EXECUÇÃO.
//
// O ataque do ciclo 2, medido pela junta: transformar dois mutadores journaled em DELEGAÇÃO PURA
// (inclusive `restorePaymentGuarded`) deixava a suíte **203/203 VERDE**. O journal do runner de
// memória prometia rollback e não tinha quem o cobrasse; a única "verificação" era o comentário
// dizendo que a lista se conferia lendo o arquivo.
//
// Este harness cobra. O mecanismo é UM SÓ para os dois kinds, e é o próprio contrato da unidade:
//
//   invoca o membro DENTRO de uma unidade que ABORTA depois
//     -> `write` journaled : o rollback devolve a before-image  -> estado IDÊNTICO -> verde
//     -> `write` sem journal: a mutação sobrevive ao aborto      -> estado DIFERENTE -> VERMELHO
//     -> `read` de verdade : nada mudou para desfazer            -> estado IDÊNTICO -> verde
//     -> `read` que MUTA   : ninguém journalou, a mutação fica   -> estado DIFERENTE -> VERMELHO
//
// O estado é o snapshot dos TRÊS repositórios (`snapshotTenantForUow`, que os três expõem).
//
// EXAUSTIVIDADE HERDADA DO COMPILADOR: o harness itera OS MAPAS de `src/`, não uma lista própria.
// Membro novo entra pelo `satisfies` (TS1360 se faltar) e, chegando aqui sem fixture, o caso
// FALHA — fail-closed em runtime. Um harness com lista própria seria a terceira lista manual do
// bloco, e listas manuais que precisam concordar são o defeito que este ciclo existe para fechar.
// -----------------------------------------------------------------------------------------------

const TENANT = "00000000-0000-4000-8000-0000000000c3";
const OUTRO_TENANT = "00000000-0000-4000-8000-0000000000c4";
const ATOR = "00000000-0000-4000-8000-0000000000ab";

/** Sinal de aborto da unidade: erro próprio, para não confundir com falha real do membro. */
class AbortUnitOfWork extends Error {
  constructor() {
    super("aborto deliberado do harness P7");
  }
}

type Seed = {
  readonly titleId: string;
  readonly entryId: string;
  readonly chequeId: string;
  readonly accountId: string;
  // B-O6R-02 ciclo 4 · C3 (P7-v2) — ids que as fixtures de LEITURA precisam para PROVAR VIDA (retorno
  // não-vazio). As PREPARES semeiam o estado casado (título por OS/fonte, estorno, cheque vinculado).
  readonly workOrderId: string;
  readonly sourceId: string;
  // B-SAN3-02 (D4) — um item ATIVO e NÃO faturado, com client_action_id, na OS `workOrderId`.
  readonly itemId: string;
  readonly itemClientActionId: string;
  // B-LEG-M04-02b — o 5º repositório (lançamentos) e as leituras novas de título precisam de estado
  // casado para PROVAR VIDA: um lançamento reivindicado, a parcela ligada a ele e a chave legada.
  readonly launchId: string;
  readonly launchClientActionId: string;
  readonly legacyClientActionId: string;
};

function repos() {
  return {
    titles: getMemoryFinancialTitleRepositoryForTests(),
    entries: getMemoryFinancialEntryRepositoryForTests(),
    abatements: getMemoryFinancialAbatementRepositoryForTests(),
    cheques: getMemoryChequeRepositoryForTests(),
    workOrderItems: getMemoryWorkOrderFinancialRepositoryForTests(),
    periodCloses: getMemoryFinancialPeriodCloseRepositoryForTests(),
    launches: getMemoryFinancialTitleLaunchRepositoryForTests(),
    titleChanges: getMemoryFinancialTitleChangeRepositoryForTests(),
  };
}

function resetAll(): void {
  resetChequeRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetWorkOrderFinancialRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

/** O estado observável do tenant nos repositórios da unidade — a grandeza que o aborto tem de preservar. */
function snapshotAll(tenantId: string): string {
  const { titles, entries, abatements, cheques, workOrderItems, launches, titleChanges } = repos();
  const stable = (rows: readonly { id: string }[]) =>
    [...rows].sort((a, b) => a.id.localeCompare(b.id)).map((row) => JSON.parse(JSON.stringify(row)));
  return JSON.stringify({
    titles: stable(titles.snapshotTenantForUow(tenantId)),
    entries: stable(entries.snapshotTenantForUow(tenantId)),
    abatements: stable(abatements.snapshotTenantForUow(tenantId)),
    cheques: stable(cheques.snapshotTenantForUow(tenantId)),
    workOrderItems: stable(workOrderItems.snapshotTenantForUow(tenantId)),
    launches: stable(launches.snapshotTenantForUow(tenantId)),
    titleChanges: stable(titleChanges.snapshotTenantForUow(tenantId)),
  });
}

/** Fixture comum: uma linha viva em cada repositório, para os membros terem em que mexer. */
async function seed(): Promise<Seed> {
  const { titles, entries, cheques } = repos();
  const accountId = randomUUID();
  const title = await titles.create({
    tenantId: TENANT,
    direction: "receivable",
    partyType: "customer",
    partyName: "Cliente P7",
    amount: 500,
    currency: "BRL",
    issueDate: new Date("2026-08-01T12:00:00.000Z"),
    dueDate: new Date("2026-09-01T12:00:00.000Z"),
    status: "open",
    competencia: "2026-08",
    accountId,
    createdBy: ATOR,
    updatedBy: ATOR,
  });
  const entry = await entries.create({
    tenantId: TENANT,
    accountId,
    direction: "in",
    amount: 100,
    currency: "BRL",
    paymentMethod: "pix",
    occurredAt: new Date("2026-08-02T12:00:00.000Z"),
    competencia: "2026-08",
    createdBy: ATOR,
    updatedBy: ATOR,
  });
  const cheque = await cheques.create({
    tenantId: TENANT,
    accountId,
    direction: "received",
    chequeNumber: "000P7",
    bank: "Banco P7",
    amount: 300,
    currency: "BRL",
    createdBy: ATOR,
    updatedBy: ATOR,
  });
  const workOrderId = randomUUID();
  const itemClientActionId = `p7-${randomUUID()}`;
  const item = await repos().workOrderItems.create({
    tenantId: TENANT,
    workOrderId,
    description: "Item P7",
    quantity: 1,
    unitAmount: 80,
    totalAmount: 80,
    currency: "BRL",
    source: "manual",
    clientActionId: itemClientActionId,
    createdBy: ATOR,
    updatedBy: ATOR,
  });
  // B-LEG-M04-02b — estado casado dos lançamentos e das leituras novas de título, semeado FORA da
  // unidade (como as PREPARES de leitura): um lançamento reivindicado pelo ator, a parcela 1/1 ligada
  // a ele com documento numérico, e a chave legada no título (janela E1-3).
  const launchClientActionId = `p7-launch-${randomUUID()}`;
  const launch = await repos().launches.claim({
    tenantId: TENANT,
    direction: "receivable",
    installmentsCount: 1,
    totalAmount: 42,
    currency: "BRL",
    clientActionId: launchClientActionId,
    requestFingerprint: "0".repeat(64),
    createdBy: ATOR,
  });
  assert.ok(launch, "a reivindicação do lançamento na fixture tem de criar a linha");
  const legacyClientActionId = `p7-legacy-${randomUUID()}`;
  await titles.create({
    tenantId: TENANT,
    direction: "receivable",
    partyType: "customer",
    partyName: "Parcela P7",
    document: "1234",
    amount: 42,
    currency: "BRL",
    issueDate: new Date("2026-08-01T12:00:00.000Z"),
    dueDate: new Date("2026-09-01T12:00:00.000Z"),
    status: "open",
    competencia: "2026-08",
    launchId: launch.id,
    installmentNumber: 1,
    installmentTotal: 1,
    clientActionId: legacyClientActionId,
    createdBy: ATOR,
    updatedBy: ATOR,
  });
  return {
    titleId: title.id,
    entryId: entry.id,
    chequeId: cheque.id,
    accountId,
    workOrderId,
    sourceId: randomUUID(),
    itemId: item.id,
    itemClientActionId,
    launchId: launch.id,
    launchClientActionId,
    legacyClientActionId,
  };
}

type Invoke = (ctx: FinancialUowContext, s: Seed) => Promise<unknown>;

/**
 * PRÉ-CONDIÇÃO FORA DA UNIDADE — e este detalhe é a diferença entre o harness provar algo e se
 * enganar. Alguns membros só são invocáveis a partir de um estado (não se estorna pagamento que não
 * foi feito; não se vincula lançamento a cheque que não compensou). Construir esse estado DENTRO da
 * unidade, com outro membro journaled, MASCARA o membro sob teste: o journal já guardou a
 * before-image daquela linha por causa do irmão, e o rollback a devolve mesmo que o membro sob teste
 * não journale nada. O drill D19a pegou exatamente isso na primeira versão deste arquivo.
 *
 * Por isso a pré-condição roda no repositório BASE, ANTES do snapshot: dentro da unidade, cada
 * membro é o ÚNICO a tocar a linha dele.
 */
const PREPARES: Record<string, (s: Seed) => Promise<void>> = {
  "abatements.findActiveBySettlementEntry": async (s) => {
    await repos().abatements.create({ tenantId: TENANT, titleId: s.titleId, settlementEntryId: s.entryId, amount: 1, reason: "P7", createdBy: ATOR });
  },
  "abatements.findActiveByTitle": async (s) => {
    await repos().abatements.create({ tenantId: TENANT, titleId: s.titleId, settlementEntryId: s.entryId, amount: 1, reason: "P7", createdBy: ATOR });
  },
  "titles.restorePaymentGuarded": async (s) => {
    await repos().titles.applyPaymentGuarded({ tenantId: TENANT, financialTitleId: s.titleId, amount: 100 });
  },
  // B-LEG-M04-02c (§3.8) — PROVA DE VIDA da leitura do histórico: uma linha de `launched` semeada
  // FORA da unidade (base repo, antes do snapshot), para `listByTitle` devolver algo real.
  "titleChanges.listByTitle": async (s) => {
    await repos().titleChanges.record({
      tenantId: TENANT,
      titleId: s.titleId,
      kind: "launched",
      changes: { amount: 500, dueDate: "2026-09-01T12:00:00.000Z" },
      actorUserId: ATOR,
    });
  },
  "cheques.attachClearingEntry": async (s) => {
    const { cheques } = repos();
    await cheques.transition({ tenantId: TENANT, chequeId: s.chequeId, fromStatus: "registered", toStatus: "deposited" });
    await cheques.transition({ tenantId: TENANT, chequeId: s.chequeId, fromStatus: "deposited", toStatus: "cleared" });
  },
  "cheques.attachBounceEntry": async (s) => {
    const { cheques } = repos();
    await cheques.transition({ tenantId: TENANT, chequeId: s.chequeId, fromStatus: "registered", toStatus: "deposited" });
    await cheques.transition({ tenantId: TENANT, chequeId: s.chequeId, fromStatus: "deposited", toStatus: "bounced" });
  },
  // B-O6R-02 ciclo 4 · C3 (P7-v2) — PROVA DE VIDA das LEITURAS: no ciclo 3 estas quatro fixtures
  // consultavam ids aleatórios e devolviam VAZIO. Um read que sempre devolve vazio prova apenas que a
  // função não estourou — não que ela LEU o que devia. Aqui o estado casado é semeado FORA da unidade
  // (base repo, antes do snapshot; leitura não muta, então não há máscara), e a fixture assere o
  // retorno NÃO-VAZIO (READ_RETURN_NONEMPTY).
  "titles.findActiveByWorkOrder": async (s) => {
    await repos().titles.create({
      tenantId: TENANT,
      direction: "receivable",
      partyType: "customer",
      partyName: "OS P7",
      amount: 42,
      currency: "BRL",
      issueDate: new Date("2026-08-01T12:00:00.000Z"),
      dueDate: new Date("2026-09-01T12:00:00.000Z"),
      status: "open",
      competencia: "2026-08",
      workOrderId: s.workOrderId,
      createdBy: ATOR,
      updatedBy: ATOR,
    });
  },
  "titles.findActiveBySource": async (s) => {
    await repos().titles.create({
      tenantId: TENANT,
      direction: "payable",
      partyType: "supplier",
      partyName: "Fonte P7",
      amount: 42,
      currency: "BRL",
      issueDate: new Date("2026-08-01T12:00:00.000Z"),
      dueDate: new Date("2026-09-01T12:00:00.000Z"),
      status: "open",
      competencia: "2026-08",
      sourceType: "fuel",
      sourceId: s.sourceId,
      createdBy: ATOR,
      updatedBy: ATOR,
    });
  },
  "entries.findActiveReversalOf": async (s) => {
    await repos().entries.create({
      tenantId: TENANT,
      accountId: s.accountId,
      direction: "out",
      amount: 100,
      currency: "BRL",
      paymentMethod: "pix",
      occurredAt: new Date("2026-08-02T12:00:00.000Z"),
      competencia: "2026-08",
      reversalOf: s.entryId,
      createdBy: ATOR,
      updatedBy: ATOR,
    });
  },
  // B-GRV-ESTORNO-QUITACAO — o recibo da quitação do pátio que aponta o lançamento da semente.
  "entries.hasYardSettlement": async (s) => {
    getMemoryManualSettlementStoreForTests().reset();
    await getMemoryManualSettlementStoreForTests().insert({
      id: randomUUID(),
      tenantId: TENANT,
      processId: randomUUID(),
      actorUserId: ATOR,
      clientActionId: `p7-${randomUUID()}`,
      requestFingerprint: "0".repeat(64),
      titleId: s.titleId,
      entryId: s.entryId,
      accountId: s.accountId,
      paymentMethod: "cash",
      amount: "100.00",
      paidAt: new Date("2026-08-02T12:00:00.000Z"),
      receipt: {} as never,
      lines: [],
      createdBy: ATOR,
    });
  },
  "cheques.findActiveByLinkedEntry": async (s) => {
    const { cheques } = repos();
    const linked = await cheques.create({
      tenantId: TENANT,
      accountId: s.accountId,
      direction: "received",
      chequeNumber: "000P7L",
      bank: "Banco P7",
      amount: 300,
      currency: "BRL",
      createdBy: ATOR,
      updatedBy: ATOR,
    });
    await cheques.transition({ tenantId: TENANT, chequeId: linked.id, fromStatus: "registered", toStatus: "deposited" });
    await cheques.transition({ tenantId: TENANT, chequeId: linked.id, fromStatus: "deposited", toStatus: "cleared" });
    await cheques.attachClearingEntry(TENANT, linked.id, s.entryId, ATOR);
  },
  // B-SAN3-12a (Emenda E1.F2) — o conjunto pendente do título: um cheque `registered` vinculado ao título da semente, do
  // valor do saldo (500), criado FORA da unidade e ANTES do snapshot. O cheque da semente segue SEM título.
  "cheques.findPendingByTitle": async (s) => {
    await repos().cheques.create({
      tenantId: TENANT,
      accountId: s.accountId,
      titleId: s.titleId,
      direction: "received",
      chequeNumber: "000P7P",
      bank: "Banco P7",
      amount: 500,
      currency: "BRL",
      createdBy: ATOR,
      updatedBy: ATOR,
    });
  },
};

// ------------------------------------------------------------------ tabelas de invocação

const TITLE_CALLS: Record<string, Invoke> = {
  create: (ctx) =>
    ctx.titles.create({
      tenantId: TENANT,
      direction: "payable",
      partyType: "supplier",
      partyName: "Fornecedor P7",
      amount: 10,
      currency: "BRL",
      issueDate: new Date("2026-08-03T12:00:00.000Z"),
      dueDate: new Date("2026-09-03T12:00:00.000Z"),
      status: "open",
      competencia: "2026-08",
    }),
  update: (ctx, s) => ctx.titles.update({ tenantId: TENANT, financialTitleId: s.titleId, description: "mexido pelo P7" }),
  changeStatus: (ctx, s) =>
    ctx.titles.changeStatus({ tenantId: TENANT, financialTitleId: s.titleId, fromStatus: "open", status: "cancelled" }),
  applyPaymentGuarded: (ctx, s) => ctx.titles.applyPaymentGuarded({ tenantId: TENANT, financialTitleId: s.titleId, amount: 50 }),
  // O membro do ATAQUE do ciclo 2: era ele que virava delegação pura sem ninguém notar. O pagamento
  // que ele estorna é preparado FORA da unidade (ver PREPARES) — dentro dela, este membro é o único
  // a tocar o título, senão o journal do irmão o mascararia.
  restorePaymentGuarded: (ctx, s) => ctx.titles.restorePaymentGuarded({ tenantId: TENANT, financialTitleId: s.titleId, amount: 25 }),
  softDelete: (ctx, s) => ctx.titles.softDelete(TENANT, s.titleId, ATOR),
  list: (ctx) => ctx.titles.list({ tenantId: TENANT, includeDeleted: true, limit: 100, offset: 0 }),
  findById: (ctx, s) => ctx.titles.findById(TENANT, s.titleId),
  findActiveByWorkOrder: (ctx, s) => ctx.titles.findActiveByWorkOrder(TENANT, s.workOrderId, "receivable"),
  findActiveBySource: (ctx, s) => ctx.titles.findActiveBySource(TENANT, "fuel", s.sourceId, "payable"),
  findByIdForUpdate: (ctx, s) => ctx.titles.findByIdForUpdate(TENANT, s.titleId),
  // B-LEG-M04-02b — as três leituras novas do contrato de título (replay, janela legada E1-3 e
  // next-document). Todas leem o estado semeado em `seed()`.
  listByLaunch: (ctx, s) => ctx.titles.listByLaunch(TENANT, s.launchId),
  findFirstByClientActionId: (ctx, s) => ctx.titles.findFirstByClientActionId(TENANT, ATOR, s.legacyClientActionId),
  findMaxNumericDocument: (ctx) => ctx.titles.findMaxNumericDocument(TENANT, "receivable"),
};

// B-LEG-M04-02b — lançamentos: só-inserção. `claim` é a ÚNICA escrita (o journal guarda a
// before-image "não existia"); `findByKey`/`findById` são leituras do ato de lançar.
const LAUNCH_CALLS: Record<string, Invoke> = {
  claim: (ctx) =>
    ctx.launches.claim({
      tenantId: TENANT,
      direction: "payable",
      installmentsCount: 2,
      totalAmount: 20,
      currency: "BRL",
      clientActionId: `p7-claim-${randomUUID()}`,
      requestFingerprint: "1".repeat(64),
      createdBy: ATOR,
    }),
  findByKey: (ctx, s) => ctx.launches.findByKey(TENANT, ATOR, s.launchClientActionId),
  findById: (ctx, s) => ctx.launches.findById(TENANT, s.launchId),
};

// B-LEG-M04-02c — histórico do título: só-inserção. `record` é a ÚNICA escrita (o journal guarda a
// before-image "não existia"); `listByTitle` é a leitura do histórico de um título.
const CHANGE_CALLS: Record<string, Invoke> = {
  record: (ctx, s) =>
    ctx.titleChanges.record({
      tenantId: TENANT,
      titleId: s.titleId,
      kind: "updated",
      changes: { amount: { from: 500, to: 501 } },
      actorUserId: ATOR,
    }),
  listByTitle: (ctx, s) => ctx.titleChanges.listByTitle(TENANT, s.titleId, 50),
};

const ENTRY_CALLS: Record<string, Invoke> = {
  create: (ctx, s) =>
    ctx.entries.create({
      tenantId: TENANT,
      accountId: s.accountId,
      direction: "out",
      amount: 7,
      currency: "BRL",
      paymentMethod: "pix",
      occurredAt: new Date("2026-08-04T12:00:00.000Z"),
      competencia: "2026-08",
    }),
  update: (ctx, s) => ctx.entries.update({ tenantId: TENANT, financialEntryId: s.entryId, description: "mexido pelo P7" }),
  reconcile: (ctx, s) =>
    ctx.entries.reconcile({
      tenantId: TENANT,
      financialEntryId: s.entryId,
      // B-SAN3-12a (§4.6) — o CAS por estado lógico: o lançamento da semente nunca foi conciliado.
      expectedReconciled: false,
      expectedReconciledAt: null,
      reconciled: true,
      divergenceType: null,
      reconciliationRef: "P7",
      reconciledAt: new Date("2026-08-05T12:00:00.000Z"),
      reconciledBy: ATOR,
    }),
  softDelete: (ctx, s) => ctx.entries.softDelete(TENANT, s.entryId, ATOR),
  list: (ctx) => ctx.entries.list({ tenantId: TENANT, includeDeleted: true, limit: 100, offset: 0 }),
  findById: (ctx, s) => ctx.entries.findById(TENANT, s.entryId),
  findActiveReversalOf: (ctx, s) => ctx.entries.findActiveReversalOf(TENANT, s.entryId),
  hasYardSettlement: (ctx, s) => ctx.entries.hasYardSettlement(TENANT, s.entryId),
  findByIdForUpdate: (ctx, s) => ctx.entries.findByIdForUpdate(TENANT, s.entryId),
  sumByAccount: (ctx, s) => ctx.entries.sumByAccount(TENANT, s.accountId),
};

const ABATEMENT_CALLS: Record<string, Invoke> = {
  create: (ctx, s) => ctx.abatements.create({ tenantId: TENANT, titleId: s.titleId, settlementEntryId: s.entryId, amount: 1, reason: "P7", createdBy: ATOR }),
  findActiveBySettlementEntry: (ctx, s) => ctx.abatements.findActiveBySettlementEntry(TENANT, s.entryId),
  findActiveByTitle: (ctx, s) => ctx.abatements.findActiveByTitle(TENANT, s.titleId),
};

const CHEQUE_CALLS: Record<string, Invoke> = {
  create: (ctx, s) =>
    ctx.cheques.create({
      tenantId: TENANT,
      accountId: s.accountId,
      direction: "issued",
      chequeNumber: "000P7B",
      bank: "Banco P7",
      amount: 20,
      currency: "BRL",
    }),
  update: (ctx, s) => ctx.cheques.update({ tenantId: TENANT, chequeId: s.chequeId, notes: "mexido pelo P7" }),
  transition: (ctx, s) =>
    ctx.cheques.transition({ tenantId: TENANT, chequeId: s.chequeId, fromStatus: "registered", toStatus: "deposited" }),
  softDelete: (ctx, s) => ctx.cheques.softDelete(TENANT, s.chequeId, ATOR),
  // Cheque já em 'cleared'/'bounced' pela PREPARES, fora da unidade: aqui o attach é o único a mexer.
  attachClearingEntry: (ctx, s) => ctx.cheques.attachClearingEntry(TENANT, s.chequeId, s.entryId, ATOR),
  attachBounceEntry: (ctx, s) => ctx.cheques.attachBounceEntry(TENANT, s.chequeId, s.entryId, ATOR),
  list: (ctx) => ctx.cheques.list({ tenantId: TENANT, includeDeleted: true, limit: 100, offset: 0 }),
  findById: (ctx, s) => ctx.cheques.findById(TENANT, s.chequeId),
  findByIdForUpdate: (ctx, s) => ctx.cheques.findByIdForUpdate(TENANT, s.chequeId),
  findActiveByLinkedEntry: (ctx, s) => ctx.cheques.findActiveByLinkedEntry(TENANT, s.entryId),
  // B-SAN3-12a (E1.F2) — leitura do conjunto pendente do título (o re-check da baixa lê por aqui, dentro da unidade).
  findPendingByTitle: (ctx, s) => ctx.cheques.findPendingByTitle(TENANT, s.titleId),
};

// B-SAN3-02 (D4) — os 10 membros write/read do repositório de itens de OS.
const WORK_ORDER_ITEM_CALLS: Record<string, Invoke> = {
  create: (ctx, s) =>
    ctx.workOrderItems.create({
      tenantId: TENANT,
      workOrderId: s.workOrderId,
      description: "Item novo P7",
      quantity: 2,
      unitAmount: 5,
      totalAmount: 10,
      currency: "BRL",
      source: "manual",
    }),
  update: (ctx, s) => ctx.workOrderItems.update({ tenantId: TENANT, workOrderId: s.workOrderId, itemId: s.itemId, notes: "mexido pelo P7" }),
  softDelete: (ctx, s) => ctx.workOrderItems.softDelete(TENANT, s.workOrderId, s.itemId, ATOR),
  softDeleteAllByWorkOrder: (ctx, s) => ctx.workOrderItems.softDeleteAllByWorkOrder(TENANT, s.workOrderId, ATOR),
  markInvoiced: (ctx, s) =>
    ctx.workOrderItems.markInvoiced({
      tenantId: TENANT,
      workOrderId: s.workOrderId,
      itemIds: [s.itemId],
      titleId: s.titleId,
      invoicedAt: new Date("2026-08-07T12:00:00.000Z"),
      updatedBy: ATOR,
    }),
  listByWorkOrder: (ctx, s) => ctx.workOrderItems.listByWorkOrder(TENANT, s.workOrderId),
  listInvoiceableByWorkOrder: (ctx, s) => ctx.workOrderItems.listInvoiceableByWorkOrder(TENANT, s.workOrderId),
  listInvoiceableByWorkOrderForUpdate: (ctx, s) => ctx.workOrderItems.listInvoiceableByWorkOrderForUpdate(TENANT, s.workOrderId),
  findById: (ctx, s) => ctx.workOrderItems.findById(TENANT, s.workOrderId, s.itemId),
  findActiveByClientActionId: (ctx, s) => ctx.workOrderItems.findActiveByClientActionId(TENANT, s.workOrderId, s.itemClientActionId),
};

// ------------------------------------------------------------------ prova de vida das LEITURAS (C3)

/**
 * B-O6R-02 ciclo 4 · C3 (P7-v2) — CRITÉRIO POR FIXTURE de "retorno não-vazio". Um `read` só prova que
 * LEU o que devia se o retorno for não-vazio: `findById` truthy, `list` com itens, `sum` com movimento.
 * Fixture read que legitimamente devolveria vazio TEVE O ARRANJO MUDADO (PREPARES) até devolver
 * não-vazio — não se afrouxa o critério, arruma-se a fixture.
 */
const hasItems = (r: unknown): boolean => Array.isArray((r as { items?: unknown[] }).items) && (r as { items: unknown[] }).items.length > 0;
const hasMovement = (r: unknown): boolean => Number((r as { inflow?: number }).inflow ?? 0) + Number((r as { outflow?: number }).outflow ?? 0) > 0;
const isFound = (r: unknown): boolean => r != null;
const hasRows = (r: unknown): boolean => Array.isArray(r) && r.length > 0;

const READ_RETURN_NONEMPTY: Record<string, (result: unknown) => boolean> = {
  "titles.list": hasItems,
  "titles.findById": isFound,
  "titles.findActiveByWorkOrder": isFound,
  "titles.findActiveBySource": isFound,
  "titles.findByIdForUpdate": isFound,
  "titles.listByLaunch": hasRows,
  "titles.findFirstByClientActionId": isFound,
  "titles.findMaxNumericDocument": isFound,
  "launches.findByKey": isFound,
  "launches.findById": isFound,
  "titleChanges.listByTitle": hasRows,
  "entries.list": hasItems,
  "entries.findById": isFound,
  "entries.findActiveReversalOf": isFound,
  "entries.hasYardSettlement": (r) => r === true,
  "entries.findByIdForUpdate": isFound,
  "entries.sumByAccount": hasMovement,
  "abatements.findActiveBySettlementEntry": isFound,
  "abatements.findActiveByTitle": isFound,
  "cheques.list": hasItems,
  "cheques.findById": isFound,
  "cheques.findByIdForUpdate": isFound,
  "cheques.findActiveByLinkedEntry": isFound,
  "cheques.findPendingByTitle": hasRows,
  "workOrderItems.listByWorkOrder": hasRows,
  "workOrderItems.listInvoiceableByWorkOrder": hasRows,
  "workOrderItems.listInvoiceableByWorkOrderForUpdate": hasRows,
  "workOrderItems.findById": isFound,
  "workOrderItems.findActiveByClientActionId": isFound,
};

// ------------------------------------------------------------------ o harness

const REPOSITORIES = [
  { nome: "titles", kinds: TITLE_REPO_KIND as Record<string, UowMemberKind>, calls: TITLE_CALLS },
  { nome: "entries", kinds: ENTRY_REPO_KIND as Record<string, UowMemberKind>, calls: ENTRY_CALLS },
  { nome: "abatements", kinds: ABATEMENT_REPO_KIND as Record<string, UowMemberKind>, calls: ABATEMENT_CALLS },
  { nome: "cheques", kinds: CHEQUE_REPO_KIND as Record<string, UowMemberKind>, calls: CHEQUE_CALLS },
  { nome: "workOrderItems", kinds: WORK_ORDER_ITEM_REPO_KIND as Record<string, UowMemberKind>, calls: WORK_ORDER_ITEM_CALLS },
  { nome: "launches", kinds: LAUNCH_REPO_KIND as Record<string, UowMemberKind>, calls: LAUNCH_CALLS },
  { nome: "titleChanges", kinds: TITLE_CHANGE_REPO_KIND as Record<string, UowMemberKind>, calls: CHANGE_CALLS },
] as const;

let exercidos = 0;
let testReset = 0;

for (const repositorio of REPOSITORIES) {
  for (const [membro, kind] of Object.entries(repositorio.kinds)) {
    if (kind === "test_reset") {
      testReset += 1;
      test(`[P7][${repositorio.nome}.${membro}] classificado test_reset: o contexto journaled NÃO o expõe`, async () => {
        resetAll();
        await seed();
        const uow = createMemoryFinancialUnitOfWork(repos());
        await uow.run(TENANT, async (ctx) => {
          const alvo = ctx[repositorio.nome] as unknown as Record<string, unknown>;
          assert.equal(
            alvo[membro],
            undefined,
            `${repositorio.nome}.${membro} é test-only e NÃO pode chegar ao contexto da unidade — ` +
              "expor um reset dentro de uma transação dá a qualquer chamador o poder de apagar o tenant sem journal.",
          );
        });
      });
      continue;
    }

    exercidos += 1;
    test(`[P7][${repositorio.nome}.${membro}] classificado ${kind}: unidade abortada devolve o estado IDÊNTICO`, async () => {
      const invoke = repositorio.calls[membro];
      assert.ok(
        invoke,
        `${repositorio.nome}.${membro} está classificado em src/ e não tem fixture de invocação aqui. ` +
          "Membro novo entra pelo compilador E ganha o caso que o exercita — silenciar aqui é o ataque do ciclo 2.",
      );

      resetAll();
      const s = await seed();
      // Pré-condição FORA da unidade e ANTES do snapshot — senão o journal do membro que a constrói
      // mascara o membro sob teste (o D19a pegou isso na primeira versão deste harness).
      await PREPARES[`${repositorio.nome}.${membro}`]?.(s);
      const antes = snapshotAll(TENANT);
      const uow = createMemoryFinancialUnitOfWork(repos());

      // PROVA DE VIDA capturada DENTRO da unidade (C3/P7-v2): o retorno do membro e — para `write` — o
      // snapshot DURANTE (após a mutação, antes do aborto). Sem isso o harness julga fixtures MORTAS:
      // um write que virou no-op, ou um read que consulta id que não existe, passava por "estado
      // idêntico" sem provar nada. Agora a fixture morta fica vermelha SOZINHA, nomeada.
      let capturado: unknown;
      let durante: string | undefined;

      await assert.rejects(
        () =>
          uow.run(TENANT, async (ctx) => {
            capturado = await invoke(ctx, s);
            if (kind === "write") {
              durante = snapshotAll(TENANT);
            }
            // O ABORTO: tudo que a unidade escreveu tem de desaparecer.
            throw new AbortUnitOfWork();
          }),
        (error: unknown) => error instanceof AbortUnitOfWork,
        `${repositorio.nome}.${membro}: o aborto do harness tem de sair pela unidade`,
      );

      // PROVA DE VIDA — antes de o veredito write/read valer.
      if (kind === "write") {
        assert.notEqual(
          durante,
          antes,
          `${repositorio.nome}.${membro} classificado WRITE mas NÃO MUDOU nada durante a unidade — fixture MORTA. ` +
            "Invocou e o estado ficou idêntico: o veredito de rollback abaixo não valeria nada (no-op sempre 'reverte').",
        );
      } else {
        const criterio = READ_RETURN_NONEMPTY[`${repositorio.nome}.${membro}`];
        assert.ok(criterio, `read ${repositorio.nome}.${membro} sem critério de retorno declarado em READ_RETURN_NONEMPTY`);
        assert.ok(
          criterio(capturado),
          `${repositorio.nome}.${membro} classificado READ devolveu VAZIO — fixture MORTA. ` +
            "Um read que não encontra nada prova só que não estourou; ajuste o arranjo (PREPARES) até ler algo real.",
        );
      }

      const depois = snapshotAll(TENANT);
      assert.equal(
        depois,
        antes,
        kind === "write"
          ? `${repositorio.nome}.${membro} está classificado WRITE e o aborto NÃO desfez o que ele escreveu. ` +
              "Ou o delegador virou delegação pura (sem `remember`), ou a before-image é gravada DEPOIS da mutação. " +
              "É exatamente o ataque que a junta do ciclo 2 fez ficar 203/203 verde."
          : `${repositorio.nome}.${membro} está classificado READ e MUTOU estado. ` +
              "Leitura não muda nada; se ela muda, ou a classificação está errada, ou o membro está.",
      );
    });
  }
}

test("[P7] a cobertura do harness é a contagem MEDIDA dos contratos: 53 fixtures com PROVA DE VIDA (write: estado mudou durante a unidade; read: retorno asserido) + 7 test_reset", () => {
  // B-SAN3-02 (D4) — o 4º repositório (itens de OS) somou 10 membros write/read + 1 test_reset.
  // B-SAN3-12a (E1.F2) — o `findPendingByTitle` (read) somou 1 ao contrato dos cheques: 11+9+10+10 = 40.
  // B-LEG-M04-02b — as 3 leituras novas de título somam 3 (14) e o 5º repositório (lançamentos: 1 write
  // `claim` + 2 reads) soma 3: 14+9+10+10+3 = 46, e o `reset` dos lançamentos é o 5º test_reset.
  // B-LEG-M04-02c — o 6º repositório (histórico do título: 1 write `record` + 1 read `listByTitle`)
  // soma 2: 14+9+10+10+3+2 = 48, e o `reset` do histórico é o 6º test_reset.
  // B-LEG-M04-03d — abatimentos acrescentam 1 escrita, 2 leituras e 1 test_reset.
  // B-GRV-ESTORNO-QUITACAO — `entries.hasYardSettlement` (read) soma 1: 51+1 = 52.
  // N8-CHEQUE-AVULSO-TRAVA — `cheques.findByIdForUpdate` (read) soma 1: 52+1 = 53.
  assert.equal(exercidos, 53, `o harness exerceu ${exercidos} membros write/read (52 existentes + 1 da leitura com trava do cheque)`);
  assert.equal(testReset, 7, `o harness asseverou ${testReset} membros test_reset ausentes do contexto (esperado 7)`);
});

test("[P7] o rollback é ESCOPADO: escrita de OUTRO tenant durante a unidade sobrevive ao aborto", () => {
  // Contraprova do harness: se o rollback voltasse o mundo inteiro, todo caso acima daria verde por
  // um motivo errado (destruição total também produz "estado idêntico" para o tenant medido).
  // Aqui o snapshot medido é o do OUTRO tenant, e ele tem de PERMANECER escrito.
  return (async () => {
    resetAll();
    const s = await seed();
    const uow = createMemoryFinancialUnitOfWork(repos());
    const { titles } = repos();

    await assert.rejects(
      () =>
        uow.run(TENANT, async (ctx) => {
          await ctx.titles.update({ tenantId: TENANT, financialTitleId: s.titleId, description: "some no aborto" });
          // Escrita DIRETA no repositório, de outro tenant, no meio da unidade em voo.
          await titles.create({
            tenantId: OUTRO_TENANT,
            direction: "receivable",
            partyType: "customer",
            partyName: "Vizinho",
            amount: 1,
            currency: "BRL",
            issueDate: new Date("2026-08-06T12:00:00.000Z"),
            dueDate: new Date("2026-09-06T12:00:00.000Z"),
            status: "open",
            competencia: "2026-08",
          });
          throw new AbortUnitOfWork();
        }),
      (error: unknown) => error instanceof AbortUnitOfWork,
    );

    assert.equal(
      titles.snapshotTenantForUow(OUTRO_TENANT).length,
      1,
      "o rollback é escopado ao tenant da unidade — linha de outro tenant não pode ser destruída por ele",
    );
    assert.equal(
      (await titles.findById(TENANT, s.titleId))?.description,
      undefined,
      "e o que a unidade escreveu no PRÓPRIO tenant continua sendo desfeito",
    );
  })();
});
