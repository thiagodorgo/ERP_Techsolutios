import type { Prisma } from "@prisma/client";

import { deriveCompetencia } from "../../config/business-time.js";
import { PrismaDamageRepository } from "../damages/damage-prisma.repository.js";
import { FinancialTitleError } from "../financial-titles/financial-title.types.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { PrismaFuelLogRepository } from "../fuel-logs/fuel-log-prisma.repository.js";
import { FuelLogService } from "../fuel-logs/fuel-log.service.js";
import { FuelLogError } from "../fuel-logs/fuel-log.types.js";
import { PrismaMaintenanceOrderItemRepository } from "../maintenance-orders/maintenance-order-item-prisma.repository.js";
import { PrismaMaintenanceOrderRepository } from "../maintenance-orders/maintenance-order-prisma.repository.js";
import { MaintenanceOrderService } from "../maintenance-orders/maintenance-order.service.js";
import { MaintenanceOrderError } from "../maintenance-orders/maintenance-order.types.js";
import { ExpenseManagementError, type ExpenseItem } from "./expense-management.types.js";

/** O que a Frota já fez com o registro que nasceu deste gasto, lido com a linha travada. */
export type FleetEffectState = {
  readonly kind: NonNullable<ExpenseItem["fleetEffectKind"]>;
  readonly status?: string;
  readonly discountStatus?: string;
  /** Dano: ordens de conserto abertas ou concluídas. Ordem: serviços e peças lançados depois. */
  readonly followUps: number;
};

/**
 * A Frota avançou? Devolve o porquê, ou `undefined` quando o registro continua como nasceu do gasto.
 * A ordem do RDV já NASCE concluída (é um serviço pago): "concluída" sozinha não é avanço. Avanço é o que veio depois.
 */
export function fleetAdvanceReason({ kind, status, discountStatus, followUps }: FleetEffectState): string | undefined {
  if (kind === "damage") {
    if (followUps > 0) return "O conserto deste dano já tem ordem de manutenção na Frota.";
    if (status !== "registrado") return "A Frota já deu andamento a este dano.";
    if (discountStatus !== "no_driver") return "A Frota já ligou este dano a um motorista.";
  }
  if (kind === "maintenance_order") {
    if (followUps > 0) return "A Frota já lançou serviços ou peças nesta manutenção.";
    if (status !== "concluida") return "A Frota já deu outro andamento a esta manutenção.";
  }
  return undefined;
}

function advanced(message: string, reason = "fleet_effect_advanced"): ExpenseManagementError {
  return new ExpenseManagementError(409, "EXPENSE_REPORT_LOCKED", reason, `${message} O gasto não foi retirado; fale com o gestor.`);
}

/**
 * Desfaz na Frota o que o gasto criou, na transação da retirada, pelo caminho de inativar de cada módulo. Ordem das
 * travas: pessoa → relatório (quem chama) → período → registro da Frota → conta. Recusa volta tudo atrás.
 */
export async function undoExpenseFleetEffectInTx(
  tx: Prisma.TransactionClient,
  input: { readonly tenantId: string; readonly actorUserId: string; readonly financeEnabled: boolean; readonly item: ExpenseItem },
): Promise<void> {
  const { tenantId, actorUserId, item } = input;
  const { fleetEffectKind: kind, fleetEffectId: id } = item;
  if (!kind || !id) return;
  const actor = { tenantId, userId: actorUserId, roles: [], permissions: [] };
  const ledger = createFinancialUowContextForTx(tx, tenantId);
  await ledger.assertPeriodOpenShared(deriveCompetencia(item.spentAt), (period) =>
    advanced(`O período ${period.split("-").reverse().join("/")} já foi fechado.`, "period_closed"));
  const finance: FinancialUowContext | undefined = input.financeEnabled ? ledger : undefined;
  const off = { is_active: false };

  try {
    if (kind === "fuel_log") {
      const fuelLogs = new PrismaFuelLogRepository(tx);
      if (!(await fuelLogs.findByIdForUpdate(tenantId, id))?.isActive) return;
      await new FuelLogService(fuelLogs, {
        // O abastecimento do RDV é sempre de posto externo: não há baixa de tanque para devolver.
        unit: { run: (_actor, work) => work({
          fuelLogs, finance, postExit: async () => {}, reverseExit: async () => {}, hasReversedExit: async () => false,
        }) },
      }).update(actor, id, off);
      return;
    }

    if (kind === "damage") {
      await tx.$queryRaw`SELECT id FROM damages WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      const damages = new PrismaDamageRepository(tx);
      const damage = await damages.findById(tenantId, id);
      if (!damage?.isActive) return;
      const followUps = await tx.maintenanceOrder.count({
        where: { tenant_id: tenantId, damage_id: id, is_active: true, status: { not: "cancelada" } },
      });
      const reason = fleetAdvanceReason({ kind, status: damage.status, discountStatus: damage.discountStatus, followUps });
      if (reason) throw advanced(reason);
      // Sem motorista não existe desconto nem débito no extrato (CHECK da tabela): inativar é só esta escrita.
      await damages.update({ tenantId, damageId: id, isActive: false, updatedBy: actorUserId });
      return;
    }

    await tx.$queryRaw`SELECT id FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    const orders = new PrismaMaintenanceOrderRepository(tx);
    const lines = new PrismaMaintenanceOrderItemRepository(tx);
    const order = await orders.findById(tenantId, id);
    if (!order?.isActive) return;
    const reason = fleetAdvanceReason({ kind, status: order.status, followUps: (await lines.listByOrder(tenantId, id)).length });
    if (reason) throw advanced(reason);
    const scope = await finance?.lockActorYardScope(actorUserId);
    const unit = { run: <T>(_actor: unknown, _ids: readonly string[], work: (...args: [typeof orders, typeof lines, FinancialUowContext?, typeof scope?]) => Promise<T>) =>
      work(orders, lines, finance, scope) };
    await new MaintenanceOrderService(orders, { costUnit: unit }, lines).update(actor, id, off);
  } catch (error) {
    if (error instanceof FinancialTitleError) throw advanced("A conta deste gasto já avançou no Financeiro.");
    if (error instanceof FuelLogError || error instanceof MaintenanceOrderError) {
      throw advanced("A Frota já deu andamento a este gasto.");
    }
    throw error;
  }
}
