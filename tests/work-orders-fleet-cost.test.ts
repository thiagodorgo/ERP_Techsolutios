import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express, { type Request } from "express";

import { DEFAULT_ROLES, type Permission, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { WorkOrderController, type WorkOrderServiceResolver } from "../src/modules/work-orders/work-order.controller.js";
import { createWorkOrderRouter } from "../src/modules/work-orders/work-order.routes.js";
import type { WorkOrderService } from "../src/modules/work-orders/work-order.service.js";
import type { WorkOrder } from "../src/modules/work-orders/work-order.types.js";

const orderId = "10000000-0000-4000-8000-000000000001";
const tenantId = "10000000-0000-4000-8000-000000000002";
const userId = "10000000-0000-4000-8000-000000000003";
const line = { sourceType: "fuel_log" as const, sourceId: "fuel-sample", label: "Abastecimento" };
const group = { id: "fuel_log" as const, label: "Abastecimento" };
const composition = { byType: [group], lines: [line] };
const cost = {
  costCents: 13759, unpricedFuelCount: 1,
  byType: [{ ...group, costCents: 13759 }],
  lines: [{ ...line, amountCents: 13759 }],
};

const resolveService: WorkOrderServiceResolver = async () => ({
  async getForRead(_actor, id) {
    assert.equal(id, orderId);
    return { id } as WorkOrder;
  },
} satisfies Pick<WorkOrderService, "getForRead">) as WorkOrderService;

const amountRoles = new Set<Role>(["super_admin", "platform_admin", "tenant_admin", "manager", "viewer", "finance", "auditor"]);
const compositionRoles = new Set<Role>(["field_dispatcher", "operator", "technician", "field_technician"]);

test("T-F6-OS-PERFIS: composição e valores da rota para todos os perfis do catálogo", async (t) => {
  let readerFails = false;
  const app = express();
  app.use("/api/v1", createWorkOrderRouter(resolveService, undefined, undefined, async () => {
    if (readerFails) throw new Error("Falha ao ler lançamento de 13759 centavos");
    return { workOrder: cost };
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/v1/work-orders/${orderId}/fleet-cost`;
    const get = (role: Role) => fetch(url, { headers: { "x-role": role, "x-tenant-id": tenantId, "x-user-id": userId } });

    for (const role of DEFAULT_ROLES) {
      await t.test(role, async () => {
        const response = await get(role);
        const json = await response.json();
        if (!amountRoles.has(role) && !compositionRoles.has(role)) {
          assert.equal(response.status, 403);
          assert.equal(json.data, undefined);
          return;
        }
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(json.data, amountRoles.has(role) ? cost : composition);
      });
    }

    await t.test("erro da leitura sem mensagem do lançamento ou centavos", async () => {
      readerFails = true;
      const response = await get("field_technician");
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: {
        code: "FLEET_COST_UNAVAILABLE", reason: "fleet_cost_unavailable",
        message: "Não foi possível consultar a composição de frota da ordem.",
      } });
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-F6-OS-CONCESSOES: consulta de combustível requer as duas chaves e respeita negações", async (t) => {
  const controller = new WorkOrderController(resolveService, async () => ({ workOrder: cost }));
  const cases: readonly [string, readonly Permission[], readonly Permission[], boolean][] = [
    ["somente leitura operacional", [], [], false],
    ["somente ação de combustível", ["fuel_logs:read"], [], false],
    ["somente tela de combustível", ["screen:fleet.fuel"], [], false],
    ["ação e tela de combustível", ["fuel_logs:read", "screen:fleet.fuel"], [], true],
    ["tela de combustível negada", ["fuel_logs:read", "screen:fleet.fuel"], ["screen:fleet.fuel"], false],
    ["Financeiro sem Frota", ["financial_entries:read"], [], true],
    ["leitura financeira negada", ["financial_entries:read"], ["financial_entries:read"], false],
    ["contas a pagar sem Frota", ["financial_payables:read"], [], true],
    ["lado a pagar negado", ["financial_payables:read"], ["financial_payables:read"], false],
    ["itens de faturamento operacional da OS", ["work_order_financials:read"], [], false],
  ];
  for (const [name, permissions, deniedPermissions, showAmounts] of cases) {
    await t.test(name, async () => {
      const request = {
        params: { workOrderId: orderId },
        tenantContext: { tenantId, userId, roles: ["operator"], permissions: ["work_orders:read", ...permissions], deniedPermissions },
      } as unknown as Request;
      assert.deepEqual((await controller.fleetCost(request)).data, showAmounts ? cost : composition);
    });
  }
});
