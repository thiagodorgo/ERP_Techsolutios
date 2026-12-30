import type { PrismaClient } from "@prisma/client";

import { isUniqueViolationOf, PrismaInventoryRepository } from "../inventory/inventory-prisma.repository.js";
import type { InventoryRepository } from "../inventory/inventory.repository.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { lockOpenCashSessionsTx } from "../financial-entries/financial-entry-prisma.repository.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { lockFleetCardInTx } from "../fleet-cards/fleet-card-prisma.repository.js";
import { readVehicleBaseYardOnTx } from "../vehicles/vehicle-base-yard-history.js";
import { InventoryService } from "../inventory/inventory.service.js";
import { runStockTransaction, type StockRetryClock } from "../inventory/stock-retry.js";
import { PrismaFuelLogRepository } from "./fuel-log-prisma.repository.js";
import type { FuelLogRepository } from "./fuel-log.repository.js";
import type { FuelLogUnit, FuelLogUnitOfWork } from "./fuel-log.service.js";
import { FuelLogActionTakenError, type FuelLogActorContext } from "./fuel-log.types.js";

const SOURCE_TYPE = "fuel_log";

/** O índice que faz a mesma chave valer uma vez só na organização (migração 20261224020000). */
const CLIENT_ACTION_INDEX = { name: "fuel_logs_client_action_key", columns: ["tenant_id", "client_action_id"] } as const;

// B-FROTA-INTERLIGADA F0a — o abastecimento e a baixa (ou a devolução) do estoque num ATO SÓ: `run` abre UMA transação da
// organização e entrega os dois repositórios LIGADOS a ela. O embrulho RLS do estoque abriria outra transação e deixaria a
// baixa gravada quando o abastecimento falhasse. Se o `work` lança, nada fica: nem abastecimento, nem movimento, nem saldo.
//
// Travas: criar trava o item do estoque e só então grava a linha nova; desativar trava a linha já existente e depois o item.
// Criar nunca espera por uma linha já existente, então as duas ordens não se cruzam.
export class PrismaFuelLogUnitOfWork implements FuelLogUnitOfWork {
  constructor(private readonly prismaClient: PrismaClient, private readonly retryClock?: StockRetryClock) {}

  async run<T>(actor: FuelLogActorContext, work: (unit: FuelLogUnit) => Promise<T>): Promise<T> {
    const prisma = this.prismaClient;
    try {
      return await runStockTransaction(prisma, actor.tenantId, async (tx) => {
        const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: actor.tenantId }, select: { modules: true } });
        const unit = bindUnit(actor, {
          fuelLogs: new PrismaFuelLogRepository(tx),
          inventory: new PrismaInventoryRepository(tx),
          finance: normalizeModuleKeys(tenant.modules).includes("finance") ? createFinancialUowContextForTx(tx, actor.tenantId, prisma) : undefined,
        });
        return work({
          ...unit,
          requireOpenDrawer: async (yardId, accountId) => {
            await lockOpenCashSessionsTx(tx, actor.tenantId, yardId, [accountId], true);
          },
          // A trava da viatura segura a troca de base até a conta nascer; o pátio sai do histórico, no dia do gasto.
          readVehicleBaseYard: async (vehicleId, day) => {
            await tx.$queryRaw`
              SELECT id FROM vehicles
              WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${vehicleId}::uuid
              FOR SHARE
            `;
            return readVehicleBaseYardOnTx(tx, actor.tenantId, vehicleId, day);
          },
          lockFleetCard: (fleetCardId) => lockFleetCardInTx(tx, actor.tenantId, fleetCardId),
        });
      }, this.retryClock);
    } catch (error) {
      // Aqui a transação já foi desfeita: quem chama pode reler o vencedor numa transação nova.
      if (isUniqueViolationOf(error, CLIENT_ACTION_INDEX)) throw new FuelLogActionTakenError();
      throw error;
    }
  }
}

function bindUnit(
  actor: FuelLogActorContext,
  repositories: { readonly fuelLogs: FuelLogRepository; readonly inventory: InventoryRepository; readonly finance?: FinancialUowContext },
): FuelLogUnit {
  const { fuelLogs, inventory } = repositories;
  // O mesmo serviço de estoque de sempre (posse do item, combustível, saldo), agora sobre a transação do ato.
  const stock = new InventoryService(inventory);

  return {
    fuelLogs,
    finance: repositories.finance,
    postExit: async (input) => {
      await stock.createExitForSource(actor, {
        sourceType: SOURCE_TYPE,
        sourceId: input.sourceId,
        itemId: input.stockItemId,
        quantity: input.quantity,
        vehicleId: input.vehicleId,
      });
    },
    reverseExit: async (fuelLogId) => {
      await stock.removeExitForSource(actor, SOURCE_TYPE, fuelLogId);
    },
    hasReversedExit: async (fuelLogId) => {
      const exit = await inventory.findExitBySource(actor.tenantId, SOURCE_TYPE, fuelLogId);

      return exit !== undefined && (await inventory.isExitReversed(actor.tenantId, exit.id));
    },
  };
}

export async function createPrismaFuelLogUnitOfWork(): Promise<PrismaFuelLogUnitOfWork> {
  const { prisma } = await import("../../database/prisma.js");

  return new PrismaFuelLogUnitOfWork(prisma);
}
