import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PlatformAppMapCard } = await import("../src/modules/platform/pages/PlatformAppMapCard");
const { canManageAppMap, canOpenAppMapSettings } = await import("../src/modules/platform/navigation-settings.service");
test("T-NAV-W01: cartão só aparece para platform_admin com a permissão da rota", () => {
  assert.equal(canManageAppMap(["platform_admin"], ["platform:modules:manage"]), true);
  for (const roles of [["super_admin"], ["tenant_admin"], [], ["manager"]]) assert.equal(canManageAppMap(roles, ["platform:modules:manage"]), false);
  assert.equal(canManageAppMap(["platform_admin"], []), false);
  assert.equal(canOpenAppMapSettings(["platform_admin"], ["platform:modules:manage", "platform:health:read"]), true);
  assert.equal(canOpenAppMapSettings(["platform_admin"], ["platform:modules:manage"]), false);
  assert.equal(canOpenAppMapSettings(["super_admin"], ["platform:modules:manage", "platform:health:read"]), false);
});
test("T-NAV-W02: servidor ausente desabilita opção com motivo e alteração exige confirmação", async () => {
  const oldFetch = globalThis.fetch;
  const group = { id: "g1", name: "Grupo de teste", mode: "off", effective_mode: "off", version: 0, updated_at: null, updated_by: null, reason: null };
  const options = [
    { mode: "off", label: "Desligado", enabled: true, reason: null, effect: "Somente Abrir no GPS.", usage: "Sem consultas de mapa ou rota pelo ERP." },
    { mode: "open", label: "Mapa aberto (com rota aberta)", enabled: false, reason: "Configure o servidor aberto.", effect: "Mapa e rota abertos.", usage: "Consome servidor por uso." },
    { mode: "aws", label: "Tudo AWS", enabled: true, reason: null, effect: "Mapa e rota AWS no Android.", usage: "Consultas de mapa e rota geram custo por uso." },
  ];
  const puts: unknown[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "PUT") { puts.push(JSON.parse(String(init.body))); return Response.json({ data: { ...group, mode: "aws", effective_mode: "aws", version: 1 } }); }
    return Response.json({ data: { groups: [group], options } });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const find = (tag: string, label?: string) => elements(container, el => el.localName === tag && (!label || text(el).includes(label)))[0]!;
  async function invoke(el: MiniDomElement, key: string, target: object = {}, extra: object = {}) {
    const handler = propsOf(el)[key] as (event: object) => void;
    await React.act(async () => { handler({ target, currentTarget: target, preventDefault() {}, ...extra }); });
  }
  try {
    await React.act(async () => { root.render(React.createElement(PlatformAppMapCard)); });
    assert.match(text(container), /Grupo de teste/);
    await invoke(find("tr", "Grupo de teste"), "onKeyDown", {}, { key: "Enter" });
    const open = find("option", "Mapa aberto");
    assert.equal(propsOf(open).disabled, true);
    assert.match(text(container), /Configure o servidor aberto/);
    await invoke(find("select"), "onChange", { value: "aws" });
    await invoke(find("input"), "onChange", { value: "Ativação aprovada pelo grupo" });
    await invoke(find("button", "Revisar alteração"), "onClick");
    assert.equal(puts.length, 0);
    const dialog = elements(container, el => el.getAttribute("role") === "dialog")[0]!;
    assert.match(dialog.getAttribute("class") ?? "", /landscape/);
    assert.match(text(dialog), /custo por uso/);
    await invoke(find("button", "Confirmar alteração"), "onClick");
    assert.deepEqual(puts, [{ mode: "aws", version: 0, reason: "Ativação aprovada pelo grupo" }]);
  } finally { await React.act(async () => root.unmount()); globalThis.fetch = oldFetch; }
});
test("T-NAV-W03: falha na primeira carga mostra erro; falha na recarga mantém os grupos e avisa", async () => {
  const oldFetch = globalThis.fetch;
  const group = { id: "g1", name: "Grupo de teste", mode: "off", effective_mode: "off", version: 0, updated_at: null, updated_by: null, reason: null };
  const options = [{ mode: "off", label: "Desligado", enabled: true, reason: null, effect: "", usage: "" }, { mode: "aws", label: "Tudo AWS", enabled: true, reason: null, effect: "", usage: "" }];
  let falha = true;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => falha || init?.method === "PUT"
    ? Response.json({ error: { message: "falhou" } }, { status: init?.method === "PUT" ? 409 : 500 })
    : Response.json({ data: { groups: [group], options } })) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const state = (name: string) => elements(container, el => el.getAttribute("data-state") === name);
  const click = async (label: string) => {
    const button = elements(container, el => el.localName === "button" && text(el).includes(label)).at(-1)!;
    await React.act(async () => { (propsOf(button).onClick as () => void)(); });
  };
  const change = async (tag: string, value: string) => {
    await React.act(async () => { (propsOf(elements(container, el => el.localName === tag)[0]!).onChange as (event: object) => void)({ target: { value } }); });
  };
  try {
    await React.act(async () => { root.render(React.createElement(PlatformAppMapCard)); });
    assert.equal(state("error").length, 1);
    assert.equal(state("stale").length, 0);
    falha = false;
    await click("Tentar de novo");
    assert.match(text(container), /Grupo de teste/);
    const row = elements(container, el => el.localName === "tr" && text(el).includes("Grupo de teste"))[0]!;
    await React.act(async () => { (propsOf(row).onClick as () => void)(); });
    await change("select", "aws");
    await change("input", "Motivo de teste");
    await click("Revisar alteração");
    await click("Confirmar alteração");
    assert.match(text(container), /A configuração mudou/);
    falha = true;
    await click("Recarregar");
    assert.equal(state("stale").length, 1);
    assert.match(text(container), /Grupo de teste/);
  } finally { await React.act(async () => root.unmount()); globalThis.fetch = oldFetch; }
});
