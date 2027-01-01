import assert from "node:assert/strict";
import test from "node:test";

import { button, calls, json, mount, plain, press, release, rows, uuid, type Call } from "./helpers/finance-live";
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
  assert.doesNotMatch(plain(container), /o seletor abre vazio/, "a Frota tem a própria lista de veículos: a tela não depende do cadastro");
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
  assert.match(plain(container), /Continua liberado por outra origem: Veículos/);
  await screen.unmount();
});

test("informa que a alteração foi salva quando a releitura falha e permite conferir sem repetir a escrita", async () => {
  const Panel = () => React.createElement(FleetAccessPanel, { tenantId: "org-1", canManage: true, enabledModules: ["vehicles", "telemetry"] });
  let saved = false;
  let reloads = 0;
  const screen = await mount(Panel, {
    url: "/",
    respond: (call: Call) => {
      if (call.path === BASE && call.method === "GET") {
        if (saved && ++reloads === 1) return json(500, {});
        const person = people[0];
        return json(200, { data: [{ ...person, grantedScreens: saved ? [] : person.grantedScreens }] });
      }
      if (call.path === `${BASE}/${uuid(1)}` && call.method === "DELETE") {
        saved = true;
        return new Response(null, { status: 204 });
      }
      return undefined;
    },
  });
  const { container } = screen;
  try {
    await press(rows(container)[0]);
    await change(container.querySelectorAll("input")[0], { checked: true });
    await change(byLabel(container, "Motivo", "input"), { value: "Fim do acesso" });
    await press(button(container, "Revogar (1)"));

    assert.match(plain(container), /Revogação registrada para Ana Teste/);
    assert.match(plain(container), /Ainda não foi possível conferir as telas liberadas/);
    assert.equal(rows(container).length, 0);

    await press(button(container, "Tentar de novo"));
    assert.match(plain(rows(container)[0]), /Nenhuma/);
    assert.doesNotMatch(plain(container), /Ainda não foi possível conferir/);
    assert.equal(calls.filter((call) => call.method === "DELETE").length, 1);
  } finally {
    await screen.unmount();
  }
});

test("permite revogar uma liberação registrada mesmo quando o perfil não abre a tela", async () => {
  const Panel = () => React.createElement(FleetAccessPanel, { tenantId: "org-1", canManage: true, enabledModules: ["vehicles", "telemetry"] });
  const fuel = "screen:fleet.fuel";
  let registered = true;
  const person = { ...people[0], grantedScreens: [], inaccessibleScreens: [fuel] };
  const screen = await mount(Panel, {
    url: "/",
    respond: (call: Call) => {
      if (call.path === BASE) return json(200, { data: [{ ...person, revocableScreens: registered ? [fuel] : [] }] });
      if (call.path === `${BASE}/${person.userId}` && call.method === "DELETE") {
        registered = false;
        return new Response(null, { status: 204 });
      }
      return undefined;
    },
  });
  const { container } = screen;
  try {
    assert.match(plain(rows(container)[0]), /Nenhuma/);
    await press(rows(container)[0]);
    await change(container.querySelectorAll("input")[1], { checked: true });
    assert.equal(Boolean(button(container, "Liberar (1)")), false);
    await change(byLabel(container, "Motivo", "input"), { value: "Fim do acesso" });
    await press(button(container, "Revogar (1)"));
    assert.deepEqual(calls.find((call) => call.method === "DELETE")?.body, { screens: [fuel], reason: "Fim do acesso" });
    assert.match(plain(container), /Revogação registrada/);
  } finally {
    await screen.unmount();
  }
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

for (const operation of ["grant", "revoke"] as const) {
  test(`CA-20 trocar de organização durante ${operation === "grant" ? "liberação" : "revogação"} mantém a lista e os avisos da organização atual`, async () => {
    const target = "screen:registry.vehicles";
    const person = {
      userId: uuid(41), name: "Pessoa da organização anterior", roles: ["manager"],
      grantedScreens: operation === "revoke" ? [target] : [], deniedScreens: [], inaccessibleScreens: [],
    };
    const nextPerson = { ...person, userId: uuid(42), name: "Pessoa da organização atual", grantedScreens: [] };
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const Panel = () => {
      const [tenantId, setTenantId] = React.useState("org-1");
      return React.createElement(React.Fragment, null,
        React.createElement("button", { onClick: () => setTenantId("org-2") }, "Ver outra organização"),
        React.createElement(FleetAccessPanel, { tenantId, canManage: true, enabledModules: ["vehicles", "telemetry"] }),
      );
    };
    const screen = await mount(Panel, {
      url: "/",
      respond: (call) => {
        if (call.path === `${BASE}/${person.userId}`) return pending;
        if (call.path === BASE) return json(200, { data: [person] });
        if (call.path === "/platform/tenants/org-2/fleet-access") return json(200, { data: [nextPerson] });
        return undefined;
      },
    });
    try {
      await press(rows(screen.container)[0]);
      await change(screen.container.querySelectorAll("input")[0], { checked: true });
      await change(byLabel(screen.container, "Motivo", "input"), { value: "Decisão para a organização anterior" });
      await press(button(screen.container, operation === "grant" ? "Liberar (1)" : "Revogar (1)"));
      assert.equal(calls.filter((call) => call.method === (operation === "grant" ? "PUT" : "DELETE")).length, 1);

      await press(button(screen.container, "Ver outra organização"));
      assert.match(plain(screen.container), /Pessoa da organização atual/);
      const before = calls.length;
      await release(() => finish(new Response(null, { status: 204 })));

      assert.match(plain(screen.container), /Pessoa da organização atual/, "a confirmação anterior não substitui a lista atual");
      assert.doesNotMatch(plain(screen.container), /Pessoa da organização anterior|Alteração registrada|Decisão para a organização anterior/);
      assert.equal(calls.slice(before).some((call) => call.path === BASE), false, "não relê a organização que já saiu da tela");
    } finally {
      finish(new Response(null, { status: 204 }));
      await screen.unmount();
    }
  });
}
