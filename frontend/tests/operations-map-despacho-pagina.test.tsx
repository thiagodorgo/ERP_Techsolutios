import assert from "node:assert/strict";
import test, { after } from "node:test";

import { all, act, assertSemErroNoConsole, calls, event, montar, servidor, settle } from "./helpers/pagina-viva";
import { propsOf, text } from "./helpers/mini-dom";

const { OperationsMapPage } = await import("../src/modules/operations/map/pages/OperationsMapPage");
after(assertSemErroNoConsole);

const agora = new Date().toISOString();
const pagina = (items: readonly unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });
const tecnico = { id: "loc-1", operatorUserId: "tec-1", userId: "tec-1", displayName: "Técnico Um", status: "available", latitude: -23.43, longitude: -51.93, capturedAt: agora };
const chamado = {
  id: "wo-1", code: "OS-00001", title: "Guincho", status: "open", priority: "medium", serviceAddress: "Av. das Flores, 100",
  serviceLatitude: -23.42, serviceLongitude: -51.94, createdAt: agora, updatedAt: agora,
};

test("T-11 na página: soltar no técnico e Alocar só abrem a confirmação; nada grava antes do sim", async () => {
  servidor((call) => {
    if (call.method !== "GET") return { status: 405, body: {} };
    if (call.path === "/field-locations/latest") return { body: { data: [tecnico] } };
    if (call.path === "/work-orders") return { body: pagina([chamado]) };
    if (call.path === "/operations/dispatches") return { body: pagina([]) };
    if (call.path === "/operations/vehicle-assignments") return { body: { items: [] } };
    return null;
  });
  const view = await montar({
    page: OperationsMapPage, route: "/operations/map",
    permissions: ["field_location:read", "work_orders:read", "field_dispatch:read", "field_dispatch:create"],
  });
  const linha = () => all(view.container, (el) => el.getAttribute("data-tec") !== null)[0]!;
  const janelas = () => view.dialogs().filter((el) => text(el).includes("Confirmar despacho"));
  const gravacoes = () => calls.filter((call) => call.method !== "GET" && !call.path.endsWith("/routes"));
  const voltar = async () => {
    await view.press(view.button("Voltar", janelas()[0]), "Voltar");
    assert.equal(janelas().length, 0, "Voltar fecha a confirmação");
  };
  try {
    await settle();
    assert.ok(linha(), view.text());

    await act(async () => (propsOf(linha()).onDrop as (ev: unknown) => void)(event(linha(), { dataTransfer: { getData: () => "wo-1" } })));
    await settle();
    assert.equal(janelas().length, 1, "soltar na lista abre a confirmação");
    assert.deepEqual(gravacoes(), []);
    await voltar();

    await view.press(view.button("Alocar", view.container), "Alocar");
    assert.equal(janelas().length, 1, "Alocar abre a confirmação");
    assert.deepEqual(gravacoes(), []);
    await voltar();
  } finally {
    await view.unmount();
  }
});
