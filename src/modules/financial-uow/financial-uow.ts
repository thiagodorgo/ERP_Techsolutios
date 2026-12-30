import type { ClassificationAction, ClassificationActionRepository } from "../financial-titles/financial-title-classification-prisma.repository.js";
import { withFinancialMemoryTenantMutex } from "./financial-memory-tenant-mutex.js";
import { env } from "../../config/env.js";
import { readMemoryFuelOwner } from "../fleet-finance/fleet-cost-owner.js";
import type {
  ChequeRepository,
  InMemoryChequeRepository,
} from "../cheques/cheque.repository.js";
import type { Cheque } from "../cheques/cheque.types.js";
import type {
  FinancialEntryRepository,
  InMemoryFinancialEntryRepository,
} from "../financial-entries/financial-entry.repository.js";
import type { FinancialEntry } from "../financial-entries/financial-entry.types.js";
import type {
  FinancialAbatementRepository,
  InMemoryFinancialAbatementRepository,
} from "../financial-entries/financial-abatement.repository.js";
import type { FinancialAbatement } from "../financial-entries/financial-abatement.types.js";
import type {
  FinancialPeriodCloseRepository,
  FinancialTitleRepository,
  InMemoryFinancialTitleRepository,
} from "../financial-titles/financial-title.repository.js";
import type {
  FinancialTitleLaunch,
  FinancialTitleLaunchRepository,
  InMemoryFinancialTitleLaunchRepository,
} from "../financial-titles/financial-title-launch.repository.js";
import type {
  FinancialTitleChange,
  FinancialTitleChangeRepository,
  InMemoryFinancialTitleChangeRepository,
} from "../financial-titles/financial-title-change.repository.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import type {
  CustomerRepository,
  InMemoryCustomerRepository,
} from "../customers/customer.repository.js";
import type { Customer } from "../customers/customer.types.js";
import type {
  InMemorySupplierRepository,
  SupplierRepository,
} from "../suppliers/supplier.repository.js";
import type { Supplier } from "../suppliers/supplier.types.js";
import type {
  InMemoryWorkOrderFinancialItemRepository,
  WorkOrderFinancialItemRepository,
} from "../work-order-financials/work-order-financial.repository.js";
import type { WorkOrderFinancialItem } from "../work-order-financials/work-order-financial.types.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// -----------------------------------------------------------------------------------------------
// B-O6R-02 (Ω6R-DIN-001..004/008) — PORTA de Unit of Work do financeiro.
//
// Contrato: `run(tenantId, work)` executa `work` como UMA unidade tenant-scoped. Tudo que o `work`
// escrever pelos repositórios do contexto (titles/entries/cheques) commita JUNTO ou morre JUNTO —
// não existe estado intermediário commitável. `assertPeriodOpenShared` toma a trava de período em modo SHARED e
// re-valida isPeriodClosed DENTRO da mesma unidade (DIN-008); período fechado → lança o erro da
// fábrica do chamador (título e lançamento têm códigos próprios) → a unidade inteira desfaz.
//
// Duas implementações, mesma porta (idioma de resolver dos serviços financeiros):
//   · Prisma (financial-uow-prisma.ts) — transação REAL (withTenantRls + advisory lock do Postgres).
//     É a implementação de produção e a ÚNICA que serve de evidência de atomicidade.
//   · Memória (abaixo) — DUBLÊ HONESTO: mutex por tenant + UNDO-LOG por JOURNAL DE BEFORE-IMAGES.
//     NÃO é evidência de nada: existe para as provas em memória dos módulos financeiros continuarem
//     vivas quando os fluxos multi-write (F3+) atravessarem a porta. A prova real de cada garantia é
//     a suíte -db contra Postgres.
//
// M1 (ciclo 2 · C4) — O QUE O UNDO-LOG DESFAZ, e o que o comentário antigo dizia de errado.
// Até este bloco, o rollback restaurava o SNAPSHOT DO TENANT INTEIRO, tirado antes do `work`. Isso
// desfazia mais do que a unidade escreveu: qualquer linha commitada FORA da unidade enquanto ela
// estava em voo era destruída. E o comentário afirmava que o mutex "faz as vezes da trava", o que
// para esse caso é FALSO — o mutex serializa unidades entre si, não impede escrita DIRETA no
// repositório (que é o que as próprias suítes fazem o tempo todo ao preparar fixture).
// Agora: cada repositório do contexto é entregue por DELEGAÇÃO EXPLÍCITA (nunca spread de instância
// — perderia os métodos do prototype) sobre um JOURNAL: antes de cada escrita, a before-image da
// linha é guardada (uma vez por id, a primeira). No erro, o rollback parte do snapshot CORRENTE no
// instante da falha e substitui/remove SOMENTE os ids do journal — o que a unidade não tocou
// sobrevive.
// LIMITAÇÃO RESIDUAL, dita porque ela existe: a granularidade é a LINHA. Se outra escrita alterar a
// MESMA linha que a unidade tocou, o rollback devolve a before-image da unidade e essa outra escrita
// se perde. Em memória (single-thread, com o mutex serializando as unidades) só se chega nisso
// escrevendo direto no repositório no meio de uma unidade em voo; o Postgres resolve de verdade, com
// row lock. O dublê não promete mais do que isto.
// -----------------------------------------------------------------------------------------------

export interface FinancialUowContext {
  /** Posse da conta, lida na transação corrente, sem conceder acesso à Frota. */
  isFleetManagedFuelLog(sourceId: string): Promise<boolean>;
  findActiveCostCenterIdByName?(name: string): Promise<string | undefined>;
  /** B-FROTA-INTERLIGADA F3 — o pátio de base que a viatura tinha no dia do gasto. */
  vehicleBaseYardOn?(vehicleId: string, day: Date): Promise<string | undefined>;
  readonly classificationActions: ClassificationActionRepository;
  readonly validateClassification?: (centerId: string, originId: string) => Promise<{ center: boolean; origin: boolean }>;
  readonly titles: FinancialTitleRepository;
  // B-LEG-M04-02b (§3.4) — o ato de lançar NA MESMA unidade dos títulos: a reivindicação da chave
  // (claim, INSERT ... ON CONFLICT DO NOTHING) e as N parcelas commitam ou morrem juntas.
  readonly launches: FinancialTitleLaunchRepository;
  // B-LEG-M04-02c (§3.8) — o histórico de negócio NA MESMA unidade da alteração: se a linha de
  // histórico falha, a alteração não acontece (A20); se a alteração falha, o histórico some junto.
  readonly titleChanges: FinancialTitleChangeRepository;
  /** O ponto de retorno on-line precede a primeira escrita financeira da unidade. */
  rollbackOnlineEffects?(): void;
  readonly entries: FinancialEntryRepository;
  readonly abatements: FinancialAbatementRepository;
  // B-O6R-02 F5 (Ω6R-DIN-003) — cheques na MESMA unidade: clear/bounce fazem transição (CAS) +
  // lançamento + vínculo juntos; falha → o cheque volta ao estado anterior PELO BANCO (rollback).
  readonly cheques: ChequeRepository;
  linkedAccountYardIds?(accountId: string): Promise<readonly string[]>;
  // B-SAN3-02 (D4, D-SAN3-02-TITULO-COMPLEMENTAR (3)) — itens do Financeiro da OS na MESMA unidade: o faturamento
  // trava os itens faturáveis (FOR UPDATE), cria o título e carimba os itens juntos; falha → nada persiste.
  readonly workOrderItems: WorkOrderFinancialItemRepository;
  // B-LEG-M04-01 (A-02) — cadastro rápido de pessoa na MESMA unidade do título: cliente/fornecedor
  // ligados ao mesmo tx; falha posterior do título desfaz a pessoa criada (nunca os wrappers RLS).
  readonly customers: CustomerRepository;
  readonly suppliers: SupplierRepository;
  /**
   * DIN-008 — trava SHARED de (tenant, period) + re-check de isPeriodClosed DENTRO da unidade.
   * Período fechado → lança `onClosed(period)` e a unidade inteira desfaz.
   */
  assertPeriodOpenShared(period: string, onClosed: (period: string) => Error): Promise<void>;
  /**
   * B-J4 (EC-4) — trava o caixa do lançamento; false = já fechado. Na memória não existe caixa: quem chega aqui com um
   * é dado montado à mão, e a resposta fecha (false).
   */
  lockCashSessionIfOpen(cashSessionId: string): Promise<boolean>;
  assertCashDrawerBalance(cashSessionId: string, amount: number): Promise<void>;
  /** B-J4 (ET-3 b) — trava as contas do lote, em ordem de id, com a MESMA reserva do lançamento. */
  reserveLedgerAccounts(accountIds: readonly string[]): Promise<ReadonlyArray<{ readonly is_active: boolean; readonly currency: string }>>;
  /**
   * B-SEG-FINANCEIRO-PATIO — prende a linha da pessoa e relê o alcance dela DENTRO da transação. É sempre a PRIMEIRA
   * trava da fila: usuário → período → título → cheque → conta → lançamento. Na memória, `undefined`: sem recorte.
   */
  lockActorYardScope(userId: string): Promise<EffectiveUserAccessScope | undefined>;
}

export interface FinancialUnitOfWork {
  run<T>(tenantId: string, work: (ctx: FinancialUowContext) => Promise<T>): Promise<T>;
}

// Resolver da porta (mesmo idioma dos service-resolvers dos módulos financeiros).
export type FinancialUowResolver = () => Promise<FinancialUnitOfWork>;

export type MemoryFinancialUowDeps = {
  readonly titles: InMemoryFinancialTitleRepository;
  // B-LEG-M04-02b — OPCIONAL para não quebrar os chamadores anteriores do dublê; ausente, o
  // contexto expõe um fail-closed (qualquer uso lança). A produção (memória) sempre fornece.
  readonly launches?: InMemoryFinancialTitleLaunchRepository;
  // B-LEG-M04-02c — mesmo idioma do `launches`: opcional para não quebrar os chamadores anteriores
  // do dublê; ausente, o contexto expõe um fail-closed (qualquer uso lança).
  readonly titleChanges?: InMemoryFinancialTitleChangeRepository;
  readonly entries: InMemoryFinancialEntryRepository;
  readonly abatements?: InMemoryFinancialAbatementRepository;
  readonly cheques: InMemoryChequeRepository;
  readonly workOrderItems: InMemoryWorkOrderFinancialItemRepository;
  readonly customers: InMemoryCustomerRepository;
  readonly suppliers: InMemorySupplierRepository;
  readonly periodCloses: FinancialPeriodCloseRepository;
};

export class MemoryFinancialUnitOfWork implements FinancialUnitOfWork {
  private readonly classificationRows: ClassificationAction[] = [];

  constructor(private readonly deps: MemoryFinancialUowDeps) {}

  async run<T>(tenantId: string, work: (ctx: FinancialUowContext) => Promise<T>): Promise<T> {
    return withFinancialMemoryTenantMutex(tenantId, async () => {
      // UNDO-LOG por JOURNAL: um por repositório, escopado ao tenant desta unidade.
      const titleJournal = new TenantRowJournal(this.deps.titles, tenantId);
      const launchJournal = this.deps.launches ? new TenantRowJournal(this.deps.launches, tenantId) : undefined;
      const titleChangeJournal = this.deps.titleChanges ? new TenantRowJournal(this.deps.titleChanges, tenantId) : undefined;
      const entryJournal = new TenantRowJournal(this.deps.entries, tenantId);
      const abatementJournal = this.deps.abatements ? new TenantRowJournal(this.deps.abatements, tenantId) : undefined;
      const chequeJournal = new TenantRowJournal(this.deps.cheques, tenantId);
      const workOrderItemJournal = new TenantRowJournal(this.deps.workOrderItems, tenantId);
      const customerJournal = new TenantRowJournal(this.deps.customers, tenantId);
      const supplierJournal = new TenantRowJournal(this.deps.suppliers, tenantId);

      const pendingActions: ClassificationAction[] = [];
      const findAction = (tenant: string, actor: string, key: string) => [...this.classificationRows, ...pendingActions].find((r) => r.tenantId === tenant && r.actorUserId === actor && r.clientActionId === key);
      const rollback = () => {
        titleChangeJournal?.rollback();
        workOrderItemJournal.rollback();
        chequeJournal.rollback();
        abatementJournal?.rollback();
        entryJournal.rollback();
        titleJournal.rollback();
        supplierJournal.rollback();
        customerJournal.rollback();
        launchJournal?.rollback();
      };
      const ctx: FinancialUowContext = {
        rollbackOnlineEffects: rollback,
        isFleetManagedFuelLog: (sourceId) => readMemoryFuelOwner(tenantId, sourceId),
        findActiveCostCenterIdByName: async (name) => {
          const { findMemoryCostCenterByName } = await import("../registry/financial-classifications/financial-classifications.service.js");
          const center = await findMemoryCostCenterByName(tenantId, name);
          return center?.isActive ? center.id : undefined;
        },
        vehicleBaseYardOn: async (vehicleId, day) => {
          const { getMemoryVehicleRepositoryForTests } = await import("../vehicles/vehicle.service.js");
          return getMemoryVehicleRepositoryForTests().baseYardOn(tenantId, vehicleId, day);
        },
        classificationActions: {
          findByKey: async (tenant, actor, key) => findAction(tenant, actor, key),
          claim: async (action) => { if (findAction(action.tenantId, action.actorUserId, action.clientActionId)) return undefined; const row = { ...action, createdAt: new Date() }; pendingActions.push(row); return row; },
        },
        titles: journaledTitles(this.deps.titles, titleJournal),
        launches: this.deps.launches && launchJournal ? journaledLaunches(this.deps.launches, launchJournal) : missingLaunchesRepository(),
        titleChanges:
          this.deps.titleChanges && titleChangeJournal
            ? journaledTitleChanges(this.deps.titleChanges, titleChangeJournal)
            : missingTitleChangeRepository(),
        entries: journaledEntries(this.deps.entries, entryJournal),
        abatements:
          this.deps.abatements && abatementJournal
            ? journaledAbatements(this.deps.abatements, abatementJournal)
            : missingAbatementsRepository(),
        cheques: journaledCheques(this.deps.cheques, chequeJournal),
        workOrderItems: journaledWorkOrderItems(this.deps.workOrderItems, workOrderItemJournal, tenantId),
        customers: journaledCustomers(this.deps.customers, customerJournal),
        suppliers: journaledSuppliers(this.deps.suppliers, supplierJournal),
        lockCashSessionIfOpen: async () => false,
        assertCashDrawerBalance: async () => {},
        reserveLedgerAccounts: async () => [], // o lote só existe com banco
        lockActorYardScope: async () => undefined, // memória não recorta
        assertPeriodOpenShared: async (period, onClosed) => {
          // Memória não tem advisory lock — o mutex por tenant serializa as UNIDADES entre si (e só
          // isso: escrita direta no repositório não passa por ele). Aqui fica o re-check, que é a
          // semântica observável do DIN-008: fechado → erro → a unidade desfaz.
          if (await this.deps.periodCloses.isPeriodClosed(tenantId, period)) {
            throw onClosed(period);
          }
        },
      };

      try {
        const result = await work(ctx);
        this.classificationRows.push(...pendingActions);
        return result;
      } catch (error) {
        rollback();
        throw error;
      }
    });
  }
}

// -----------------------------------------------------------------------------------------------
// M1 — JOURNAL DE BEFORE-IMAGES e os três delegadores.
//
// Por que delegação escrita à mão, e não spread nem Proxy: `{ ...repo }` sobre uma INSTÂNCIA copia
// só as propriedades próprias — os métodos vivem no prototype e somem (lição registrada do ciclo 1).
// Um Proxy resolveria, mas escondendo QUAIS métodos escrevem.
// -----------------------------------------------------------------------------------------------

// -----------------------------------------------------------------------------------------------
// B-O6R-02 ciclo 3 · C3 (P7) — O JOURNAL CLASSIFICADO, E A CLASSIFICAÇÃO JULGADA POR EXECUÇÃO.
//
// O comentário que estava aqui dizia: *"a lista é a documentação: o que não aparece com `remember`
// é leitura, e isso é verificável lendo o arquivo"*. Uma lista que só se verifica LENDO é
// exatamente o que o ciclo 2 provou não bastar: o ataque transformou dois mutadores journaled em
// delegação pura e a suíte inteira ficou **203/203 VERDE**. Ninguém leu; ninguém viu.
//
// P7 — *todo membro dos repositórios journaled é CLASSIFICADO (write/read) em `src/`, com
// exaustividade pelo compilador; e a classificação é julgada EMPIRICAMENTE por harness — membro que
// muta estado e não journala, ou classificado `read` e que muta, fica vermelho.*
//
// Método novo em qualquer um dos três contratos e ausente do mapa correspondente é TS1360 no
// `npm run check`. A lista deixou de ser documentação e virou CONTRATO COMPILADO.
//
// Os mapas são TOTAIS (sem `Exclude`): os três contratos carregam `reset?(): void` opcional
// (test-only) e `keyof` inclui membro opcional, então `reset` é classificado explicitamente como
// `"test_reset"` — e o harness assere que o contexto journaled NÃO o expõe. Decisão por chave, não
// por exclusão silenciosa: um `Exclude<..., "reset">` faria a próxima chave test-only sumir do mapa
// sem ninguém decidir nada, que é a classe de defeito deste bloco inteiro.
//
// CONTAGEM MEDIDA nos contratos: 12 + 10 + 10 chaves (11 + 9 + 9 membros write/read, mais o
// `reset?` opcional de cada um) = 30 membros exercidos pelo harness + 3 `test_reset` asseverados
// ausentes do contexto. B-SAN3-02 (D4) — o 4º repositório (itens de OS) soma 11 chaves (10 membros
// write/read + `reset?`): 12 + 10 + 10 + 11 = 43 chaves, 39 membros exercidos + 4 `test_reset`.
// -----------------------------------------------------------------------------------------------

/**
 * O que um membro do repositório FAZ, do ponto de vista da unidade de trabalho:
 *   · `"write"`      — muta estado; TEM de gravar before-image antes de mutar (senão o rollback mente);
 *   · `"read"`       — não muta; delegação pura é o correto;
 *   · `"test_reset"` — existe só para o arnês (`reset?`) e NÃO pode ser exposto pelo contexto.
 */
export type UowMemberKind = "write" | "read" | "test_reset";

export const TITLE_REPO_KIND = {
  create: "write",
  update: "write",
  changeStatus: "write",
  applyPaymentGuarded: "write",
  restorePaymentGuarded: "write",
  softDelete: "write",
  list: "read",
  findById: "read",
  findActiveByWorkOrder: "read",
  findActiveBySource: "read",
  findByIdForUpdate: "read",
  // B-LEG-M04-02b (§3.4/§3.6) — leituras novas: títulos do lançamento (replay), janela da chave
  // legada (E1-3) e o maior documento numérico (next-document).
  listByLaunch: "read",
  findFirstByClientActionId: "read",
  findMaxNumericDocument: "read",
  reset: "test_reset",
} as const satisfies Record<keyof FinancialTitleRepository, UowMemberKind>;

// B-LEG-M04-02b — lançamentos: claim é a ÚNICA escrita (só-inserção; findByKey/findById leem).
export const LAUNCH_REPO_KIND = {
  claim: "write",
  findByKey: "read",
  findById: "read",
  reset: "test_reset",
} as const satisfies Record<keyof FinancialTitleLaunchRepository, UowMemberKind>;

// B-LEG-M04-02c — histórico do título: só-inserção. `record` é a ÚNICA escrita; `listByTitle` lê.
export const TITLE_CHANGE_REPO_KIND = {
  record: "write",
  listByTitle: "read",
  reset: "test_reset",
} as const satisfies Record<keyof FinancialTitleChangeRepository, UowMemberKind>;

export const ENTRY_REPO_KIND = {
  create: "write",
  update: "write",
  reconcile: "write",
  softDelete: "write",
  list: "read",
  findById: "read",
  findActiveReversalOf: "read",
  hasYardSettlement: "read",
  findByIdForUpdate: "read",
  sumByAccount: "read",
  reset: "test_reset",
} as const satisfies Record<keyof FinancialEntryRepository, UowMemberKind>;

export const ABATEMENT_REPO_KIND = {
  create: "write",
  findActiveBySettlementEntry: "read",
  findActiveByTitle: "read",
  reset: "test_reset",
} as const satisfies Record<keyof FinancialAbatementRepository, UowMemberKind>;

export const CHEQUE_REPO_KIND = {
  create: "write",
  update: "write",
  transition: "write",
  softDelete: "write",
  attachClearingEntry: "write",
  attachBounceEntry: "write",
  list: "read",
  findById: "read",
  findByIdForUpdate: "read",
  findActiveByLinkedEntry: "read",
  // B-SAN3-12a (§4.2, R2-07) — o conjunto pendente do título: leitura; o re-check da baixa lê pela unidade.
  findPendingByTitle: "read",
  reset: "test_reset",
} as const satisfies Record<keyof ChequeRepository, UowMemberKind>;

// B-SAN3-02 (D4) — itens do Financeiro da OS. Escrevem: create, update, softDelete, softDeleteAllByWorkOrder e
// markInvoiced (o carimbo). O resto é leitura; listInvoiceableByWorkOrderForUpdate TRAVA no Postgres mas não muta.
export const WORK_ORDER_ITEM_REPO_KIND = {
  create: "write",
  update: "write",
  softDelete: "write",
  softDeleteAllByWorkOrder: "write",
  markInvoiced: "write",
  listByWorkOrder: "read",
  listInvoiceableByWorkOrder: "read",
  listInvoiceableByWorkOrderForUpdate: "read",
  findById: "read",
  findActiveByClientActionId: "read",
  reset: "test_reset",
} as const satisfies Record<keyof WorkOrderFinancialItemRepository, UowMemberKind>;

type UowRow = { readonly id: string };

/** O par snapshot/restore tenant-escopado que os repositórios InMemory já expunham. */
type TenantSnapshotStore<TRow extends UowRow> = {
  snapshotTenantForUow(tenantId: string): TRow[];
  restoreTenantForUow(tenantId: string, rows: readonly TRow[]): void;
};

class TenantRowJournal<TRow extends UowRow> {
  // id → estado ANTES da primeira escrita da unidade (undefined = a linha não existia).
  private readonly beforeImages = new Map<string, TRow | undefined>();

  constructor(
    private readonly store: TenantSnapshotStore<TRow>,
    private readonly tenantId: string,
  ) {}

  /** Só a PRIMEIRA before-image por id importa: é o estado ao qual o rollback tem de voltar. */
  remember(id: string, image: TRow | undefined): void {
    if (!this.beforeImages.has(id)) {
      this.beforeImages.set(id, image === undefined ? undefined : { ...image });
    }
  }

  /** Lê a linha atual para a before-image (undefined quando ainda não existe). */
  async rememberById(id: string, read: (id: string) => Promise<TRow | undefined>): Promise<void> {
    if (this.beforeImages.has(id)) return;
    this.remember(id, await read(id));
  }

  rollback(): void {
    if (this.beforeImages.size === 0) return;
    // Parte do estado CORRENTE (no instante da falha), não do snapshot do início: escrita alheia
    // commitada durante a unidade, em linha que a unidade não tocou, SOBREVIVE.
    const rows = new Map(this.store.snapshotTenantForUow(this.tenantId).map((row) => [row.id, row]));
    for (const [id, image] of this.beforeImages) {
      if (image === undefined) rows.delete(id);
      else rows.set(id, image);
    }
    this.store.restoreTenantForUow(this.tenantId, [...rows.values()]);
  }
}

function journaledTitles(base: InMemoryFinancialTitleRepository, journal: TenantRowJournal<FinancialTitle>): FinancialTitleRepository {
  return {
    // ---- escritas: before-image ANTES de mutar ----
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined); // não existia
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.financialTitleId, (id) => base.findById(input.tenantId, id));
      return base.update(input);
    },
    changeStatus: async (input) => {
      await journal.rememberById(input.financialTitleId, (id) => base.findById(input.tenantId, id));
      return base.changeStatus(input);
    },
    applyPaymentGuarded: async (input) => {
      await journal.rememberById(input.financialTitleId, (id) => base.findById(input.tenantId, id));
      return base.applyPaymentGuarded(input);
    },
    restorePaymentGuarded: async (input) => {
      await journal.rememberById(input.financialTitleId, (id) => base.findById(input.tenantId, id));
      return base.restorePaymentGuarded(input);
    },
    softDelete: async (tenantId, financialTitleId, deletedBy) => {
      await journal.rememberById(financialTitleId, (id) => base.findById(tenantId, id));
      return base.softDelete(tenantId, financialTitleId, deletedBy);
    },
    // ---- leituras: delegação pura ----
    list: (input) => base.list(input),
    findById: (tenantId, financialTitleId) => base.findById(tenantId, financialTitleId),
    findActiveByWorkOrder: (tenantId, workOrderId, direction) => base.findActiveByWorkOrder(tenantId, workOrderId, direction),
    findActiveBySource: (tenantId, sourceType, sourceId, direction) => base.findActiveBySource(tenantId, sourceType, sourceId, direction),
    findByIdForUpdate: (tenantId, financialTitleId) => base.findByIdForUpdate(tenantId, financialTitleId),
    // B-LEG-M04-02b — leituras novas: delegação pura (nenhuma escreve, nada a journalar).
    listByLaunch: (tenantId, launchId) => base.listByLaunch(tenantId, launchId),
    findFirstByClientActionId: (tenantId, actorUserId, clientActionId) => base.findFirstByClientActionId(tenantId, actorUserId, clientActionId),
    findMaxNumericDocument: (tenantId, direction) => base.findMaxNumericDocument(tenantId, direction),
  };
}

// B-LEG-M04-02b — lançamentos: só-inserção. O claim que criou a linha journala a before-image
// (undefined = não existia); claim que perdeu a chave não escreveu nada e não journala.
function journaledLaunches(
  base: InMemoryFinancialTitleLaunchRepository,
  journal: TenantRowJournal<FinancialTitleLaunch>,
): FinancialTitleLaunchRepository {
  return {
    claim: async (input) => {
      const created = await base.claim(input);
      if (created) journal.remember(created.id, undefined); // não existia
      return created;
    },
    findByKey: (tenantId, createdBy, clientActionId) => base.findByKey(tenantId, createdBy, clientActionId),
    findById: (tenantId, launchId) => base.findById(tenantId, launchId),
  };
}

// Fail-closed para deps sem `launches` (chamadores antigos do dublê): qualquer uso lança em vez de
// operar sem journal (o ataque que o ciclo 2 do B-O6R-02 mediu).
function missingLaunchesRepository(): FinancialTitleLaunchRepository {
  const fail = async (): Promise<never> => {
    throw new Error("financial uow: the launches repository was not provided by the caller");
  };
  return { claim: fail, findByKey: fail, findById: fail };
}

// B-LEG-M04-02c — histórico: só-inserção, então o `record` que criou a linha journala a before-image
// (undefined = não existia) e o rollback da unidade apaga exatamente o que ela gravou.
function journaledTitleChanges(
  base: InMemoryFinancialTitleChangeRepository,
  journal: TenantRowJournal<FinancialTitleChange>,
): FinancialTitleChangeRepository {
  return {
    record: async (input) => {
      const created = await base.record(input);
      journal.remember(created.id, undefined); // não existia
      return created;
    },
    listByTitle: (tenantId, titleId, limit) => base.listByTitle(tenantId, titleId, limit),
  };
}

// Fail-closed para deps sem `titleChanges` (chamadores antigos do dublê): qualquer uso lança em vez
// de gravar histórico fora do journal (o ataque que o ciclo 2 do B-O6R-02 mediu).
function missingTitleChangeRepository(): FinancialTitleChangeRepository {
  const fail = async (): Promise<never> => {
    throw new Error("financial uow: the titleChanges repository was not provided by the caller");
  };
  return { record: fail, listByTitle: fail };
}

function journaledCustomers(base: InMemoryCustomerRepository, journal: TenantRowJournal<Customer>): CustomerRepository {
  return {
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined); // não existia
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.customerId, (id) => base.findById(input.tenantId, id));
      return base.update(input);
    },
    list: (input) => base.list(input),
    findById: (tenantId, customerId) => base.findById(tenantId, customerId),
    findByDocument: (tenantId, document) => base.findByDocument(tenantId, document),
  };
}

function journaledSuppliers(base: InMemorySupplierRepository, journal: TenantRowJournal<Supplier>): SupplierRepository {
  return {
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined); // não existia
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.supplierId, (id) => base.findById(input.tenantId, id));
      return base.update(input);
    },
    list: (input) => base.list(input),
    findById: (tenantId, supplierId) => base.findById(tenantId, supplierId),
    findByDocument: (tenantId, document) => base.findByDocument(tenantId, document),
    // B-LEG-M09-03a-v — a criação rápida passa pela regra única do cadastro; a linha criada entra no
    // journal para o rollback da unidade financeira desfazê-la.
    withAccessUnit: (actor, fn) => base.withAccessUnit(actor, fn, { onCreated: (id) => journal.remember(id, undefined) }),
  };
}

function journaledEntries(base: InMemoryFinancialEntryRepository, journal: TenantRowJournal<FinancialEntry>): FinancialEntryRepository {
  return {
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined);
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.financialEntryId, (id) => base.findById(input.tenantId, id));
      return base.update(input);
    },
    reconcile: async (input) => {
      await journal.rememberById(input.financialEntryId, (id) => base.findById(input.tenantId, id));
      return base.reconcile(input);
    },
    softDelete: async (tenantId, financialEntryId, deletedBy) => {
      await journal.rememberById(financialEntryId, (id) => base.findById(tenantId, id));
      return base.softDelete(tenantId, financialEntryId, deletedBy);
    },
    list: (input) => base.list(input),
    findById: (tenantId, financialEntryId) => base.findById(tenantId, financialEntryId),
    findActiveReversalOf: (tenantId, originalEntryId) => base.findActiveReversalOf(tenantId, originalEntryId),
    hasYardSettlement: (tenantId, entryId) => base.hasYardSettlement(tenantId, entryId),
    findByIdForUpdate: (tenantId, financialEntryId) => base.findByIdForUpdate(tenantId, financialEntryId),
    sumByAccount: (tenantId, accountId) => base.sumByAccount(tenantId, accountId),
  };
}

function journaledAbatements(
  base: InMemoryFinancialAbatementRepository,
  journal: TenantRowJournal<FinancialAbatement>,
): FinancialAbatementRepository {
  return {
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined);
      return created;
    },
    findActiveBySettlementEntry: (tenantId, entryId) => base.findActiveBySettlementEntry(tenantId, entryId),
    findActiveByTitle: (tenantId, titleId) => base.findActiveByTitle(tenantId, titleId),
  };
}

function missingAbatementsRepository(): FinancialAbatementRepository {
  const fail = async (): Promise<never> => {
    throw new Error("financial uow: the abatements repository was not provided by the caller");
  };
  return { create: fail, findActiveBySettlementEntry: fail, findActiveByTitle: fail };
}

function journaledCheques(base: InMemoryChequeRepository, journal: TenantRowJournal<Cheque>): ChequeRepository {
  return {
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined);
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.chequeId, (id) => base.findById(input.tenantId, id));
      return base.update(input);
    },
    transition: async (input) => {
      await journal.rememberById(input.chequeId, (id) => base.findById(input.tenantId, id));
      return base.transition(input);
    },
    softDelete: async (tenantId, chequeId, deletedBy, guard) => {
      await journal.rememberById(chequeId, (id) => base.findById(tenantId, id));
      return base.softDelete(tenantId, chequeId, deletedBy, guard);
    },
    attachClearingEntry: async (tenantId, chequeId, entryId, updatedBy) => {
      await journal.rememberById(chequeId, (id) => base.findById(tenantId, id));
      return base.attachClearingEntry(tenantId, chequeId, entryId, updatedBy);
    },
    attachBounceEntry: async (tenantId, chequeId, entryId, updatedBy) => {
      await journal.rememberById(chequeId, (id) => base.findById(tenantId, id));
      return base.attachBounceEntry(tenantId, chequeId, entryId, updatedBy);
    },
    list: (input) => base.list(input),
    findById: (tenantId, chequeId) => base.findById(tenantId, chequeId),
    findByIdForUpdate: (tenantId, chequeId) => base.findByIdForUpdate(tenantId, chequeId),
    findActiveByLinkedEntry: (tenantId, entryId) => base.findActiveByLinkedEntry(tenantId, entryId),
    findPendingByTitle: (tenantId, titleId) => base.findPendingByTitle(tenantId, titleId),
  };
}

// B-SAN3-02 (D4) — itens de OS. O findById do InMemory de itens ESCONDE linha deletada; a before-image tem de ser a
// linha CRUA (inclusive deletada), senão o rollback apagaria do mapa um item que já existia. Por isso a leitura
// da before-image vem do snapshot do tenant. Escritas multi-linha (softDeleteAllByWorkOrder, markInvoiced) guardam a
// before-image de TODAS as linhas da OS antes de mutar.
function journaledWorkOrderItems(
  base: InMemoryWorkOrderFinancialItemRepository,
  journal: TenantRowJournal<WorkOrderFinancialItem>,
  tenantId: string,
): WorkOrderFinancialItemRepository {
  const rawRow = async (id: string): Promise<WorkOrderFinancialItem | undefined> =>
    base.snapshotTenantForUow(tenantId).find((row) => row.id === id);
  const rememberWorkOrder = (workOrderId: string): void => {
    for (const row of base.snapshotTenantForUow(tenantId)) {
      if (row.workOrderId === workOrderId) journal.remember(row.id, row);
    }
  };
  return {
    // ---- escritas: before-image ANTES de mutar ----
    create: async (input) => {
      const created = await base.create(input);
      journal.remember(created.id, undefined); // não existia
      return created;
    },
    update: async (input) => {
      await journal.rememberById(input.itemId, rawRow);
      return base.update(input);
    },
    softDelete: async (tenant, workOrderId, itemId, deletedBy) => {
      await journal.rememberById(itemId, rawRow);
      return base.softDelete(tenant, workOrderId, itemId, deletedBy);
    },
    softDeleteAllByWorkOrder: async (tenant, workOrderId, deletedBy) => {
      rememberWorkOrder(workOrderId);
      return base.softDeleteAllByWorkOrder(tenant, workOrderId, deletedBy);
    },
    markInvoiced: async (input) => {
      rememberWorkOrder(input.workOrderId);
      return base.markInvoiced(input);
    },
    // ---- leituras: delegação pura ----
    listByWorkOrder: (tenant, workOrderId) => base.listByWorkOrder(tenant, workOrderId),
    listInvoiceableByWorkOrder: (tenant, workOrderId) => base.listInvoiceableByWorkOrder(tenant, workOrderId),
    listInvoiceableByWorkOrderForUpdate: (tenant, workOrderId) => base.listInvoiceableByWorkOrderForUpdate(tenant, workOrderId),
    findById: (tenant, workOrderId, itemId) => base.findById(tenant, workOrderId, itemId),
    findActiveByClientActionId: (tenant, workOrderId, clientActionId) =>
      base.findActiveByClientActionId(tenant, workOrderId, clientActionId),
  };
}

export function createMemoryFinancialUnitOfWork(deps: MemoryFinancialUowDeps): MemoryFinancialUnitOfWork {
  return new MemoryFinancialUnitOfWork(deps);
}

let defaultUowPromise: Promise<FinancialUnitOfWork> | undefined;

// Resolver default (mesmo idioma de createDefaultFinancial*Service): memória fora de produção,
// Prisma quando CORE_SAAS_PERSISTENCE=prisma. Imports dinâmicos — os singletons InMemory vivem nos
// serviços (financial-title.service/financial-entry.service) e o import estático criaria ciclo
// quando os serviços passarem a consumir a porta (F3+).
export async function createDefaultFinancialUnitOfWork(): Promise<FinancialUnitOfWork> {
  defaultUowPromise ??= createFinancialUnitOfWork();
  return defaultUowPromise;
}

export function resetFinancialUowRuntimeForTests(): void {
  defaultUowPromise = undefined;
}

async function createFinancialUnitOfWork(): Promise<FinancialUnitOfWork> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const [titleModule, entryModule, chequeModule, workOrderItemModule, customerModule, supplierModule] = await Promise.all([
      import("../financial-titles/financial-title.service.js"),
      import("../financial-entries/financial-entry.service.js"),
      import("../cheques/cheque.service.js"),
      import("../work-order-financials/work-order-financial.service.js"),
      import("../customers/customer.service.js"),
      import("../suppliers/supplier.service.js"),
    ]);
    return createMemoryFinancialUnitOfWork({
      titles: titleModule.getMemoryFinancialTitleRepositoryForTests(),
      launches: titleModule.getMemoryFinancialTitleLaunchRepositoryForTests(),
      titleChanges: titleModule.getMemoryFinancialTitleChangeRepositoryForTests(),
      entries: entryModule.getMemoryFinancialEntryRepositoryForTests(),
      abatements: entryModule.getMemoryFinancialAbatementRepositoryForTests(),
      cheques: chequeModule.getMemoryChequeRepositoryForTests(),
      workOrderItems: workOrderItemModule.getMemoryWorkOrderFinancialRepositoryForTests(),
      customers: customerModule.getMemoryCustomerRepositoryForTests(),
      suppliers: supplierModule.getMemorySupplierRepositoryForTests(),
      periodCloses: titleModule.getMemoryFinancialPeriodCloseRepositoryForTests(),
    });
  }
  const { createPrismaFinancialUnitOfWork } = await import("./financial-uow-prisma.js");
  return createPrismaFinancialUnitOfWork();
}
