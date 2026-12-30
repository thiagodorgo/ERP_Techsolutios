import { PrismaClassificationActionRepository } from "../financial-titles/financial-title-classification-prisma.repository.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { PrismaChequeRepository } from "../cheques/cheque-prisma.repository.js";
import { PrismaCustomerRepository } from "../customers/customer-prisma.repository.js";
import { PrismaFinancialEntryRepository, linkedYardIdsTx, lockCashSessionIfOpenTx, assertCashDrawerBalanceTx } from "../financial-entries/financial-entry-prisma.repository.js";
import { NO_FINANCIAL_REACH, UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { PrismaFinancialAbatementRepository } from "../financial-entries/financial-abatement-prisma.repository.js";
import {
  PrismaFinancialTitleRepository,
  assertPeriodOpenSharedInTx,
} from "../financial-titles/financial-title-prisma.repository.js";
import { PrismaFinancialTitleLaunchRepository } from "../financial-titles/financial-title-launch-prisma.repository.js";
import { PrismaFinancialTitleChangeRepository } from "../financial-titles/financial-title-change-prisma.repository.js";
import { PrismaWorkOrderFinancialItemRepository } from "../work-order-financials/work-order-financial-prisma.repository.js";
import { PrismaCostCenterRepository } from "../registry/financial-classifications/financial-classifications-prisma.repository.js";
import { PrismaSupplierRepository } from "../suppliers/supplier-prisma.repository.js";
import { readVehicleBaseYardOnTx } from "../vehicles/vehicle-base-yard-history.js";
import type { FinancialUnitOfWork, FinancialUowContext } from "./financial-uow.js";

// B-O6R-02 — implementação Prisma da porta de Unit of Work do financeiro: `run` abre UMA transação
// tenant-scoped (withTenantRls) e entrega repositórios LIGADOS a essa transação (os construtores já
// aceitam PrismaExecutor = PrismaClient | TransactionClient). O work lançar = rollback de tudo —
// inclusive do lançamento do perdedor numa corrida (DIN-001, F3). `assertPeriodOpenShared` delega ao
// guard in-tx único (trava SHARED + re-check, DIN-008) — a mesma chave/expressão do close
// (src/database/financial-period-lock.ts).
// B-LEG-M03-04a — construtor do CONTEXTO da unidade ligado a uma transação JÁ ABERTA. Exportado para
// que o ato atômico de outros módulos (quitação manual do charging) reuse as MESMAS peças financeiras
// (repositórios ligados ao tx + guard de período in-tx) dentro da SUA transação RLS, sem abrir uma
// segunda transação no meio ("adaptar a unidade existente ao mesmo tx e RLS" — plano B-LEG-M03-04 §3).
export function createFinancialUowContextForTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  // B-LEG-M09-03a — o PrismaClient de onde `tx` nasceu; o recorte de acesso do prestador (withAccessUnit) o exige.
  rootClient?: PrismaClient,
): FinancialUowContext {
  const entries = new PrismaFinancialEntryRepository(tx);
  return {
    isFleetManagedFuelLog: async (sourceId) => {
      const fuel = await tx.fuelLog.findFirst({ where: { tenant_id: tenantId, id: sourceId }, select: { is_active: true, payment_mode: true } });
      return !!fuel && fuel.is_active && fuel.payment_mode !== "not_informed";
    },
    findActiveCostCenterIdByName: async (name) => {
      const center = await new PrismaCostCenterRepository(tx).findByName(tenantId, name);
      return center?.isActive ? center.id : undefined;
    },
    vehicleBaseYardOn: (vehicleId, day) => readVehicleBaseYardOnTx(tx, tenantId, vehicleId, day),
    titles: new PrismaFinancialTitleRepository(tx),
    classificationActions: new PrismaClassificationActionRepository(tx),
    validateClassification: async (centerId, originId) => {
      const [center, origin] = await Promise.all([
        tx.costCenter.findFirst({ where: { tenant_id: tenantId, id: centerId, is_active: true }, select: { id: true } }),
        tx.financialCategory.findFirst({ where: { id: originId, kind: "ORIGEM", is_active: true, OR: [{ tenant_id: tenantId }, { tenant_id: null }] }, select: { id: true } }),
      ]);
      return { center: !!center, origin: !!origin };
    },
    // B-LEG-M04-02b (§3.4) — a reivindicação da chave roda NA transação da unidade: o ON CONFLICT
    // DO NOTHING espera o vencedor e o rollback desfaz lançamento e parcelas juntos.
    launches: new PrismaFinancialTitleLaunchRepository(tx),
    // B-LEG-M04-02c (§3.8) — o histórico do título roda NA transação da unidade: a linha commita
    // junto com a alteração e o rollback desfaz as duas (A20).
    titleChanges: new PrismaFinancialTitleChangeRepository(tx),
    entries,
    abatements: new PrismaFinancialAbatementRepository(tx),
    cheques: new PrismaChequeRepository(tx),
    linkedAccountYardIds: (accountId) => linkedYardIdsTx(tx, tenantId, accountId),
    // B-SAN3-02 (D4) — itens de OS no MESMO tx: FOR UPDATE + carimbo commitam ou morrem com o título.
    workOrderItems: new PrismaWorkOrderFinancialItemRepository(tx),
    // B-LEG-M04-01 (A-02) — pessoa no MESMO tx do título (cadastro rápido atômico).
    customers: new PrismaCustomerRepository(tx),
    suppliers: new PrismaSupplierRepository(tx, rootClient),
    reserveLedgerAccounts: (accountIds) => entries.reserveLedgerAccounts(tenantId, accountIds),
    lockCashSessionIfOpen: (cashSessionId) => lockCashSessionIfOpenTx(tx, tenantId, cashSessionId),
    assertCashDrawerBalance: (cashSessionId, amount) => assertCashDrawerBalanceTx(tx, tenantId, cashSessionId, amount),
    assertPeriodOpenShared: (period, onClosed) => assertPeriodOpenSharedInTx(tx, tenantId, period, onClosed),
    // B-SEG-FINANCEIRO-PATIO — primeiro a trava da pessoa, depois a releitura do alcance efetivo na mesma transação.
    lockActorYardScope: async (userId) => {
      if (!UUID_RE.test(userId)) return NO_FINANCIAL_REACH;
      await entries.lockActorForScope(tenantId, userId);
      return readEffectiveReachInTx(tx, { tenantId, userId });
    },
  };
}

export class PrismaFinancialUnitOfWork implements FinancialUnitOfWork {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(tenantId: string, work: (ctx: FinancialUowContext) => Promise<T>): Promise<T> {
    return withTenantRls(this.prisma, tenantId, async (tx) => work(createFinancialUowContextForTx(tx, tenantId, this.prisma)));
  }
}

export async function createPrismaFinancialUnitOfWork(): Promise<PrismaFinancialUnitOfWork> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaFinancialUnitOfWork(prisma);
}
