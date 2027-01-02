import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nextDispatchStatuses, describeDispatchRefusal } from "../src/modules/operations/dispatches/dispatches-view.logic";
import { DispatchStatusActions } from "../src/modules/operations/dispatches/components/DispatchStatusActions";
import { DispatchActionDialog } from "../src/modules/operations/dispatches/components/DispatchActionDialog";
import { DispatchVehicleChangeForm } from "../src/modules/operations/dispatches/components/DispatchVehicleChangeForm";
import type { DispatchStatus } from "../src/modules/operations/dispatches/dispatches.types";
import { ApiError } from "../src/services/api/client";

test("T-15 próximas situações: tabela do servidor e Aceito só do técnico", () => {
  const table: Record<DispatchStatus, DispatchStatus[]> = {
    draft: ["assigned"], assigned: ["accepted", "on_route", "failed"],
    accepted: ["on_route", "arrived", "failed"], on_route: ["arrived", "failed"],
    arrived: ["in_service", "failed"], in_service: ["completed", "failed"],
    reassigned: ["accepted", "on_route", "failed"], completed: [], cancelled: [], failed: [],
  };
  for (const [status, expected] of Object.entries(table)) {
    assert.deepEqual(nextDispatchStatuses(status as DispatchStatus, { viewerIsAssigned: true }), expected);
    assert.deepEqual(nextDispatchStatuses(status as DispatchStatus, { viewerIsAssigned: false }), expected.filter(s => s !== "accepted"));
  }
});

test("T-15/T-20 Despachos conserva cancelar para quem só cancela e exige criar para ativar", () => {
  const markup = (props: Partial<Parameters<typeof DispatchStatusActions>[0]>) => renderToStaticMarkup(h(DispatchStatusActions, {
    currentStatus: "assigned", canUpdate: false, canCancel: true, close() {}, issue: null, onSubmit: async () => {}, ...props,
  }));
  assert.match(markup({}), /value="cancelled"/);
  assert.doesNotMatch(markup({ canUpdate: true, canCancel: false, viewerIsAssigned: false }), /value="accepted"/);
  assert.match(markup({ canUpdate: true, viewerIsAssigned: true }), /value="accepted"/);
  assert.doesNotMatch(markup({ currentStatus: "draft", canUpdate: true, canCreate: false }), /value="assigned"/);
  assert.match(markup({ currentStatus: "draft", canUpdate: true, canCreate: true }), /value="assigned"/);
  assert.doesNotMatch(markup({ currentStatus: "completed" }), /value="cancelled"/);
  assert.doesNotMatch(markup({}), /Situação atualizada pela operação/);
});

test("T-21 recusas distinguem motivo, código e mensagem segura", () => {
  const cases = [
    [403, "not_assigned_to_actor", "", /próprio técnico/i],
    [403, "dispatch_activation_requires_dispatcher", "", /ativar/i],
    [409, "invalid_status_transition", "FIELD_DISPATCH_WORK_ORDER_TERMINAL", /ordem.*encerrada/i],
    [409, "invalid_status_transition", "", /transição/i],
    [409, "terminal_dispatch", "", /despacho.*encerrado/i],
    [409, "active_dispatch_exists", "", /despacho aberto/i],
    [409, "technician_change_requires_authorization", "", /Atendimento iniciado/],
    [409, "dispatch_changed_concurrently", "", /outra pessoa/i],
    [409, "vehicle_choice_required", "", /viatura/i],
    [422, "target_not_field_technician", "", /Técnico de Campo/],
    [422, "tow_vehicle_unavailable", "", /viatura.*disponível/i],
    [422, "status_unchanged", "", /já está/i],
    [400, "cancel_reason_required", "", /motivo/i],
    [503, "sync_busy", "", /confirmar/i],
  ] as const;
  for (const [status, reason, code, expected] of cases) {
    const message = describeDispatchRefusal(new ApiError(status, "texto interno proibido", code, reason));
    assert.match(message, expected);
    assert.doesNotMatch(message, /texto interno/);
  }
});

test("T-26 diálogo usa a variante paisagem existente e rodapé fora do formulário", () => {
  const markup = renderToStaticMarkup(h(DispatchActionDialog, { title: "Confirmar despacho", close() {}, issue: null,
    children: h("input", { defaultValue: "Campo" }), submit: async () => {}, submitLabel: "Confirmar", busyLabel: "Gravando", blocked: false, landscape: true }));
  assert.match(markup, /ui-modal--landscape/);
  assert.ok(markup.indexOf("</form>") < markup.indexOf("ui-modal__footer"));
  assert.match(markup, /Voltar/); assert.match(markup, /Confirmar/);
});

test("T-18 formulário da viatura trava quando atendimento iniciou e sem permissão fica oculto", () => {
  const props = { context: { permissions: ["field_dispatch:create", "field_dispatch:read"] }, dispatchId: "d1", onChanged() {},
    currentDispatch: { id: "d1", workOrderId: "w1", operatorUserId: "u1", status: "arrived" as const, priority: "medium" as const, createdAt: "2027-01-02T00:00:00.000Z" } };
  const locked = renderToStaticMarkup(h(DispatchVehicleChangeForm, props));
  assert.match(locked, /disabled/); assert.match(locked, /Atendimento iniciado/);
  assert.equal(renderToStaticMarkup(h(DispatchVehicleChangeForm, { ...props, context: { permissions: ["field_dispatch:read"] } })), "");
});
