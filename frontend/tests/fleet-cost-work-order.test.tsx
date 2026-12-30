import assert from "node:assert/strict";
import test from "node:test";
import React from "react";

import { calls, json, link, mount, plain, uuid } from "./helpers/finance-live";
import { GeneralInfoTab } from "../src/modules/work-orders/components/tabs/GeneralInfoTab";
import type { WorkOrderDetail } from "../src/modules/work-orders/work-orders.types";

const order: WorkOrderDetail = {
  id: uuid(51),
  code: "OS-51",
  title: "Atendimento de exemplo",
  status: "assigned",
  priority: "high",
  createdAt: "2026-12-29T10:00:00.000Z",
  links: null,
};

test("[CA-F6-CUSTO-OS] leitor de OS vê só a composição da sua ordem; valores e ficha exigem acesso à Frota", async () => {
  const path = `/work-orders/${order.id}/fleet-cost`;
  for (const fleetAccess of [false, true]) {
    const permissions = fleetAccess
      ? ["work_orders:read", "fuel_logs:read", "screen:fleet.fuel"]
      : ["work_orders:read"];
    const screen = await mount(() => (
      <GeneralInfoTab workOrder={order} timeline={[]} context={{ tenantId: "org-financeiro" }}
        permissions={permissions} canDecide={false} />
    ), {
      url: `/work-orders/${order.id}`, permissions,
      respond: (call) => call.path === path
        // Sem acesso à Frota, o servidor responde só a composição, sem valor nenhum.
        ? json(200, { data: !fleetAccess ? {
          byType: [{ id: "fuel_log", label: "Abastecimento" }],
          lines: [{ sourceType: "fuel_log", sourceId: uuid(52), label: "Abastecimento vinculado" }],
        } : {
          costCents: 19050, unpricedFuelCount: 3,
          byType: [{ id: "fuel_log", label: "Abastecimento", costCents: 19050 }],
          lines: [{ sourceType: "fuel_log", sourceId: uuid(52), label: "Abastecimento vinculado", amountCents: 19050 }],
        } })
        : undefined,
    });
    try {
      assert.equal(calls.filter((call) => call.path.endsWith("/fleet-cost")).length, 1);
      assert.equal(calls.find((call) => call.path === path)?.method, "GET");
      assert.equal(/190,50/u.test(plain(screen.container)), fleetAccess);
      assert.equal(/NaN|undefined/u.test(plain(screen.container)), false);
      assert.equal(/3 abastecimentos sem preço/u.test(plain(screen.container)), fleetAccess);
      assert.match(plain(screen.container), /Abastecimento vinculado/u);
      assert.equal(link(screen.container, "Abastecimento vinculado")?.getAttribute("href"), fleetAccess ? `/fleet/fuel?record=${uuid(52)}` : undefined);
    } finally {
      await screen.unmount();
    }
  }
});
