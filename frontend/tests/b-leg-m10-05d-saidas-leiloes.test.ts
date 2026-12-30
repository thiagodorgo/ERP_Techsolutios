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
const { findPaletteItems } = await import("../src/components/command-palette/sources");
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
const LEILOES = { page: LeiloesPage, route: "/patios/leiloes", permissions: ["impound:read", "auction:manage", "screen:patios.auctions"] };

test("T-05D-01 Leilões (desenho único) mostra todas as linhas e pede a lista uma vez", async () => {
  servidor(auctionServer);
  const tela = await montar(LEILOES);
  const esperado = AUCTION_EVENTS.map((item) => String(item.id)).sort();
  assert.deepEqual([...new Set(tela.rowKeys())].sort(), esperado);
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
  // A classificação é obrigatória: sem ela o botão fica travado e nada sai.
  const incluir = () => tela.button(/^Incluir \d+ veículo/, janela());
  assert.equal(propsOf(incluir()!).disabled, true, "sem classificação não inclui");
  await tela.change(all(janela(), (el) => el.localName === "select")[0], { value: "CONSERVED" });
  await tela.press(tela.button(/^Incluir \d+ veículo/, janela()) ?? tela.button(/^Incluir/, janela()), "enviar");
  const [post] = calls.filter((call) => call.method === "POST");
  assert.ok(post, "o envio saiu");
  assert.match(JSON.stringify(post.body), /p-apto/);
  assert.doesNotMatch(JSON.stringify(post.body), /p-jud|p-bloq/);
  await tela.unmount();
});

// O servidor dublado responde como o real: um pedido só por leitura, com recorte da fila, busca, filtros, página e
// totais por situação (`queue_totals`). Os totais acompanham a busca e não acompanham o cartão ligado.
type FilaRow = ReturnType<typeof process> & { yardId: string | null; originAuthority: string | null; restrictionAlerts: readonly unknown[] };
const QUEUE = ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR"];
const DOIS_PATIOS = { body: { items: [{ id: "yard-1", name: "Pátio Central", active: true }, { id: "yard-2", name: "Pátio Sul", active: true }], pagination: { limit: 100, offset: 0, total: 2 } } };
const contar = (rows: readonly FilaRow[], field: "yardId" | "originAuthority") =>
  [...new Set(rows.map((row) => row[field]))].map((key) => ({ [field]: key, count: rows.filter((row) => row[field] === key).length }));
const filaDoServidor = (rows: readonly FilaRow[]) => (call: Call) => {
  if (call.path === "/yards") return DOIS_PATIOS;
  if (call.path !== "/impound-processes") return null;
  const query = call.query;
  const term = query.get("search")?.toLowerCase() ?? "";
  const statuses = query.get("include_eligible") === "true" ? [...QUEUE, "ACTIVE_CUSTODY"] : QUEUE;
  const queue = rows.filter((row) => (query.get("release_queue") !== "true" || statuses.includes(row.status))
    && (!term || row.vehiclePlate.toLowerCase().includes(term) || row.originAuthority?.toLowerCase().includes(term)));
  const found = queue.filter((row) => (!query.get("status") || row.status === query.get("status"))
    && (!query.get("yard_id") || row.yardId === query.get("yard_id"))
    && (query.get("authority") === null || row.originAuthority === query.get("authority"))
    && (!query.get("restriction_type") || row.restrictionAlerts.length > 0));
  const offset = Number(query.get("offset") ?? 0);
  const answer = page(found.slice(offset, offset + Number(query.get("limit"))), found.length, call);
  if (query.get("queue_totals") !== "true") return answer;
  const queueTotals = statuses.map((status) => {
    const own = queue.filter((row) => row.status === status);
    return { status, total: own.length, withRestriction: own.filter((row) => row.restrictionAlerts.length > 0).length, byYard: contar(own, "yardId"), byAuthority: contar(own, "originAuthority") };
  });
  return { body: { ...answer.body, queueTotals } };
};
const REPAIR_ROWS = [process("rep1", "RELEASED_FOR_REPAIR")] as FilaRow[];
// 640 liberações em andamento: 500 do Pátio Central e 140 do Pátio Sul, com restrição; a primeira página não traz nenhuma do Sul.
const FILA = [
  ...Array.from({ length: 500 }, (_, i) => process(`c${String(i).padStart(3, "0")}`, "RELEASE_IN_PROGRESS")),
  ...Array.from({ length: 140 }, (_, i) => process(`s${String(i).padStart(3, "0")}`, "RELEASE_IN_PROGRESS", { yardId: "yard-2", originAuthority: "Polícia Militar", restrictionAlerts: [{ type: "JUDICIAL", typeLabel: "Restrição judicial", reason: "Processo 1" }] })),
  ...REPAIR_ROWS,
] as FilaRow[];
const LIBERACOES = { page: LiberacoesPage, route: "/patios/liberacoes", permissions: ["impound:read"] };
const leituras = () => calls.filter((call) => call.path === "/impound-processes");

test("T-05D-03 Liberações pede a fila ao servidor: ela não some atrás dos outros processos da organização", async () => {
  const outros = Array.from({ length: 100 }, (_, index) => process(`cus${index}`, "ACTIVE_CUSTODY"));
  servidor(filaDoServidor([...outros, process("lib1", "RELEASE_IN_PROGRESS"), process("lib2", "RELEASE_IN_PROGRESS"), ...REPAIR_ROWS] as FilaRow[]));
  const tela = await montar(LIBERACOES);
  assert.deepEqual(tela.rowKeys().sort(), ["lib1", "lib2", "rep1"], "as liberações aparecem");
  assert.ok(leituras().every((call) => call.query.get("release_queue") === "true"), "nenhuma leitura sem o recorte da fila");
  assert.equal(tela.kpiValue("Liberação em andamento"), "2");
  await tela.press(tela.kpi("Liberado para reparo"), "Liberado para reparo");
  assert.deepEqual(tela.rowKeys(), ["rep1"]);
  await tela.press(tela.byLabel("Limpar filtro"), "Limpar filtro");
  assert.equal(tela.rowKeys().length, 3);
  const caixa = all(tela.main(), (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
  await tela.change(caixa, { checked: true });
  assert.equal(leituras().at(-1)!.query.get("include_eligible"), "true", "a caixa dos elegíveis pede a custódia");
  assert.equal(tela.kpiValue("Na fila"), "103");
  await tela.unmount();
});

test("T-05D-03 Liberações: fila maior que a página conta no servidor por pátio, autoridade e restrição, e o filtro acha o que não foi lido", async () => {
  servidor(filaDoServidor(FILA));
  const tela = await montar(LIBERACOES);
  assert.equal(leituras().length, 1, "lista e totais vêm num pedido só");
  assert.equal(tela.kpiValue("Na fila"), "641");
  assert.equal(tela.kpiValue("Liberação em andamento"), "640", "o número é o total do servidor, não as linhas lidas");
  assert.equal(tela.kpiValue("Com restrição ativa"), "140", "nenhuma das linhas lidas tem restrição");
  assert.match(text(tela.bar("yard-1")!), /Pátio Central501$/, "500 em andamento e 1 em reparo");
  assert.match(text(tela.bar("yard-2")!), /Pátio Sul140$/);
  assert.match(text(tela.bar("Polícia Militar")!), /140$/);
  for (const [nome, alvo] of [["pátio", () => tela.bar("yard-2")], ["autoridade", () => tela.bar("Polícia Militar")], ["restrição", () => tela.kpi("Com restrição ativa")]] as const) {
    await tela.press(alvo(), nome);
    assert.match(tela.text(), /140 registros/, nome);
    assert.ok(tela.rowKeys().length > 0 && tela.rowKeys().every((key) => key.startsWith("s")), nome);
    assert.equal(tela.kpiValue("Na fila"), "641", "os indicadores seguem com a fila inteira");
    await tela.press(tela.byLabel("Limpar filtro"), "Limpar filtro");
  }
  await tela.unmount();
});

test("T-05D-03 Liberações: filtro cuja leitura falha não vira \"nenhum processo\", e a nova tentativa o traz", async () => {
  let falha = true;
  const fila = filaDoServidor(FILA);
  servidor((call) => falha && call.query.get("yard_id") ? recusa(500) : fila(call));
  const tela = await montar(LIBERACOES);
  await tela.press(tela.bar("yard-2"), "pátio");
  assert.match(tela.text(), /Não foi possível carregar as liberações/);
  assert.doesNotMatch(tela.text(), /Nenhum processo neste filtro/);
  falha = false;
  await tela.press(tela.button("Tentar de novo"), "Tentar de novo");
  assert.match(tela.text(), /140 registros/);
  await tela.unmount();
});

test("T-05D-03 Liberações: sem os totais do servidor, a tela diz a falha e não mostra número", async () => {
  servidor((call) => {
    if (call.path === "/yards") return YARDS;
    return call.path === "/impound-processes" ? page(REPAIR_ROWS, 1, call) : null;
  });
  const tela = await montar(LIBERACOES);
  assert.equal(tela.kpiValue("Na fila"), "—");
  assert.match(tela.text(), /Não foi possível carregar as liberações/);
  assert.equal(tela.rows().length, 0);
  await tela.unmount();
});

test("T-05D-03 Liberações: acesso recortado é dito na tela, e o da organização inteira não", async () => {
  const fila = filaDoServidor(FILA);
  for (const organizationWide of [false, true]) {
    servidor((call) => call.path === "/me" ? { body: { data: { accessScope: { organizationWide } } } } : fila(call));
    const tela = await montar(LIBERACOES);
    assert.equal(/mostram os processos disponíveis para o seu perfil/.test(tela.text()), !organizationWide);
    await tela.unmount();
  }
});

test("T-05D-03 Liberações: a busca da barra lateral consulta o servidor, abre o processo e filtra a lista inteira", async () => {
  servidor(filaDoServidor(FILA));
  const tela = await montar(LIBERACOES);
  assert.ok(!tela.rowKeys().includes("s139"), "o processo procurado está fora da página lida");
  const [achado, ...outros] = await findPaletteItems("s139");
  assert.equal(outros.length, 0);
  assert.match(achado!.label, /S139.*Polícia Militar/);
  assert.equal(leituras().at(-1)!.query.get("search"), "s139", "o texto digitado foi ao servidor");
  await act(async () => achado!.open());
  await settle();
  assert.equal(tela.address(), "/patios/liberacoes?q=s139");
  assert.deepEqual(tela.rowKeys(), ["s139"]);
  assert.equal(leituras().at(-1)!.query.get("search"), "s139", "a lista também é lida com a busca");
  assert.equal(tela.kpiValue("Na fila"), "1", "os indicadores acompanham a busca");
  await tela.press(tela.byLabel("Limpar busca"), "Limpar busca");
  assert.equal(tela.address(), "/patios/liberacoes");
  assert.equal(tela.kpiValue("Na fila"), "641");

  const porAutoridade = await findPaletteItems("polícia militar");
  assert.match(porAutoridade[0]!.label, /Mostrar 140 resultados/);
  await act(async () => porAutoridade[0]!.open());
  await settle();
  assert.match(tela.text(), /140 registros/);
  await tela.unmount();
  assert.deepEqual(await findPaletteItems("s139"), [], "fora da tela a busca não oferece mais a fila");
});

test("T-05D-03 Liberações: sem permissão de leitura, a busca da barra lateral não oferece a fila", async () => {
  servidor(filaDoServidor(FILA));
  const tela = await montar({ ...LIBERACOES, permissions: [] });
  assert.deepEqual(await findPaletteItems("s139"), []);
  assert.equal(leituras().length, 0);
  await tela.unmount();
});

test("T-05D-03 resposta atrasada da leitura anterior não apaga a fila nova", async () => {
  let soltar: (() => void) | null = null;
  const segura = new Promise<void>((resolve) => { soltar = resolve; });
  const velha = filaDoServidor([process("velha", "RELEASE_IN_PROGRESS")] as FilaRow[]);
  const nova = filaDoServidor([process("nova", "RELEASE_IN_PROGRESS")] as FilaRow[]);
  let primeira = true;
  servidor((call) => {
    if (call.path !== "/impound-processes" || !primeira) return nova(call);
    primeira = false;
    return segura.then(() => velha(call)!);
  });
  const tela = await montar(LIBERACOES);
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
