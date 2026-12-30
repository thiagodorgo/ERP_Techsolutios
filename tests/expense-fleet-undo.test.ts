import assert from "node:assert/strict";
import { test } from "node:test";

import { fleetAdvanceReason, type FleetEffectState } from "../src/modules/expense-management/expense-fleet-undo.js";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import { InMemoryMaintenanceOrderRepository } from "../src/modules/maintenance-orders/maintenance-order.repository.js";

test("a retirada só segue quando a Frota não mexeu no registro que nasceu do gasto", () => {
  const damage: FleetEffectState = { kind: "damage", status: "registrado", discountStatus: "no_driver", followUps: 0 };
  const order: FleetEffectState = { kind: "maintenance_order", status: "concluida", followUps: 0 };
  for (const untouched of [damage, order, { kind: "fuel_log", followUps: 0 } as const]) assert.equal(fleetAdvanceReason(untouched), undefined);

  for (const [state, message] of [
    [{ ...damage, followUps: 1 }, /ordem de manutenção/],
    [{ ...damage, status: "em_tratativa" }, /andamento a este dano/],
    [{ ...damage, discountStatus: "pending" }, /motorista/],
    [{ ...order, followUps: 1 }, /serviços ou peças/],
    [{ ...order, status: "em_execucao" }, /andamento a esta manutenção/],
  ] as const) assert.match(fleetAdvanceReason(state) ?? "", message);
});

test("a leitura do gasto retirado não barra a certa; os demais registros inativos seguem contando", async () => {
  const tenantId = "t";
  const vehicleId = "v";
  const fuel = new InMemoryFuelLogRepository();
  const orders = new InMemoryMaintenanceOrderRepository();
  const seed = async (odometer: number, isActive: boolean, fromReport: boolean) => {
    fuel.restoreOneForUow(tenantId, String(odometer), { id: String(odometer), tenantId, vehicleId, odometer, isActive, paymentMode: fromReport ? "expense_report" : "on_account" } as never);
    orders.restoreForCostUnit({ id: String(odometer), tenantId, vehicleId, odometer, isActive, expenseItemId: fromReport ? "item" : undefined } as never);
  };
  const max = () => Promise.all([fuel, orders].map((repository) => repository.maxOdometerForVehicle(tenantId, vehicleId)));
  await seed(100, true, true);
  await seed(900, false, true);
  assert.deepEqual(await max(), [100, 100]);
  await seed(500, false, false);
  assert.deepEqual(await max(), [500, 500]);
});
