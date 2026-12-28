import assert from "node:assert/strict";
import test, { after } from "node:test";

import { propsOf } from "./helpers/mini-dom";
import { act, all, assertSemErroNoConsole, calls, h, montar, recusa, servidor, settle, type Call } from "./helpers/pagina-viva";

// B-LEG-M10-05 — a sessão é a mesma em todas as abas: outra pessoa da MESMA organização entra e a tela aberta não pode
// continuar com o que era de quem saiu. Renovar o acesso da mesma pessoa não recomeça nada (o texto digitado fica).
const { useState } = await import("react");
const { RecordBoundary } = await import("../src/components/shell/RecordBoundary");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { getStoredAuthSession, setStoredAuthSession, updateStoredAuthTokens } = await import("../src/modules/auth/auth.storage");

after(assertSemErroNoConsole);

const trocarPessoa = async () => {
  const atual = getStoredAuthSession()!;
  await act(async () => setStoredAuthSession({ ...atual, accessToken: "acesso-da-outra-pessoa", user: { ...atual.user, id: "outra-pessoa" } }));
  await settle();
};
const renovarAcesso = async () => {
  const antes = getStoredAuthSession()!;
  await act(async () => { updateStoredAuthTokens({ accessToken: "acesso-renovado", refreshToken: "renovacao-nova" }); });
  await settle();
  const depois = getStoredAuthSession()!;
  assert.equal(depois.accessToken, "acesso-renovado", "o acesso foi mesmo renovado");
  assert.equal(depois.user.id, antes.user.id);
};

let montagens = 0;
function Formulario() {
  useState(() => { montagens += 1; });
  const [texto, setTexto] = useState("");
  return h("input", { "aria-label": "Observação", value: texto, onChange: (ev: { target: { value: string } }) => setTexto(ev.target.value) });
}
const formulario = (url = "/patios/liberacoes") => montar({ page: () => h(RecordBoundary, null, h(Formulario)), route: "/patios/liberacoes", url, permissions: ["impound:read"] });

test("T-05-U1 outra pessoa da mesma organização: a tela recomeça e o digitado some", async () => {
  servidor(() => null);
  const tela = await formulario();
  await tela.change(tela.byLabel("Observação"), { value: "texto de quem saiu" });
  const antes = montagens;
  await trocarPessoa();
  assert.ok(montagens > antes, "a tela recomeçou");
  assert.equal(propsOf(tela.byLabel("Observação")!).value, "");
  await tela.unmount();
});

test("T-05-U2 renovar o acesso da mesma pessoa não recomeça a tela nem perde o digitado", async () => {
  servidor(() => null);
  const tela = await formulario("/patios/liberacoes?q=meu");
  await tela.change(tela.byLabel("Observação"), { value: "texto no meio do preenchimento" });
  const antes = montagens;
  await renovarAcesso();
  assert.equal(montagens, antes, "a tela não recomeçou");
  assert.equal(tela.address(), "/patios/liberacoes?q=meu", "a busca da própria pessoa fica");
  assert.equal(propsOf(tela.byLabel("Observação")!).value, "texto no meio do preenchimento");
  await tela.unmount();
});

const processo = (id: string) => ({
  id, status: "RELEASE_IN_PROGRESS", statusLabel: "Em liberação", vehiclePlate: id.toUpperCase(), vehicleBrand: "Marca", vehicleModel: "Modelo", vehicleColor: "Prata",
  yardId: "yard-1", originAuthority: "Departamento de Trânsito", enteredAt: "2026-10-01T12:00:00.000Z", createdAt: "2026-10-01T12:00:00.000Z", restrictionAlerts: [], custodySeqHead: 1,
});
const pagina = (items: readonly unknown[], total: number, call: Call) => ({
  body: { items, pagination: { limit: Number(call.query.get("limit") ?? 20), offset: Number(call.query.get("offset") ?? 0), total } },
});

test("T-05-U3 Liberações: entra outra pessoa e a leitura nova falha; nada de quem saiu aparece", async () => {
  let falha = false;
  servidor((call) => {
    if (falha) return recusa(500);
    if (call.path === "/yards") return pagina([{ id: "yard-1", name: "Pátio Central", active: true }], 1, call);
    if (call.path === "/impound-processes") {
      return call.query.get("status") === "RELEASE_IN_PROGRESS" ? pagina(call.query.get("offset") === "0" || !call.query.get("offset") ? [processo("abc1d23"), processo("xyz9k87")] : [], 137, call) : pagina([], 0, call);
    }
    return null;
  });
  const tela = await montar({
    page: () => h(RecordBoundary, null, h(LiberacoesPage)), route: "/patios/liberacoes",
    permissions: ["impound:read", "impound:release"],
  });
  const comTexto = () => all(tela.main(), (el) => el.localName === "input" && propsOf(el).value === "ABC1");
  assert.match(tela.text(), /ABC1D23/, "a fila de quem saiu estava na tela");
  assert.match(tela.text(), /137/, "e o total também");
  await tela.press(tela.kpi("Liberação em andamento"), "filtro pelo cartão");
  assert.ok(tela.byLabel("Limpar filtro"), "o filtro de quem saiu estava ligado");
  await tela.change(all(tela.main(), (el) => /Buscar por placa/.test(String(propsOf(el).placeholder ?? "")))[0], { value: "ABC1" });
  assert.equal(comTexto().length, 1, "e a busca também");

  falha = true;
  const antes = calls.length;
  await trocarPessoa();
  assert.ok(calls.slice(antes).some((call) => call.path === "/impound-processes"), "a leitura nova foi pedida");
  assert.doesNotMatch(tela.text(), /ABC1D23|XYZ9K87|137/, "nem linha nem número de quem saiu");
  assert.equal(tela.rows().length, 0);
  assert.equal(tela.byLabel("Limpar filtro"), undefined, "nem o filtro");
  assert.equal(comTexto().length, 0, "nem a busca");
  assert.equal(tela.address(), "/patios/liberacoes", "nem no endereço");
  assert.ok(calls.slice(antes).every((call) => !call.url.includes("ABC1")), "nem no pedido");
  assert.match(tela.text(), /Não foi possível carregar as liberações/, "a falha é dita");
  await tela.unmount();
});
