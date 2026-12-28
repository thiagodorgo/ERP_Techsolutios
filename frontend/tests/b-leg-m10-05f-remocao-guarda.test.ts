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

const SCOPES = { organizationWide: true, branches: [{ id: "set-1", label: "Setor Norte", kind: "SETOR" }], yards: [{ id: "pat-1", label: "Pátio Central", kind: "PATIO" }, { id: "pat-2", label: "Pátio Sul", kind: "PATIO" }], authorities: [{ id: "del-1", label: "1ª Delegacia", kind: "AUTORIDADE" }, { id: "del-2", label: "2ª Delegacia", kind: "AUTORIDADE" }],
  uops: [{ id: "uop-1", label: "UOP 1", kind: "UOP" }, { id: "uop-2", label: "UOP 2", kind: "UOP" }], vehicleTypes: [{ id: "tipo-1", label: "Automóvel", kind: "TIPO_VEICULO" }, { id: "tipo-2", label: "Motocicleta", kind: "TIPO_VEICULO" }], origins: [{ id: "PM", label: "PM", kind: "ORIGEM" }, { id: "PRF", label: "PRF", kind: "ORIGEM" }] };
const row = (n: number, yard: string, authority: string | null, uop = "uop-1", tipo = "tipo-1", origem = "PM") => ({
  id: `p${n}`, plate: `ABC${n}D0${n}`, brand: "Marca", model: "Modelo", drv: `DRV-${n}`, ownerName: "Proprietário Teste", driverName: "Condutor Teste", uopName: "UOP 1",
  status: "in_custody", statusLabel: "Em custódia", yardName: yard === "pat-1" ? "Pátio Central" : "Pátio Sul", enteredAt: "2026-12-01T12:00:00.000Z", releasedAt: null, yard, authority, uop, tipo, origem,
});
const ROWS = [row(1, "pat-1", "del-1"), row(2, "pat-1", "del-2", "uop-2", "tipo-2", "PRF"), row(3, "pat-2", "del-1")];
const FILTROS = [["yard_id", "yard"], ["profile_id", "authority"], ["uop_id", "uop"], ["vehicle_type_id", "tipo"], ["origin", "origem"]] as const;
const lista = (call: Call, rows: readonly ReturnType<typeof row>[] = ROWS) => {
  const hit = rows.filter((r) => FILTROS.every(([param, field]) => !call.query.get(param) || r[field] === call.query.get(param)));
  // Como o servidor: uma linha por delegacia com remoção no recorte, da maior para a menor, e a soma é o total.
  const byAuthority = [...new Set(hit.map((r) => r.authority))].map((id) => ({ id, label: SCOPES.authorities.find((item) => item.id === id)?.label ?? id ?? "Sem delegacia informada", total: hit.filter((r) => r.authority === id).length })).sort((a, b) => b.total - a.total);
  const limit = Number(call.query.get("limit")), offset = Number(call.query.get("offset"));
  return { body: { data: { items: hit.slice(offset, offset + limit), pagination: { limit, offset, total: hit.length }, totalVehicles: hit.length, byAuthority } } };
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

test("T-05F-01 UOP, tipo de veículo e origem vêm do servidor, filtram nele e saem pelo filtro à vista", async () => {
  servidor(server);
  const tela = await montar(REL);
  await filtrar(tela);
  for (const [id, param, value, nome] of [["uop", "uop_id", "uop-2", "UOP: UOP 2"], ["tipo", "vehicle_type_id", "tipo-2", "Tipo de veículo: Motocicleta"], ["origem", "origin", "PRF", "Origem: PRF"]] as const) {
    await tela.change(campo(id), { value });
    assert.equal(pedidos().at(-1)!.query.get(param), value);
    assert.deepEqual(tela.rowKeys(), ["p2"], nome);
    assert.equal(tela.kpiValue("Total de veículos"), "1");
    assert.match(text(tela.bar("del-1")!), /0$/, "a comparação segue o mesmo recorte");
    await tela.press(chip(tela, nome), `tirar ${nome}`);
    assert.equal(pedidos().at(-1)!.query.get(param), null);
    assert.equal(tela.rowKeys().length, 3);
  }
  await tela.change(campo("origem"), { value: "PRF" });
  await tela.press(tela.button(/^\s*Exportar · 1 linha/), "Exportar");
  await tela.press(tela.button(/Planilha em CSV/), "CSV");
  assert.equal(calls.find((call) => call.path === "/reports/removals/export")!.query.get("origin"), "PRF");
  await tela.unmount();
});

test("T-05F-02 a comparação das delegacias sai de uma consulta, conta quem não tem delegacia e mostra as oito maiores", async () => {
  const muitas = [...Array.from({ length: 10 }, (_, i) => Array.from({ length: i + 1 }, (_, j) => row(100 * (i + 1) + j, "pat-1", `d${i + 1}`))).flat(), row(1, "pat-1", null), row(2, "pat-1", null)];
  servidor((call) => call.path === "/reports/removals" ? lista(call, muitas) : server(call));
  const tela = await montar(REL);
  const consultas = () => calls.filter((call) => call.path === "/reports/removals").length;
  assert.equal(consultas(), 1, "os totais vêm na resposta da lista");
  assert.match(text(tela.bar("d10")!), /10$/);
  assert.equal(tela.bar("d2"), undefined, "só as oito maiores");
  assert.match(tela.text(), /8 maiores de 12 delegacias/);
  assert.match(tela.text(), /Sem delegacia informada: 2/);
  await tela.press(tela.bar("d10"), "d10");
  assert.equal(consultas(), 2, "escolher a delegacia só pede a lista dela");
  assert.match(text(tela.bar("d9")!), /9$/);
  await tela.unmount();
});

test("T-05F-04 total recortado pela permissão é dito na tela, com ou sem as listas de filtro", async () => {
  const AVISO = /contam só os pátios liberados para você/;
  servidor(server);
  let tela = await montar(REL);
  assert.doesNotMatch(tela.text(), AVISO);
  await tela.unmount();
  servidor((call) => call.path === "/reports/scopes" ? { body: { data: { ...SCOPES, organizationWide: false } } } : server(call));
  tela = await montar(REL);
  assert.match(tela.text(), AVISO);
  await tela.unmount();
  servidor((call) => call.path === "/me" ? { body: { data: { accessScope: { organizationWide: false } } } }
    : call.path === "/reports/scopes" ? { body: { data: { uops: SCOPES.uops, vehicleTypes: SCOPES.vehicleTypes, origins: SCOPES.origins } } } : server(call));
  tela = await montar({ ...REL, permissions: ["reports:yard_removals", "screen:reports.removals"] });
  assert.match(tela.text(), AVISO);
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
  await tela.change(campo("delegacia"), { value: "del-1" });
  await tela.change(campo("patio"), { value: "pat-1" });
  assert.equal(tela.bar("del-2"), undefined, "a comparação do recorte anterior não fica na tela");
  await tela.change(campo("patio"), { value: "pat-2" });
  assert.equal(presos.length, 2, "a lista e a comparação das delegacias, uma consulta cada");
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

test("T-05F-04 quem só tem o relatório vê os filtros que o servidor lhe dá, e não os de lugar; lista que falha se recarrega", async () => {
  // O servidor devolve a quem só tem o relatório de remoções três listas, e mais nada.
  const { uops, vehicleTypes, origins } = SCOPES;
  servidor((call) => call.path === "/reports/scopes" ? { body: { data: { uops, vehicleTypes, origins } } } : server(call));
  let tela = await montar({ ...REL, permissions: ["reports:yard_removals", "screen:reports.removals"] });
  await filtrar(tela);
  for (const id of ["setor", "patio", "delegacia"]) assert.equal(campo(id), undefined, id);
  await tela.change(campo("uop"), { value: "uop-2" });
  assert.deepEqual(tela.rowKeys(), ["p2"]);
  await tela.press(chip(tela, "UOP: UOP 2"), "tirar a UOP");
  await tela.press(tela.bar("del-1"), "delegacia");
  assert.match(tela.text(), /Delegacia: 1ª Delegacia/, "o nome vem dos totais");
  await tela.press(tela.bar("del-1"), "tirar a delegacia");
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
