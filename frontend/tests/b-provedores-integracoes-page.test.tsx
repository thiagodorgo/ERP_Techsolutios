import assert from "node:assert/strict";
import test from "node:test";

import { all, button, calls, dialog, dom, json, mount, plain, row, rows, submit, uuid, writes, type Call } from "./helpers/finance-live";
import { byLabel, change } from "./helpers/fill";
import { press } from "./helpers/finance-live";
import { propsOf } from "./helpers/mini-dom";

// B-PROVEDORES-POR-PATIO F5 — tela Integrações: blocos que filtram, chave só de escrita, produção pede confirmação.
const React = await import("react");
const { IntegrationsPage } = await import("../src/modules/settings/integrations/IntegrationsPage");

const secret = (configured: boolean) => ({ configured, last4: configured ? "9XyZ" : null, updatedAt: configured ? "2026-12-01T12:00:00.000Z" : null });
const connection = (n: number, over: Record<string, unknown>) => ({
  id: uuid(n), kind: "payment", provider: "stripe", environment: "production", label: `Conta ${n}`, status: "active", isDefault: false, adapterAvailable: true,
  credentials: { api_token: secret(true), webhook_secret: secret(false) }, apiToken: secret(true), webhookSecret: secret(false),
  createdAt: "2026-12-01T12:00:00.000Z", updatedAt: "2026-12-01T12:00:00.000Z", ...over,
});
const CONNECTIONS = [connection(1, { label: "Conta do grupo", isDefault: true }), connection(2, { label: "Conta nova", status: "draft" }), connection(3, { label: "Conta de teste", environment: "sandbox", status: "draft" })];
const PENDING = {
  id: uuid(50), operation: "set_default", kind: "payment", environment: "production", connectionId: uuid(1), yardIds: [], credentialKind: null,
  reason: "Troca da conta principal", status: "pending", approvalBasis: null, proposedBy: uuid(60), proposedAt: "2026-12-20T12:00:00.000Z",
  expiresAt: "2026-12-21T12:00:00.000Z", decidedBy: null, decidedAt: null, decisionReason: null, stateHash: "h".repeat(64), confirmationAvailability: "no_confirmer", canConfirm: true,
};

const server = (call: Call) => {
  if (call.path === "/provider-connections" && call.method === "GET") {
    return json(200, call.query.get("includeAuthority") === "1" ? { items: CONNECTIONS, manageYardIds: null } : CONNECTIONS);
  }
  if (call.path === "/provider-assignments" && call.method === "GET") {
    return json(200, call.query.get("kind") === "payment" && call.query.get("environment") === "production" ? [{ yardId: uuid(70), yardName: "Pátio Norte", kind: "payment", connectionId: uuid(1), assignedAt: "2026-12-10T12:00:00.000Z", source: "yard" }] : []);
  }
  if (call.path === "/provider-change-requests" && call.method === "GET") return json(200, [PENDING]);
  if (call.path === "/provider-change-requests") return json(201, { id: uuid(51), status: "pending", expiresAt: PENDING.expiresAt, stateHash: "x" });
  if (call.path === `/provider-change-requests/${uuid(50)}/confirm`) return json(409, { error: "same_actor" });
  if (/\/credentials$/.test(call.path)) return json(200, secret(true));
  if (call.path === "/yards") return json(200, { items: [{ id: uuid(70), name: "Pátio Norte" }], pagination: { limit: 200, offset: 0, total: 1 } });
  return undefined;
};
const MANAGE = ["provider_connections:read", "provider_connections:manage", "yard:read"];
const open = (permissions: readonly string[] = MANAGE, respond = server) => mount(IntegrationsPage, { url: "/administrator/settings/integrations", permissions, respond });

test("mostra os blocos do ambiente de produção e cada um filtra a lista", async () => {
  const screen = await open();
  const { container } = screen;
  const text = plain(container);
  assert.match(text, /Integrações de pagamento e de nota/);
  assert.match(text, /Sem padrão do grupo para nota fiscal em produção/);
  assert.doesNotMatch(text, /Conta de teste/);
  assert.doesNotMatch(text, /provider|tenant|sandbox|%/i);
  assert.equal(rows(container).length, 4);
  await press(button(container, /Rascunhos/));
  assert.match(plain(container), /Filtro: Rascunhos/);
  assert.equal(row(container, `c|${uuid(1)}`), undefined);
  await press(button(container, "Teste"));
  assert.match(plain(container), /Conta de teste/);
  assert.doesNotMatch(plain(container), /Pedidos de mudança/);
  await screen.unmount();
});

test("a chave é só de escrita: a tela mostra os 4 últimos e o campo nasce vazio", async () => {
  const screen = await open();
  const { container } = screen;
  await press(row(container, `c|${uuid(2)}`));
  assert.match(plain(container), /•••• 9XyZ/);
  await press(button(container, "Gravar chave"));
  const input = byLabel(dom.doc.body, "Valor da chave", "input");
  assert.equal(propsOf(input).value, "");
  assert.equal(propsOf(input).type, "password");
  await change(input, { value: "sk_live_exemplo_de_teste" });
  await submit(all(dialog(dom.doc.body)!, "form")[0]);
  const put = writes()[0]!;
  assert.equal(put.method, "PUT");
  assert.deepEqual(put.body, { kind: "api_token", value: "sk_live_exemplo_de_teste" });
  assert.doesNotMatch(plain(dom.doc.body), /sk_live_exemplo/);
  await screen.unmount();
});

test("em produção a ativação vira pedido com motivo de 10 caracteres", async () => {
  const screen = await open();
  const { container } = screen;
  await press(row(container, `c|${uuid(2)}`));
  await press(button(container, "Pedir ativação"));
  await change(byLabel(dom.doc.body, "Motivo", "input"), { value: "curto" });
  await submit(all(dialog(dom.doc.body)!, "form")[0]);
  assert.equal(writes().length, 0);
  assert.match(plain(dom.doc.body), /de 10 a 500/);
  await change(byLabel(dom.doc.body, "Motivo", "input"), { value: "Conta nova do grupo" });
  await submit(all(dialog(dom.doc.body)!, "form")[0]);
  const post = writes()[0]!;
  assert.equal(post.path, "/provider-change-requests");
  assert.equal(post.body.operation, "activate_connection");
  assert.match(post.body.clientActionId, /^[0-9a-f-]{36}$/);
  assert.match(plain(container), /Vale quando o gestor do grupo confirmar/);
  await screen.unmount();
});

test("a recusa do servidor na confirmação é dita em português e a janela fica aberta", async () => {
  const screen = await open();
  const { container } = screen;
  await press(row(container, `r|${uuid(50)}`));
  assert.match(plain(container), /Aguardando confirmação do gestor do grupo/);
  await press(button(container, "Confirmar"));
  await change(byLabel(dom.doc.body, "Motivo", "input"), { value: "Conferido com o gestor" });
  await submit(all(dialog(dom.doc.body)!, "form")[0]);
  assert.equal(writes()[0]!.body.stateHash, PENDING.stateHash);
  assert.match(plain(dom.doc.body), /Quem pediu não pode confirmar o próprio pedido/);
  await screen.unmount();
});

test("T-F5-01/02 Confirmar aparece somente pela capacidade do pedido devolvida pelo servidor", async () => {
  for (const [permissions, canConfirm] of [[MANAGE, false], [["provider_connections:read"], true]] as const) {
    const screen = await open(permissions, (call: Call) => call.path === "/provider-change-requests" && call.method === "GET"
      ? json(200, [{ ...PENDING, canConfirm }])
      : server(call));
    await press(row(screen.container, `r|${uuid(50)}`));
    assert.match(plain(screen.container), /Aguardando confirmação do gestor do grupo\./);
    assert.equal(Boolean(button(screen.container, "Confirmar")), canConfirm);
    await screen.unmount();
  }
});

test("T-D01-05 tela explica recusa de confirmação pela autoridade vigente", async () => {
  const screen = await open(MANAGE, call => call.path === `/provider-change-requests/${uuid(50)}/confirm`
    ? json(403, { error: "confirmer_not_independent" })
    : server(call));
  try {
    await press(row(screen.container, `r|${uuid(50)}`));
    await press(button(screen.container, "Confirmar"));
    await change(byLabel(dom.doc.body, "Motivo", "input"), { value: "Conferência da troca" });
    await submit(all(dialog(dom.doc.body)!, "form")[0]);
    assert.match(plain(dom.doc.body), /Só o gestor do grupo pode confirmar pedidos de outra pessoa\./);
    assert.ok(dialog(dom.doc.body));
  } finally {
    await screen.unmount();
  }
});

test("quem só lê não tem ação; sem a permissão a tela fecha; falha não vira lista vazia", async () => {
  const reader = await open(["provider_connections:read"], call => call.path === "/provider-connections"
    ? json(200, { items: CONNECTIONS, manageYardIds: [] })
    : server(call));
  await press(row(reader.container, `c|${uuid(1)}`));
  assert.equal(button(reader.container, "Aposentar"), undefined);
  assert.equal(button(reader.container, /Nova conexão/), undefined);
  assert.doesNotMatch(plain(reader.container), /Nova conexão|Gravar chave|troca da chave/);
  await reader.unmount();

  const none = await open(["yard:read"]);
  assert.match(plain(none.container), /Acesso não permitido/);
  assert.equal(calls.some((call) => call.path.startsWith("/provider")), false);
  await none.unmount();

  const broken = await open(MANAGE, (call: Call) => (call.path === "/provider-connections" ? json(500, {}) : server(call)));
  assert.match(plain(broken.container), /Não foi possível carregar as integrações/);
  assert.equal(rows(broken.container).length, 0);
  await broken.unmount();
});

test("delegado consulta o catálogo e atribui somente no pátio autorizado", async () => {
  const screen = await open(MANAGE, call => call.path === "/provider-connections"
    ? json(200, { items: CONNECTIONS, manageYardIds: [uuid(70)] })
    : call.path === "/yards" ? json(200, { items: [{ id: uuid(70), name: "Pátio Norte" }, { id: uuid(71), name: "Pátio Sul" }], pagination: { limit: 200, offset: 0, total: 2 } })
    : server(call));
  await press(row(screen.container, `c|${uuid(1)}`));
  assert.equal(button(screen.container, "Nova conexão"), undefined);
  assert.equal(button(screen.container, "Aposentar"), undefined);
  assert.equal(button(screen.container, "Pedir a troca da chave"), undefined);
  await press(button(screen.container, "Pedir atribuição a pátios"));
  assert.match(plain(dom.doc.body), /Pátio Norte/);
  assert.doesNotMatch(plain(dialog(dom.doc.body)!), /Pátio Sul/);
  await screen.unmount();
});

test("P-PROV-HIGIENE-DE-SEGREDO-NA-TELA exibe a chave de avisos somente na janela que a gerou", async () => {
  const key = "chave-sintetica-nao-persistida";
  const confirmationId = uuid(74);
  const screen = await open(MANAGE, call => call.path.endsWith("/webhook-key")
    ? call.body?.confirmationId ? json(200, { confirmed: true }) : json(201, { webhookKey: key, confirmationId })
    : server(call));
  await press(row(screen.container, `c|${uuid(1)}`));
  await press(button(screen.container, "Gerar chave de avisos"));
  assert.equal(writes().length, 0);
  await submit(all(dialog(dom.doc.body)!, "form")[0]);
  assert.equal(writes().length, 1);
  assert.equal(writes()[0]?.path, `/provider-connections/${uuid(1)}/webhook-key`);
  assert.equal(propsOf(byLabel(dom.doc.body, "Chave de avisos", "input")).value, key);
  assert.equal(propsOf(byLabel(dom.doc.body, "Chave de avisos", "input")).readOnly, true);
  await press(button(dialog(dom.doc.body)!, "Confirmar cópia"));
  assert.deepEqual(writes()[1]?.body, { confirmationId });
  assert.equal(all(dom.doc.body, "input").some(input => propsOf(input).value === key), false);
  await press(button(screen.container, "Gerar chave de avisos"));
  assert.equal(all(dialog(dom.doc.body)!, "input").some(input => propsOf(input).value === key), false);
  assert.equal(writes().length, 2);
  await screen.unmount();
});

test("J1-SEG-01 · troca em curso bloqueia Cancelar e Fechar e explica o motivo", async () => {
  let returnKey!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { returnKey = resolve; });
  const screen = await open(MANAGE, call => call.path.endsWith("/webhook-key") ? response : server(call));
  try {
    await press(row(screen.container, `c|${uuid(1)}`));
    await press(button(screen.container, "Gerar chave de avisos"));
    await submit(all(dialog(dom.doc.body)!, "form")[0]);
    const waiting = dialog(dom.doc.body)!;
    assert.equal(propsOf(button(waiting, "Cancelar")).disabled, true);
    const close = all(waiting, "button").find(element => propsOf(element)["aria-label"] === "Fechar");
    assert.equal(close === undefined || propsOf(close).disabled === true, true);
    assert.match(plain(waiting), /aguarde/i);
  } finally {
    returnKey(json(201, { webhookKey: "chave-sintetica" }));
    await screen.unmount();
  }
});

test("J1-SEG-01 · renovar a sessão conserva a troca aberta e a confirmação usa a sessão nova", async () => {
  const { act } = React;
  const { getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const confirmationId = uuid(73);
  const screen = await open(MANAGE, call => call.path.endsWith("/webhook-key")
    ? json(201, { webhookKey: "chave-sintetica", confirmationId })
    : server(call));
  try {
    await press(row(screen.container, `c|${uuid(1)}`));
    await press(button(screen.container, "Gerar chave de avisos"));
    await submit(all(dialog(dom.doc.body)!, "form")[0]);
    const session = getStoredAuthSession();
    assert.ok(session);
    await act(async () => setStoredAuthSession({ ...session, accessToken: "sessao-renovada" }));
    const openDialog = dialog(dom.doc.body);
    assert.ok(openDialog, "a renovação não desmonta a janela");
    assert.equal(propsOf(byLabel(openDialog, "Chave de avisos", "input")).value, "chave-sintetica");
    await press(button(openDialog, "Confirmar cópia"));
    assert.deepEqual(writes().at(-1)?.body, { confirmationId });
    assert.equal(dialog(dom.doc.body), undefined);
  } finally {
    await screen.unmount();
  }
});

test("J1-SEG-01 · falha de rede permite repetir geração e confirmação", async () => {
  const confirmationId = uuid(73);
  let generating = 0;
  let confirming = 0;
  const screen = await open(MANAGE, call => {
    if (!call.path.endsWith("/webhook-key")) return server(call);
    if (call.body?.confirmationId) {
      if (++confirming === 1) return Promise.reject(new TypeError("Sem rede"));
      return json(200, { confirmed: true });
    }
    if (++generating === 1) return Promise.reject(new TypeError("Sem rede"));
    return json(201, { confirmationId, webhookKey: "chave-sintetica" });
  });
  try {
    await press(row(screen.container, `c|${uuid(1)}`));
    await press(button(screen.container, "Gerar chave de avisos"));
    await submit(all(dialog(dom.doc.body)!, "form")[0]);
    assert.match(plain(dialog(dom.doc.body)!), /Não foi possível concluir/);
    await submit(all(dialog(dom.doc.body)!, "form")[0]);
    await press(button(dialog(dom.doc.body)!, "Confirmar cópia"));
    assert.match(plain(dialog(dom.doc.body)!), /Não foi possível concluir/);
    assert.equal(propsOf(byLabel(dom.doc.body, "Chave de avisos", "input")).value, "chave-sintetica");
    await press(button(dialog(dom.doc.body)!, "Confirmar cópia"));
    assert.equal(dialog(dom.doc.body), undefined);
    assert.equal(generating, 2);
    assert.equal(confirming, 2);
    assert.deepEqual(writes().slice(-2).map((call) => call.body), [{ confirmationId }, { confirmationId }]);
  } finally {
    await screen.unmount();
  }
});
