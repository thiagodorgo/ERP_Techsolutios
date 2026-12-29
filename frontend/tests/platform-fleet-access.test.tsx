import assert from "node:assert/strict";
import test from "node:test";

import { button, calls, json, mount, plain, press, rows, uuid, type Call } from "./helpers/finance-live";
import { byLabel, change } from "./helpers/fill";

// B-DEPLOY-ACESSOS-INICIAIS f5 — painel "Acesso à Frota": blocos que filtram, liberar e revogar com motivo, aviso de
// módulo desligado e de perfil que não alcança.
const React = await import("react");
const { FleetAccessPanel } = await import("../src/modules/platform/components/FleetAccessPanel");

const BASE = "/platform/tenants/org-1/fleet-access";
let people = [
  { userId: uuid(1), name: "Ana Teste", roles: ["manager"], grantedScreens: ["screen:registry.vehicles"], deniedScreens: [], inaccessibleScreens: ["screen:telemetry.rastreamento"] },
  { userId: uuid(2), name: "Bruno Teste", roles: ["operator"], grantedScreens: [], deniedScreens: [], inaccessibleScreens: [] },
];
const respond = (call: Call) => {
  if (call.path === BASE) return json(200, { data: people });
  if (call.path === `${BASE}/${uuid(2)}`) {
    people = people.map((person) => (person.userId === uuid(2) ? { ...person, grantedScreens: call.method === "PUT" ? call.body.screens : [] } : person));
    return json(200, { data: {} });
  }
  return undefined;
};

test("filtra pelos blocos, libera com motivo e revoga", async () => {
  const Panel = () => React.createElement(FleetAccessPanel, { tenantId: "org-1", canManage: true, enabledModules: ["finance"] });
  const screen = await mount(Panel, { url: "/", respond });
  const { container } = screen;
  assert.match(plain(container), /Módulo desligado nesta organização/);
  assert.equal(rows(container).length, 2);
  await press(button(container, /Sem acesso/));
  assert.equal(rows(container).length, 1);
  assert.match(plain(rows(container)[0]), /Bruno Teste/);

  await press(rows(container)[0]);
  const fuel = container.querySelectorAll("input")[1];
  await change(fuel, { checked: true });
  assert.match(plain(container), /o seletor abre vazio/);
  await press(button(container, "Liberar (1)"));
  assert.match(plain(container), /Escreva o motivo/);
  assert.equal(calls.some((call) => call.method === "PUT"), false);
  await change(byLabel(container, "Motivo", "input"), { value: "Pedido da gestão" });
  await press(button(container, "Liberar (1)"));
  const put = calls.find((call) => call.method === "PUT")!;
  assert.deepEqual(put.body, { screens: ["screen:fleet.fuel"], reason: "Pedido da gestão" });
  assert.match(plain(container), /precisa entrar de novo/);

  await press(button(container, /Com acesso/));
  assert.equal(rows(container).length, 2);
  await screen.unmount();
});

test("revogar o que a releitura ainda mostra liberado é dito à pessoa", async () => {
  const Panel = () => React.createElement(FleetAccessPanel, { tenantId: "org-1", canManage: true, enabledModules: ["vehicles", "telemetry"] });
  const screen = await mount(Panel, {
    url: "/",
    respond: (call: Call) => (call.path === BASE ? json(200, { data: [people[0]] }) : call.path === `${BASE}/${uuid(1)}` ? json(200, { data: {} }) : undefined),
  });
  const { container } = screen;
  await press(rows(container)[0]);
  await change(container.querySelectorAll("input")[0], { checked: true });
  await change(byLabel(container, "Motivo", "input"), { value: "Fim do acesso" });
  await press(button(container, "Revogar (1)"));
  assert.equal(calls.find((call) => call.method === "DELETE")!.body.reason, "Fim do acesso");
  assert.match(plain(container), /Continua liberado por outra origem: Viaturas/);
  await screen.unmount();
});

test("sem poder de mudar, não há ações; falha de leitura é erro, nunca lista vazia", async () => {
  const Panel = () => React.createElement(FleetAccessPanel, { tenantId: "org-1", canManage: false, enabledModules: ["vehicles", "telemetry"] });
  const screen = await mount(Panel, { url: "/", respond });
  await press(rows(screen.container)[0]);
  assert.equal(button(screen.container, /^Liberar|Revogar/) ?? null, null);
  assert.doesNotMatch(plain(screen.container), /Liberar \(|Módulo desligado/);
  assert.match(plain(screen.container), /não libera nem revoga/);
  await screen.unmount();

  const broken = await mount(Panel, { url: "/", respond: (call: Call) => (call.path === BASE ? json(500, {}) : undefined) });
  assert.match(plain(broken.container), /Não foi possível carregar o acesso à Frota/);
  assert.equal(rows(broken.container).length, 0);
  await broken.unmount();
});
