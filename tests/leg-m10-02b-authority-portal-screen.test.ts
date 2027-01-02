import assert from "node:assert/strict";
import test from "node:test";

import { toAuthorityCallsPageDto } from "../src/modules/authority/authority-portal.dto.js";
import { AUTHORITY_CALL_SITUATIONS, type AuthorityCallRow, type AuthorityCallSituation } from "../src/modules/authority/authority-removal-calls.types.js";
import { abrir, portal, type El, type Reply, type Server } from "./helpers/authority-portal-dom.js";

// B-LEG-M10-02b — "Meus chamados" no portal REAL (main.ts + api.ts). As respostas saem do DTO do servidor
// (toAuthorityCallsPageDto): se o contrato mudar, a tela quebra aqui.

const NOW = new Date("2027-01-10T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const ref = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

function row(n: number, situation: AuthorityCallSituation, extra: Partial<AuthorityCallRow> = {}): AuthorityCallRow {
  const status = ({ waiting: null, on_the_way: "on_route", arrived: "arrived", closed: "completed" } as const)[situation];
  return {
    callRef: ref(n),
    plate: `TST${n}A00`,
    requestedAt: at(-90),
    callStatus: status ? "DISPATCHED" : "OPEN",
    situation,
    dispatch: status && {
      status, estimatedMinutes: 40, acceptedAt: at(-15), updatedAt: at(-5),
      arrivedAt: situation === "arrived" || situation === "closed" ? at(-3) : null,
      completedAt: situation === "closed" ? at(-1) : null,
    },
    timeline: status ? [{ status: "assigned", occurredAt: at(-20) }, { status, occurredAt: at(-5) }] : [],
    authorityArrivalConfirmedAt: null,
    ...extra,
  };
}

const world = () => {
  const rows = [
    row(1, "waiting"),
    row(2, "on_the_way"),
    row(3, "arrived"),
    row(4, "closed", { callStatus: "CANCELLED", dispatch: null, timeline: [], plate: null }),
  ];
  const state = {
    rows,
    list: null as Reply | Promise<Reply> | null,
    confirm: null as Reply | Promise<Reply> | null,
    confirmations: 0,
  };
  const server: Server = (path, query, method) => {
    const id = path.split("/").at(-1)!;
    if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
    if (id === "login") return { data: { session: "sessao-de-teste", authorityName: "Órgão", locationNoticeRequired: false } };
    if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
    if (id === "queues") return { data: { queues: [] } };
    if (method === "POST" && id === "arrival-confirmation") {
      state.confirmations += 1;
      if (state.confirm) return state.confirm;
      const callRef = path.split("/").at(-2)!;
      const already = state.rows.find((item) => item.callRef === callRef)!.authorityArrivalConfirmedAt;
      const confirmedAt = already ?? NOW;
      state.rows = state.rows.map((item) => (item.callRef === callRef ? { ...item, authorityArrivalConfirmedAt: confirmedAt } : item));
      return { data: { callId: callRef, alreadyConfirmed: already !== null, authorityArrival: { confirmed: true, confirmedAt: confirmedAt.toISOString(), canConfirm: false } } };
    }
    if (state.list) return state.list;
    const situation = query.get("situation");
    const limit = Number(query.get("limit")), offset = Number(query.get("offset"));
    const match = state.rows.filter((item) => !situation || item.situation === situation);
    const total = (key: AuthorityCallSituation) => state.rows.filter((item) => item.situation === key).length;
    const summary = { waiting: total("waiting"), on_the_way: total("on_the_way"), arrived: total("arrived"), closed: total("closed") };
    return { data: toAuthorityCallsPageDto({ items: match.slice(offset, offset + limit), total: match.length, summary }, { limit, offset }, NOW) };
  };
  return { state, server };
};

async function abrirChamados(prepare: (state: ReturnType<typeof world>["state"]) => void = () => undefined) {
  const { state, server } = world();
  prepare(state);
  const tela = await abrir(server);
  await tela.press("Meus chamados");
  const chamada = (plate: string) => tela.rows().find((item) => item.textContent.includes(plate))!;
  return {
    ...tela,
    state,
    modal: () => tela.root.querySelector(".authority-arrival-modal"),
    abrirLinha: (plate: string) => { chamada(plate).click(); },
    linha: chamada,
    abrirConfirmacao: async (plate: string) => { chamada(plate).click(); await tela.press("Confirmar chegada do guincho"); },
    // B-J5 F3: a linha aberta consulta também o acompanhamento (/tracking); aqui contam só as leituras da LISTA.
    leituras: () => tela.calls.filter((call) => call.method === "GET" && call.path.startsWith("/portal/v1/authority/removals") && !call.path.endsWith("/tracking")),
  };
}

const dto = (rows: AuthorityCallRow[]) =>
  toAuthorityCallsPageDto({ items: rows, total: rows.length, summary: { waiting: 0, on_the_way: rows.length, arrived: 0, closed: 0 } }, { limit: 20, offset: 0 }, NOW);

test("T-02B-01 item fora do contrato derruba a lista inteira, e campo a mais do servidor não chega à tela", async () => {
  const good = dto([row(1, "on_the_way"), row(2, "on_the_way")]);
  const broken: [string, (item: Record<string, unknown>) => void][] = [
    ["sem referência", (item) => { delete item.callId; }],
    ["situação desconhecida", (item) => { item.situation = "teleporting"; }],
    ["previsão negativa", (item) => { item.dispatch = { ...(item.dispatch as object), etaMinutes: -1 }; }],
    ["sem quem pode confirmar", (item) => { item.authorityArrival = { confirmed: false, confirmedAt: null }; }],
    ["evento sem hora", (item) => { item.timeline = [{ status: "assigned" }]; }],
  ];
  for (const [name, spoil] of broken) {
    const data = JSON.parse(JSON.stringify(good)) as { items: Record<string, unknown>[] };
    spoil(data.items[1]!);
    const tela = await abrirChamados((state) => { state.list = { data }; });
    assert.equal(tela.rows().length, 0, name);
    assert.match(tela.root.visible, /Não foi possível carregar os chamados do órgão/, name);
  }
  const extra = JSON.parse(JSON.stringify(good)) as { items: Record<string, unknown>[] };
  Object.assign(extra.items[0]!, { latitude: -22.91234, tenantId: "org-interna", driverPhone: "21900000000" });
  const tela = await abrirChamados((state) => { state.list = { data: extra }; });
  tela.abrirLinha("TST1A00");
  assert.doesNotMatch(tela.root.textContent, /22\.91234|org-interna|21900000000/);
});

test("T-02B-02 cada estado tem a sua tela: carregando, vazio, erro, muitas consultas, sessão vencida, sem rede e dado antigo", async () => {
  let release!: (reply: Reply) => void;
  const loading = await abrirChamados((state) => { state.list = new Promise((resolve) => { release = resolve; }); });
  assert.equal(loading.active(), "Meus chamados");
  assert.match(loading.root.visible, /Carregando os chamados/);
  release({ data: dto([]) });

  const empty = await abrirChamados((state) => { state.rows = []; });
  assert.match(empty.root.visible, /Nenhuma remoção pedida até agora/);

  for (const [status, text] of [[500, /Não foi possível carregar/], [429, /Muitas consultas/]] as const) {
    const tela = await abrirChamados((state) => { state.list = { status, error: { message: "interno RELEASED" } }; });
    assert.match(tela.root.visible, text);
    assert.doesNotMatch(tela.root.visible, /Nenhuma remoção|RELEASED/, "falha nunca vira lista vazia");
    tela.state.list = null;
    await tela.press("Tentar novamente");
    assert.equal(tela.rows().length, 4);
  }

  const expired = await abrirChamados();
  expired.state.list = { status: 401, error: {} };
  await expired.press("Atualizar");
  assert.match(expired.root.visible, /Sua sessão expirou/);
  assert.equal(expired.rows().length, 0);

  const stale = await abrirChamados();
  stale.state.list = { status: 503, error: {} };
  await stale.press("Atualizar");
  assert.match(stale.root.visible, /Não foi possível atualizar\. Estes dados são das \d{2}:\d{2}/);
  assert.equal(stale.rows().length, 4, "o que já estava na tela fica");
  stale.navigator.onLine = false;
  const reads = stale.leituras().length;
  await stale.press("Atualizar");
  assert.equal(stale.leituras().length, reads, "sem rede não consulta");
  await stale.press("Meus chamados");
  assert.match(stale.root.visible, /Você está offline/);
});

test("T-02B-03 os blocos filtram e fecham com a lista, e a linha abre um detalhe por vez", async () => {
  const tela = await abrirChamados();
  assert.equal(tela.rows().length, 4);
  for (const [label, plate] of [["Aguardando guincho", "TST1A00"], ["A caminho", "TST2A00"], ["No local", "TST3A00"], ["Encerrados", "Sem placa"]] as const) {
    await tela.press(new RegExp(`^${label}: 1\\. Filtrar`));
    assert.deepEqual(tela.rows().map((item) => item.children.map((cell) => (cell as El).textContent)[0]), [plate]);
    assert.match(tela.root.visible, new RegExp(`Filtro: ${label}`));
    await tela.press(/^Tirar o filtro$/);
    assert.equal(tela.rows().length, 4);
  }
  assert.deepEqual(
    tela.leituras().flatMap((call) => new URLSearchParams(call.path.split("?")[1]).get("situation") ?? []),
    [...AUTHORITY_CALL_SITUATIONS],
    "quem filtra é o servidor",
  );

  assert.ok(tela.rows().every((item) => item.tag === "button"), "Enter e Espaço abrem: a linha é um botão");
  tela.abrirLinha("TST2A00");
  assert.match(tela.details()[0]!.textContent, /Guincho a caminho.*25 min.*Guincho designado/);
  tela.abrirLinha("Sem placa");
  assert.equal(tela.details().length, 1);
  assert.match(tela.details()[0]!.textContent, /Encerrado pelo pátio/);
  const confirmar = (plate: string) => {
    tela.abrirLinha(plate);
    return tela.details()[0]!.all((el) => el.tag === "button").length;
  };
  assert.deepEqual(["TST1A00", "TST2A00", "TST3A00", "Sem placa"].map(confirmar), [0, 1, 1, 0], "só confirma o que o servidor deixa");
});

test("T-02B-03 a tela se atualiza sozinha a cada minuto sem fechar o detalhe, e para quando a pessoa sai dela", async () => {
  const tela = await abrirChamados();
  tela.abrirLinha("TST2A00");
  tela.state.rows = tela.state.rows.map((item) => (item.callRef === ref(2) ? row(2, "arrived") : item));
  await tela.tick(60_000);
  assert.match(tela.details()[0]!.textContent, /Guincho no local/);
  await tela.press("Solicitar remoção");
  const reads = tela.leituras().length;
  await tela.tick(60_000);
  assert.equal(tela.title(), "Solicitar remoção");
  assert.ok(tela.leituras().length <= reads + 1);
  await tela.tick(60_000);
  assert.ok(tela.leituras().length <= reads + 1, "não segue consultando fora da tela");
});

test("T-02B-04 a confirmação abre em paisagem, com os dados em colunas, os botões à vista e o foco preso no quadro", async () => {
  const tela = await abrirChamados();
  await tela.abrirConfirmacao("TST2A00");
  const modal = tela.modal()!;
  assert.deepEqual(modal.classes, ["modal", "modal--landscape", "authority-arrival-modal"]);
  assert.equal(modal.role, "dialog");
  assert.equal(modal.attrs.get("aria-modal"), "true");
  assert.match(modal.textContent, /TST2A00/);
  const footer = modal.querySelector(".modal-footer")!;
  assert.deepEqual(footer.querySelectorAll("button").map((el) => el.textContent), ["Voltar", "Confirmar chegada"]);
  assert.equal(modal.querySelector(".modal-body")!.querySelectorAll("button").length, 0);

  const focus = () => tela.page.focused?.textContent;
  assert.equal(focus(), "Confirmar chegada");
  modal.fire("keydown", { key: "Tab" });
  assert.equal(focus(), "Voltar");
  modal.fire("keydown", { key: "Tab" });
  assert.equal(focus(), "Confirmar chegada");
  modal.fire("keydown", { key: "Escape" });
  assert.equal(tela.modal(), null);
  assert.equal(focus(), "Confirmar chegada do guincho", "o foco volta para onde estava");
  assert.equal(tela.state.confirmations, 0);

  const css = portal("src/styles.css");
  const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0]!;
  assert.match(rule(".modal--landscape"), /max-width: 720px/);
  assert.match(rule(".modal"), /max-height: 90vh/);
  assert.match(rule(".modal-body"), /overflow-y: auto/);
  assert.doesNotMatch(css, /@keyframes (?!spin)/, "nada pisca");
});

test("T-02B-05 só o 200 vira sucesso; o erro mantém o quadro, e o clique duplo envia uma vez", async () => {
  const tela = await abrirChamados();
  await tela.abrirConfirmacao("TST2A00");
  for (const [reply, text] of [
    [{ status: 500, error: {} }, /Não foi possível confirmar agora/],
    [{ status: 429, error: {} }, /Muitas tentativas/],
    [{ status: 200, data: { alreadyConfirmed: false } }, /Não foi possível confirmar agora/],
  ] as const) {
    tela.state.confirm = reply;
    await tela.press("Confirmar chegada");
    assert.match(tela.modal()!.visible, text);
    assert.doesNotMatch(tela.root.visible, /Chegada confirmada em/);
  }

  let release!: (reply: Reply) => void;
  tela.state.confirm = new Promise((resolve) => { release = resolve; });
  const before = tela.state.confirmations;
  const button = tela.button("Confirmar chegada")!;
  button.fire("click");
  button.fire("click");
  tela.modal()!.fire("keydown", { key: "Escape" });
  assert.ok(tela.modal(), "enquanto envia, o quadro não fecha");
  release({ status: 503, error: {} });
  tela.state.confirm = null;
  await tela.tick(-1);
  assert.equal(tela.state.confirmations, before + 1);

  await tela.press("Confirmar chegada");
  assert.equal(tela.modal(), null);
  assert.match(tela.root.visible, /Chegada confirmada em 10\/01\/2027/);
  assert.equal(tela.details()[0]!.all((el) => el.tag === "button").length, 0, "o detalhe segue aberto, já sem o botão");
  const sent = tela.calls.filter((call) => call.method === "POST").at(-1)!; // depois dela vêm a lista e o /tracking
  assert.deepEqual([sent.method, sent.path, sent.body], ["POST", `/portal/v1/authority/removals/${ref(2)}/arrival-confirmation`, undefined]);
});

test("T-02B-05 recusa do servidor explica, não deixa reenviar e relê a lista ao fechar; sessão vencida volta ao acesso", async () => {
  for (const [reply, text] of [
    [{ status: 409, error: { code: "CONFLICT", reason: "call_cancelled" } }, /encerrado pelo pátio/],
    [{ status: 409, error: { code: "CONFLICT", reason: "call_not_dispatched" } }, /ainda não tem guincho/],
    [{ status: 404, error: {} }, /não está mais disponível/],
  ] as const) {
    const tela = await abrirChamados();
    await tela.abrirConfirmacao("TST2A00");
    tela.state.confirm = reply;
    await tela.press("Confirmar chegada");
    assert.match(tela.modal()!.visible, text);
    assert.equal(tela.button("Confirmar chegada")!.hidden, true);
    const reads = tela.leituras().length;
    await tela.press("Voltar");
    assert.equal(tela.modal(), null);
    assert.equal(tela.leituras().length, reads + 1);
  }
  const tela = await abrirChamados();
  await tela.abrirConfirmacao("TST2A00");
  tela.state.confirm = { status: 401, error: {} };
  await tela.press("Confirmar chegada");
  assert.match(tela.root.visible, /Sua sessão expirou/);
  assert.equal(tela.modal(), null);
});

test("T-02B-06 a tela fala português de negócio e não mostra referência interna, posição nem sessão", async () => {
  const tela = await abrirChamados();
  for (const plate of ["TST1A00", "TST2A00", "TST3A00", "Sem placa"]) {
    tela.abrirLinha(plate);
    assert.doesNotMatch(tela.root.visible, /\b(tenant|dispatch|waiting|on_the_way|on_route|arrived|closed|completed|OPEN|DISPATCHED|CANCELLED|null|undefined|NaN)\b/);
    assert.doesNotMatch(tela.root.textContent, /[0-9a-f]{8}-[0-9a-f]{4}|sessao-de-teste|latitude|longitude|credencial \d/i);
  }
  const attrs = tela.root.all(() => true).flatMap((el) => [...el.attrs.values()]).join(" ");
  assert.doesNotMatch(attrs, /[0-9a-f]{8}-[0-9a-f]{4}/, "nem nos atributos");
});

test("J1-03 / CA-02-12 HTTP 200 fora do contrato mantém a confirmação por fazer", async () => {
  const good = { callId: ref(2), alreadyConfirmed: false, authorityArrival: { confirmed: true, confirmedAt: NOW.toISOString(), canConfirm: false } };
  for (const [name, data] of [
    ["confirmacao contraditoria", { ...good, authorityArrival: { ...good.authorityArrival, confirmed: false } }],
    ["data invalida", { ...good, authorityArrival: { ...good.authorityArrival, confirmedAt: "sem-data" } }],
    ["outro chamado", { ...good, callId: ref(3) }],
    ["reenvio sem booleano", { ...good, alreadyConfirmed: "false" }],
    ["acao ainda disponivel", { ...good, authorityArrival: { ...good.authorityArrival, canConfirm: true } }],
  ] as const) {
    const tela = await abrirChamados((state) => { state.confirm = { status: 200, data }; });
    await tela.abrirConfirmacao("TST2A00");
    await tela.press("Confirmar chegada");
    assert.ok(tela.modal(), name);
    assert.match(tela.modal()!.visible, /Não foi possível confirmar agora/, name);
    assert.doesNotMatch(tela.root.visible, /Chegada confirmada em/, name);
  }
});

test("J1-03 / CA-02-12 envelope de erro e sucesso no mesmo HTTP 200", async () => {
  const tela = await abrirChamados((state) => {
    state.confirm = {
      status: 200,
      data: {
        callId: ref(2),
        alreadyConfirmed: false,
        authorityArrival: { confirmed: true, confirmedAt: NOW.toISOString(), canConfirm: false },
      },
      error: { code: "PORTAL_ERROR" },
    };
  });
  await tela.abrirConfirmacao("TST2A00");
  await tela.press("Confirmar chegada");
  assert.ok(tela.modal(), "o envelope misto deve manter o modal aberto");
  assert.match(tela.modal()!.visible, /Não foi possível confirmar agora/);
  assert.doesNotMatch(tela.root.visible, /Chegada confirmada em/);
});

test("T-02B-07 a folha do portal fecha todos os blocos, e a impressão sai sem os controles", () => {
  const css = portal("src/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
  // Uma chave sem fechar aninha, calada, todas as regras seguintes (aconteceu numa junção de ramos).
  const top: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === "{") {
      if (depth === 0) top.push(css.slice(start, i).trim());
      depth += 1;
    } else if (css[i] === "}") {
      depth -= 1;
      assert.ok(depth >= 0, "chave fechada a mais");
      if (depth === 0) start = i + 1;
    }
  }
  assert.equal(depth, 0, "bloco sem fechar");
  for (const selector of [".row-extra", ".call-tracking", ".dash-card-active", "@media print"]) {
    assert.ok(top.includes(selector), `${selector} precisa valer fora de outra regra`);
  }
  const print = css.slice(css.indexOf("@media print"));
  const hidden = /([^{};]+)\{\s*display: none;/.exec(print)![1]!;
  for (const control of [".nav-tabs", ".chip-remove", ".pager-actions", ".screen .btn-primary", ".modal-overlay"]) assert.ok(hidden.includes(control), control);
});
