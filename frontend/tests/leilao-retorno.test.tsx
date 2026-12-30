import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, MiniDomElement, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M06-07 — "Retorno do leilão" com a página REAL, os provedores reais e a rede como único dublê:
//   RL-01 só quem o servidor autoriza vê as ações; quem lançou não vê "Conferir";
//   RL-02 lançar manda o valor no formato do servidor, recusa menos de R$ 100,00 e não promete venda;
//   RL-03 a repetição depois de uma queda leva a MESMA chave; dado corrigido leva outra;
//   RL-04 conferir e devolver chamam a rota do lançamento, e a lista é relida;
//   RL-05 indicador filtra no servidor, um detalhe por vez, linha sem botão;
//   RL-06 carregando, vazio, erro, sem acesso, desatualizado; resposta fora do formato é erro;
//   RL-09 a RL-11 a correção de uma venda gravada: uma pessoa pede, outra decide;
//   RL-07 o valor digitado: ponto é milhar, nunca casa decimal.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => { consoleErrors.push(args.map(String).join(" ")); };

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route } = await import("react-router-dom");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { adaptReturnPage, parseSaleAmount } = await import("../src/modules/patios/auction/auction-return.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "texto interno do servidor" } });
const entry = (extra: object = {}) => ({
  id: "lanc-1", status: "PENDING", sale_amount: "1500.00", winner_name: "Maria de S***", winner_document_type: "CPF", winner_document: "529.***.247-25",
  created_by_name: "Ana Exemplo", created_at: "2026-12-29T13:00:00.000Z", is_mine: false, reviewed_by_name: null, reviewed_at: null, review_reason: null, ...extra,
});
const item = (id: string, situation: string, extra: object = {}) => ({
  item_id: id, process_id: `proc-${id}`, lot_number: id, plate: `ABC${id}D23`, vehicle: "Fiat Uno", situation, sale_amount: null, entry: null, ...extra,
});
const page = (items: unknown[], extra: object = {}) => ({
  event: { id: "leilao-1", name: "Leilão de dezembro", auction_on: "2026-12-28", status: "PUBLISHED" }, items, total: items.length, page: 1, limit: 25,
  counts: { awaiting: 1, to_review: 1, sold: 0, out: 0 }, held: true, can_launch: true, can_review: true, ...extra,
});

type Call = { readonly method: string; readonly url: string; readonly body: any };
let calls: Call[] = [];
let read: () => Response | Promise<Response>;
let action: () => Response | Promise<Response>;
const noCorrections = () => json(200, { differences: [], can_correct: true });
let corrections: () => Response | Promise<Response> = noCorrections;

async function withPage(run: (container: MiniDomNode) => Promise<void>, answer: () => Response | Promise<Response>, act_: () => Response | Promise<Response> = () => json(201, { id: "lanc-1", repeated: false }), permissions = ["impound:read"]) {
  calls = [];
  read = answer;
  action = act_;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: String(input).replace(/^.*\/api\/v1/, ""), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    // As correções pendentes têm leitura própria: não entram na conta de releituras da lista.
    if (call.method === "GET" && call.url.endsWith("/result-differences")) return corrections();
    calls.push(call);
    return call.method === "GET" ? read() : action();
  }) as typeof fetch;
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-retorno", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/patios/leiloes?retorno=leilao-1"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
      h(Routes, null, h(Route, { path: "/patios/leiloes", element: h(LeiloesPage) })))))));
  });
  await settle();
  try {
    await run(container);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const event = (el: MiniDomElement) => ({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
async function press(el: MiniDomElement | undefined, label = "") {
  assert.ok(el, `elemento a acionar não encontrado: ${label}`);
  await act(async () => (propsOf(el).onClick as (ev: unknown) => void)(event(el)));
  await settle();
}
const buttons = (container: MiniDomNode) => elements(container, (el) => el.localName === "button");
const button = (container: MiniDomNode, label: string) => buttons(container).find((el) => text(el).trim() === label);
const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const detail = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("class") === "pat-ab-detail-content");
const dialog = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog")[0];
const kpi = (container: MiniDomNode, label: string) => buttons(container).find((el) => (el.getAttribute("aria-label") ?? "").startsWith(`${label}:`));
async function type(container: MiniDomNode, id: string, value: string) {
  const field = elements(container, (el) => el.getAttribute("id") === id)[0]!;
  await act(async () => (propsOf(field).onChange as (ev: unknown) => void)({ target: { value } }));
}
async function submit(container: MiniDomNode) {
  const form = elements(dialog(container)!, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (ev: unknown) => void)(event(form)));
  await settle();
}
const posts = () => calls.filter((call) => call.method === "POST");
const reads = () => calls.filter((call) => call.method === "GET").length;
const both = () => json(200, page([item("7", "awaiting"), item("8", "to_review", { entry: entry() })]));

test("RL-01 · as ações seguem o servidor, e quem lançou não confere", async () => {
  await withPage(async (container) => {
    assert.match(text(container), /Leilão de dezembro · leilão em 28\/12\/2026/);
    await press(row(container, "7"));
    assert.ok(button(container, "Lançar valor"));
    await press(row(container, "8"));
    assert.ok(button(container, "Conferir") && button(container, "Devolver"));
    assert.equal(button(container, "Lançar valor"), undefined);
  }, both);
  await withPage(async (container) => {
    await press(row(container, "8"));
    assert.equal(button(container, "Conferir"), undefined);
    assert.ok(button(container, "Retirar lançamento"));
    assert.match(text(container), /Outra pessoa precisa conferir/);
  }, () => json(200, page([item("8", "to_review", { entry: entry({ is_mine: true }) })])));
  for (const extra of [{ can_launch: false, can_review: false }, { held: false }]) {
    await withPage(async (container) => {
      for (const id of ["7", "8"]) {
        await press(row(container, id));
        assert.equal(button(container, "Lançar valor") ?? button(container, "Conferir"), undefined, JSON.stringify(extra));
      }
    }, () => json(200, page([item("7", "awaiting"), item("8", "to_review", { entry: entry() })], extra)));
  }
});

test("RL-02 · lançar: valor no formato do servidor, mínimo de R$ 100,00 e nenhuma promessa de venda", async () => {
  await withPage(async (container) => {
    await press(row(container, "7"));
    await press(button(container, "Lançar valor"));
    await type(container, "retorno-valor", "99,99");
    await submit(container);
    assert.match(text(dialog(container)!), /R\$ 100,00 ou mais/);
    assert.equal(posts().length, 0);
    await type(container, "retorno-valor", "1.500");
    assert.match(text(dialog(container)!), /Vai ser lançado R\$\s1\.500,00/);
    await type(container, "retorno-arrematante", "Maria de Souza");
    await submit(container);
    assert.match(text(dialog(container)!), /deixe os três em branco/);
    await type(container, "retorno-documento-tipo", "CPF");
    await type(container, "retorno-documento", "529.982.247-25");
    const before = reads();
    await submit(container);
    const [{ url, body }] = posts();
    assert.equal(url, "/auction-events/leilao-1/return/entries");
    const { client_action_id, ...rest } = body;
    assert.match(client_action_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(rest, { item_id: "7", sale_amount: "1500.00", winner_name: "Maria de Souza", winner_document_type: "CPF", winner_document_number: "529.982.247-25" });
    assert.equal(dialog(container), undefined);
    assert.equal(reads(), before + 1);
    assert.match(text(container), /Falta outra pessoa conferir\. A venda ainda não foi gravada/);
  }, both);
});

test("RL-03 · repetir depois da queda leva a mesma chave; corrigir o valor leva outra", async () => {
  await withPage(async (container) => {
    await press(row(container, "7"));
    await press(button(container, "Lançar valor"));
    await type(container, "retorno-valor", "100"); // R$ 100,00 exatos passam
    await submit(container);
    assert.match(text(dialog(container)!), /Não foi possível confirmar/);
    await submit(container);
    await type(container, "retorno-valor", "300");
    await submit(container);
    const keys = posts().map((call) => call.body.client_action_id);
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[1], keys[2]);
  }, both, () => { throw new TypeError("rede"); });
});

test("RL-04 · conferir e devolver chamam o lançamento certo e releem a lista; conflito vira aviso", async () => {
  await withPage(async (container) => {
    await press(row(container, "8"));
    await press(button(container, "Conferir"));
    assert.match(text(dialog(container)!), /R\$\s1\.500,00[\s\S]*Maria de S\*\*\*[\s\S]*529\.\*\*\*\.247-25[\s\S]*Ana Exemplo/);
    await submit(container);
    assert.deepEqual(posts().map((call) => [call.url, call.body]), [["/auction-events/leilao-1/return/entries/lanc-1/confirm", {}]]);
    assert.match(text(container), /Venda gravada/);
    await press(button(container, "Devolver"));
    await submit(container);
    assert.equal(posts().length, 1, "sem motivo não vai");
    await type(container, "retorno-motivo", " Valor trocado ");
    action = () => refusal(409, "return_entry_already_decided");
    const before = reads();
    await submit(container);
    assert.deepEqual([posts()[1]!.url, posts()[1]!.body], ["/auction-events/leilao-1/return/entries/lanc-1/send-back", { reason: "Valor trocado" }]);
    assert.equal(dialog(container), undefined);
    assert.equal(reads(), before + 1);
    assert.match(text(container), /Nada foi gravado[\s\S]*já foi decidido por outra pessoa/);
    assert.doesNotMatch(text(container), /texto interno/);
  }, both);
});

test("RL-05 · quatro indicadores filtram no servidor; um detalhe por vez; linha sem botão", async () => {
  await withPage(async (container) => {
    assert.equal(elements(container, (el) => /\bpat-kpi--clickable\b/.test(el.getAttribute("class") ?? "")).length, 4);
    assert.equal(elements(row(container, "7")!, (el) => el.localName === "button").length, 0);
    await press(row(container, "7"));
    await press(row(container, "8"));
    assert.equal(detail(container).length, 1);
    await press(kpi(container, "Para conferir"));
    assert.match(calls.at(-1)!.url, /page=1&limit=25&situation=to_review$/);
    assert.equal(kpi(container, "Para conferir")!.getAttribute("aria-pressed"), "true");
    assert.equal(detail(container).length, 0);
    await press(kpi(container, "Para conferir"));
    assert.doesNotMatch(calls.at(-1)!.url, /situation/);
  }, both);
});

test("RL-06 · carregando, vazio, erro, sem acesso, fora do alcance e desatualizado", async () => {
  await withPage(async (container) => assert.match(text(container), /Carregando os lotes enviados/), () => new Promise<Response>(() => undefined));
  await withPage(async (container) => assert.match(text(container), /Nenhum lote enviado neste leilão/), () => json(200, page([])));
  await withPage(async (container) => assert.match(text(container), /Acesso não permitido/), () => refusal(403, "forbidden"));
  await withPage(async (container) => assert.match(text(container), /Leilão não encontrado/), () => refusal(404, "event_not_found"));
  for (const broken of [{}, page([null]), page([], { total: undefined }), page([item("7", "outra")])]) {
    await withPage(async (container) => {
      assert.match(text(container), /Não foi possível carregar o retorno/);
      assert.doesNotMatch(text(container), /Nenhum lote/);
      read = both;
      await press(button(container, "Tentar novamente"));
      assert.ok(row(container, "7"));
    }, () => json(200, broken));
  }
  await withPage(async (container) => {
    await press(row(container, "7"));
    await press(button(container, "Lançar valor"));
    await type(container, "retorno-valor", "100"); // R$ 100,00 exatos passam
    read = () => json(500, {});
    await submit(container);
    assert.match(text(container), /Dados desatualizados/);
    assert.ok(row(container, "7"), "a última lista boa continua à vista");
  }, both);
  await withPage(async (container) => {
    await press(row(container, "9"));
    assert.doesNotMatch(text(row(container, "9")!), /R\$/, "sem ver valores, nenhum número inventado");
  }, () => json(200, page([item("9", "sold", { sale_amount: undefined, entry: entry({ status: "CONFIRMED", sale_amount: undefined }) })])));
});

test("RL-07 · valor digitado: ponto é milhar, vírgula é centavo, o resto é recusado", () => {
  const cases = { "1.500": "1500.00", "1.500,5": "1500.50", "150.000": "150000.00", "R$ 2.000,00": "2000.00", "100": "100.00", "0100,00": "100.00" };
  for (const [typed, expected] of Object.entries(cases)) assert.equal(parseSaleAmount(typed), expected, typed);
  for (const typed of ["", "1500.00", "1.50", "1,500", "-100", "1.5000", "abc", "12345678901"]) assert.equal(parseSaleAmount(typed), null, typed);
});

test("RL-08 · resposta fora do formato é falha de leitura, nunca lista vazia nem zero", () => {
  const event = { name: "Leilão", auction_on: "2026-12-28", status: "SCHEDULED" };
  const counts = { awaiting: 0, to_review: 0, sold: 0, out: 0 };
  const page = { event, items: [], total: 0, page: 1, limit: 25, counts };
  assert.equal(adaptReturnPage(page).items.length, 0);
  for (const broken of [{ ...page, items: null }, { ...page, counts: { ...counts, sold: "2" } }, { ...page, event: null }]) assert.throws(() => adaptReturnPage(broken));
});

const correction = (extra: object = {}) => ({
  id: "corr-1", process_id: "proc-9", round_number: 1, plate: "ABC9D23", vehicle: "Fiat Uno", saved: { outcome: "SOLD", sold_amount: "1500.00" },
  proposed: { outcome: "SOLD", sold_amount: "1800.00" }, changed: ["sold_amount"], status: "PENDING", proposed_at: "2026-12-30T13:00:00.000Z", is_mine: false, ...extra,
});
const withCorrections = (rows: unknown[], can_correct = true) => () => json(200, { differences: rows, can_correct });
const sold = () => json(200, page([item("9", "sold", { sale_amount: "1500.00" })]));
const pendingRow = (container: MiniDomNode) => row(container, "corr-1");

test("RL-09 · pedir a correção: valor conferido na janela, nada prometido, e sem lance vai sem valor", async () => {
  corrections = withCorrections([]);
  await withPage(async (container) => {
    await press(row(container, "9"));
    await press(button(container, "Corrigir resultado"));
    await type(container, "correcao-valor", "99,99");
    await submit(container);
    assert.match(text(dialog(container)!), /R\$ 100,00 ou mais/);
    await type(container, "correcao-valor", "1.500,00");
    await submit(container);
    assert.match(text(dialog(container)!), /já é o valor gravado/);
    assert.equal(posts().length, 0);
    await type(container, "correcao-valor", "1.800");
    await submit(container);
    assert.deepEqual(posts().map((call) => [call.url, call.body]), [["/auction-events/leilao-1/result-differences", { process_id: "proc-9", outcome: "SOLD", sold_amount: "1800.00" }]]);
    assert.match(text(container), /Falta outra pessoa decidir\. A venda continua como estava/);
    await press(button(container, "Corrigir resultado"));
    await type(container, "correcao-resultado", "DESERTED");
    assert.match(text(dialog(container)!), /a venda é desfeita/);
    await submit(container);
    assert.deepEqual(posts()[1]!.body, { process_id: "proc-9", outcome: "DESERTED" });
  }, sold);
});

test("RL-10 · a decisão é de outra pessoa, com motivo; com correção em aberto não se pede outra", async () => {
  corrections = withCorrections([correction()]);
  await withPage(async (container) => {
    assert.match(text(container), /Correções para conferir \(1\)/);
    assert.equal(elements(pendingRow(container)!, (el) => el.localName === "button").length, 0);
    await press(row(container, "9"));
    assert.equal(button(container, "Corrigir resultado"), undefined);
    assert.match(text(container), /correção deste resultado à espera de decisão/);
    await press(pendingRow(container));
    await press(button(container, "Confirmar correção"));
    assert.match(text(dialog(container)!), /Vendido por R\$\s1\.500,00[\s\S]*Vendido por R\$\s1\.800,00/);
    await submit(container);
    assert.equal(posts().length, 0, "sem motivo não vai");
    await type(container, "correcao-motivo", " Valor trocado ");
    corrections = withCorrections([]);
    await submit(container);
    assert.deepEqual(posts().map((call) => [call.url, call.body]), [["/auction-events/leilao-1/result-differences/decide", { difference_ids: ["corr-1"], decision: "confirm", reason: "Valor trocado" }]]);
    assert.equal(dialog(container), undefined);
    assert.equal(pendingRow(container), undefined, "a lista de correções é relida depois da decisão");
  }, sold);
  corrections = withCorrections([correction()]);
  await withPage(async (container) => {
    await press(pendingRow(container));
    await press(button(container, "Recusar correção"));
    await type(container, "correcao-motivo", "Documento confere");
    await submit(container);
    assert.equal(posts()[0]!.body.decision, "reject");
    assert.match(text(container), /Nada foi gravado[\s\S]*seguiu adiante/);
    assert.doesNotMatch(text(container), /texto interno/);
  }, sold, () => refusal(409, "vehicle_moved_on"));
});

test("RL-11 · quem pediu ou não pode decidir não vê a decisão; leitura que falha vira aviso", async () => {
  for (const [answer, hint] of [
    [withCorrections([correction({ is_mine: true })]), /Você pediu esta correção/],
    [withCorrections([correction({ saved: { outcome: "SOLD", sold_amount: null }, proposed: { outcome: "DESERTED", sold_amount: null } })], false), /A decisão fica com quem registra resultados/],
  ] as const) {
    corrections = answer;
    await withPage(async (container) => {
      await press(pendingRow(container));
      assert.equal(button(container, "Confirmar correção") ?? button(container, "Recusar correção"), undefined);
      assert.match(text(container), hint);
    }, sold);
  }
  for (const failure of [() => refusal(500, "interno"), () => json(200, { differences: null })]) {
    corrections = failure;
    await withPage(async (container) => {
      assert.match(text(container), /Não foi possível ler as correções pendentes/);
      await press(row(container, "9"));
      assert.equal(button(container, "Corrigir resultado"), undefined);
    }, sold);
  }
  corrections = noCorrections;
});

// As janelas do envio e do retorno ficam em paisagem: resumo e campos lado a lado, botões sempre à vista.
test("janelas do retorno: duas colunas e rodapé preso", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.split(`\n${selector} {`).slice(1).map((part) => part.slice(0, part.indexOf("}"))).join(" ");
  assert.match(rule(".leiloes-envio-janela .leiloes-form__cols"), /display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(rule("[data-retorno-correcoes]"), /margin-bottom: var\(--space-16\)/);
  assert.match(rule(".leiloes-envio-janela .leiloes-form__footer"), /position: sticky; bottom: 0; background: var\(--surface-panel\)/);
});

test("L8c pagamento em massa envia so os veiculos selecionados e mostra o resultado por veiculo", async () => {
 const answer=()=>json(200,page([item("7","sold"),item("8","sold")],{counts:{awaiting:0,to_review:0,sold:2,out:0}}));
 await withPage(async container=>{assert.equal(button(container,"Confirmar pagamentos"),undefined);},answer);
 await withPage(async container=>{
  await press(button(container,"Confirmar pagamentos"));
  const choices=elements(dialog(container)!,el=>el.localName==="input" && propsOf(el).type==="checkbox");
  assert.equal(choices.length,2);
  await act(async()=>{(propsOf(choices[1]!).onChange as Function)({target:{checked:true}});});
  await submit(container);
  assert.deepEqual(posts().map(p=>({url:p.url,body:p.body})),[{url:"/auction-events/leilao-1/payments/confirm",body:{process_ids:["proc-8"],payment_confirmed:true}}]);
  assert.match(text(container),/outra pessoa confirmar/);
 },answer,()=>json(200,{rows:[{processId:"proc-8",status:"WAITING",reason:"self_confirmation_forbidden"}]}),["impound:read","impound:transition","auction:record_result"]);
});
