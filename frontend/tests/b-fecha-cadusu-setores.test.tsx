// B-FECHA-CADASTROS-USUARIO · F3 — Setores na página Filiais (D-DONO-2112-FECHAR-FLUXOS; M12 pergunta 1 = A:
// setor vira filial tipada). Prende por comportamento executado, com a página e o modal REAIS e hooks REAIS:
//   T-06 · CA-06: a página carrega por tipo (kind=FILIAL no 1º pedido), os 3 blocos clicáveis mostram o total que o
//                  SERVIDOR devolve (pedido por tipo com limit=1), clicar Setores pede kind=SETOR e mostra a coluna
//                  "Filial" sem o chip "sem CNPJ"; os blocos de cadastro incompleto só existem em Filiais.
//   T-07 · CA-07: "Novo" com Tipo = Setor exige a Filial (só ativas), esconde CNPJ/logo/contador, envia
//                  { kind: "SETOR", parentBranchId } e o 422 vira "Escolha a filial do setor." no campo.
// A borda de rede (fetch) é o único dublê e responde com os BYTES do backend (toBranchDto/toBranchListDto).

import assert from "node:assert/strict";
import test from "node:test";

import type { Branch } from "../../src/modules/branches/branch.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { toBranchDto, toBranchListDto } = await import("../../src/modules/branches/branch.dto");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { FiliaisPage } = await import("../src/modules/registry/branches/pages/FiliaisPage");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let step = 0; step < 8; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ============================================ Fixtures (bytes do backend) ============================================

const TENANT_ID = "ten-org-setores";
const PERMISSIONS = ["branches:read", "branches:create", "branches:update"] as const;
const NOW = new Date("2026-12-01T00:00:00.000Z");

function makeBranch(overrides: Partial<Branch> & Pick<Branch, "id" | "name" | "code">): Branch {
  return {
    tenantId: TENANT_ID,
    kind: "FILIAL",
    status: "active",
    cnpj: null,
    tradeName: null,
    stateRegistration: null,
    phone: null,
    companyEmail: null,
    postalCode: null,
    street: null,
    number: null,
    complement: null,
    district: null,
    city: null,
    cityIbge: null,
    state: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    accountantName: null,
    accountantEmail: null,
    accountantPhone: null,
    logoAttachmentId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const FILIAL_A = makeBranch({ id: "fil-a", name: "Matriz Campinas", code: "MTZ", cnpj: "11222333000181", city: "Campinas", state: "SP" });
const FILIAL_B = makeBranch({ id: "fil-b", name: "Filial Belo Horizonte", code: "BH-01", cnpj: "12345678000195", city: "Belo Horizonte", state: "MG" });
const FILIAL_C = makeBranch({ id: "fil-c", name: "Filial Curitiba Inativa", code: "CWB-01", status: "inactive", city: "Curitiba", state: "PR" });
const SETOR_1 = makeBranch({ id: "set-1", name: "Setor Guincho", code: "GUI", kind: "SETOR", parentBranchId: "fil-a" });
const SETOR_2 = makeBranch({ id: "set-2", name: "Setor Pátio Sul com um nome bem comprido para cortar na célula", code: "PSL", kind: "SETOR", parentBranchId: "fil-b" });
const UOP_1 = makeBranch({ id: "uop-1", name: "UOP Entrada", code: "UOP-01", kind: "UOP", parentBranchId: "set-1" });

type FetchState = {
  branches: Branch[];
  /** O servidor é a fonte do total: o dublê pode devolver um total maior que a janela. */
  totalOverride: Partial<Record<string, number>>;
  /** Resposta forçada do próximo POST (para o 422 do CA-07). */
  postReason: string | null;
  /** Promessa que segura a 1ª lista de Filiais (para provar o descarte de resposta atrasada). */
  holdFilialList: Promise<void> | null;
};

function freshState(): FetchState {
  return {
    branches: [FILIAL_A, FILIAL_B, FILIAL_C, SETOR_1, SETOR_2, UOP_1].map((branch) => ({ ...branch })),
    totalOverride: { SETOR: 7 },
    postReason: null,
    holdFilialList: null,
  };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "BRANCH_RELATION_INVALID", reason, message: reason } });

type Call = { readonly method: string; readonly url: string; readonly query: URLSearchParams; readonly body: Record<string, unknown> | null };
let calls: Call[] = [];

function installFetch(state: FetchState) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const url = new URL(`http://x${raw}`);
    const path = url.pathname;
    calls.push({ method, url: path, query: url.searchParams, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });

    if (method === "GET" && path === "/branches") {
      const kind = url.searchParams.get("kind");
      // Resposta fora de ordem: o primeiro pedido de lista de Filiais (limit=100) fica preso até o teste soltar.
      if (state.holdFilialList && kind === "FILIAL" && url.searchParams.get("limit") === "100") {
        const release = state.holdFilialList;
        state.holdFilialList = null;
        await release;
      }
      const status = url.searchParams.get("status");
      const limit = Number(url.searchParams.get("limit") ?? 20);
      const filtered = state.branches.filter((item) => (kind ? item.kind === kind : true) && (status ? item.status === status : true));
      const total = (kind ? state.totalOverride[kind] : undefined) ?? filtered.length;
      return json(200, { data: toBranchListDto({ items: filtered.slice(0, limit), total, limit, offset: 0 }) });
    }
    if (method === "GET" && path === "/me") return json(200, { data: { accessScope: { organizationWide: true } } });
    if (method === "POST" && path === "/branches") {
      if (state.postReason) return apiError(422, state.postReason);
      const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Branch>;
      const created = makeBranch({ id: "novo-1", name: String(body.name), code: String(body.code), kind: body.kind ?? "FILIAL", parentBranchId: body.parentBranchId });
      state.branches = [...state.branches, created];
      return json(201, { data: toBranchDto(created) });
    }
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

function seed(permissions: readonly string[] = PERMISSIONS) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      branchId: "fil-a",
      branchName: "Matriz Campinas",
      role: "manager",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "tenant",
    }),
  );
}

// ============================================== Arnês de DOM mínimo ==============================================

const h = React.createElement;
const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byAriaPrefix = (root: MiniDomNode, prefix: string) => all(root, (el) => (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];
const byTab = (root: MiniDomNode, name: string) =>
  all(root, (el) => el.localName === "button" && el.hasAttribute("aria-pressed") && el.textContent.startsWith(`${name} · `))[0];
const rows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-row"));
const detailRows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-detail-row"));
const rowForKey = (root: MiniDomNode, key: string) => rows(root).find((row) => row.getAttribute("data-row-key") === key);
const headers = (root: MiniDomNode) => all(root, (el) => el.localName === "th").map((th) => text(th).trim());
const buttonByText = (root: MiniDomNode, needle: string) => all(root, (el) => el.localName === "button" && text(el).trim() === needle)[0];
const inputById = (root: MiniDomNode, id: string) => all(root, (el) => el.localName === "input" && el.getAttribute("id") === id)[0];
const selects = (root: MiniDomNode) => all(root, (el) => el.localName === "select");
const selectByLabel = (root: MiniDomNode, label: string) =>
  all(root, (el) => el.localName === "label" && text(el).trim().startsWith(label)).map((labelEl) => all(labelEl, (el) => el.localName === "select")[0]).find(Boolean);
const optionTexts = (select: MiniDomElement) => all(select, (el) => el.localName === "option").map((option) => text(option).trim());

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

const fillAddress = async (root: MiniDomNode) => {
  for (const [id, value] of [["address-cep", "01000-000"], ["address-logradouro", "Rua Um"], ["address-cidade", "Cidade"], ["address-uf", "SP"]] as const) {
    const el = all(root, (node) => (node.localName === "input" || node.localName === "select") && node.getAttribute("id") === id)[0];
    await type(el, value, id);
  }
};

async function type(el: MiniDomElement | undefined, value: string, what: string) {
  assert.ok(el, `campo não encontrado: ${what}`);
  const onChange = propsOf(el).onChange as ((event: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function", `onChange ausente em ${what}`);
  await act(async () => {
    (el as unknown as { value: string }).value = value;
    onChange!({ target: el, currentTarget: el });
  });
  await settle();
}

async function submitForm(container: MiniDomElement) {
  const form = all(container, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário não encontrado");
  const onSubmit = propsOf(form).onSubmit as ((event: unknown) => void) | undefined;
  assert.equal(typeof onSubmit, "function", "onSubmit ausente no formulário");
  await act(async () => {
    onSubmit!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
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

const mountPage = () =>
  mount(h(MemoryRouter, { initialEntries: ["/cadastros/filiais"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(FiliaisPage))))));

const listCalls = () => calls.filter((call) => call.method === "GET" && call.url === "/branches");

// ============================================== T-06 ==============================================

test("T-06 · CA-06: página Filiais carrega por tipo e troca para Setores", async () => {
  seed();
  const state = freshState();
  installFetch(state);
  const page = await mountPage();
  try {
    // 1º pedido de lista com kind=FILIAL; nenhum pedido de lista sem `kind`.
    assert.ok(listCalls().length > 0, "a página pediu a lista");
    assert.equal(listCalls()[0].query.get("kind"), "FILIAL", "o 1º pedido leva kind=FILIAL");
    assert.ok(listCalls().every((call) => call.query.get("kind")), "nenhum pedido de lista sai sem `kind`");
    assert.deepEqual(rows(page.container).map((row) => row.getAttribute("data-row-key")).sort(), ["fil-a", "fil-b", "fil-c"], "só filiais na lista inicial");
    assert.match(text(page.container), /Filiais, setores e UOPs da organização/, "subtítulo novo");

    // Totais das 3 abas: do servidor, por tipo, com limit=1 (nada fabricado).
    const totalCalls = listCalls().filter((call) => call.query.get("limit") === "1");
    assert.deepEqual(totalCalls.map((call) => call.query.get("kind")).sort(), ["FILIAL", "SETOR", "UOP"], "um pedido de total por tipo");
    const blocoFiliais = byTab(page.container, "Filiais");
    const blocoSetores = byTab(page.container, "Setores");
    const blocoUops = byTab(page.container, "UOPs");
    assert.ok(blocoFiliais && blocoSetores && blocoUops, "as 3 abas de tipo existem");
    assert.match(text(blocoFiliais), /3/, "Filiais mostra o total do servidor");
    assert.match(text(blocoSetores), / · 7$/, "Setores mostra o total do servidor (7), não as 2 linhas carregadas");
    assert.match(text(blocoUops), /1/, "UOPs mostra o total do servidor");
    assert.equal(propsOf(blocoFiliais)["aria-pressed"], true, "Filiais é a aba ativa");

    // Cadastro incompleto e logo só fazem sentido em Filiais.
    assert.ok(byAriaPrefix(page.container, "Sem logo:"), "bloco 'Sem logo' existe em Filiais");

    // Clicar Setores pede kind=SETOR e troca a lista.
    await press(blocoSetores, "bloco Setores");
    assert.ok(listCalls().some((call) => call.query.get("kind") === "SETOR" && call.query.get("limit") === "100"), "pediu a lista com kind=SETOR");
    assert.deepEqual(rows(page.container).map((row) => row.getAttribute("data-row-key")).sort(), ["set-1", "set-2"], "só setores na lista");
    assert.ok(headers(page.container).includes("Filial"), "coluna Filial (a filial-mãe)");
    assert.doesNotMatch(text(rowForKey(page.container, "set-1")!), /sem CNPJ|Incompleta/, "setor não é cobrado de CNPJ");
    assert.match(text(rowForKey(page.container, "set-1")!), /Matriz Campinas/, "a coluna Filial mostra o nome da filial-mãe");
    assert.match(text(rowForKey(page.container, "set-2")!), /Filial Belo Horizonte/, "idem para o segundo setor");
    assert.equal(byAriaPrefix(page.container, "Sem logo:"), undefined, "bloco 'Sem logo' some fora de Filiais");
    assert.equal(byAriaPrefix(page.container, "Cadastro incompleto:"), undefined, "bloco de cadastro incompleto some fora de Filiais");
    assert.equal(propsOf(byTab(page.container, "Setores")!)["aria-pressed"], true, "Setores passa a ser a aba ativa");

    // O filtro de tipo aparece acima da lista e sai com um clique.
    await press(byAriaPrefix(page.container, "Limpar filtro"), "chip do tipo");
    assert.deepEqual(rows(page.container).map((row) => row.getAttribute("data-row-key")).sort(), ["fil-a", "fil-b", "fil-c"], "o chip devolve a lista de Filiais");

    // Linha de uma altura que abre o detalhe do setor.
    await press(byTab(page.container, "Setores"), "bloco Setores de novo");
    await press(rowForKey(page.container, "set-1"), "linha do setor");
    assert.equal(detailRows(page.container).length, 1, "um detalhe aberto");
    assert.match(text(detailRows(page.container)[0]), /Matriz Campinas/, "o detalhe do setor traz a filial-mãe");
  } finally {
    await page.unmount();
  }
});

test("T-06 · CA-06: quem não lê filiais não vê bloco nem número (acesso não permitido, sem pedido de total)", async () => {
  seed([]);
  const state = freshState();
  installFetch(state);
  const page = await mountPage();
  try {
    assert.match(text(page.container), /Acesso não permitido/);
    assert.equal(byTab(page.container, "Setores"), undefined, "nenhuma aba de tipo");
    assert.equal(listCalls().filter((call) => call.query.get("limit") === "1").length, 0, "nenhum pedido de total sem permissão");
  } finally {
    await page.unmount();
  }
});

// ============================================== T-07 ==============================================

test("T-07 · CA-07: cadastrar setor exige a filial", async () => {
  seed();
  const state = freshState();
  installFetch(state);
  const page = await mountPage();
  try {
    await press(buttonByText(page.container, "Nova filial"), "botão Nova filial");
    const tipo = selectByLabel(page.container, "Tipo");
    assert.ok(tipo, "a criação tem o campo Tipo");
    assert.deepEqual(optionTexts(tipo), ["Filial", "Setor"], "só Filial e Setor (UOP fica para o fluxo de UOP)");
    assert.ok(inputById(page.container, "branch-field-cnpj"), "como Filial, o CNPJ aparece");

    await type(tipo, "SETOR", "Tipo = Setor");
    assert.equal(inputById(page.container, "branch-field-cnpj"), undefined, "como Setor, o CNPJ some");
    assert.doesNotMatch(text(page.container), /Contador|Onde o logo aparece|Logo da empresa/, "como Setor, empresa/logo/contador somem");
    const filial = selectByLabel(page.container, "Filial");
    assert.ok(filial, "como Setor, aparece o campo Filial");
    assert.deepEqual(optionTexts(filial).filter((option) => option && !/^Selecione|^Escolha/.test(option)), ["Matriz Campinas", "Filial Belo Horizonte"], "só filiais ativas");

    await type(inputById(page.container, "branch-field-name"), "Setor Reboque", "nome");
    await type(inputById(page.container, "branch-field-code"), "reb", "código");

    // Sem a filial: erro no campo e nenhum POST.
    const antes = calls.filter((call) => call.method === "POST").length;
    await submitForm(page.container);
    assert.match(text(page.container), /Escolha a filial do setor\./, "mensagem no campo");
    assert.equal(calls.filter((call) => call.method === "POST").length, antes, "nada foi enviado sem a filial");

    // 422 do servidor vira a mesma mensagem.
    await type(selectByLabel(page.container, "Filial"), "fil-a", "filial-mãe");
    state.postReason = "invalid_parent";
    await submitForm(page.container);
    const rejeitado = calls.filter((call) => call.method === "POST").at(-1);
    assert.deepEqual(rejeitado?.body && { kind: rejeitado.body.kind, parentBranchId: rejeitado.body.parentBranchId }, { kind: "SETOR", parentBranchId: "fil-a" });
    assert.match(text(page.container), /Escolha a filial do setor\./, "o 422 invalid_parent vira a mensagem no campo");

    // Sucesso: payload { kind: "SETOR", parentBranchId }, sem campos de empresa.
    state.postReason = null;
    await submitForm(page.container);
    const post = calls.filter((call) => call.method === "POST").at(-1);
    assert.equal(post?.body?.kind, "SETOR");
    assert.equal(post?.body?.parentBranchId, "fil-a");
    assert.equal(post?.body?.name, "Setor Reboque");
    assert.equal(post?.body?.code, "REB");
    assert.equal("cnpj" in (post?.body ?? {}), false, "setor não envia CNPJ");
  } finally {
    await page.unmount();
  }
});

test("T-07 · CA-07: Filial segue sem kind de setor e sem parentBranchId", async () => {
  seed();
  const state = freshState();
  installFetch(state);
  const page = await mountPage();
  try {
    await press(buttonByText(page.container, "Nova filial"), "botão Nova filial");
    await type(inputById(page.container, "branch-field-name"), "Filial Nova", "nome");
    await type(inputById(page.container, "branch-field-code"), "nov", "código");
    await type(inputById(page.container, "branch-field-cnpj"), "11222333000181", "CNPJ");
    await fillAddress(page.container);
    await submitForm(page.container);
    const post = calls.filter((call) => call.method === "POST").at(-1);
    assert.ok(post, "enviou");
    assert.notEqual(post.body?.kind, "SETOR");
    assert.equal(post.body?.parentBranchId, undefined, "filial não envia filial-mãe");
  } finally {
    await page.unmount();
  }
});

// ============================================== Corrida de respostas ==============================================

test("T-06b · CA-06: resposta atrasada de OUTRO tipo é descartada (a lista de Setores não vira vazia)", async () => {
  seed();
  const state = freshState();
  let soltar!: () => void;
  state.holdFilialList = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  installFetch(state);
  const page = await mountPage();
  try {
    // A lista de Filiais ainda não respondeu; os totais já chegaram. O usuário troca para Setores.
    await press(byTab(page.container, "Setores"), "bloco Setores");
    assert.deepEqual(rows(page.container).map((row) => row.getAttribute("data-row-key")).sort(), ["set-1", "set-2"], "Setores carregou");

    // Agora a resposta velha (Filiais) chega.
    await act(async () => {
      soltar();
    });
    await settle();
    assert.deepEqual(rows(page.container).map((row) => row.getAttribute("data-row-key")).sort(), ["set-1", "set-2"], "a resposta atrasada de Filiais não apaga a lista de Setores");
    assert.doesNotMatch(text(page.container), /Nenhum setor cadastrado/, "nunca o vazio falso");
  } finally {
    await page.unmount();
  }
});
