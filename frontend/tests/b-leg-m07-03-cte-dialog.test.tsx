import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, dom, json, mount, plain, press, type, type Call } from "./helpers/finance-live";

const React = await import("react");
const { CteProcessPanel } = await import("../src/modules/finance/fiscal-documents/components/CteProcessPanel");

const path = "/impound-processes/processo-cte/cte";
const grants = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:cte"];
const route = {
  version: 1,
  origin: { city: "Recife", uf: "PE", ibge: "2611606" },
  destination: { city: "Olinda", uf: "PE", ibge: "2609600" },
};
const respond = (call: Call) => call.path === path ? json(200, { data: [] })
  : call.path === `${path}/transport-confirmation` ? json(200, { data: route }) : undefined;
const Panel = () => <CteProcessPanel processId="processo-cte" yardId="patio-cte" />;

test("T-16 CT-e oculta confirmação sem ação ou sem tela efetiva, inclusive administrador", async () => {
  for (const permissions of [[], [grants[0]!], [grants[0]!, grants[1]!], [grants[0]!, grants[2]!]]) {
    const screen = await mount(Panel, { url: "/patios/processos/processo-cte", permissions, backendRoles: ["tenant_admin"], respond });
    try {
      assert.equal(button(screen.container, "Revisar trajeto"), undefined);
      assert.equal(button(screen.container, "Confirmar trajeto"), undefined);
      assert.equal(calls.some((call) => call.path === `${path}/transport-confirmation`), false);
      if (!permissions.length) assert.equal(plain(screen.container), "");
    } finally {
      await screen.unmount();
    }
  }
});

test("T-16 CT-e com permissão abre municípios e tomador; recusa fechada não anuncia emissão", async () => {
  let attempts = 0;
  const screen = await mount(Panel, {
    url: "/patios/processos/processo-cte", permissions: grants,
    respond: (call) => {
      if (call.path !== path || call.method !== "POST") return respond(call);
      attempts++;
      if (attempts === 1) return json(503, { error: { code: "CTE_DISPATCH_CLOSED", reason: "cte_dispatch_closed" } });
      if (attempts === 2) return json(422, { error: { code: "FISCAL_RECIPIENT_MISSING", reason: "recipient_fields_missing" } });
      throw new TypeError("Resposta de rede não recebida");
    },
  });
  try {
    assert.match(plain(screen.container), /Nenhum conhecimento de transporte/);
    await press(button(screen.container, "Revisar trajeto"));
    assert.match(plain(dom.doc.body), /Dados para emissão/);
    assert.equal(all(dom.doc.body, "input").some((input) => input.value === "2611606"), true);
    const recipient = all(dom.doc.body, "select").find((select) => plain(select).includes("Proprietário"));
    await type(recipient, "OWNER");
    await press(button(dom.doc.body, "Conferir emissão"));
    assert.match(plain(dom.doc.body), /A emissão de CT-e está indisponível\./);
    assert.doesNotMatch(plain(dom.doc.body), /CT-e emitido|Consulte a situação do documento/);
    const sent = calls.filter((call) => call.path === path && call.method === "POST");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.body.confirmationVersion, 1);
    assert.equal(sent[0]!.body.recipientRole, "OWNER");
    assert.deepEqual(sent[0]!.body.origin, route.origin);
    assert.deepEqual(sent[0]!.body.destination, route.destination);
    assert.equal(Object.hasOwn(sent[0]!.body, "totalAmount"), false);
    await press(button(dom.doc.body, "Conferir emissão"));
    assert.match(plain(dom.doc.body), /Confira o cadastro do tomador/);
    await press(button(dom.doc.body, "Conferir emissão"));
    assert.match(plain(dom.doc.body), /Não foi possível conferir a emissão/);
    await press(button(dom.doc.body, "Conferir emissão"));
    const retried = calls.filter((call) => call.path === path && call.method === "POST");
    assert.equal(retried.length, 4);
    assert.equal(new Set(retried.map((call) => call.body.client_action_id)).size, 1);
    assert.doesNotMatch(plain(dom.doc.body), /CT-e emitido|Consulte a situação do documento/);
  } finally {
    await screen.unmount();
  }
});

test("T-16 CT-e mostra erro e sem acesso sem oferecer confirmação", async () => {
  for (const status of [500, 403]) {
    const screen = await mount(Panel, {
      url: "/patios/processos/processo-cte", permissions: grants,
      respond: (call) => call.path.startsWith(path)
        ? json(status, { error: { code: "REFUSED", reason: "permission_required" } }) : undefined,
    });
    try {
      assert.match(plain(screen.container), status === 403 ? /Acesso restrito/ : /Não foi possível carregar/);
      assert.equal(button(screen.container, "Revisar trajeto"), undefined);
      assert.equal(button(screen.container, "Confirmar trajeto"), undefined);
      assert.equal(calls.some((call) => call.method !== "GET"), false);
    } finally {
      await screen.unmount();
    }
  }
});
