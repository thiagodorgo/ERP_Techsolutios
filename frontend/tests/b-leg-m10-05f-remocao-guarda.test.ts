import assert from "node:assert/strict";
import test, { after } from "node:test";

import { propsOf, text } from "./helpers/mini-dom";
import { all, assertSemErroNoConsole, calls, dom, montar, recusa, servidor, settle, type Call } from "./helpers/pagina-viva";

// B-LEG-M10-05 (05f) — relatório "Remoções e guarda", com a página REAL e a rede dublada. O dublê filtra como o servidor.
const { RemovalsPage } = await import("../src/modules/process-reports/pages/RemovalsPage");
after(assertSemErroNoConsole);
// O papel esconde o resto do sistema por uma classe no corpo da página e abre a janela de impressão do navegador.
const classes = new Set<string>();
Object.assign(dom.doc.body, { classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) } });
Object.assign(globalThis.window, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined });

const SCOPES = { organizationWide: true, branches: [{ id: "set-1", label: "Setor Norte", kind: "SETOR" }], yards: [{ id: "pat-1", label: "Pátio Central", kind: "PATIO" }, { id: "pat-2", label: "Pátio Sul", kind: "PATIO" }], authorities: [{ id: "del-1", label: "1ª Delegacia", kind: "AUTORIDADE" }, { id: "del-2", label: "2ª Delegacia", kind: "AUTORIDADE" }] };
const row = (n: number, yard: string, authority: string) => ({
  id: `p${n}`, plate: `ABC${n}D0${n}`, brand: "Marca", model: "Modelo", drv: `DRV-${n}`, ownerName: "Proprietário Teste", driverName: "Condutor Teste", uopName: "UOP 1",
  status: "in_custody", statusLabel: "Em custódia", yardName: yard === "pat-1" ? "Pátio Central" : "Pátio Sul", enteredAt: "2026-12-01T12:00:00.000Z", releasedAt: null, yard, authority,
});
const ROWS = [row(1, "pat-1", "del-1"), row(2, "pat-1", "del-2"), row(3, "pat-2", "del-1")];
const lista = (call: Call) => {
  const hit = ROWS.filter((r) => (!call.query.get("yard_id") || r.yard === call.query.get("yard_id")) && (!call.query.get("profile_id") || r.authority === call.query.get("profile_id")));
  const limit = Number(call.query.get("limit")), offset = Number(call.query.get("offset"));
  return { body: { data: { items: hit.slice(offset, offset + limit), pagination: { limit, offset, total: hit.length }, totalVehicles: hit.length } } };
};
const server = (call: Call) => call.path === "/reports/scopes" ? { body: { data: SCOPES } }
  : call.path === "/reports/removals" ? lista(call)
  : call.path === "/reports/removals/export" ? { status: 202, body: { data: { status: "queued" } } } : null;
const REL = { page: RemovalsPage, route: "/relatorios/remocoes", permissions: ["reports:read", "reports:yard_removals", "reports:export", "screen:reports.removals"] };
const pedidos = () => calls.filter((call) => call.path === "/reports/removals" && call.query.get("limit") === "50");
const campo = (id: string) => all(dom.doc.body, (el) => el.getAttribute("id") === `rel-remocoes-${id}`)[0];
type Tela = Awaited<ReturnType<typeof montar>>;
const filtrar = (tela: Tela) => tela.press(tela.button("Filtrar"), "Filtrar");
const chip = (tela: Tela, label: string) => all(all(tela.main(), (el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-filtro-chip") && text(el).includes(label))[0]!, (el) => el.localName === "button")[0];

test("T-05F-01 setor, pátio e delegacia filtram no servidor, e setor e pátio nunca vão juntos", async () => {
  servidor(server);
  const tela = await montar(REL);
  assert.deepEqual(tela.rowKeys(), ["p1", "p2", "p3"]);
  await filtrar(tela);
  await tela.change(campo("patio"), { value: "pat-1" });
  assert.equal(pedidos().at(-1)!.query.get("yard_id"), "pat-1");
  assert.deepEqual(tela.rowKeys(), ["p1", "p2"]);
  assert.match(tela.text(), /Pátio: Pátio Central/);
  await tela.change(campo("delegacia"), { value: "del-2" });
  assert.deepEqual([pedidos().at(-1)!.query.get("yard_id"), pedidos().at(-1)!.query.get("profile_id")], ["pat-1", "del-2"]);
  assert.deepEqual(tela.rowKeys(), ["p2"]);
  await tela.change(campo("setor"), { value: "set-1" });
  assert.deepEqual([pedidos().at(-1)!.query.get("branch_id"), pedidos().at(-1)!.query.get("yard_id")], ["set-1", null]);
  assert.equal(calls.filter((call) => call.query.get("branch_id") && call.query.get("yard_id")).length, 0);
  await tela.press(chip(tela, "Setor: Setor Norte"), "tirar o setor");
  assert.equal(pedidos().at(-1)!.query.get("branch_id"), null);
  await tela.press(tela.button("Limpar filtros"), "Limpar filtros");
  assert.deepEqual(tela.rowKeys(), ["p1", "p2", "p3"]);
  await tela.unmount();
});

test("T-05F-02 cartão, delegacias, lista, planilha e impressão fecham no mesmo recorte", async () => {
  servidor(server);
  const tela = await montar(REL);
  const barra = () => tela.bar("del-1")!;
  assert.match(text(barra()), /1ª Delegacia.*2/);
  await tela.press(barra(), "1ª Delegacia");
  assert.equal(propsOf(barra())["aria-pressed"], true);
  assert.equal(tela.kpiValue("Total de veículos"), "2");
  assert.deepEqual(tela.rowKeys(), ["p1", "p3"]);
  assert.match(text(tela.bar("del-2")!), /1$/, "a comparação entre delegacias continua");
  await tela.press(tela.button(/^\s*Exportar · 2 linhas/), "Exportar");
  await tela.press(tela.button(/Planilha em CSV · 2 linhas/), "CSV");
  const exportado = calls.find((call) => call.path === "/reports/removals/export")!;
  for (const key of ["from", "to", "date_type", "profile_id"]) assert.equal(exportado.query.get(key), pedidos().at(-1)!.query.get(key), key);
  assert.equal(exportado.query.get("limit"), null);
  await tela.press(tela.button(/Imprimir/), "Imprimir");
  const papel = all(dom.doc.body, (el) => el.getAttribute("data-print") === "process-report")[0]!;
  assert.match(text(papel), /Delegacia: 1ª Delegacia/);
  assert.match(text(papel), /Total de Veículos: 2/);
  assert.equal(all(papel, (el) => el.localName === "tr").length, 3);
  await tela.unmount();
});

test("T-05F-02 o impresso que bate no teto de 2.000 linhas avisa no documento; abaixo do teto, não", async () => {
  // A lista tinha 2.000 linhas ao abrir a tela e cresceu até a hora de imprimir.
  let total = 2000;
  servidor((call) => {
    if (call.path !== "/reports/removals") return server(call);
    const limit = Number(call.query.get("limit")), offset = Number(call.query.get("offset"));
    const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, index) => row(offset + index, "pat-1", "del-1"));
    return { body: { data: { items, pagination: { limit, offset, total }, totalVehicles: total } } };
  });
  const papel = () => all(dom.doc.body, (el) => el.getAttribute("data-print") === "process-report")[0]!;
  const AVISO = /Impressão limitada às primeiras 2\.000 linhas.*Exportar/;
  const cheia = await montar(REL);
  total = 2001;
  await cheia.press(cheia.button(/Imprimir/), "Imprimir");
  await settle();
  assert.equal(all(papel(), (el) => el.localName === "tr").length, 2001, "2.000 linhas e o cabeçalho");
  assert.match(text(papel()), AVISO);
  await cheia.unmount();
  total = 3;
  const curta = await montar(REL);
  await curta.press(curta.button(/Imprimir/), "Imprimir");
  assert.doesNotMatch(text(papel()), AVISO);
  await curta.unmount();
});

test("T-05F-03 colunas, ordem e título do sistema antigo, na lista e no papel", async () => {
  servidor(server);
  const tela = await montar(REL);
  const colunas = ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"];
  assert.deepEqual(all(tela.main(), (el) => el.localName === "th").map((el) => text(el).trim()).filter(Boolean), colunas);
  await tela.press(tela.button(/Imprimir/), "Imprimir");
  const papel = all(dom.doc.body, (el) => el.getAttribute("data-print") === "process-report")[0]!;
  assert.deepEqual(all(papel, (el) => el.localName === "th").map((el) => text(el).trim()).filter(Boolean), colunas);
  assert.equal(text(all(papel, (el) => el.localName === "h1")[0]!), "Remoções e guarda");
  await tela.key(tela.row("p1"), "Enter");
  assert.equal(tela.details().length, 1);
  await tela.key(tela.row("p2"), " ");
  assert.equal(tela.details().length, 1, "um detalhe por vez");
  await tela.unmount();
});

test("T-05F-04 estados: sem acesso, erro, vazio, e filtro novo que falha não deixa a lista antiga", async () => {
  servidor((call) => call.path === "/reports/removals" ? recusa(403) : server(call));
  let tela = await montar(REL);
  assert.match(tela.text(), /Acesso não permitido/);
  assert.equal(tela.rows().length, 0);
  await tela.unmount();

  servidor((call) => call.path === "/reports/removals" ? { body: { data: { items: [], pagination: { limit: 50, offset: 0, total: 0 }, totalVehicles: 0 } } } : server(call));
  tela = await montar(REL);
  assert.match(tela.text(), /Nenhum veículo com estes filtros/);
  await tela.unmount();

  let status = 0;
  servidor((call) => status && call.path === "/reports/removals" ? recusa(status) : server(call));
  tela = await montar(REL);
  await filtrar(tela);
  status = 500;
  await tela.change(campo("patio"), { value: "pat-2" });
  assert.match(tela.text(), /Não foi possível carregar o relatório/);
  assert.equal(tela.rows().length, 0, "a lista de outro filtro não fica na tela");
  status = 0;
  await tela.press(tela.button("Tentar novamente"), "Tentar novamente");
  assert.deepEqual(tela.rowKeys(), ["p3"]);
  await tela.unmount();
});

test("T-05F-04 a próxima página que falha mantém a lista com a faixa de desatualizado, e a nova tentativa a traz", async () => {
  let falha = false;
  const muitas = Array.from({ length: 60 }, (_, i) => ({ ...ROWS[0]!, id: `m${i}` }));
  servidor((call) => {
    if (call.path !== "/reports/removals") return server(call);
    const limit = Number(call.query.get("limit")), offset = Number(call.query.get("offset"));
    if (falha && offset > 0) return recusa(500);
    return { body: { data: { items: muitas.slice(offset, offset + limit), pagination: { limit, offset, total: 60 }, totalVehicles: 60 } } };
  });
  const tela = await montar(REL);
  falha = true;
  await tela.press(tela.button("Próxima"), "Próxima");
  assert.equal(tela.rows().length, 50);
  assert.match(tela.text(), /desatualizad/i);
  falha = false;
  await tela.press(tela.button(/Atualizar|Tentar/), "tentar de novo");
  assert.equal(tela.rows().length, 10);
  await tela.unmount();
});

test("T-05F-04 resposta atrasada do filtro anterior é descartada, na lista e nas delegacias", async () => {
  const presos: (() => void)[] = [];
  servidor((call) => call.path === "/reports/removals" && call.query.get("yard_id") === "pat-1"
    ? new Promise((resolve) => presos.push(() => resolve(lista(call)))) : server(call));
  const tela = await montar(REL);
  await filtrar(tela);
  await tela.change(campo("patio"), { value: "pat-1" });
  await tela.change(campo("patio"), { value: "pat-2" });
  assert.ok(presos.length >= 3);
  presos.forEach((solta) => solta());
  await settle();
  assert.deepEqual(tela.rowKeys(), ["p3"]);
  assert.match(text(tela.bar("del-2")!), /0$/);
  await tela.unmount();
});

test("T-05F-02 impressão preparada com o filtro anterior é descartada, e o segundo clique não pede de novo", async () => {
  let solta: (() => void) | undefined;
  servidor((call) => call.path === "/reports/removals" && call.query.get("limit") === "200"
    ? new Promise((resolve) => { solta = () => resolve(lista(call)); }) : server(call));
  const tela = await montar(REL);
  await filtrar(tela);
  const imprimir = tela.button(/Imprimir/)!;
  await tela.press(imprimir, "Imprimir");
  await tela.press(imprimir, "Imprimir de novo");
  assert.equal(calls.filter((call) => call.query.get("limit") === "200").length, 1);
  await tela.change(campo("patio"), { value: "pat-2" });
  solta!();
  await settle();
  assert.equal(all(dom.doc.body, (el) => el.getAttribute("data-print") === "process-report").length, 0);
  await tela.unmount();
});

test("T-05F-04 quem só tem o relatório não pede as listas nem vê os filtros de lugar; lista que falha se recarrega", async () => {
  servidor(server);
  let tela = await montar({ ...REL, permissions: ["reports:yard_removals", "screen:reports.removals"] });
  await filtrar(tela);
  assert.equal(calls.filter((call) => call.path === "/reports/scopes").length, 0);
  assert.equal(campo("patio"), undefined);
  assert.equal(tela.button(/Exportar/), undefined);
  assert.equal(tela.rows().length, 3);
  await tela.unmount();

  let falha = true;
  servidor((call) => falha && call.path === "/reports/scopes" ? recusa(500) : server(call));
  tela = await montar(REL);
  await filtrar(tela);
  assert.match(tela.text(), /As listas de setor, pátio e delegacia não carregaram/);
  falha = false;
  await tela.press(tela.button("Tentar novamente"), "Tentar novamente");
  assert.ok(campo("patio"));
  await tela.unmount();
});

test("T-05F-05 nenhum dinheiro na tela nem no papel", async () => {
  servidor((call) => {
    if (call.path !== "/reports/removals") return server(call);
    const answer = lista(call);
    return { body: { data: { ...answer.body.data, totalAmount: "987.65", items: answer.body.data.items.map((item) => ({ ...item, totalAmount: "987.65" })) } } };
  });
  const tela = await montar(REL);
  await tela.press(tela.row("p1"), "detalhe");
  await tela.press(tela.button(/Imprimir/), "Imprimir");
  assert.doesNotMatch(text(dom.doc.body), /R\$|987/);
  await tela.unmount();
});
