import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail } from "./helpers/leiloes-aparencias.fixture";
import { propsOf, text } from "./helpers/mini-dom";
import { act, all, assertSemErroNoConsole, calls, dom, event, h, montar, recusa, servidor, settle, type Call } from "./helpers/pagina-viva";

// B-LEG-M10-05 (05d) — Liberações, Outros destinos, Ordens judiciais e Leilões, com as páginas REAIS e a rede dublada:
//   T-05D-01 as aparências mostram o mesmo dado do servidor;
//   T-05D-02 restrição judicial impede o leilão, e quem decide é o servidor;
//   T-05D-03 os números são os totais do servidor, e a fila de Liberações não some depois de 100 processos;
//   T-05D-04 o termo de liberação conserva os campos e a ordem do sistema antigo;
//   T-05D-05 a janela é paisagem e cabe em 1366×768 e 1440×900.
const { createRoot } = await import("react-dom/client");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { OtherDestinationsPage } = await import("../src/modules/patios/processes/pages/OtherDestinationsPage");
const { JudicialRemovalsPage } = await import("../src/modules/patios/processes/pages/JudicialRemovalsPage");
const { TermoLiberacaoFolha } = await import("../src/modules/patios/release/components/TermoLiberacaoFolha");

after(assertSemErroNoConsole);

const process = (id: string, status: string, extra: object = {}) => ({
  id, status, statusLabel: status, vehiclePlate: `${id.toUpperCase()}`, vehicleBrand: "Marca", vehicleModel: "Modelo", vehicleColor: "Prata", yardId: "yard-1",
  originAuthority: "Departamento de Trânsito", enteredAt: "2026-10-01T12:00:00.000Z", createdAt: "2026-10-01T12:00:00.000Z", restrictionAlerts: [], custodySeqHead: 1, ...extra,
});
const page = (items: readonly unknown[], total: number, call: Call) => ({ body: { items, pagination: { limit: Number(call.query.get("limit") ?? 20), offset: Number(call.query.get("offset") ?? 0), total } } });
const YARDS = { body: { items: [{ id: "yard-1", name: "Pátio Central", active: true }], pagination: { limit: 100, offset: 0, total: 1 } } };

const eligible = (id: string, plate: string, ok: boolean, reasons: readonly string[] = []) => ({
  process_id: id, vehicle_label: `Modelo ${plate}`, plate, entered_at: "2025-09-01T12:00:00.000Z", days_in_yard: 177, restriction_alerts: [], eligible: ok, reasons,
});
const auctionServer = (call: Call) => {
  const id = /^\/auction-events\/([^/]+)/.exec(call.path)?.[1];
  if (call.path === "/auction-events/summary") return { body: AUCTION_SUMMARY };
  if (id && call.path.endsWith("/eligible")) {
    const items = call.query.get("situation") === "pending"
      ? [eligible("p-jud", "JUD1A11", false, ["judicial_case_restriction"]), eligible("p-bloq", "BLQ2B22", false, ["block_restriction"])]
      : [eligible("p-apto", "APT3C33", true)];
    return { body: { items, total: items.length, offset: 0, limit: 200 } };
  }
  if (id && call.path.endsWith("/lots")) return call.method === "POST" ? { status: 201, body: { items: [], created_count: 1, skipped_count: 0 } } : { body: { items: [], total: 0 } };
  if (id && call.path.endsWith("/lot-dispatches")) return { body: { items: [] } };
  if (id) return { body: eventDetail(id) };
  if (call.path === "/auction-events") return { body: { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length } };
  if (call.path === "/impound-processes/auction-funnel") return { body: AUCTION_FUNNEL };
  if (call.path === "/impound-processes") return { body: AUCTION_FUNNEL_PROCESSES };
  if (call.path === "/letter-cadastros/auctioneers") return { body: { data: [] } };
  return null;
};
const LEILOES = { page: LeiloesPage, route: "/patios/leiloes", permissions: ["impound:read", "auction:manage"] };

test("T-05D-01 as aparências de Leilões mostram as mesmas linhas, sem pedir a lista de novo", async () => {
  servidor(auctionServer);
  const tela = await montar(LEILOES);
  const esperado = AUCTION_EVENTS.map((item) => String(item.id)).sort();
  for (const label of ["A · Lista padrão com indicadores", "B · Lista com painel analítico", "C · Agenda do leilão"]) {
    await tela.appearance(label);
    assert.deepEqual([...new Set(tela.rowKeys())].sort(), esperado, label);
  }
  assert.equal(calls.filter((call) => call.path === "/auction-events").length, 1);
  await tela.unmount();
});

test("T-05D-02 veículo com processo judicial não entra no leilão: sem caixa de escolha, com o motivo, e fora do envio", async () => {
  servidor(auctionServer);
  const tela = await montar(LEILOES);
  await tela.press(tela.row("evt-draft"), "leilão em preparação");
  await tela.press(tela.button("Incluir veículos"), "Incluir veículos");
  const janela = () => tela.dialogs()[0]!;
  const caixas = () => all(janela(), (el) => el.localName === "input" && propsOf(el).type === "checkbox");
  assert.equal(caixas().length, 1, "só o apto do servidor se escolhe");
  await act(async () => (propsOf(caixas()[0]!).onChange as (ev: unknown) => void)(event(caixas()[0]!)));
  await settle();
  await tela.press(tela.button(/Faltando algo/, janela()), "Faltando algo");
  assert.match(text(janela()), /JUD1A11/);
  assert.match(text(janela()), /Há processo judicial/);
  assert.match(text(janela()), /Há um bloqueio/);
  assert.equal(caixas().length, 0, "retido pela justiça não tem caixa");
  assert.doesNotMatch(text(janela()), /judicial_case_restriction|block_restriction/);
  await tela.press(tela.button(/^Incluir \d+ veículo/, janela()) ?? tela.button(/^Incluir/, janela()), "enviar");
  const [post] = calls.filter((call) => call.method === "POST");
  assert.ok(post, "o envio saiu");
  assert.match(JSON.stringify(post.body), /p-apto/);
  assert.doesNotMatch(JSON.stringify(post.body), /p-jud|p-bloq/);
  await tela.unmount();
});

const RELEASE_ROWS = [process("lib1", "RELEASE_IN_PROGRESS"), process("lib2", "RELEASE_IN_PROGRESS")];
const REPAIR_ROWS = [process("rep1", "RELEASED_FOR_REPAIR")];

test("T-05D-03 Liberações pede cada situação ao servidor: a fila não some atrás dos outros processos da organização", async () => {
  // Contrato do servidor: sem `status`, os primeiros 100 são de quem está em custódia; a liberação está mais atrás.
  const outros = Array.from({ length: 100 }, (_, index) => process(`cus${index}`, "ACTIVE_CUSTODY"));
  servidor((call) => {
    if (call.path === "/yards") return YARDS;
    if (call.path !== "/impound-processes") return null;
    const status = call.query.get("status");
    if (status === "RELEASE_IN_PROGRESS") return page(Number(call.query.get("offset") ?? 0) === 0 ? RELEASE_ROWS : [], 640, call);
    if (status === "RELEASED_FOR_REPAIR") return page(REPAIR_ROWS, 1, call);
    return page(outros, 743, call);
  });
  const tela = await montar({ page: LiberacoesPage, route: "/patios/liberacoes", permissions: ["impound:read"] });
  assert.deepEqual(tela.rowKeys().sort(), ["lib1", "lib2", "rep1"], "as liberações aparecem");
  assert.ok(calls.filter((call) => call.path === "/impound-processes").every((call) => call.query.get("status")), "nenhuma leitura sem situação");
  assert.equal(tela.kpiValue("Liberação em andamento"), "640", "o número é o total do servidor, não as linhas lidas");
  assert.equal(tela.kpiValue("Liberado para reparo"), "1");
  assert.match(tela.text(), /nos primeiros 3 de 641/, "a tela diz quanto da fila está à vista");
  await tela.press(tela.kpi("Liberado para reparo"), "Liberado para reparo");
  assert.deepEqual(tela.rowKeys(), ["rep1"]);
  await tela.press(tela.byLabel("Limpar filtro"), "Limpar filtro");
  assert.equal(tela.rowKeys().length, 3);
  await tela.unmount();
});

test("T-05D-03 Liberações: a segunda página do servidor entra, e a caixa dos elegíveis pede a custódia", async () => {
  const cem = Array.from({ length: 100 }, (_, index) => process(`p${String(index).padStart(3, "0")}`, "RELEASE_IN_PROGRESS"));
  servidor((call) => {
    if (call.path === "/yards") return YARDS;
    if (call.path !== "/impound-processes") return null;
    const status = call.query.get("status");
    if (status === "RELEASE_IN_PROGRESS") return page(call.query.get("offset") === "100" ? [process("ultima", "RELEASE_IN_PROGRESS")] : cem, 101, call);
    if (status === "ACTIVE_CUSTODY") return page([process("cus", "ACTIVE_CUSTODY")], 1, call);
    return page([], 0, call);
  });
  const tela = await montar({ page: LiberacoesPage, route: "/patios/liberacoes", permissions: ["impound:read"] });
  assert.equal(tela.kpiValue("Na fila"), "101");
  assert.doesNotMatch(tela.text(), /nos primeiros/, "fila lida inteira não leva aviso de corte");
  assert.equal(calls.filter((call) => call.query.get("status") === "ACTIVE_CUSTODY").length, 0);
  const caixa = all(tela.main(), (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
  await tela.change(caixa, { checked: true });
  assert.equal(calls.filter((call) => call.query.get("status") === "ACTIVE_CUSTODY").length, 1);
  assert.equal(tela.kpiValue("Na fila"), "102");
  await tela.unmount();
});

test("T-05D-03 resposta atrasada da leitura anterior não apaga a fila nova", async () => {
  let soltar: (() => void) | null = null;
  const segura = new Promise<void>((resolve) => { soltar = resolve; });
  let primeira = true;
  servidor((call) => {
    if (call.path === "/yards") return YARDS;
    if (call.path !== "/impound-processes") return null;
    if (call.query.get("status") !== "RELEASE_IN_PROGRESS") return page([], 0, call);
    if (primeira) {
      primeira = false;
      return segura.then(() => page([process("velha", "RELEASE_IN_PROGRESS")], 1, call));
    }
    return page([process("nova", "RELEASE_IN_PROGRESS")], 1, call);
  });
  const tela = await montar({ page: LiberacoesPage, route: "/patios/liberacoes", permissions: ["impound:read"] });
  await tela.change(all(tela.main(), (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0], { checked: true });
  assert.deepEqual(tela.rowKeys(), ["nova"]);
  soltar!();
  await settle();
  assert.deepEqual(tela.rowKeys(), ["nova"], "a resposta velha é descartada");
  await tela.unmount();
});

for (const [nome, Page, route, permission, total] of [
  ["Outros destinos", OtherDestinationsPage, "/patios/outros-destinos", "impound:read_other_destinations", 37],
  ["Ordens judiciais", JudicialRemovalsPage, "/patios/ordens-judiciais", "impound:read_judicial_removals", 12],
] as const) {
  test(`T-05D-03 ${nome}: os números são os totais do servidor, e a recusa não deixa linha`, async () => {
    const saida = process("saida", "RELEASED_BY_COURT", { exit: { kind: "JUDICIAL", destinationType: null, destinationLabel: "Ordem judicial", exitAt: "2026-12-02T13:00:00.000Z", reason: null, courtCaseNumber: "0001234" } });
    servidor((call) => (call.path === "/yards" ? YARDS : call.path === "/impound-processes" ? page(call.query.get("limit") === "1" ? [] : [saida], total, call) : null));
    const tela = await montar({ page: Page, route, permissions: ["impound:read", permission] });
    assert.deepEqual(tela.rowKeys(), ["saida"]);
    const valores = all(tela.main(), (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value")).map((el) => text(el).trim());
    // "—" é o cartão cujo número o servidor não mandou; a contagem das linhas da tela (1) nunca aparece.
    assert.ok(valores.filter((value) => value === String(total)).length >= 3 && valores.every((value) => value === String(total) || value === "—"), `uma linha na tela, total ${total} nos cartões: ${valores.join(", ")}`);
    await tela.unmount();
    servidor((call) => (call.path === "/yards" ? YARDS : recusa(403)));
    const negada = await montar({ page: Page, route, permissions: ["impound:read", permission] });
    assert.ok(negada.state("forbidden") >= 1);
    assert.equal(negada.rows().length, 0);
    await negada.unmount();
  });
}

test("T-05D-04 termo de liberação: rótulos do sistema antigo na ordem do molde, cada um com o seu valor", async () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/impressos/release.json", import.meta.url), "utf8")) as {
    order: string[]; labels: { key: string }[]; cases: Record<string, { term: unknown; props: { today?: string }; expected: Record<string, string> }>;
  };
  const caso = fixture.cases.regular!;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(TermoLiberacaoFolha, { term: caso.term as never, today: caso.props.today ? new Date(caso.props.today) : undefined })));
  const marcas = (prefixo: string) => all(container, (el) => (el.getAttribute("data-termo") ?? "").startsWith(prefixo));
  assert.deepEqual(marcas("label:").map((el) => el.getAttribute("data-termo")!.slice(6)), fixture.labels.map((label) => label.key), "ordem dos rótulos");
  assert.deepEqual(
    marcas("value:").map((el) => [el.getAttribute("data-termo")!.slice(6), text(el)]),
    fixture.labels.map((label) => [label.key, caso.expected[`value:${label.key}`]]),
    "valor de cada campo",
  );
  await act(async () => root.unmount());
  dom.doc.body.removeChild(container);
});

test("T-05D-05 a janela Incluir veículos é paisagem, cabe em 1366×768 e 1440×900, e o rodapé fica fora da parte que rola", async () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const regra = (seletor: string) => css.split("}").map((parte) => parte.split("{")).find(([nome]) => nome?.trim() === seletor)?.[1]?.replace(/\s+/g, " ") ?? "";
  const largura = /width: min\((\d+)px, (\d+)vw\)/.exec(regra(".ui-modal--lg:has(> .ui-modal__body > .leiloes-incluir)"));
  const altura = /max-height: (\d+)vh/.exec(regra(".ui-modal--lg"));
  assert.ok(largura && altura, "regras de tamanho da janela");
  for (const [w, alt] of [[1366, 768], [1440, 900]] as const) {
    const [lw, lh] = [Math.min(Number(largura[1]), (w * Number(largura[2])) / 100), (alt * Number(altura[1])) / 100];
    assert.ok(lw <= w && lh <= alt && lw > lh, `${w}×${alt}: janela ${lw}×${lh}`);
  }
  assert.match(regra(".leiloes-incluir__lista"), /overflow: auto/, "só a lista rola");
  servidor(auctionServer);
  const tela = await montar(LEILOES);
  await tela.press(tela.row("evt-draft"), "leilão");
  await tela.press(tela.button("Incluir veículos"), "Incluir veículos");
  const janela = tela.dialogs()[0]!;
  assert.match(janela.getAttribute("class") ?? "", /ui-modal--lg/);
  const lista = all(janela, (el) => el.getAttribute("class") === "leiloes-incluir__lista")[0];
  const rodape = all(janela, (el) => (el.getAttribute("class") ?? "").includes("leiloes-form__footer"))[0];
  assert.ok(lista && rodape);
  assert.equal(all(lista, (el) => el === rodape).length, 0, "os botões não rolam com a lista");
  await tela.unmount();
});
