// B-LEG-M12-11b — tela "Dados da empresa (filial)" (tela 3 da maquete lote-cadastros-m12, rota
// /cadastros/filiais). Prende por comportamento executado: t3-01 (CNPJ com máscara + dígito
// verificador), t3-05 (logo enviar/prévia/remover), t3-06 (prévia estática de onde o logo
// aparece), t3-08 (e-mail da empresa), t3-09 (blocos clicáveis que filtram), t3-10 (linha que
// abre o detalhe) e t3-11 (gráfico por UF). Arnês de DOM mínimo compartilhado (helpers/mini-dom,
// padrão finance-page-live): página e modal REAIS com hooks REAIS; a borda de rede (fetch) é o
// único dublê e responde com os BYTES do backend (toBranchDto/toBranchListDto de branch.dto).
// Gates client-side provados por mutação no diário: MU4 (DV do CNPJ em validateBranch),
// MU5 (limite de 1 MB no modal), MU6 (tipos PNG/JPG/SVG no modal — SVG entrou pela emenda E-M12-11b-A2-A3 item 3').
// FORA deste bloco: t3-02/03/04 (consulta à Receita → B-LEG-M12-11R) e t3-12 (selo fiscal → M07).

import assert from "node:assert/strict";
import test from "node:test";

import type { Branch } from "../../src/modules/branches/branch.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

// Node não tem URL.createObjectURL; a prévia autenticada (blob → object URL) usa stub honesto.
const urlWithObjectUrls = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlWithObjectUrls.createObjectURL = () => "blob:logo-mock";
urlWithObjectUrls.revokeObjectURL = () => undefined;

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
const { BranchFormModal } = await import("../src/modules/registry/branches/components/BranchFormModal");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const {
  adaptBranchesResponse,
  countBranchesByUf,
  countBranchKpis,
  filterBranches,
  formatBranchAddress,
  formatCnpj,
  hasBranchLogo,
  isBranchProfileIncomplete,
  isValidCnpj,
  maskCnpjInput,
  validateBranch,
} = await import("../src/modules/registry/branches/branches.adapter");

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

const TENANT_ID = "ten-org-filiais";
const PERMISSIONS = ["branches:read", "branches:create", "branches:update"] as const;
const NOW = new Date("2026-12-01T00:00:00.000Z");
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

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

// A: completa, com logo (SP). B: ativa, sem logo/IE/contador (MG). C: inativa, sem CNPJ (PR).
const FILIAL_A = makeBranch({
  id: "fil-a",
  name: "Matriz Campinas",
  code: "MTZ",
  cnpj: "11222333000181",
  companyEmail: "financeiro@matriz.example",
  tradeName: "Pátio Centro",
  stateRegistration: "123456789",
  accountantName: "Contador A",
  street: "Rua Exemplo",
  number: "100",
  district: "Centro",
  city: "Campinas",
  state: "SP",
  cityIbge: "3509502",
  postalCode: "13010000",
  logoAttachmentId: "att-logo-a",
});
const FILIAL_B = makeBranch({ id: "fil-b", name: "Filial Belo Horizonte", code: "BH-01", cnpj: "12345678000195", city: "Belo Horizonte", state: "MG" });
const FILIAL_C = makeBranch({ id: "fil-c", name: "Filial Curitiba", code: "CWB-01", status: "inactive", city: "Curitiba", state: "PR" });

type FetchState = { branches: Branch[]; refused?: boolean; freshDetail?: Branch };

function freshState(): FetchState {
  return { branches: [FILIAL_A, FILIAL_B, FILIAL_C].map((branch) => ({ ...branch })) };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "BRANCH_ERROR", reason, message: reason } });

type Call = { readonly method: string; readonly url: string; readonly body: unknown };
let calls: Call[] = [];

/** O dublê faz o papel do SERVIDOR: guarda o estado e devolve os bytes reais do DTO. */
function installFetch(state: FetchState) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const url = new URL(`http://x${raw}`);
    const path = url.pathname;
    calls.push({ method, url: path, body: init?.body instanceof FormData ? init.body : init?.body ? (JSON.parse(String(init.body)) as unknown) : null });

    if (method === "GET" && path === "/branches") {
      if (state.refused) return apiError(403, "permission_required");
      const search = url.searchParams.get("search") ?? "";
      const matches = state.branches.filter((branch) => {
        if (!search) return true;
        const digits = search.replace(/\D/g, "");
        return branch.name.toLowerCase().includes(search.toLowerCase()) ||
          branch.code.toLowerCase().includes(search.toLowerCase()) || (digits.length >= 2 && Boolean(branch.cnpj?.includes(digits)));
      });
      return json(200, { data: toBranchListDto({ items: matches, total: matches.length, limit: 100, offset: 0 }) });
    }
    const byId = /^\/branches\/([^/]+)$/.exec(path);
    if (byId && method === "GET") {
      const branch = state.freshDetail?.id === byId[1] ? state.freshDetail : state.branches.find((item) => item.id === byId[1]);
      return branch ? json(200, { data: toBranchDto(branch) }) : apiError(404, "not_found");
    }
    if (byId && method === "PATCH") {
      const branch = state.branches.find((item) => item.id === byId[1]);
      if (!branch) return apiError(404, "not_found");
      const updated: Branch = { ...branch, ...(JSON.parse(String(init?.body ?? "{}")) as Partial<Branch>) };
      state.branches = state.branches.map((item) => (item.id === updated.id ? updated : item));
      return json(200, { data: toBranchDto(updated) });
    }
    const logo = /^\/branches\/([^/]+)\/logo$/.exec(path);
    if (logo) {
      const branch = state.branches.find((item) => item.id === logo[1]);
      if (!branch) return apiError(404, "not_found");
      if (method === "GET") {
        return branch.logoAttachmentId
          ? new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } })
          : apiError(404, "logo_not_found");
      }
      if (method === "POST") {
        const updated: Branch = { ...branch, logoAttachmentId: "att-logo-novo" };
        state.branches = state.branches.map((item) => (item.id === updated.id ? updated : item));
        return json(200, { data: toBranchDto(updated) });
      }
      if (method === "DELETE") {
        if (!branch.logoAttachmentId) return apiError(404, "logo_not_found");
        const updated: Branch = { ...branch, logoAttachmentId: null };
        state.branches = state.branches.map((item) => (item.id === updated.id ? updated : item));
        return json(200, { data: toBranchDto(updated) });
      }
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
const byText = (root: MiniDomNode, needle: string) => all(root, (el) => el.localName === "button" && text(el).trim() === needle)[0];
const rows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-row"));
const detailRows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-detail-row"));
const rowForKey = (root: MiniDomNode, key: string) => rows(root).find((row) => row.getAttribute("data-row-key") === key);
const inputById = (root: MiniDomNode, id: string) => all(root, (el) => el.localName === "input" && el.getAttribute("id") === id)[0];
// O React 19 grava `type` do <input> como PROPRIEDADE do nó (não atributo; mesmo caso de name/value
// medido no finance-page-live): lê os dois.
const typeOf = (el: MiniDomElement) => String(el.getAttribute("type") ?? (el as unknown as { type?: unknown }).type ?? "");
const fileInputs = (root: MiniDomNode) => all(root, (el) => el.localName === "input" && typeOf(el) === "file");

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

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

/** Simula a escolha de arquivo no input escondido (o handler lê `event.target.files`). */
async function chooseFile(el: MiniDomElement | undefined, file: File) {
  assert.ok(el, "input de arquivo não encontrado");
  const onChange = propsOf(el).onChange as ((event: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function", "onChange ausente no input de arquivo");
  await act(async () => {
    onChange!({ target: { files: [file], value: "C:\\fakepath\\logo" } });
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

const mountPage = (url = "/cadastros/filiais") =>
  mount(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(FiliaisPage))))));

type Item = ReturnType<typeof adaptBranchesResponse>["items"][number];

function adaptedItems(state: FetchState): Item[] {
  return adaptBranchesResponse({ data: toBranchListDto({ items: state.branches, total: state.branches.length, limit: 100, offset: 0 }) }, "api").items;
}

function mountModal(props: { branch: Item | null; onLogoChanged?: () => void }) {
  return mount(
    h(BranchFormModal as never, {
      branch: props.branch,
      context: {},
      onClose: () => undefined,
      onSaved: () => undefined,
      onLogoChanged: props.onLogoChanged,
    }),
  );
}

// ============================================== Funções puras do adapter ==============================================

test("B-LEG-M12-11b: CNPJ — dígito verificador (mod 11), máscara progressiva e exibição formatada (t3-01)", async () => {
  assert.equal(isValidCnpj("11222333000181"), true, "CNPJ válido passa");
  assert.equal(isValidCnpj("11.222.333/0001-81"), true, "entrada mascarada também valida");
  assert.equal(isValidCnpj("12345678000195"), true, "segundo CNPJ válido passa");
  assert.equal(isValidCnpj("11222333000182"), false, "dígito verificador errado reprova");
  assert.equal(isValidCnpj("11111111111111"), false, "dígitos todos iguais reprova");
  assert.equal(isValidCnpj("1122233300018"), false, "13 dígitos reprova");
  assert.equal(maskCnpjInput("11222333000181"), "11.222.333/0001-81", "máscara completa");
  assert.equal(maskCnpjInput("112"), "11.2", "máscara progressiva enquanto digita");
  assert.equal(maskCnpjInput("112223330001819"), "11.222.333/0001-81", "digitação além do 14º dígito é cortada");
  assert.equal(formatCnpj("11222333000181"), "11.222.333/0001-81", "exibição mascarada na lista/detalhe");
  assert.equal(formatCnpj(null), null, "sem CNPJ → null (a UI mostra 'sem CNPJ', nunca inventa)");
});

test("B-LEG-M12-11b: formulário exige CNPJ válido e confere o e-mail da empresa (t3-01/t3-08)", async () => {
  const base = { name: "Filial Centro", code: "CTR-01", postalCode: "01000000", street: "Rua Um", city: "Cidade", state: "SP" };
  assert.ok(validateBranch(base).some((error) => error.field === "cnpj"), "sem CNPJ → erro no campo cnpj");
  assert.ok(validateBranch({ ...base, cnpj: "11222333000182" }).some((error) => error.field === "cnpj"), "DV errado → erro no campo cnpj");
  assert.equal(validateBranch({ ...base, cnpj: "11.222.333/0001-81" }).length, 0, "CNPJ válido mascarado passa");
  assert.ok(
    validateBranch({ ...base, cnpj: "11222333000181", companyEmail: "financeiro@" }).some((error) => error.field === "companyEmail"),
    "e-mail da empresa malformado → erro",
  );
  assert.equal(validateBranch({ ...base, cnpj: "11222333000181", companyEmail: "financeiro@empresa.com.br" }).length, 0, "e-mail válido passa");
});

test("B-LEG-M12-11b: busca casa CNPJ (só dígitos, mín. 2) e os contadores t3-09/t3-11 saem da janela carregada", async () => {
  const items = adaptedItems(freshState());
  assert.equal(items.length, 3, "adapter traz as três filiais");
  const a = items.find((item) => item.id === "fil-a");
  assert.ok(a, "filial A presente");
  assert.equal(a.cnpj, "11222333000181", "CNPJ vem em dígitos no DTO");
  assert.equal(a.companyEmail, "financeiro@matriz.example", "e-mail da empresa vem no DTO");
  assert.equal(hasBranchLogo(a), true, "A tem logo");
  assert.equal(isBranchProfileIncomplete(a), false, "A tem CNPJ, IE e contador");
  const b = items.find((item) => item.id === "fil-b");
  assert.ok(b, "filial B presente");
  assert.equal(hasBranchLogo(b), false, "B não tem logo");
  assert.equal(isBranchProfileIncomplete(b), true, "B não tem IE nem contador");

  assert.deepEqual(filterBranches(items, { search: "11.222", isActive: "all" }).map((item) => item.id), ["fil-a"], "busca mascarada casa os dígitos do CNPJ");
  assert.deepEqual(filterBranches(items, { search: "000195", isActive: "all" }).map((item) => item.id), ["fil-b"], "busca pelo fim do CNPJ");
  assert.equal(filterBranches(items, { search: "5", isActive: "all" }).length, 0, "1 dígito só não casa CNPJ (mínimo de 2)");
  assert.deepEqual(filterBranches(items, { search: "cwb", isActive: "all" }).map((item) => item.id), ["fil-c"], "busca por código continua funcionando");

  assert.deepEqual(countBranchKpis(items), { total: 3, active: 2, incomplete: 1, withoutLogo: 1, withoutAccountant: 1 }, "contagens dos blocos clicáveis (t3-09)");
  assert.deepEqual(countBranchesByUf(items), [{ uf: "MG", count: 1 }, { uf: "PR", count: 1 }, { uf: "SP", count: 1 }], "série do gráfico por UF (t3-11)");
  assert.equal(formatBranchAddress(a), "Rua Exemplo, 100 · Centro · Campinas/SP · CEP 13010-000", "linha de endereço do detalhe");
  const c = items.find((item) => item.id === "fil-c");
  assert.ok(c, "filial C presente");
  assert.equal(formatBranchAddress({ ...c, city: null, state: null }), null, "filial sem endereço → null (detalhe mostra '—')");
});

// ============================================== Página real (hooks + providers) ==============================================

test("B-LEG-M12-11b: página — coluna CNPJ, linha que abre o detalhe (t3-10), KPI clicável (t3-09), gráfico por UF (t3-11), busca por CNPJ", async () => {
  seed();
  installFetch(freshState());
  const page = await mountPage();
  try {
    assert.equal(rows(page.container).length, 3, "três filiais na lista");
    const rowA = rowForKey(page.container, "fil-a");
    assert.ok(rowA, "linha da filial A");
    assert.match(text(rowA), /11\.222\.333\/0001-81/, "coluna CNPJ mascarada (t3-01)");
    const rowC = rowForKey(page.container, "fil-c");
    assert.ok(rowC, "linha da filial C");
    assert.match(text(rowC), /sem CNPJ/, "filial sem CNPJ sinalizada na lista (t3-01)");

    // t3-10 — clicar na linha abre o detalhe logo abaixo; um aberto por vez.
    await press(rowA, "linha da Matriz Campinas");
    assert.equal(detailRows(page.container).length, 1, "um detalhe aberto");
    const detail = detailRows(page.container)[0];
    assert.match(text(detail), /Dados da empresa/, "detalhe tem a seção da empresa");
    assert.match(text(detail), /financeiro@matriz\.example/, "e-mail da empresa no detalhe (t3-08)");
    assert.match(text(detail), /Marca/, "detalhe tem a seção Marca");
    const preview = all(detail, (el) => el.localName === "img" && (el.getAttribute("alt") ?? "").startsWith("Logo da filial"));
    assert.equal(preview.length, 1, "prévia do logo no detalhe (t3-05)");
    const editButton = all(detail, (el) => el.localName === "button" && text(el).includes("Editar dados da empresa"))[0];
    assert.ok(editButton, "ação de editar no detalhe");

    await press(rowForKey(page.container, "fil-a"), "linha da Matriz Campinas de novo");
    assert.equal(detailRows(page.container).length, 0, "segundo clique fecha o detalhe");

    // t3-09 — bloco "Sem logo" filtra a lista; o chip limpa o filtro.
    await press(byAriaPrefix(page.container, "Sem logo:"), "bloco KPI 'Sem logo'");
    assert.equal(rows(page.container).length, 1, "só a filial sem logo permanece");
    assert.match(text(rows(page.container)[0]), /Belo Horizonte/, "a filial filtrada é a B");
    await press(byAriaPrefix(page.container, "Limpar filtro"), "chip que limpa o filtro");
    assert.equal(rows(page.container).length, 3, "três linhas de volta após limpar");

    // t3-11 — clicar na UF do gráfico filtra a lista.
    const ufMg = all(page.container, (el) => el.localName === "button" && el.getAttribute("data-alvo") === "uf_MG")[0];
    await press(ufMg, "barra de MG no gráfico");
    assert.equal(rows(page.container).length, 1, "MG filtra a lista");
    assert.match(text(rows(page.container)[0]), /Belo Horizonte/, "a filial filtrada é a B");
    await press(byAriaPrefix(page.container, "Limpar filtro"), "chip que limpa o filtro de UF");

    const searches = all(page.container, (el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar"));
    assert.equal(searches.length, 0, "a tela usa o resultado da busca da barra lateral");
    // t3-01 — a barra lateral consulta o servidor e abre o resultado na lista.
    const results = await findPaletteItems("11.222");
    assert.deepEqual(results.map(({ id }) => id), ["fil-a"]);
    await act(async () => results[0].open());
    await settle();
    assert.equal(rows(page.container).length, 1, "busca por CNPJ filtra a lista");
    assert.equal(detailRows(page.container).length, 1, "a seleção abre o detalhe na lista");
    // A coluna "Filial" mostra o nome fantasia quando existe (a razão social fica no detalhe).
    assert.equal(rows(page.container)[0].getAttribute("data-row-key"), "fil-a", "a filial achada pelo CNPJ é a A");
  } finally {
    await page.unmount();
  }
});

test("B-LEG-M12-11b: sem branches:read a página mostra 'Acesso não permitido' (estados obrigatórios, §B7)", async () => {
  seed([]);
  installFetch(freshState());
  const page = await mountPage();
  try {
    assert.match(text(page.container), /Acesso não permitido/, "a página bloqueia o acesso");
    assert.match(text(page.container), /Seu perfil não pode ver os dados das filiais/, "mensagem em linguagem de negócio");
    assert.equal(rows(page.container).length, 0, "nenhuma linha renderizada");
  } finally {
    await page.unmount();
  }
});

test("T-R28: aviso de situação da Receita abre a filial e mostra a data guardada", async () => {
  seed();
  const state = freshState();
  state.branches[1] = {
    ...state.branches[1],
    receitaStatus: "BAIXADA",
    receitaStatusDate: new Date("2026-12-02T00:00:00Z"),
    receitaCheckedAt: new Date("2026-12-03T15:00:00Z"),
  };
  installFetch(state);
  const page = await mountPage();
  try {
    const warning = all(page.container, (el) => el.localName === "button" && text(el).includes("Baixada"))[0];
    await press(warning, "aviso de situação na Receita");
    assert.match(text(detailRows(page.container)[0]), /Baixada · consulta de 03\/12\/2026/);
    await press(rowForKey(page.container, "fil-a"), "filial sem consulta");
    assert.equal(detailRows(page.container).length, 1);
    assert.match(text(detailRows(page.container)[0]), /Sem consulta à Receita/);
  } finally {
    await page.unmount();
  }
});

test("P-RASCUNHO-NA-RECUSA: lê o detalhe atual e mostra só o texto digitado quando a atualização recusa a leitura", async () => {
  seed();
  const state = freshState();
  state.freshDetail = { ...FILIAL_A, name: "Nome atualizado no servidor" };
  installFetch(state);
  const page = await mountPage();
  try {
    await press(rowForKey(page.container, "fil-a"), "filial da lista");
    await press(byText(page.container, "Editar dados da empresa"), "editar filial");
    const name = inputById(page.container, "branch-field-name");
    assert.ok(name);
    assert.equal(propsOf(name).value, "Nome atualizado no servidor");
    await type(name, "Rascunho de quem edita", "nome da filial");
    state.refused = true;
    const refresh = dom.intervals.find(({ fn, ms }) => fn && ms === 30_000)?.fn;
    assert.ok(refresh, "atualização automática da tela");
    await act(async () => refresh());
    await settle();
    assert.match(text(page.container), /Acesso não permitido/);
    assert.match(text(page.container), /Edição interrompida/);
    assert.match(text(page.container), /O texto que você digitou está aqui para copiar/);
    const draft = all(page.container, (el) => el.localName === "textarea");
    assert.deepEqual(draft.map((el) => propsOf(el).value), ["Rascunho de quem edita"], "só o que foi digitado fica à vista");
    assert.equal(rows(page.container).length, 0);
    assert.equal(inputById(page.container, "branch-field-name"), undefined);
    assert.equal(calls.filter(({ method }) => method === "PATCH").length, 0, "nada foi gravado");
  } finally {
    await page.unmount();
  }
});

// ============================================== Modal real ==============================================

test("B-LEG-M12-11b: modal — CNPJ abre mascarado, DV inválido bloqueia o envio e o PATCH leva 14 dígitos (MU4)", async () => {
  seed();
  const state = freshState();
  installFetch(state);
  const branchA = adaptedItems(state).find((item) => item.id === "fil-a") ?? null;
  assert.ok(branchA, "filial A adaptada");
  const modal = await mountModal({ branch: branchA });
  try {
    const cnpjInput = inputById(modal.container, "branch-field-cnpj");
    assert.ok(cnpjInput, "campo CNPJ presente no modal (t3-01)");
    assert.equal(String(propsOf(cnpjInput).value), "11.222.333/0001-81", "abre mascarado");
    assert.match(text(modal.container), /Somente números; a máscara entra sozinha/, "texto de ajuda da maquete");

    await type(cnpjInput, "11222333000182", "campo CNPJ");
    assert.equal(String(propsOf(inputById(modal.container, "branch-field-cnpj")).value), "11.222.333/0001-82", "a máscara entra sozinha enquanto digita");
    await submitForm(modal.container);
    assert.equal(calls.filter((call) => call.method === "PATCH").length, 0, "CNPJ com DV inválido não vai para a rede");
    assert.match(text(modal.container), /CNPJ inválido — confira os dígitos/, "erro aparece no campo");

    await type(inputById(modal.container, "branch-field-cnpj"), "12345678000195", "campo CNPJ");
    await submitForm(modal.container);
    const patches = calls.filter((call) => call.method === "PATCH");
    assert.equal(patches.length, 1, "PATCH enviado com CNPJ válido");
    const body = patches[0].body as Record<string, unknown>;
    assert.equal(body.cnpj, "12345678000195", "o PATCH leva só os 14 dígitos (sem máscara)");
    assert.deepEqual(body, { cnpj: "12345678000195" }, "a alteração de CNPJ preserva o e-mail e os demais campos sem reenviá-los");
    assert.equal(state.branches.find(({ id }) => id === "fil-a")?.companyEmail, "financeiro@matriz.example", "o e-mail continua gravado");
  } finally {
    await modal.unmount();
  }
});

test("B-LEG-M12-11b: modal de criação — logo só depois de salvar e prévia estática de onde o logo aparece (t3-05/t3-06)", async () => {
  seed();
  installFetch(freshState());
  const modal = await mountModal({ branch: null });
  try {
    assert.match(text(modal.container), /Salve a filial para enviar o logo\./, "aviso honesto enquanto não há filial salva");
    assert.equal(fileInputs(modal.container).length, 0, "sem input de arquivo antes de salvar");
    assert.match(text(modal.container), /Onde o logo aparece/, "título da prévia estática (t3-06)");
    assert.match(text(modal.container), /Recibo de liberação/, "documento 1 da maquete");
    assert.match(text(modal.container), /Notificação ao proprietário/, "documento 2 da maquete");
    assert.match(text(modal.container), /Dossiê impresso/, "documento 3 da maquete");
  } finally {
    await modal.unmount();
  }
});

test("B-LEG-M12-11b: logo — cliente barra >1 MB (MU5) e tipo fora (MU6) sem rede; PNG sobe, prévia aparece e remover sincroniza (t3-05)", async () => {
  seed();
  const state = freshState();
  installFetch(state);
  const branchB = adaptedItems(state).find((item) => item.id === "fil-b") ?? null;
  assert.ok(branchB, "filial B adaptada");
  let logoChanged = 0;
  const modal = await mountModal({ branch: branchB, onLogoChanged: () => { logoChanged += 1; } });
  try {
    const input = fileInputs(modal.container)[0];
    assert.ok(input, "input de arquivo escondido presente");
    assert.equal(input.getAttribute("accept"), "image/png,image/jpeg,image/svg+xml", "PNG, JPG ou SVG (decisão do dono, 03/12)");

    await chooseFile(input, new File([new Uint8Array(1048577)], "grande.png", { type: "image/png" }));
    assert.equal(calls.filter((call) => call.method === "POST").length, 0, "arquivo acima de 1 MB não vai para a rede");
    assert.match(text(modal.container), /Arquivo maior que 1 MB/, "erro honesto de tamanho");

    await chooseFile(fileInputs(modal.container)[0], new File(["GIF89a"], "logo.gif", { type: "image/gif" }));
    assert.equal(calls.filter((call) => call.method === "POST").length, 0, "tipo fora não vai para a rede");
    assert.match(text(modal.container), /Formato não aceito — envie PNG, JPG ou SVG/, "erro honesto de tipo");

    await chooseFile(fileInputs(modal.container)[0], new File([PNG_BYTES.slice()], "logo.png", { type: "image/png" }));
    const posts = calls.filter((call) => call.method === "POST" && call.url === "/branches/fil-b/logo");
    assert.equal(posts.length, 1, "upload multipart enviado");
    assert.ok(posts[0].body instanceof FormData, "corpo do upload é FormData");
    const sent = (posts[0].body as FormData).get("file");
    assert.ok(sent instanceof File && sent.name === "logo.png", "o campo 'file' leva o PNG");
    assert.equal(logoChanged, 1, "a lista é avisada para recarregar (o KPI 'Sem logo' muda)");
    assert.doesNotMatch(text(modal.container), /Arquivo maior que 1 MB/, "o erro some depois do envio válido");
    const preview = all(modal.container, (el) => el.localName === "img" && el.getAttribute("alt") === "Logo de Filial Belo Horizonte");
    assert.equal(preview.length, 1, "a prévia do logo aparece depois do upload (t3-05)");
    const removeButton = byText(modal.container, "Remover logo");
    assert.ok(removeButton, "botão 'Remover logo' aparece com logo");

    await press(removeButton, "botão 'Remover logo'");
    const deletes = calls.filter((call) => call.method === "DELETE" && call.url === "/branches/fil-b/logo");
    assert.equal(deletes.length, 1, "remoção enviada");
    assert.equal(logoChanged, 2, "a lista é avisada de novo");
    assert.equal(byText(modal.container, "Remover logo"), undefined, "o botão some sem logo");
    assert.equal(all(modal.container, (el) => el.localName === "img").length, 0, "nenhuma prévia sem logo");
    assert.match(text(modal.container), /sem logo/, "o placeholder volta");
  } finally {
    await modal.unmount();
  }
});
