import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG CADASTROS F20 (tela) — o gestor do grupo: a primeira organização é obrigatória ao criar, o console exige o
// administrador no grupo novo, o detalhe mostra o gestor ou "Em formação", e "Trocar gestor" só existe para quem pode
// criar administradores. O `fetch` é o único dublê: cada chamada fica registrada com método, caminho e corpo.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { CloudBillingDialogs } = await import("../src/modules/platform/cloud-billing/components/CloudBillingDialogs");
const { CloudBillingViewB } = await import("../src/modules/platform/cloud-billing/views/CloudBillingViewB");
const { cloudBillingActions } = await import("../src/modules/platform/cloud-billing/useCloudBillingActions");
const { cloudBillingAccess } = await import("../src/modules/platform/cloud-billing/cloud-billing.access");
const { mapGroupDetail } = await import("../src/modules/platform/cloud-billing/cloud-billing.adapter");
const { NewOrganizationDialog, NewOrganizationResultView } = await import("../src/modules/platform/components/NewOrganizationDialog");
const state = await import("../src/modules/platform/cloud-billing/cloud-billing.state");
const fixture = await import("./helpers/cloud-billing.fixture");
const { ORGANIZATION_A } = await import("./helpers/plat-org.fixture");

type DialogAction = import("../src/modules/platform/cloud-billing/components/CloudBillingDialogs").DialogAction;
type Call = { readonly method: string; readonly url: string; readonly body: unknown };
type Reply = { readonly status?: number; readonly data?: unknown; readonly reason?: string };

const act = React.act;
const CAN_ALL = cloudBillingAccess(["platform:billing:manage", "platform:users:create_admin"]);
const ONLY_BILLING = cloudBillingAccess(["platform:billing:manage"]);
const ONLY_ADMIN = cloudBillingAccess(["platform:users:create_admin"]);
const TECHNICAL = /tenant|[a-z]+_[a-z]+|platform:|http/i;

let calls: Call[] = [];
let reply: (call: Call) => Reply = () => ({ status: 599 });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
  calls.push(call);
  const answer = reply(call);
  const status = answer.status ?? 200;
  return new Response(JSON.stringify(status >= 400 ? { error: { code: "ERRO", reason: answer.reason, message: "falha" } } : { data: answer.data }), { status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
const writes = () => calls.filter((call) => call.method !== "GET");
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(node); });
  await settle();
  return { container, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const done: string[] = [];
const openDialog = (dialog: DialogAction, access = CAN_ALL) =>
  mount(React.createElement(CloudBillingDialogs, { dialog, access, model: fixture.fixtureModel(), actions: cloudBillingActions(access), onClose: () => undefined, onDone: () => done.push("releu"), onMonth: () => undefined }));
const byData = (container: MiniDomElement, attribute: string) => elements(container, (el) => el.getAttribute(attribute) !== null)[0];
const button = (container: MiniDomElement, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "botão ausente");
  await act(async () => (propsOf(el).onClick as () => void)());
  await settle();
}
async function type(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
  await settle();
}
const optionsOf = (el: MiniDomElement) => elements(el, (item) => item.localName === "option").map((item) => text(item));

// ---- 1. criar grupo ------------------------------------------------------------------------------------------------
const overview = { data: fixture.tenantPayload(fixture.CURRENT_MONTH) };
const createReply = (answer: Reply) => (call: Call): Reply => (call.method === "GET" && call.url.includes("/platform/billing/overview") ? overview : call.method === "POST" ? answer : { status: 599 });

test("criar grupo: sem a primeira organização nada é enviado; a lista só traz organização sem grupo", async () => {
  calls = [];
  reply = createReply({ status: 201, data: { id: "g3", name: "Grupo Novo", notes: null, memberCount: 1 } });
  const view = await openDialog({ kind: "group-new" });
  try {
    assert.match(text(view.container), /Primeira organização/);
    assert.match(text(view.container), /A primeira conta criada nela vira a gestora do grupo\./);
    const options = optionsOf(byData(view.container, "data-primeira-org")!);
    assert.ok(options.includes("Guincho Exemplo Ltda"));
    assert.ok(!options.some((name) => /Frota Vale|Vale Taubaté/.test(name)), "quem já tem grupo não aparece");
    await type(byData(view.container, "data-nome"), "Grupo Novo");
    await click(button(view.container, "Criar grupo"));
    assert.equal(writes().length, 0);
    assert.match(text(view.container), /Escolha a primeira organização do grupo\./);

    await type(byData(view.container, "data-primeira-org"), "t1");
    done.length = 0;
    await click(button(view.container, "Criar grupo"));
    assert.deepEqual(writes().map((call) => [call.method, call.url, call.body]), [["POST", "/api/v1/platform/billing/economic-groups", { name: "Grupo Novo", notes: null, tenantIds: ["t1"] }]]);
    assert.match(text(view.container), /Grupo “Grupo Novo” criado com Guincho Exemplo Ltda\./);
    assert.deepEqual(done, ["releu"]);
  } finally {
    await view.close();
  }
});

test("criar grupo: cada recusa do servidor vira frase em português", async () => {
  const cases: readonly (readonly [number, string, RegExp])[] = [
    [422, "first_organization_required", /Escolha a primeira organização do grupo\./],
    [422, "group_without_account", /ainda não tem nenhuma conta/],
    [422, "first_account_inactive", /está inativa/],
    [422, "first_account_not_admin", /não é de administrador/],
    [422, "platform_organization", /A organização da plataforma não entra em grupo\./],
    [422, "tenant_in_another_group", /já está em outro grupo/],
    [422, "too_many_members", /500 organizações/],
    [422, "name_invalid", /Digite um nome de 1 a 120 caracteres\./],
    [400, "invalid_tenant_ids", /Escolha a primeira organização do grupo\./],
    [404, "tenant_not_found", /não existe mais/],
    [409, "group_name_exists", /Já existe um grupo com esse nome\./],
    [409, "membership_conflict", /Outra pessoa mudou/],
    [403, "platform_permission_required", /Seu perfil não pode criar grupo nem escolher o gestor/],
    [503, "platform_organization_missing", /cadastro da plataforma está incompleto/],
    [500, "motivo_que_ninguem_previu", /Não foi possível salvar o grupo\. Nada mudou\. Tente de novo\./],
  ];
  for (const [status, reason, message] of cases) {
    reply = createReply({ status, reason });
    const view = await openDialog({ kind: "group-new" });
    try {
      await type(byData(view.container, "data-nome"), "Grupo Novo");
      await type(byData(view.container, "data-primeira-org"), "t1");
      await click(button(view.container, "Criar grupo"));
      const alerts = elements(view.container, (el) => el.getAttribute("role") === "alert").map((el) => text(el)).join(" ");
      assert.match(alerts, message, reason);
      assert.doesNotMatch(alerts, TECHNICAL, reason);
    } finally {
      await view.close();
    }
  }
});

test("criar grupo: lista que não carrega oferece tentar de novo; sem organização livre a janela explica", async () => {
  reply = () => ({ status: 500 });
  let view = await openDialog({ kind: "group-new" });
  try {
    assert.match(text(view.container), /Não foi possível carregar as organizações\./);
    reply = createReply({ status: 201 });
    await click(button(view.container, "Tentar de novo"));
    assert.ok(optionsOf(byData(view.container, "data-primeira-org")!).includes("Guincho Exemplo Ltda"));
  } finally {
    await view.close();
  }
  const payload = fixture.tenantPayload(fixture.CURRENT_MONTH) as { lines: Record<string, unknown>[] };
  reply = () => ({ data: { ...payload, lines: payload.lines.map((line) => ({ ...line, groupId: "g1", groupName: "Grupo Vale" })) } });
  view = await openDialog({ kind: "group-new" });
  try {
    assert.match(text(view.container), /Nenhuma organização sem grupo\./);
  } finally {
    await view.close();
  }
});

test("criar grupo pede as duas permissões: sem uma delas não há botão, janela nem requisição", async () => {
  calls = [];
  for (const access of [ONLY_BILLING, ONLY_ADMIN]) {
    const view = await openDialog({ kind: "group-new" }, access);
    assert.equal(text(view.container), "");
    await view.close();
    assert.deepEqual(await cloudBillingActions(access).createGroup("Grupo X", null, "t1"), { ok: false, reason: "sem_permissao" });
  }
  assert.equal(calls.length, 0);
  assert.doesNotMatch(await groupHtml("g:g1", ONLY_BILLING), /Novo grupo/);
  assert.match(await groupHtml("g:g1", CAN_ALL), /Novo grupo/);
});

// ---- 3 e 4. o gestor no detalhe e a troca -----------------------------------------------------------------------------
async function groupHtml(rowId: string, access = CAN_ALL, failed = false) {
  const ui = { ...state.INITIAL_UI, modo: "group" as const, aberta: rowId };
  const details = fixture.fixtureGroupDetails();
  const model = state.buildCloudBillingView({ data: fixture.fixtureData(), series: fixture.fixtureSeries(), groupDetails: failed ? { ...details, g1: { state: "error" } } : details, ui, currentMonth: fixture.CURRENT_MONTH, today: fixture.TODAY });
  const noop = () => undefined;
  const view = await mount(React.createElement(CloudBillingViewB, { model, access, onTarget: noop, onToggleRow: noop, onClearTarget: noop, onMode: noop, onSearch: noop, onMonth: noop, onAction: noop, onRetrySeries: noop }));
  const html = text(view.container);
  await view.close();
  return html;
}

test("o detalhe do grupo mostra o gestor e a organização dele, 'Em formação' sem gestor, e não inventa quando a leitura falha", async () => {
  assert.match(await groupHtml("g:g1"), /Gestor do grupo\s*Gestora Exemplo · Frota Vale Transportes/);
  assert.deepEqual(mapGroupDetail({ id: "g1", name: "Grupo", members: [], manager: null }).manager, null);
  const details = fixture.GROUP_DETAILS.g1 as { manager: unknown };
  const saved = details.manager;
  details.manager = null;
  try {
    const html = await groupHtml("g:g1");
    assert.match(html, /Gestor do grupo\s*Em formação/);
    assert.match(html, /Definir gestor/);
  } finally {
    details.manager = saved;
  }
  const failed = await groupHtml("g:g1", CAN_ALL, true);
  assert.match(failed, /Não foi possível carregar o gestor\./);
  assert.doesNotMatch(failed, /Em formação/);
});

test("'Trocar gestor' só aparece para quem pode criar administradores", async () => {
  assert.match(await groupHtml("g:g1", ONLY_ADMIN), /Trocar gestor/);
  assert.doesNotMatch(await groupHtml("g:g1", ONLY_BILLING), /Trocar gestor/);
  calls = [];
  const view = await openDialog({ kind: "group-manager", groupId: "g1" }, ONLY_BILLING);
  assert.equal(text(view.container), "");
  await view.close();
  assert.deepEqual(await cloudBillingActions(ONLY_BILLING).changeGroupManager("g1", { organizationId: "t2", userId: "u2", reason: "x" }), { ok: false, reason: "sem_permissao" });
  assert.equal(calls.length, 0);
});

const PEOPLE = [
  { id: "u2", name: "Pessoa Dois", email: "dois@example.invalid", roleLabel: "Administrador · Financeiro", status: "active" },
  { id: "u3", name: "Pessoa Três", email: "tres@example.invalid", roleLabel: "Operador", status: "active" },
  { id: "u4", name: "Pessoa Quatro", email: "quatro@example.invalid", roleLabel: "Administrador", status: "inactive" },
];
const managerReply = (answer: Reply, people: Reply = { data: { id: "t2", name: "Frota Vale Transportes", status: "active", modules: [], users: PEOPLE, subscription: null } }) => (call: Call): Reply =>
  call.method === "POST" ? answer : call.url.endsWith("/economic-groups/g1") ? { data: fixture.GROUP_DETAILS.g1 } : call.url.endsWith("/platform/tenants/t2/detail") ? people : { status: 599 };

test("trocar gestor: escolhe organização do grupo, administrador ativo e motivo; um POST com o corpo exato", async () => {
  calls = [];
  reply = managerReply({ status: 201, data: { managerId: "m1", grantedAt: "2026-11-14T12:00:00.000Z", accounts: [{ organizationId: "t2", organizationName: "Frota Vale Transportes", userId: "u2", userName: "Pessoa Dois" }] } });
  const view = await openDialog({ kind: "group-manager", groupId: "g1" });
  try {
    assert.match(text(view.container), /Gestora Exemplo/);
    const organizations = optionsOf(byData(view.container, "data-gestor-org")!);
    assert.ok(organizations.includes("Frota Vale Transportes"));
    assert.ok(!organizations.includes("Reboque Rápido Norte"), "quem só entra depois não escolhe gestor hoje");
    await click(button(view.container, "Trocar gestor"));
    assert.match(text(view.container), /Escolha a organização\./);
    await type(byData(view.container, "data-gestor-org"), "t2");
    const people = optionsOf(byData(view.container, "data-gestor-pessoa")!).join("|");
    assert.match(people, /Pessoa Dois/);
    assert.doesNotMatch(people, /Pessoa Três|Pessoa Quatro/, "só administrador ativo");
    await type(byData(view.container, "data-gestor-pessoa"), "u2");
    await type(byData(view.container, "data-gestor-motivo"), "   ");
    await click(button(view.container, "Trocar gestor"));
    assert.match(text(view.container), /Escreva o motivo da troca\./);
    assert.equal(writes().length, 0);
    await type(byData(view.container, "data-gestor-motivo"), "  Saiu da empresa ");
    done.length = 0;
    await click(button(view.container, "Trocar gestor"));
    assert.deepEqual(writes().map((call) => [call.method, call.url, call.body]), [["POST", "/api/v1/platform/billing/economic-groups/g1/managers", { organizationId: "t2", userId: "u2", reason: "Saiu da empresa" }]]);
    assert.match(text(view.container), /Pessoa Dois é quem gere o grupo agora\./);
    assert.deepEqual(done, ["releu"]);
  } finally {
    await view.close();
  }
});

test("trocar gestor: cada recusa do servidor vira frase em português", async () => {
  const cases: readonly (readonly [number, string, RegExp])[] = [
    [422, "invalid_group_manager_body", /Confira a organização, a pessoa e o motivo\./],
    [409, "already_group_manager", /já é quem gere o grupo/],
    [409, "group_manager_origin_invalid", /precisa ser administradora da organização inteira/],
    [409, "group_manager_origin_ambiguous", /mais de um gestor/],
    [404, "group_not_found", /O grupo não existe mais\./],
    [403, "platform_permission_required", /Seu perfil não pode criar grupo nem escolher o gestor/],
    [403, "platform_actor_required", /Entre de novo/],
    [503, "platform_organization_missing", /cadastro da plataforma está incompleto/],
    [500, "motivo_que_ninguem_previu", /Não foi possível trocar o gestor\. Nada mudou\. Tente de novo\./],
  ];
  for (const [status, reason, message] of cases) {
    reply = managerReply({ status, reason });
    const view = await openDialog({ kind: "group-manager", groupId: "g1" });
    try {
      await type(byData(view.container, "data-gestor-org"), "t2");
      await type(byData(view.container, "data-gestor-pessoa"), "u2");
      await type(byData(view.container, "data-gestor-motivo"), "Saiu da empresa");
      await click(button(view.container, "Trocar gestor"));
      const alerts = elements(view.container, (el) => el.getAttribute("role") === "alert").map((el) => text(el)).join(" ");
      assert.match(alerts, message, reason);
      assert.doesNotMatch(alerts, TECHNICAL, reason);
    } finally {
      await view.close();
    }
  }
});

test("trocar gestor: sem permissão de leitura, sem administrador ativo ou sem identificação das pessoas, a janela diz e nada é enviado", async () => {
  const detail = (users: unknown[]): Reply => ({ data: { id: "t2", name: "Frota Vale Transportes", status: "active", modules: [], users, subscription: null } });
  const cases: readonly (readonly [Reply, RegExp])[] = [
    [{ status: 403, reason: "forbidden" }, /Seu perfil não consulta as pessoas desta organização\./],
    [{ status: 500 }, /Não foi possível carregar as pessoas\./],
    [detail([PEOPLE[1], PEOPLE[2]]), /não tem administrador ativo/],
    [detail(PEOPLE.map(({ id: _id, ...person }) => person)), /ainda não podem ser escolhidas por esta tela/],
  ];
  calls = [];
  for (const [people, message] of cases) {
    reply = managerReply({ status: 201 }, people);
    const view = await openDialog({ kind: "group-manager", groupId: "g1" });
    try {
      await type(byData(view.container, "data-gestor-org"), "t2");
      assert.match(text(view.container), message);
      await type(byData(view.container, "data-gestor-motivo"), "Saiu da empresa");
      await click(button(view.container, "Trocar gestor"));
    } finally {
      await view.close();
    }
  }
  assert.equal(writes().length, 0);
});

// ---- 2. console: organização nova com grupo novo ---------------------------------------------------------------------
const GROUPS = [{ id: "group-1", name: "Grupo Norte", memberCount: 2 }];
const step = (status: "done" | "skipped" | "failed", reason?: string) => ({ status, ...(reason ? { reason } : {}) });
const provisioning = (group = step("done"), admin = step("done")) => ({ group, costCenter: step("done"), profile: step("skipped"), subscription: step("skipped"), admin });
const consoleDialog = (permissions: readonly string[] = ["platform:users:create_admin"]) =>
  mount(React.createElement(NewOrganizationDialog, { onClose: () => undefined, onCreated: () => undefined, groups: GROUPS, plans: [], permissions }));
const radio = (container: MiniDomElement, label: string) => {
  const owner = elements(container, (el) => el.localName === "label" && text(el) === label)[0];
  return owner ? elements(owner, (el) => el.localName === "input")[0] : undefined;
};
const input = (container: MiniDomElement, label: string) => {
  const owner = elements(container, (el) => el.localName === "label" && text(el).startsWith(label))[0];
  return owner ? elements(owner, (el) => el.localName === "input")[0] : undefined;
};
async function fillNewGroup(container: MiniDomElement) {
  await act(async () => (propsOf(radio(container, "Novo grupo")!).onChange as () => void)());
  await type(input(container, "Nome do novo grupo"), "Grupo Novo");
  await click(button(container, "Continuar"));
  await type(input(container, "Nome da organização"), "Matriz Nova");
  await click(button(container, "Continuar"));
  await click(button(container, "Continuar"));
}

test("console: a primeira conta é obrigatória no grupo novo e no existente, com a mensagem no campo", async () => {
  calls = [];
  reply = (call) => (call.method === "POST" ? { status: 201, data: { organization: ORGANIZATION_A, provisioning: provisioning() } } : { data: ORGANIZATION_A });
  const fillExisting = async (container: MiniDomElement) => {
    await type(elements(container, (el) => el.localName === "select")[0], "group-1");
    await click(button(container, "Continuar"));
    await type(input(container, "Nome da organização"), "Filial Nova");
    await click(button(container, "Continuar"));
    await click(button(container, "Continuar"));
  };
  const cases: readonly (readonly [(container: MiniDomElement) => Promise<void>, RegExp, unknown, readonly string[]])[] = [
    [fillNewGroup, /Obrigatório em grupo novo.*vira a gestora do grupo/, { name: "Matriz Nova", group: { name: "Grupo Novo" } }, ["platform:users:create_admin"]],
    // Grupo existente não exige `create_admin` no servidor: quem não a tem também informa a primeira conta.
    [fillExisting, /Obrigatório: esta é a primeira conta da organização/, { name: "Filial Nova", group: { id: "group-1" } }, []],
  ];
  for (const [fill, explanation, organization, permissions] of cases) {
    calls = [];
    const view = await consoleDialog(permissions);
    try {
      await fill(view.container);
      const body = text(view.container);
      assert.match(body, explanation);
      assert.doesNotMatch(body, /pode ser criado depois|Criar já com o perfil/);
      assert.equal(elements(view.container, (el) => el.localName === "input" && el.getAttribute("type") === "checkbox").length, 0);
      assert.doesNotMatch(body, /Informe o nome do administrador\./);
      await click(button(view.container, "Criar organização"));
      assert.equal(writes().length, 0);
      assert.match(text(view.container), /Informe o nome do administrador\./);
      assert.match(text(view.container), /Informe o e-mail do administrador\./);
      await type(input(view.container, "Nome"), "Pessoa Um");
      await type(input(view.container, "E-mail"), "um@");
      await click(button(view.container, "Criar organização"));
      assert.equal(writes().length, 0);
      assert.match(text(view.container), /Digite um e-mail válido\./);
      await type(input(view.container, "E-mail"), "um@example.invalid");
      await click(button(view.container, "Criar organização"));
      assert.deepEqual(writes().map((call) => call.body), [{ ...(organization as object), admin: { name: "Pessoa Um", email: "um@example.invalid" } }]);
    } finally {
      await view.close();
    }
  }
});

test("console: sem poder criar administradores, o grupo novo não é oferecido e a tela diz por quê", async () => {
  const view = await consoleDialog([]);
  try {
    assert.equal(radio(view.container, "Novo grupo"), undefined);
    assert.match(text(view.container), /Seu perfil não pode criar grupo novo\. Use um grupo existente\./);
  } finally {
    await view.close();
  }
});

test("console: cada recusa vira frase em português e volta à etapa do campo", async () => {
  const cases: readonly (readonly [number, string | undefined, RegExp, string])[] = [
    [409, "group_name_exists", /Já existe um grupo com esse nome\./, "Etapa 1 de 4"],
    [409, "organization_name_conflict", /Já existe uma organização com esse nome dentro do grupo escolhido\./, "Etapa 2 de 4"],
    [422, "first_account_required", /Informe o nome e o e-mail do primeiro administrador da organização\./, "Etapa 4 de 4"],
    [403, "platform_permission_required", /Seu perfil não pode criar grupo nem escolher o gestor/, "Etapa 1 de 4"],
    [400, "invalid_field", /Confira os nomes e o e-mail do administrador\./, "Etapa 4 de 4"],
    [500, undefined, /Não foi possível criar a organização\./, "Etapa 4 de 4"],
  ];
  for (const [status, reason, message, current] of cases) {
    reply = () => ({ status, reason });
    const view = await consoleDialog();
    try {
      await fillNewGroup(view.container);
      await type(input(view.container, "Nome"), "Pessoa Um");
      await type(input(view.container, "E-mail"), "um@example.invalid");
      await click(button(view.container, "Criar organização"));
      const alerts = elements(view.container, (el) => el.getAttribute("role") === "alert").map((el) => text(el)).join(" ");
      assert.match(alerts, message, String(reason));
      assert.doesNotMatch(alerts, TECHNICAL, String(reason));
      assert.match(text(elements(view.container, (el) => el.getAttribute("aria-current") === "step")[0]!), new RegExp(current), String(reason));
    } finally {
      await view.close();
    }
  }
});

test("console: organização criada com o grupo recusado diz o motivo e o que fazer", async () => {
  reply = () => ({ data: ORGANIZATION_A });
  for (const [reason, message] of [["first_account_required", /administrador não pôde ser criado/], ["group_name_exists", /Já existe um grupo com esse nome\./], ["step_failed", /O grupo não foi criado\./]] as const) {
    const view = await mount(React.createElement(NewOrganizationResultView, { result: { organization: ORGANIZATION_A, provisioning: provisioning(step("failed", reason), step("failed", reason)) }, onClose: () => undefined }));
    try {
      const alerts = elements(view.container, (el) => el.getAttribute("role") === "alert").map((el) => text(el)).join(" ");
      assert.match(alerts, message, reason);
      assert.match(alerts, /A organização ficou sem grupo\./);
      assert.doesNotMatch(alerts, TECHNICAL);
    } finally {
      await view.close();
    }
  }
});
