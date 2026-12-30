// B-FECHA-CADASTROS-USUARIO · F2 — Departamentos (D-DONO-2112-FECHAR-FLUXOS; M12 pergunta 4 = A: o departamento do
// sistema anterior é a equipe administrativa). Prende por comportamento executado, com as páginas REAIS e os hooks REAIS:
//   T-04 · CA-04: "Nova equipe" tem o Tipo, envia `type: "administrative"`, o chip diz "Departamento" e o bloco filtra.
//   T-05 · CA-05: o detalhe do usuário separa Departamento de Equipes, e o escopo de acesso não oferece departamento.
//   T-04b: trocar de registro ou de organização, sem recarregar, não deixa nada do anterior na tela nem no que é salvo.
// A rede (fetch) é o único dublê e responde com os BYTES do backend (toTeamDto/toTeamListDto).

import assert from "node:assert/strict";
import test from "node:test";

import type { Team } from "../../src/modules/teams/team.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { toTeamDto, toTeamListDto } = await import("../../src/modules/teams/team.dto");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { EquipesPage } = await import("../src/modules/registry/teams/pages/EquipesPage");
const { TeamFormModal } = await import("../src/modules/registry/teams/components/TeamFormModal");
const { UsersPage } = await import("../src/modules/users/pages/UsersPage");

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

const ORG_A = "org-a";
const ORG_B = "org-b";
const PERMISSIONS = ["teams:read", "teams:create", "teams:update", "users.read", "users.manage"];
const NOW = new Date("2026-12-01T12:00:00.000Z");

function makeTeam(overrides: Partial<Team> & Pick<Team, "id" | "name">): Team {
  return { tenantId: ORG_A, type: "operational", status: "active", isActive: true, memberCount: 0, createdAt: NOW, updatedAt: NOW, ...overrides } as Team;
}

const GUINCHO = makeTeam({ id: "t-guincho", name: "Guincho Zona Sul" });
const RONDA = makeTeam({ id: "t-ronda", name: "Ronda Noturna", isActive: false });
const COBRANCA = makeTeam({
  id: "d-cobranca",
  name: "Cobrança",
  type: "administrative",
  notes: "Atende os clientes mensalistas",
  memberCount: 1,
  members: [{ id: "m1", tenantId: ORG_A, teamId: "d-cobranca", userId: "u-ana", userName: "Ana Souza", createdAt: NOW, updatedAt: NOW } as never],
});
const NORTE = makeTeam({ id: "t-norte", tenantId: ORG_B, name: "Equipe Norte" });

const teamRef = (team: Team) => ({ id: team.id, name: team.name, type: team.type });
const USERS: Record<string, unknown[]> = {
  [ORG_A]: [
    { id: "u-ana", name: "Ana Souza", email: "ana@exemplo.invalid", roles: ["manager"], status: "active", createdAt: NOW.toISOString(), teams: [teamRef(COBRANCA), teamRef(GUINCHO)] },
    { id: "u-beto", name: "Beto Lima", email: "beto@exemplo.invalid", roles: ["manager"], status: "active", createdAt: NOW.toISOString(), teams: [], canAdjustScope: true },
  ],
  [ORG_B]: [{ id: "u-nair", name: "Nair Costa", email: "nair@exemplo.invalid", roles: ["manager"], status: "active", createdAt: NOW.toISOString(), teams: [] }],
};

type Call = { readonly method: string; readonly path: string; readonly tenant: string | null; readonly body: Record<string, unknown> | null };
let calls: Call[] = [];
let teams: Record<string, Team[]> = {};
/** Resposta forçada da próxima escrita em /teams (o 409 da trava do servidor). */
let writeReason: string | null = null;
let teamReadStatus = 200;
/** Segura o detalhe da organização A, para chegar depois da troca de organização. */
let holdDetail: Promise<void> | null = null;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "TEAM_CONFLICT", reason, message: reason } });

function installFetch() {
  calls = [];
  writeReason = null;
  teamReadStatus = 200;
  holdDetail = null;
  teams = { [ORG_A]: [GUINCHO, RONDA, COBRANCA], [ORG_B]: [NORTE] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    // Como no servidor: a organização vem do token da sessão, nunca de um campo do pedido.
    const tenant = /^Bearer tok-(.+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1] ?? null;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, tenant, body });
    const own = teams[tenant ?? ""] ?? [];

    if (method === "GET" && path === "/teams" && teamReadStatus !== 200) return apiError(teamReadStatus, "acesso_recusado");
    if (method === "GET" && path === "/teams") return json(200, { data: toTeamListDto({ items: own, total: own.length, limit: 100, offset: 0 }) });
    if (method === "GET" && path === "/users") return json(200, { data: USERS[tenant ?? ""] ?? [], items: USERS[tenant ?? ""] ?? [], pagination: { limit: 200, offset: 0, total: 2 } });
    // B-USUARIOS-POR-PATIO F2 — o seletor de líder trocou a fonte para GET /users/options (só id, nome, situação, tem equipe).
    if (method === "GET" && path === "/users/options") {
      const options = (USERS[tenant ?? ""] ?? []).map((raw) => {
        const user = raw as { id: string; name: string; status?: string; teams?: unknown[] };
        return { id: user.id, name: user.name, active: user.status !== "inactive", hasTeam: (user.teams?.length ?? 0) > 0 };
      });
      return json(200, { data: options });
    }
    if (method === "GET" && path.endsWith("/access-scope")) return json(200, { data: { scopes: [] } });
    if (method === "GET" && path === "/branches") return json(200, { data: { items: [{ id: `fil-${tenant}`, name: "Filial Centro", code: "FIL", kind: "FILIAL", status: "active" }], pagination: { limit: 100, offset: 0, total: 1 } } });
    if (method === "GET" && /^\/(branches|yards|impound|patios|authority)/.test(path)) return json(200, { data: { items: [], pagination: { limit: 20, offset: 0, total: 0 } } });
    if ((method === "POST" || method === "PATCH") && writeReason) return apiError(409, writeReason);
    if (method === "POST" && path === "/teams") {
      const created = makeTeam({ id: "novo-1", tenantId: String(tenant), name: String(body?.name), type: (body?.type as Team["type"]) ?? "operational" });
      teams[String(tenant)] = [...own, created];
      return json(201, { data: toTeamDto(created) });
    }
    const id = /^\/teams\/([^/]+)$/.exec(path)?.[1];
    const found = own.find((team) => team.id === id);
    if (found && method === "GET") {
      if (holdDetail) await holdDetail;
      return json(200, { data: toTeamDto(found) });
    }
    if (found && method === "PATCH") {
      const updated = { ...found, ...(body as Partial<Team>) };
      teams[String(tenant)] = own.map((team) => (team.id === id ? updated : team));
      return json(200, { data: toTeamDto(updated) });
    }
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

const contextOf = (tenantId: string, tenantName: string) => ({
  tenantId,
  tenantName,
  tenantStatus: "active",
  branchId: `${tenantId}-matriz`,
  branchName: "Matriz",
  role: "manager",
  permissions: PERMISSIONS,
  enabledModules: ["dashboard", "users"],
  scope: "tenant",
});

function signIn(tenantId: string, permissions: readonly string[]) {
  setStoredAuthSession({ ...mockSession, accessToken: `tok-${tenantId}`, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
}

function seed(permissions: readonly string[] = PERMISSIONS) {
  dom.storage.clear();
  signIn(ORG_A, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ ...contextOf(ORG_A, "Organização A"), permissions }));
}

// ============================================== Arnês de DOM mínimo ==============================================

const h = React.createElement;
const classes = (el: MiniDomElement) => (el.getAttribute("class") ?? "").split(/\s+/);
const byAriaPrefix = (root: MiniDomNode, prefix: string) => elements(root, (el) => (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];
const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && classes(el).includes("pat-ab-row"));
const rowNames = (root: MiniDomNode) => rows(root).map((row) => row.getAttribute("data-row-key")).sort();
const rowOf = (root: MiniDomNode, needle: string) => rows(root).find((row) => text(row).includes(needle));
const detail = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && classes(el).includes("pat-ab-detail-row"))[0];
const buttonByText = (root: MiniDomNode, needle: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === needle)[0];
const byId = (root: MiniDomNode, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
const options = (select: MiniDomElement) => elements(select, (el) => el.localName === "option").map((option) => text(option).trim());
const writes = () => calls.filter((call) => call.method !== "GET");

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function type(el: MiniDomElement | undefined, value: string, what: string) {
  assert.ok(el, `campo não encontrado: ${what}`);
  const onChange = propsOf(el).onChange as (event: unknown) => void;
  await act(async () => {
    (el as unknown as { value: string }).value = value;
    onChange({ target: el, currentTarget: el });
  });
  await settle();
}

async function submitForm(root: MiniDomNode) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário não encontrado");
  await act(async () => {
    (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

let switchContext: ((context: unknown) => void) | null = null;
function ContextProbe() {
  switchContext = useTenantContext().setActiveContext as unknown as (context: unknown) => void;
  return null;
}

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ContextProbe), node)))));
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

// ============================================== T-04 ==============================================

test("T-04 · CA-04: criar departamento e filtrar pelo bloco", async () => {
  seed();
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    assert.match(text(rowOf(page.container, "Cobrança")!), /Departamento/, "o chip da equipe administrativa diz Departamento");
    assert.doesNotMatch(text(page.container), /Administrativa/, "o rótulo antigo sumiu");
    assert.equal(elements(rowOf(page.container, "Cobrança")!, (el) => el.localName === "button" && /Editar|Desativar/.test(text(el))).length, 0, "nenhuma ação na linha");

    await press(buttonByText(page.container, "Nova equipe"), "Nova equipe");
    const tipo = byId(page.container, "team-field-type");
    assert.ok(tipo, "o formulário tem o campo Tipo");
    assert.deepEqual(options(tipo), ["Operacional", "Departamento"]);
    const departamento = elements(tipo, (el) => el.localName === "option" && text(el).trim() === "Departamento")[0];
    await type(byId(page.container, "team-field-name"), "Financeiro", "nome");
    await type(tipo, String(propsOf(departamento).value), "tipo = Departamento");
    await type(byId(page.container, "team-field-leader"), "u-ana", "líder");
    await type(byId(page.container, "team-field-branch"), "fil-org-a", "filial");
    await submitForm(page.container);

    const post = writes().at(-1);
    assert.equal(post?.method, "POST");
    assert.equal(post?.body?.type, "administrative", "o tipo vai no pedido");
    assert.match(text(rowOf(page.container, "Financeiro")!), /Departamento/, "a linha nova diz Departamento");

    const bloco = byAriaPrefix(page.container, "Departamentos: 2");
    assert.ok(bloco, "o bloco conta os 2 departamentos");
    assert.equal(propsOf(bloco)["aria-pressed"], false);
    await press(bloco, "bloco Departamentos");
    assert.deepEqual(rowNames(page.container), ["d-cobranca", "novo-1"], "a lista fica só com departamentos");
    assert.match(text(page.container), /Filtro: departamentos/, "o filtro aparece acima da lista");
    await press(byAriaPrefix(page.container, "Limpar filtro"), "tirar o filtro");
    assert.deepEqual(rowNames(page.container), ["d-cobranca", "novo-1", "t-guincho", "t-ronda"], "um clique devolve a lista inteira");
    assert.doesNotMatch(text(page.container), /Filtro: departamentos/);
  } finally {
    await page.unmount();
  }
});

test("T-04 · CA-04: o detalhe traz observações e integrantes do servidor, com as ações dentro dele", async () => {
  seed();
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Cobrança"), "linha");
    const aberto = text(detail(page.container)!);
    assert.match(aberto, /Dados do departamento/);
    assert.match(aberto, /Atende os clientes mensalistas/, "observações do detalhe, que a lista não traz");
    assert.match(aberto, /Ana Souza/);
    await press(byAriaPrefix(detail(page.container)!, "Editar Cobrança"), "editar");
    assert.equal(propsOf(byId(page.container, "team-field-type")!).value, "administrative");
    assert.equal(propsOf(byId(page.container, "team-field-notes")!).value, "Atende os clientes mensalistas", "a edição parte do cadastro completo");
  } finally {
    await page.unmount();
  }
});

test("T-04 · CA-04: equipe usada como escopo de acesso não vira departamento, e o motivo aparece no campo", async () => {
  seed();
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Guincho"), "linha");
    await press(byAriaPrefix(page.container, "Editar Guincho"), "editar");
    await type(byId(page.container, "team-field-type"), "administrative", "tipo");
    writeReason = "team_in_access_scope";
    await submitForm(page.container);
    assert.equal(writes().at(-1)?.body?.type, "administrative");
    assert.match(text(byId(page.container, "team-field-type-error")!), /limita o acesso de algum usuário e não pode virar departamento/);
    assert.ok(byId(page.container, "team-field-name"), "o formulário continua aberto");
  } finally {
    await page.unmount();
  }
});

test("T-04 · CA-04: quem só lê não vê criação nem ação; o cadastro rápido da OS não escolhe tipo", async () => {
  seed(["teams:read"]);
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Cobrança"), "linha");
    assert.equal(buttonByText(page.container, "Nova equipe"), undefined);
    assert.equal(byAriaPrefix(page.container, "Editar "), undefined);
    assert.equal(byAriaPrefix(page.container, "Desativar "), undefined);
  } finally {
    await page.unmount();
  }

  const rapido = await mount(h(TeamFormModal, { team: null, context: { token: `tok-${ORG_A}`, tenantId: ORG_A }, users: [], onClose: () => {}, onSaved: () => {} }));
  try {
    assert.equal(byId(rapido.container, "team-field-type"), undefined, "departamento não atende OS: sem o campo Tipo");
    await type(byId(rapido.container, "team-field-name"), "Equipe da OS", "nome");
    await submitForm(rapido.container);
    assert.equal("type" in (writes().at(-1)?.body ?? {}), false, "o servidor cria a equipe operacional, como hoje");
  } finally {
    await rapido.unmount();
  }
});

// ============================================== T-04b ==============================================

test("T-04b: trocar de registro não leva o tipo nem o texto do anterior para o seguinte", async () => {
  seed();
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Cobrança"), "linha do departamento");
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar o departamento");
    await type(byId(page.container, "team-field-name"), "Nome digitado e abandonado", "nome");
    await press(buttonByText(page.container, "Cancelar"), "cancelar");

    await press(rowOf(page.container, "Guincho"), "linha da equipe");
    assert.doesNotMatch(text(detail(page.container)!), /mensalistas|Ana Souza/, "o detalhe do departamento não fica no da equipe");
    await press(byAriaPrefix(page.container, "Editar Guincho"), "editar a equipe");
    assert.equal(propsOf(byId(page.container, "team-field-type")!).value, "operational");
    await type(byId(page.container, "team-field-name"), "Guincho Sul", "nome");
    await submitForm(page.container);
    const patch = writes().at(-1);
    assert.equal(patch?.path, "/teams/t-guincho");
    assert.deepEqual(patch?.body, { name: "Guincho Sul" });
  } finally {
    await page.unmount();
  }
});

test("T-04b: trocar de organização sem recarregar não mostra nem salva nada da anterior", async () => {
  seed();
  installFetch();
  const page = await mount(h(EquipesPage));
  try {
    // Organização A: filtro ligado, formulário preenchido e, por trás dele, outra leitura do cadastro ainda no ar.
    await press(byAriaPrefix(page.container, "Departamentos: 1"), "bloco Departamentos");
    await press(rowOf(page.container, "Cobrança"), "linha");
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar");
    await type(byId(page.container, "team-field-name"), "Rascunho da organização A", "nome");
    let soltar!: () => void;
    holdDetail = new Promise<void>((resolve) => {
      soltar = resolve;
    });
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar de novo, com a resposta presa");

    // A troca de verdade (useGroupPanel): sessão nova com o token da outra organização e, depois, o contexto.
    await act(async () => {
      signIn(ORG_B, PERMISSIONS);
      switchContext!(contextOf(ORG_B, "Organização B"));
    });
    await settle();
    await act(async () => soltar());
    await settle();

    assert.deepEqual(rowNames(page.container), ["t-norte"], "só a lista da organização B");
    assert.doesNotMatch(text(page.container), /Cobrança|Guincho|Rascunho|mensalistas|Ana Souza|Filtro: departamentos/, "nada da organização A na tela");
    assert.equal(byId(page.container, "team-field-name"), undefined, "o formulário da organização A fechou");
    assert.equal(writes().length, 0, "nada foi salvo na troca");

    await press(buttonByText(page.container, "Nova equipe"), "Nova equipe em B");
    assert.equal(propsOf(byId(page.container, "team-field-name")!).value, "");
    assert.equal(propsOf(byId(page.container, "team-field-type")!).value, "operational");
    const lideres = options(byId(page.container, "team-field-leader")!);
    assert.deepEqual(lideres, ["Selecione o líder", "Nair Costa"], "só pessoas da organização B");
    await type(byId(page.container, "team-field-name"), "Equipe de B", "nome");
    await type(byId(page.container, "team-field-leader"), "u-nair", "líder");
    await type(byId(page.container, "team-field-branch"), "fil-org-b", "filial");
    await submitForm(page.container);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].tenant, ORG_B);
    assert.deepEqual({ name: writes()[0].body?.name, type: writes()[0].body?.type }, { name: "Equipe de B", type: "operational" });
  } finally {
    await page.unmount();
  }
});

// ============================================== T-04c ==============================================
// Os validadores e o repositório em memória REAIS do servidor atrás da rede: o que se mede é o que ficou GRAVADO. O
// TeamService não entra porque puxa a configuração do servidor, e o job de frontend do CI não instala as dependências da raiz.

const validators = await import("../../src/modules/teams/team.validators");
const { InMemoryTeamRepository } = await import("../../src/modules/teams/team.repository");

async function realServer() {
  const repository = new InMemoryTeamRepository();
  // A mesma leitura do corpo que o TeamService.update faz.
  const update = (body: Record<string, unknown>) =>
    repository.update({
      tenantId: ORG_A,
      teamId: team.id,
      name: body.name === undefined ? undefined : validators.parseName(body.name),
      type: body.type === undefined ? undefined : validators.parseOptionalTeamType(body.type),
      leaderUserId: validators.parseOptionalLeaderUserId(body.leaderUserId),
      status: validators.parseOptionalStatus(body.status),
      notes: validators.parseOptionalNotes(body.notes),
      isActive: validators.readOptionalBoolean(body.isActive),
      updatedBy: "u-outra",
    });
  const read = async () => (await repository.findById(ORG_A, team.id))!;
  const team = await repository.create({ tenantId: ORG_A, status: "active", name: "Atendimento", notes: "Texto que eu li", leaderUserId: "u-ana" });
  const fallback = globalThis.fetch;
  let detailFails = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    if (path === "/teams" && method === "GET") return json(200, { data: toTeamListDto(await repository.list({ tenantId: ORG_A, limit: 100, offset: 0 })) });
    if (path === `/teams/${team.id}`) {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ method, path, tenant: ORG_A, body });
      if (method === "GET" && detailFails) return apiError(500, "internal");
      return json(200, { data: toTeamDto(method === "PATCH" ? (await update(body!))! : await read()) });
    }
    return fallback(input, init);
  }) as typeof fetch;
  return {
    other: update,
    saved: read,
    failDetail: (value: boolean) => {
      detailFails = value;
    },
  };
}

const openEditor = async (root: MiniDomNode) => press(byAriaPrefix(root, "Editar Atendimento"), "editar");

test("T-04c: mudar só o nome não desfaz as observações que outra pessoa trocou com a minha página aberta", async () => {
  seed();
  installFetch();
  const server = await realServer();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Atendimento"), "linha");
    await server.other({ notes: "TEXTO NOVO DA OUTRA PESSOA" });
    await openEditor(page.container);
    const shown = propsOf(byId(page.container, "team-field-notes")!).value;
    await type(byId(page.container, "team-field-name"), "Atendimento Central", "nome");
    await submitForm(page.container);
    const saved = await server.saved();
    assert.deepEqual([saved.name, saved.notes], ["Atendimento Central", "TEXTO NOVO DA OUTRA PESSOA"], "o texto da outra pessoa fica");
    assert.equal(shown, "TEXTO NOVO DA OUTRA PESSOA", "a edição relê o cadastro ao abrir");
  } finally {
    await page.unmount();
  }
});

test("T-04c: mudar só o nome não devolve a operacional o departamento que outra pessoa criou com o meu formulário aberto", async () => {
  seed();
  installFetch();
  const server = await realServer();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Atendimento"), "linha");
    await openEditor(page.container);
    await server.other({ type: "administrative", notes: "MAIS NOVO AINDA", leaderUserId: "u-beto" });
    await type(byId(page.container, "team-field-name"), "Atendimento Central", "nome");
    await submitForm(page.container);
    const saved = await server.saved();
    assert.deepEqual(
      { name: saved.name, type: saved.type, notes: saved.notes, leader: saved.leaderUserId, status: saved.status, isActive: saved.isActive },
      { name: "Atendimento Central", type: "administrative", notes: "MAIS NOVO AINDA", leader: "u-beto", status: "active", isActive: true },
      "o resto fica como a outra pessoa gravou",
    );
    assert.deepEqual(writes().at(-1)?.body, { name: "Atendimento Central" }, "só o campo mudado vai no pedido");
  } finally {
    await page.unmount();
  }
});

test("T-04c: o detalhe aberto é relido depois de salvar, e a cada abertura da linha", async () => {
  seed();
  installFetch();
  const server = await realServer();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Atendimento"), "linha");
    assert.match(text(detail(page.container)!), /Texto que eu li/);
    await openEditor(page.container);
    await type(byId(page.container, "team-field-notes"), "Texto que eu gravei", "observações");
    await submitForm(page.container);
    assert.match(text(detail(page.container)!), /Texto que eu gravei/, "o detalhe mostra o que acabou de ser gravado");

    await press(rowOf(page.container, "Atendimento"), "fechar a linha");
    await server.other({ notes: "Trocado por outra pessoa" });
    await press(rowOf(page.container, "Atendimento"), "abrir de novo");
    assert.match(text(detail(page.container)!), /Trocado por outra pessoa/);
  } finally {
    await page.unmount();
  }
});

test("T-04c: sem mudança não há pedido; campo apagado vai vazio e a tela diz que o valor foi mantido", async () => {
  seed();
  installFetch();
  const server = await realServer();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Atendimento"), "linha");
    await openEditor(page.container);
    await submitForm(page.container);
    assert.equal(writes().length, 0, "nada mudou, nada foi enviado");
    assert.equal(byId(page.container, "team-field-name"), undefined, "o formulário fechou");

    await openEditor(page.container);
    await type(byId(page.container, "team-field-notes"), "", "observações");
    await type(byId(page.container, "team-field-leader"), "", "líder");
    await submitForm(page.container);
    assert.deepEqual(writes().at(-1)?.body, { leaderUserId: "", notes: "" });
    const saved = await server.saved();
    assert.deepEqual([saved.name, saved.notes, saved.leaderUserId], ["Atendimento", "Texto que eu li", "u-ana"], "medida: o servidor de hoje ignora o vazio");
    assert.match(text(page.container), /ainda não permite apagar as observações nem o líder/);
    assert.equal(propsOf(byId(page.container, "team-field-notes")!).value, "Texto que eu li");
  } finally {
    await page.unmount();
  }
});

test("T-04c: se o cadastro não puder ser lido, a edição não abre com campos em branco", async () => {
  seed();
  installFetch();
  const server = await realServer();
  const page = await mount(h(EquipesPage));
  try {
    server.failDetail(true);
    await press(rowOf(page.container, "Atendimento"), "linha");
    await openEditor(page.container);
    assert.equal(byId(page.container, "team-field-name"), undefined);
    assert.match(text(page.container), /Não foi possível abrir a edição de Atendimento/);
    server.failDetail(false);
    await openEditor(page.container);
    assert.equal(propsOf(byId(page.container, "team-field-notes")!).value, "Texto que eu li");
  } finally {
    await page.unmount();
  }
});

// ============================================== T-05 ==============================================

const field = (root: MiniDomNode, label: string) =>
  text(elements(root, (el) => classes(el).includes("pat-ab-detail-field") && text(el).trim().startsWith(`${label}:`))[0] ?? root).trim();

test("T-05 · CA-05: detalhe do usuário separa departamento e escopo não oferece departamento", async () => {
  seed();
  installFetch();
  const page = await mount(h(UsersPage));
  try {
    await press(rowOf(page.container, "Ana Souza"), "linha da Ana");
    assert.match(field(detail(page.container)!, "Departamento"), /^Departamento:\s*Cobrança$/);
    assert.match(field(detail(page.container)!, "Equipes"), /^Equipes:\s*Guincho Zona Sul$/);

    await press(rowOf(page.container, "Beto Lima"), "linha do Beto");
    assert.match(field(detail(page.container)!, "Departamento"), /^Departamento:\s*Sem departamento$/);
    assert.match(field(detail(page.container)!, "Equipes"), /^Equipes:\s*Sem equipe$/);

    await press(buttonByText(page.container, "Onde a pessoa trabalha"), "abrir o escopo");
    // B-USUARIOS-POR-PATIO F2 — filial/órgão/UOP ficam atrás de "Mais opções".
    const more = elements(page.container, (el) => el.localName === "button" && text(el).trim().startsWith("Mais opções"))[0];
    await press(more, "abrir Mais opções");
    const uop = elements(page.container, (el) => el.getAttribute("aria-label") === "Equipes operacionais")[0];
    assert.ok(uop, `lista UOP do escopo: ${text(page.container).slice(-300)}`);
    assert.deepEqual(elements(uop, (el) => el.localName === "label").map((el) => text(el).trim()), ["Guincho Zona Sul", "Ronda Noturna"], "departamento fica fora do escopo de acesso");
  } finally {
    await page.unmount();
  }
});

test("P-RECUSA Equipes preserva texto digitado e avisa", async () => {
  seed(); installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(buttonByText(page.container, "Nova equipe"), "Nova equipe");
    await type(byId(page.container, "team-field-name"), "Rascunho preservado", "nome");
    teamReadStatus = 403;
    const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
    assert.ok(interval?.fn);
    await act(async () => interval.fn?.());
    await settle();
    assert.equal(propsOf(byId(page.container, "team-field-name")!).value, "Rascunho preservado");
    assert.match(text(page.container), /acesso/i);
  } finally { await page.unmount(); }
});

test("P-RECUSA Equipes oculta membros ao recusar leitura durante edição", async () => {
  seed(); installFetch();
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Cobrança"), "departamento");
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar");
    await type(byId(page.container, "team-field-name"), "Rascunho preservado", "nome");
    assert.match(text(page.container), /Ana Souza/);
    teamReadStatus = 403;
    const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
    assert.ok(interval?.fn);
    await act(async () => interval.fn?.());
    await settle();
    assert.equal(propsOf(byId(page.container, "team-field-name")!).value, "Rascunho preservado");
    assert.doesNotMatch(text(page.container), /Ana Souza/);
  } finally { await page.unmount(); }
});

test("modal de equipe não oferece criação sem permissão no login", async () => {
  seed(["teams:read"]); installFetch();
  const page = await mount(h(TeamFormModal, { team: null, context: { token: `tok-${ORG_A}`, tenantId: ORG_A }, users: [], onClose: () => {}, onSaved: () => {} }));
  try {
    assert.equal(buttonByText(page.container, "Criar equipe"), undefined);
  } finally { await page.unmount(); }
});

test("modal de equipe não oferece alteração de membros sem teams:update", async () => {
  seed(["teams:read"]); installFetch();
  const page = await mount(h(TeamFormModal, { team: COBRANCA as never, context: { token: `tok-${ORG_A}`, tenantId: ORG_A }, users: [], onClose: () => {}, onSaved: () => {} }));
  try {
    assert.match(text(page.container), /Ana Souza/);
    assert.equal(buttonByText(page.container, "Salvar alterações"), undefined);
    assert.equal(buttonByText(page.container, "Adicionar"), undefined);
    assert.equal(byAriaPrefix(page.container, "Remover "), undefined);
  } finally { await page.unmount(); }
});

test("J1 G-02: 403 de lista oculta inclusive o nome de membro usado como líder", async () => {
  seed(); installFetch();
  teams[ORG_A] = teams[ORG_A].map((item) => item.id === GUINCHO.id ? { ...item, leaderUserId: "u-ana", members: COBRANCA.members.map((member) => ({ ...member, teamId: GUINCHO.id })) } : item);
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Guincho Zona Sul"), "equipe");
    await press(byAriaPrefix(page.container, "Editar Guincho Zona Sul"), "editar");
    await type(byId(page.container, "team-field-name"), "Rascunho local", "nome");
    assert.match(text(page.container), /Ana Souza/);
    teamReadStatus = 403;
    const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
    assert.ok(interval?.fn);
    await act(async () => interval.fn?.());
    await settle();
    assert.equal(propsOf(byId(page.container, "team-field-name")!).value, "Rascunho local");
    assert.match(text(page.container), /Acesso recusado/);
    assert.doesNotMatch(text(page.container), /Ana Souza/);
  } finally { await page.unmount(); }
});

test("J1 G-02: 403 da leitura de detalhe do modal oculta membros", async () => {
  seed(); installFetch();
  const original = globalThis.fetch;
  let detailReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET" && String(input).endsWith("/teams/d-cobranca") && ++detailReads === 3) {
      return apiError(403, "acesso_recusado");
    }
    return original(input, init);
  }) as typeof fetch;
  const page = await mount(h(EquipesPage));
  try {
    await press(rowOf(page.container, "Cobrança"), "departamento");
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar");
    await settle();
    assert.equal(detailReads, 3);
    const dialogs = elements(page.container, (el) => el.getAttribute("role") === "dialog");
    assert.ok(dialogs[0]);
    assert.doesNotMatch(text(dialogs[0]), /Ana Souza|Membros do departamento/);
    assert.doesNotMatch(text(page.container), /Ana Souza/, "o detalhe atrás do modal também descarta os membros");
  } finally { await page.unmount(); globalThis.fetch = original; }
});

for (const action of ["Adicionar", "Remover"] as const) {
  test(`G-02: 403 na leitura depois de ${action} descarta os dados de membros`, async () => {
    seed(); installFetch();
    const original = globalThis.fetch;
    let writes = 0;
    let refusedReads = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/teams/d-cobranca/members") && ["POST", "DELETE"].includes(init?.method ?? "")) {
        writes += 1;
        return new Response(null, { status: 204 });
      }
      if ((init?.method ?? "GET") === "GET" && url.endsWith("/teams/d-cobranca") && writes) {
        refusedReads += 1;
        return apiError(403, "acesso_recusado");
      }
      return original(input, init);
    }) as typeof fetch;
    const team = { ...COBRANCA, leaderUserId: "u-ana" } as never;
    const users = [
      { id: "u-ana", name: "Ana Souza", active: true, hasTeam: true },
      { id: "u-beto", name: "Beto Lima", active: true, hasTeam: false },
    ];
    const page = await mount(h(TeamFormModal, { team, context: { token: `tok-${ORG_A}`, tenantId: ORG_A }, users, onClose: () => {}, onSaved: () => {} }));
    try {
      assert.match(text(page.container), /Ana Souza/);
      if (action === "Adicionar") {
        const select = elements(page.container, (el) => el.localName === "select" && text(el).includes("Selecione um usuário"))[0];
        const role = elements(page.container, (el) => el.localName === "input" && propsOf(el).maxLength === 60)[0];
        await type(select, "u-beto", "novo membro");
        await type(role, "Atendente", "função");
      }
      const button = action === "Adicionar" ? buttonByText(page.container, action) : byAriaPrefix(page.container, "Remover Ana Souza");
      await press(button, action);
      assert.equal(writes, 1);
      assert.equal(refusedReads, 1);
      assert.match(text(page.container), /Acesso recusado/);
      assert.doesNotMatch(text(page.container), /Ana Souza|u-ana|Beto Lima|Membros do departamento/);
    } finally {
      await page.unmount();
      globalThis.fetch = original;
    }
  });
}

test("G-02: um 200 atrasado da lista não desfaz a recusa mais recente", async () => {
  seed(); installFetch();
  const original = globalThis.fetch;
  let releaseOlder!: () => void;
  const held = new Promise<void>((resolve) => { releaseOlder = resolve; });
  let listReads = 0;
  const page = await mount(h(EquipesPage));
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && /\/teams\?/.test(String(input))) {
        listReads += 1;
        if (listReads === 1) {
          const response = await original(input, init);
          await held;
          return response;
        }
        return apiError(403, "acesso_recusado");
      }
      return original(input, init);
    }) as typeof fetch;
    const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
    assert.ok(interval?.fn);
    await act(async () => interval.fn?.());
    // O timer evita sobreposição. Salvar dispara uma leitura independente enquanto a anterior aguarda.
    await press(rowOf(page.container, "Cobrança"), "departamento");
    await press(byAriaPrefix(page.container, "Editar Cobrança"), "editar");
    await type(byId(page.container, "team-field-name"), "Cobrança Central", "nome");
    await submitForm(page.container);
    await settle();
    assert.equal(listReads, 2);
    assert.equal(Boolean(rowOf(page.container, "Guincho Zona Sul")), false);
    await act(async () => releaseOlder());
    await settle();
    assert.equal(Boolean(rowOf(page.container, "Guincho Zona Sul")), false);
  } finally {
    releaseOlder();
    await page.unmount();
    globalThis.fetch = original;
  }
});
