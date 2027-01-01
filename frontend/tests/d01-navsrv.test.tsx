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
