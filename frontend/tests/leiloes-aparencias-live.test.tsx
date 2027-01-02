import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, serialize, text, type MiniDomNode } from "./helpers/mini-dom";
import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail, eventLots } from "./helpers/leiloes-aparencias.fixture";

// B-LEG-M06-01 (01c) — Leilões REAL (`LeiloesPage`, o contêiner) montada com o menu de aparência REAL
// (`AppearanceChoices`), os provedores reais e o hook real (`useAuctionEvents` → service → `fetch`), no DOM mínimo da
// trilha (`tests/helpers/mini-dom.ts`). A rede é o único dublê: responde com os BYTES do backend 01c-0. Prende por
// comportamento executado:
//   (LL1) sem nada guardado abre na A (padrão); o menu oferece "Leilões" com os nomes da referência; os indicadores
//         trazem os números do servidor (não "—") e a lista traz os leilões;
//   (LL2) a escolha no menu troca A → B → C na página aberta, grava em `techsol.aparencia.<org>.<usuário>`, e a lista é
//         pedida UMA vez em toda a troca (trocar de aparência não refaz requisição);
//   (LL3) a linha abre o detalhe embaixo (um por vez) e só então pede `GET /auction-events/:id` + `/lots`;
//   (LL4) clicar num indicador filtra a lista no servidor (`?situation=draft`); o chip aparece e limpa;
//   (LL5) a aba "Veículos no funil" mostra as 6 etapas e os processos; clicar numa etapa recorta o funil; white-label;
//   (T-01c-L-01) as três aparências usam a linguagem operacional honesta para lote preparado/em preparação;
//   (T-01c-L-02) a tela não oferece envio/publicação inexistente nem chama a rota residual;
//   (T-01c-L-03) a informação regulatória "Data do edital" permanece no cadastro, na correção e no detalhe.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route, useLocation } = await import("react-router-dom");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-aparencia-leiloes";
const BRANCH_ID = "fil-matriz-01";
const PERMISSIONS = ["impound:read", "auction:manage"];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls: string[] = [];

function installFetch(summaryStatus = 200) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    const id = /^\/auction-events\/([^/?]+)/.exec(url)?.[1];
    if (/^\/auction-events\/summary$/.test(url)) return summaryStatus === 200 ? json(200, AUCTION_SUMMARY) : json(summaryStatus, { error: { code: "FORBIDDEN", reason: "forbidden", message: "sem permissão" } });
    if (id && /\/lots(\?|$)/.test(url)) return json(200, eventLots(id));
    if (id && /\/cancel$/.test(url) && method === "POST") return json(200, { ...eventDetail(id), status: "CANCELLED", version: 4 });
    if (/^\/auction-events(\?|$)/.test(url) && method === "POST") return json(201, eventDetail("evt-draft"));
    if (id && /^\/auction-events\/[^/?]+(\?|$)/.test(url)) return json(200, eventDetail(id));
    if (/^\/auction-events(\?|$)/.test(url)) return json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length });
    if (/^\/impound-processes\/auction-funnel(\?|$)/.test(url)) return json(200, AUCTION_FUNNEL);
    if (/^\/impound-processes(\?|$)/.test(url)) return json(200, AUCTION_FUNNEL_PROCESSES);
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seedSessionAndContext(permissions = PERMISSIONS) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: BRANCH_ID, branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
}

const appearanceKey = () => `techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`;
let currentLocation = "";

function LocationProbe() {
  currentLocation = `${useLocation().pathname}${useLocation().search}`;
  return null;
}

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function submitForm(form: MiniDomElement | undefined) {
  assert.ok(form, "formulário não encontrado");
  await act(async () => {
    (propsOf(form).onSubmit as (ev: unknown) => void)({ preventDefault() {}, target: form, currentTarget: form });
  });
  await settle();
}

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const rows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row") && el.hasAttribute("data-row-key"));
const row = (container: MiniDomNode, id: string) => elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const detailRows = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));
const dialogs = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog");
const buttonText = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const ariaButton = (container: MiniDomNode, prefix: string) => elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];
const menuItem = (container: MiniDomNode, label: string) =>
  elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-leiloes")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label)))[0];
const countCalls = (pattern: RegExp) => calls.filter((call) => pattern.test(call)).length;

// Aciona o export e devolve o texto dos CSVs gerados. O mini-dom não registra props de React em âncoras criadas por
// `document.createElement`, então o clique da âncora do exportador é neutralizado; o Blob é capturado no createObjectURL.
async function captureCsv(run: () => Promise<void>): Promise<readonly string[]> {
  const blobs: Blob[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalClick = MiniDomElement.prototype.click;
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return "blob:leiloes-csv";
  };
  URL.revokeObjectURL = () => undefined;
  MiniDomElement.prototype.click = () => undefined;
  try {
    await run();
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    MiniDomElement.prototype.click = originalClick;
  }
  return Promise.all(blobs.map((blob) => blob.text()));
}

async function mount(entry = "/patios/leiloes", summaryStatus = 200, permissions = PERMISSIONS, savedAppearance?: string) {
  seedSessionAndContext(permissions);
  if (savedAppearance) dom.storage.set(appearanceKey(), JSON.stringify({ leiloes: savedAppearance }));
  installFetch(summaryStatus);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [entry] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
              h(LocationProbe),
              h(Routes, null, h(Route, { path: "/patios/leiloes", element: h(LeiloesPage) })))))),
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("T-LEILOES-P5 · cadastro, correção e cancelamento usam a grade de três colunas", async () => {
  const { container, unmount } = await mount();
  try {
    const check = async (label: string, fields: string[]) => {
      await press(buttonText(container, label));
      const dialog = dialogs(container)[0];
      assert.ok(dialog);
      assert.ok(hasClass(dialog, "ui-modal--lg"), label);
      const grid = elements(dialog, (el) => hasClass(el, "leiloes-form__grade-janela"))[0];
      assert.ok(grid, label);
      for (const id of fields) assert.ok(elements(grid, (el) => el.getAttribute("id") === id)[0], id);
      await press(ariaButton(dialog, "Fechar"));
    };
    await check("Novo leilão", ["leilao-nome", "leilao-data", "leilao-edital", "leilao-classe"]);
    await press(row(container, "evt-draft"));
    await check("Corrigir dados", ["corrigir-nome", "corrigir-data", "corrigir-edital", "corrigir-classe"]);
    await check("Cancelar leilão", ["cancelar-motivo"]);
  } finally {
    await unmount();
  }
});

test("[LL1] desenho único (B), sem menu de aparência; os indicadores e a lista vêm do servidor e a lista é pedida uma vez", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B", serialize(container).slice(0, 300));
    assert.equal(menuItem(container, "Lista"), undefined, "sem escolha de aparência");
    assert.match(text(ariaButton(container, "Leilões ativos:")!), /3/, "o indicador de leilões ativos traz o número do servidor");
    assert.equal(rows(container).length, 3, "as 3 linhas de leilão da lista");
    assert.equal(countCalls(/^GET \/auction-events(\?|$)/), 1, `chamadas: ${JSON.stringify(calls)}`);
    assert.equal(dom.storage.has(appearanceKey()), false, "abrir não grava nada");
  } finally {
    await unmount();
  }
});

test("[LL2] próximo leilão, aptos sem leilão e agenda do mês ficam numa linha abaixo dos gráficos", async () => {
  const { container, unmount } = await mount();
  try {
    const linha = elements(container, (el) => el.getAttribute("aria-label") === "Agenda e próximos passos")[0];
    assert.ok(linha, "a linha dos três cartões");
    assert.match(text(linha!), /Próximo leilão/);
    assert.match(text(linha!), /Aptos sem leilão/);
    assert.match(text(linha!), /Agenda do mês/);
    const day = elements(linha!, (el) => el.localName === "button" && hasClass(el, "leiloes-cal__day"))[0];
    assert.ok(day, "um dia da agenda é clicável");
    await press(day);
    assert.ok(countCalls(/^GET \/auction-events\?[^ ]*on_date=/) >= 1, `o dia filtra no servidor: ${JSON.stringify(calls)}`);
  } finally {
    await unmount();
  }
});

test("[LL3] a linha abre o detalhe embaixo (um por vez) e só então pede a trilha e o lote do leilão", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(countCalls(/^GET \/auction-events\/evt-/), 0, "nenhuma chamada de detalhe antes de abrir a linha");
    await press(row(container, "evt-draft"));
    assert.equal(detailRows(container).length, 1);
    assert.equal(countCalls(/^GET \/auction-events\/evt-draft(\?|$)/), 1, "a trilha do leilão é pedida ao abrir");
    assert.equal(countCalls(/^GET \/auction-events\/evt-draft\/lots/), 1, "o lote é pedido ao abrir");
    await press(row(container, "evt-pub"));
    assert.equal(detailRows(container).length, 1, "um detalhe por vez");
    await press(row(container, "evt-pub"));
    assert.equal(detailRows(container).length, 0, "re-clique fecha o detalhe");
  } finally {
    await unmount();
  }
});

test("T-LEILOES-PLURAL · a agenda distingue um edital e vários leilões ou editais", async () => {
  const { container, unmount } = await mount();
  try {
    const agenda = elements(container, (el) => el.getAttribute("aria-label") === "Calendário do mês")[0];
    assert.ok(agenda);
    const labels = elements(agenda, (el) => hasClass(el, "ui-chip")).map((el) => text(el).trim());
    assert.deepEqual(labels, ["1 leilão", "1 edital", "2 leilões", "3 editais"]);
  } finally {
    await unmount();
  }
});

test("T-LEILOES-DETALHE-ERRO · falha nos veículos é visível e permite tentar de novo", async () => {
  const { container, unmount } = await mount();
  const installed = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/^.*\/api\/v1\/auction-events\/evt-draft\/lots(\?|$)/.test(String(input)) && ++attempts === 1) {
      return json(503, { error: { code: "UNAVAILABLE" } });
    }
    return installed(input, init);
  }) as typeof fetch;
  try {
    await press(row(container, "evt-draft"));
    assert.match(text(container), /Não foi possível carregar os veículos do leilão/);
    assert.doesNotMatch(text(container), /Nenhum veículo foi incluído/);
    await press(buttonText(container, "Tentar de novo"));
    assert.equal(attempts, 2);
    assert.ok(row(container, "lot-1"));
  } finally {
    globalThis.fetch = installed;
    await unmount();
  }
});

test("T-LEILOES-BARRA-LISTA · situação na barra da lista e busca só no menu lateral", async () => {
  const { container, unmount } = await mount();
  try {
    const situation = elements(container, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Situação do leilão")[0];
    assert.ok(situation, "A situação precisa estar na barra da lista");
    // "Filtrar" abre só a escolha da filial; a busca por texto fica no menu lateral.
    const textInputs = () => elements(container, (el) => el.localName === "input" && !["checkbox", "radio"].includes(String(propsOf(el).type ?? "")));
    assert.equal(textInputs().length, 0, "a aba não oferece outra busca por texto");
    await press(buttonText(container, "Filtrar"));
    assert.ok(elements(container, (el) => el.localName === "option" && text(el) === "Todas as filiais")[0], "o filtro da filial abre");
    assert.equal(textInputs().length, 0, "o filtro aberto também não traz busca por texto");
    await act(async () => {
      (propsOf(situation).onChange as (event: unknown) => void)({ currentTarget: { value: "draft" } });
    });
    await settle();
    assert.ok(countCalls(/^GET \/auction-events\?[^ ]*situation=draft/) >= 1);
  } finally {
    await unmount();
  }
});

test("T-LEILOES-BUSCA-LATERAL · encontra pelo nome além da primeira página e abre o evento", async () => {
  const { container, unmount } = await mount();
  const installed = globalThis.fetch;
  const distantEvent = { ...AUCTION_EVENTS[0]!, id: "4f677810-452e-4f1f-b1bb-d0aabb901160", name: "Leilão Serra do Mar" };
  const searches: Array<{ situation: string | null; search: string }> = [];
  let finishEarlierList!: (response: Response) => void;
  const earlierList = new Promise<Response>((resolve) => { finishEarlierList = resolve; });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const search = url.searchParams.get("search");
    if (url.pathname.endsWith("/auction-events") && (search === "Serra do Mar" || search === distantEvent.id)) {
      searches.push({ situation: url.searchParams.get("situation"), search });
      return json(200, { items: [distantEvent], total: 1 });
    }
    if (url.pathname.endsWith("/auction-events") && url.searchParams.get("situation") === "draft") return earlierList;
    if (url.pathname.endsWith(`/auction-events/${distantEvent.id}`)) {
      return json(200, { ...eventDetail("evt-draft"), ...distantEvent });
    }
    return installed(input, init);
  }) as typeof fetch;
  try {
    await press(ariaButton(container, "Em preparação:"));
    assert.equal(row(container, distantEvent.id), undefined);
    const results = await findPaletteItems("Serra do Mar");
    assert.deepEqual(searches, [{ situation: "draft", search: "Serra do Mar" }], "a paleta consulta a lista do servidor no mesmo recorte");
    const result = results.find((item) => item.id === distantEvent.id);
    assert.equal(result?.label, distantEvent.name);
    await act(async () => result?.open());
    await settle();
    assert.deepEqual(searches.at(-1), { situation: "draft", search: distantEvent.id });
    assert.equal(row(container, distantEvent.id)?.getAttribute("aria-expanded"), "true");
    assert.ok(calls.some((call) => call.startsWith(`GET /auction-events/${distantEvent.id}/lots`)));
    await act(async () => finishEarlierList(json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length })));
    await settle();
    assert.equal(row(container, distantEvent.id)?.getAttribute("aria-expanded"), "true", "a resposta anterior não substitui o resultado aberto");
  } finally {
    finishEarlierList(json(200, { items: [], total: 0 }));
    globalThis.fetch = installed;
    await unmount();
  }
});

test("T-LEILOES-ENTENDI · o botão pertence ao aviso e dispensa a mensagem", async () => {
  const { container, unmount } = await mount("/patios/leiloes", 200, PERMISSIONS, "A");
  try {
    const alert = elements(container, (el) => hasClass(el, "ui-alert") && text(el).includes("Esta tela agora tem um só desenho"))[0];
    assert.ok(alert, "o aviso deve aparecer para quem tinha outra aparência");
    const dismiss = buttonText(alert, "Entendi");
    assert.ok(dismiss, "Entendi deve estar dentro do aviso");
    await press(dismiss);
    assert.equal(buttonText(container, "Entendi"), undefined);
    assert.deepEqual(JSON.parse(dom.storage.get(appearanceKey()) ?? "{}"), { leiloes: "B" });
  } finally {
    await unmount();
  }
});

test("[LL4] clicar no indicador 'Em preparação' filtra a lista no servidor (situation=draft); o chip aparece e limpa", async () => {
  const { container, unmount } = await mount();
  try {
    await press(ariaButton(container, "Em preparação:"));
    assert.ok(countCalls(/^GET \/auction-events\?[^ ]*situation=draft/) >= 1, `o filtro foi ao servidor: ${JSON.stringify(calls)}`);
    assert.match(serialize(container), /Filtro: Em preparação/);
    await press(ariaButton(container, "Limpar filtro"));
    assert.doesNotMatch(serialize(container), /Filtro: Em preparação/, "o filtro saiu com um clique");
  } finally {
    await unmount();
  }
});

test("[LL5] a aba 'Veículos no funil' mostra as 6 etapas e os processos; clicar numa etapa recorta o funil; white-label", async () => {
  const { container, unmount } = await mount();
  try {
    const funnelTab = elements(container, (el) => el.localName === "button" && text(el).startsWith("Veículos no funil"))[0];
    await press(funnelTab);
    for (const label of ["Elegíveis", "Em preparação", "Loteados", "Arrematados", "Encerrados", "Reciclagem"]) assert.match(serialize(container), new RegExp(label), `etapa ${label}`);
    assert.deepEqual(rows(container).map((el) => el.getAttribute("data-row-key")).sort(), ["proc-10", "proc-11"]);
    await press(elements(container, (el) => el.getAttribute("data-alvo") === "AUCTION_PREP")[0]);
    assert.ok(countCalls(/^GET \/impound-processes\?[^ ]*status=AUCTION_PREP/) >= 1, `a etapa recortou o funil: ${JSON.stringify(calls)}`);
    const html = serialize(container);
    assert.doesNotMatch(html, /\btenant\b/i);
    assert.doesNotMatch(html, /pol[íi]cia/i);
    assert.doesNotMatch(html, new RegExp(TENANT_ID));
    assert.doesNotMatch(html, new RegExp(BRANCH_ID));
  } finally {
    await unmount();
  }
});

test("[T-01c-L-01] aviso de lote sem ação de envio", async () => {
  const { container, unmount } = await mount();
  try {
    for (const option of ["Leilões"]) {
      const html = serialize(container);
      assert.match(html, /Lote preparado/, `${option}: estado preparado`);
      assert.match(html, /Lote em preparação/, `${option}: estado em preparação`);
      assert.match(html, /Lote ainda não enviado ao leiloeiro/, `${option}: aviso aprovado sem ação de envio`);
      assert.doesNotMatch(html, /publicar o edital|edital (?:ainda )?(?:não )?publicado/i, `${option}: linguagem operacional antiga ausente`);
    }
  } finally {
    await unmount();
  }
});

test("[T-01c-L-02] rascunho e preparado não oferecem envio fingido nem chamam a rota residual", async () => {
  const { container, unmount } = await mount();
  try {
    await press(row(container, "evt-draft"));
    assert.equal(buttonText(container, "Enviar lote"), undefined, "rascunho sem CTA de envio");
    assert.doesNotMatch(serialize(container), /Publicar o edital/);
    await press(row(container, "evt-pub"));
    assert.equal(buttonText(container, "Enviar lote"), undefined, "preparado sem CTA de envio");
    assert.equal(countCalls(/^POST \/auction-events\/[^/]+\/publish$/), 0, `nenhum envio residual: ${JSON.stringify(calls)}`);
  } finally {
    await unmount();
  }
});

test("[T-01c-L-03] lista usa Data do leilão e auction_on; edital regulatório permanece fora da lista", async () => {
  const { container, unmount } = await mount();
  try {
    // Antes de abrir o detalhe: uma única coluna Data do leilão ligada a auction_on.
    for (const option of ["Leilões"]) {
      const headers = elements(container, (element) => element.localName === "th").map((element) => text(element).trim());
      assert.equal(headers.filter((header) => header === "Data do leilão").length, 1, `${option}: cabeçalho único da data do leilão`);
      assert.equal(headers.includes("Data do edital"), false, `${option}: sem coluna Data do edital na lista`);
      const pubRow = row(container, "evt-pub");
      assert.ok(pubRow, `${option}: linha do leilão de abril presente`);
      assert.match(text(pubRow), /10\/04\/2026/, `${option}: célula ligada a auction_on (10/04/2026)`);
      assert.doesNotMatch(text(pubRow), /25\/03\/2026/, `${option}: célula não mostra edict_on (25/03/2026)`);
    }

    // O CSV do botão Exportar usa uma única coluna Data do leilão, ligada a auction_on.
    const csvs = await captureCsv(() => press(buttonText(container, "Exportar")));
    assert.equal(csvs.length, 1, "um único CSV exportado");
    const csv = csvs[0];
    assert.match(csv, /"Data do leilão"/, "CSV com a coluna Data do leilão");
    assert.doesNotMatch(csv, /"Data do edital"/, "CSV sem a coluna Data do edital");
    assert.match(csv, /10\/04\/2026/, "CSV ligado a auction_on (evt-pub)");
    assert.doesNotMatch(csv, /25\/03\/2026/, "CSV não traz edict_on (evt-pub)");

    // A informação regulatória "Data do edital" permanece no cadastro, na correção e no detalhe.
    await press(buttonText(container, "Novo leilão"));
    assert.match(text(dialogs(container)[0]), /Data do edital/, "campo no cadastro");
    assert.doesNotMatch(text(dialogs(container)[0]), /publicar o edital/i, "cadastro sem ação de publicação fingida");
    await press(buttonText(dialogs(container)[0], "Fechar"));

    await press(row(container, "evt-pub"));
    assert.match(serialize(container), /Data do edital/, "valor informativo no detalhe");
    await press(buttonText(container, "Corrigir dados \(pede motivo\)"));
    assert.match(text(dialogs(container)[0]), /Data do edital/, "campo na correção");
    assert.doesNotMatch(text(dialogs(container)[0]), /edital (?:já )?está publicado/i, "correção usa a linguagem do lote preparado");
  } finally {
    await unmount();
  }
});

test("[T-01c-L-04] com acesso à tela, a página abre sem ação de envio inexistente", async () => {
  const { container, unmount } = await mount();
  try {
    assert.match(serialize(container), /Leilões/, "a página autorizada abriu");
    assert.doesNotMatch(serialize(container), /Publicar o edital|Enviar lote/, "nenhuma ação de envio aparece");
  } finally {
    await unmount();
  }
});

test("[T-10] a lista mostra o retirado com a data e conta só os ativos no lote", async () => {
  const { container, unmount } = await mount();
  try {
    await press(row(container, "evt-draft"));
    const html = serialize(container);
    assert.match(html, /2 no lote · 1 retirado/, "o cabeçalho conta só os ativos e avisa o retirado");
    assert.doesNotMatch(html, /3 no lote/, "o retirado não infla a contagem do lote");
    await press(row(container, "lot-3"));
    assert.match(serialize(container), /Retirado do leilão: débitos quitados em 24\/02\/2026/, "o retirado mostra o motivo e a data");
  } finally {
    await unmount();
  }
});

test("[T-10b] retirado por outro motivo mostra a frase genérica com a data", async () => {
  const { container, unmount } = await mount();
  const installed = globalThis.fetch;
  // Troca só a resposta de /lots do evt-draft (instalada pela montagem) para exercitar o motivo genérico.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/^.*\/api\/v1\/auction-events\/evt-draft\/lots(\?|$)/.test(url)) {
      const lots = eventLots("evt-draft");
      const item = (lots as { items: Record<string, unknown>[] }).items[2] as Record<string, unknown>;
      return json(200, { items: [...(lots as { items: unknown[] }).items.slice(0, 2), { ...item, id: "lot-3x", withdraw_reason: "manual_removal" }], total: 3 });
    }
    return (installed as typeof fetch)(input, init);
  }) as typeof fetch;
  try {
    await press(row(container, "evt-draft"));
    await press(row(container, "lot-3x"));
    assert.match(serialize(container), /Retirado do leilão em 24\/02\/2026/, "outro motivo usa a frase genérica com a data");
  } finally {
    globalThis.fetch = installed;
    await unmount();
  }
});

test("T-LOTE-DESERTO-UI · mostra o lote sem lance no histórico e oculta ações de resultado", async () => {
  const { container, unmount } = await mount("/patios/leiloes", 200, [...PERMISSIONS, "auction:record_result", "impound:transition"]);
  const installed = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/^.*\/api\/v1\/auction-events\/evt-draft\/lots(\?|$)/.test(String(input))) {
      const { items } = eventLots("evt-draft") as { items: Record<string, unknown>[] };
      const deserted = { ...items[0], id: "lot-deserto", status: "CANCELLED", close_reason: "DESERTED", closed_at: "2026-02-24T14:00:00Z" };
      return json(200, { items: [...items.map((item) => ({ ...item, process: { ...(item.process as object), conduct: "INTERNAL" } })), deserted], total: 4 });
    }
    return installed(input, init);
  }) as typeof fetch;
  try {
    await press(row(container, "evt-draft"));
    assert.match(text(container), /2 no lote · 1 de volta ao pátio · 1 retirado/);
    await press(row(container, "lot-1"));
    assert.ok(buttonText(container, "Arrematado"), "o usuário pode registrar resultado no lote ativo");
    const deserted = row(container, "lot-deserto");
    assert.ok(deserted);
    assert.match(text(deserted), /De volta ao pátio/);
    await press(deserted);
    assert.match(text(container), /Resultado em.*24\/02\/2026/);
    assert.equal(buttonText(container, "Arrematado"), undefined);
  } finally {
    globalThis.fetch = installed;
    await unmount();
  }
});

test("D7: recibo e seleção recusada permanecem após a releitura real da página", async () => {
  const { container, unmount } = await mount("/patios/leiloes", 200, [...PERMISSIONS, "screen:patios.auctions", "auction:record_result", "impound:transition"]);
  const installed = globalThis.fetch;
  let posted = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/auction-events/evt-draft/lots")) {
      if (posted) throw new TypeError("Falha sintética ao atualizar a lista");
      const { items } = eventLots("evt-draft") as { items: Record<string, unknown>[] };
      return json(200, { items: items.map((item) => ({ ...item, process: { ...(item.process as object), conduct: "INTERNAL" } })), total: items.length });
    }
    if (init?.method === "POST" && String(input).endsWith("/auction-events/evt-draft/results")) { posted = true; return json(207, { data: { applied_count: 0, failed_count: 1, rows: [{ row: 1, code: "invalid_transition" }] } }); }
    return installed(input, init);
  }) as typeof fetch;
  try {
    await press(row(container, "evt-draft"));
    const click = async (label: string) => {
      const button = elements(container, (element) => element.localName === "button" && text(element).trim() === label)[0];
      assert.ok(button, label);
      await act(async () => button.click());
    };
    await click("Registrar resultados em lote");
    for (const [label, value] of [["Arrematante *", "Arrematante sintético"], ["Valor arrematado", "12500,00"], ["Nota do leilão", "Nota sintética"]]) {
      const field = elements(container, (element) => element.localName === "label" && text(element).includes(label!))[0]!;
      const input = elements(field, (element) => element.localName === "input")[0] ?? elements(container, (element) => element.localName === "input" && element.getAttribute("id") === field.getAttribute("for"))[0]!;
      await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
    }
    const form = elements(container, (element) => element.localName === "form")[0]!;
    await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    const check = elements(container, (element) => element.localName === "input" && propsOf(element).type === "checkbox")[0]!;
    await act(async () => (propsOf(check).onChange as (event: unknown) => void)({ currentTarget: { checked: true } }));
    await click("Confirmar resultados da seleção");
    assert.match(text(container), /Recibo dos resultados: 0 confirmado.*1 recusado/);
    await click("Corrigir 1 resultado(s) recusado(s)");
    assert.match(text(container), /Conferi os 1 resultado/);
  } finally { globalThis.fetch = installed; await unmount(); }
});

test("[LL7] 403 no resumo vira 'acesso não permitido' (sem derrubar a tela)", async () => {
  const { container, unmount } = await mount("/patios/leiloes", 403);
  try {
    assert.match(serialize(container), /Acesso não permitido/);
    assert.equal(rows(container).length, 0, "nenhuma linha quando o acesso é negado");
  } finally {
    await unmount();
  }
});

test("selos de Classificação e Situação não herdam a altura de linha da célula", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const rule = /([^{}]*)\{ line-height: 1\.2; vertical-align: middle; \}/.exec(css)?.[1] ?? "";
  assert.match(rule, /\.pat-ab-row td \.ui-chip,/, "o selo usado na lista segue a mesma regra da pílula");
});
