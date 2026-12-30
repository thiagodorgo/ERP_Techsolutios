import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import * as adapter from "../src/modules/fleet/maintenance/maintenance-orders.adapter";
import { MaintenanceFormModal } from "../src/modules/fleet/maintenance/components/MaintenanceFormModal";
import type { MaintenanceOrder } from "../src/modules/fleet/maintenance/maintenance-orders.types";
import { AuthProvider } from "../src/providers/AuthProvider";
import { TenantProvider } from "../src/providers/TenantProvider";
import { installMiniDom } from "./helpers/mini-dom";

const ORDER = {
  id: "mo-frota-1",
  vehicleId: "veh-frota-1",
  type: "preventiva",
  status: "agendada",
  scheduledFor: null,
  completedAt: null,
  cost: null,
  supplier: null,
  odometer: 12_000,
  nextDueAt: null,
  nextDueOdometer: 13_500,
  description: "Revisão por quilometragem",
  isActive: true,
  itemCount: 0,
  itemsTotal: 0,
  createdAt: "2026-12-17T10:00:00.000Z",
  updatedAt: "2026-12-17T10:00:00.000Z",
} as MaintenanceOrder;

test("CA-F13-2 mostra os campos de orçamento na criação e lê o prazo da API", () => {
  const props = { vehicles: [], context: {}, onClose: () => undefined, onSaved: () => undefined };
  const creation = renderToString(<MaintenanceFormModal {...props} order={null} />);
  assert.match(creation, /Custo previsto/);
  assert.match(creation, /Prazo para orçamento/);
  installMiniDom();
  const edition = renderToString(
    <AuthProvider>
      <TenantProvider>
        <MaintenanceFormModal {...props} order={ORDER} />
      </TenantProvider>
    </AuthProvider>,
  );
  assert.doesNotMatch(edition, /Prazo para orçamento/);
  const adapted = adapter.adaptMaintenanceOrderResponse({ data: { ...ORDER, budgetDueDate: "2027-02-20" } });
  assert.equal(adapted?.budgetDueDate, "2027-02-20");
});

test("[CA-10] adapter preserva next_due_odometer no round-trip", () => {
  const adapted = adapter.adaptMaintenanceOrderResponse({ data: { ...ORDER, nextDueOdometer: undefined, next_due_odometer: 13_500 } });
  assert.equal((adapted as MaintenanceOrder & { nextDueOdometer?: number } | null)?.nextDueOdometer, 13_500);
});

test("[CA-10] modal real edita o limiar e identifica fonte Traccar com data", () => {
  const html = renderToString(
    <MaintenanceFormModal
      order={null}
      vehicles={[]}
      context={{}}
      onClose={() => undefined}
      onSaved={() => undefined}
    />,
  );
  assert.match(html, /Próxima manutenção por quilometragem/);
  assert.match(html, /maintenance-field-next-due-odometer/);

  const formatSuggestion = (adapter as unknown as {
    formatOdometerSuggestion?: (suggestion: { suggestedOdometer: number; source: "traccar"; recordedAt: string }) => string;
  }).formatOdometerSuggestion;
  assert.equal(typeof formatSuggestion, "function", "o texto exibido pelo modal deve ter um formatador testável");
  const text = formatSuggestion?.({ suggestedOdometer: 12_345, source: "traccar", recordedAt: "2026-12-17T14:30:00.000Z" }) ?? "";
  assert.match(text, /Traccar/);
  assert.match(text, /17\/12\/2026/);
});
