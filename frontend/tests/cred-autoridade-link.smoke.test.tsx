import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-CRED-AUTORIDADE-LINK — T-16, T-17 e T-18 (CA-10): a tela "Credenciais da autoridade" MONTADA, com um servidor de mentira
// que segue o contrato `authority_credential_access_link@2026-12-26.b-cred-autoridade-link`. Dados sintéticos.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthorityCredentialsPage } = await import("../src/modules/registry/authority-credentials/pages/AuthorityCredentialsPage");

type Json = Record<string, unknown>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const YARD = "22222222-2222-4222-8222-222222222221";
const credential = (id: string, agentName: string, extra: Json = {}): Json => ({
  id, authorityName: "Órgão sintético", username: `usuario-${id}`, agentName, status: "ACTIVE", canUploadPhotos: false,
  authorityUnitId: "unidade-1", authorityUnitName: "Unidade 1", authorityUnitYard: { name: "Pátio Norte", active: true },
  agentPhone: "+5511988887777", agentEmail: `${id}@exemplo.invalid`, accessStatus: "PASSWORD_SET", accessLinkExpiresAt: null,
  createdAt: "2026-12-23T12:00:00.000Z", updatedAt: "2026-12-23T12:00:00.000Z", ...extra,
});
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => () => reply(status, { error: { code: "X", reason, message: "texto do servidor" } });

let pendingList: Promise<Response> | undefined;
let credentials: Json[] = [];
let answers: (() => Response)[] = [];
let posts: { path: string; body: unknown }[] = [];
let reads: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
  if (init?.method === "POST") {
    posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return answers.shift()!();
  }
  reads.push(path);
  if (path === "/authority-credentials") return pendingList ?? reply(200, { data: credentials });
  if (path === "/yards") return reply(200, { items: [{ id: YARD, name: "Pátio Norte", address: "Rua Sintética", active: true }], pagination: { limit: 100, offset: 0, total: 1 } });
  return reply(200, { data: [] });
}) as typeof fetch;

async function mount(permissions = ["authority_credentials:manage", "yard:read"]) {
  posts = []; reads = [];
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["tenant_admin"], permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Administração", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(<MemoryRouter><AuthProvider><TenantProvider><PermissionProvider><AuthorityCredentialsPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
  });
  await settle();
  return async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
}

const body = () => dom.doc.body as MiniDomElement;
const find = (match: (el: MiniDomElement) => boolean) => elements(body(), match)[0];
const one = (match: (el: MiniDomElement) => boolean, what: string) => {
  const found = find(match);
  assert.ok(found, `${what} na tela: ${text(body())}`);
  return found;
};
const isButton = (label: string) => (el: MiniDomElement) => el.localName === "button" && text(el).trim() === label;
const button = (label: string) => one(isButton(label), `botão ${label}`);
const card = (label: string) => one((el) => el.localName === "button" && el.getAttribute("aria-label") === label, `bloco ${label}`);
const says = (phrase: string) => assert.ok(text(body()).includes(phrase), `esperava "${phrase}" em: ${text(body())}`);
const silent = (phrase: string) => assert.ok(!text(body()).includes(phrase), `"${phrase}" não devia aparecer`);
const click = async (el: MiniDomElement) => {
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
};
const openRow = (agent: string) => click(one((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function" && text(el).includes(agent), `linha de ${agent}`));
const type = (id: string, value: string) => act(async () => (propsOf(one((el) => el.getAttribute("id") === id, id)).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
const submit = async () => {
  await act(async () => (propsOf(one((el) => el.localName === "form", "formulário")).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const REQUIRED = {
  "credential-authority-name": "Órgão novo", "credential-unit-name": "1ª Companhia", "credential-yard": YARD,
  "credential-agent-phone": "(11) 98888-7777", "credential-agent-email": "agente@exemplo.invalid", "credential-username": "agente.novo",
};

test("CRED-LINK-16 modal tem os obrigatórios, sem campo de senha, e o Pátio vem da lista do servidor", async () => {
  credentials = [];
  const unmount = await mount();
  assert.ok(!reads.includes("/authority-units"), "a tela não lê mais a lista de unidades");
  await click(button("Nova credencial"));
  for (const label of ["Órgão *", "Unidade *", "Pátio *", "Telefone *", "E-mail *", "Usuário *"]) says(label);
  says("O agente recebe por e-mail um link para criar a própria senha. O link vale 24 horas e uma vez só.");
  assert.equal(find((el) => el.localName === "input" && el.getAttribute("type") === "password"), undefined, "sem campo de senha");
  const select = one((el) => el.getAttribute("id") === "credential-yard", "lista de pátios");
  assert.deepEqual(elements(select, (el) => el.localName === "option").map(text), ["Escolha o pátio", "Pátio Norte"]);

  // Um obrigatório de cada vez em branco: o botão fica travado e o envio não sai.
  for (const [id, value] of Object.entries(REQUIRED)) await type(id, value);
  for (const [id, value] of Object.entries(REQUIRED)) {
    await type(id, "");
    assert.equal(propsOf(button("Cadastrar credencial")).disabled, true, `liberou sem ${id}`);
    await submit();
    assert.deepEqual(posts, [], `enviou sem ${id}`);
    await type(id, value);
  }
  assert.equal(propsOf(button("Cadastrar credencial")).disabled, false);

  // Recusa do servidor: a janela fica, com a frase da tela e o que foi digitado.
  for (const [status, reason, phrase] of [
    [409, "duplicate_username", "Este usuário já está em uso."],
    [409, "authority_unit_yard_conflict", "Esta unidade já é atendida por outro pátio."],
    [403, "authority_unit_create_forbidden", "seu perfil não pode criá-la"],
    [400, "agent_phone_invalid", "O telefone não é válido."],
  ] as const) {
    answers = [refusal(status, reason)];
    await submit();
    says(phrase);
    silent("texto do servidor");
    assert.equal(propsOf(one((el) => el.getAttribute("id") === "credential-unit-name", "unidade")).value, "1ª Companhia");
  }

  const created = credential("novo", "Agente novo", { accessStatus: "AWAITING_SEND", agentEmail: "agente@exemplo.invalid" });
  answers = [() => { credentials = [created]; return reply(201, { data: created }); }];
  posts = [];
  await submit();
  assert.deepEqual(posts, [{ path: "/authority-credentials", body: {
    authority_name: "Órgão novo", authority_unit_name: "1ª Companhia", yard_id: YARD, agent_phone: "(11) 98888-7777",
    agent_email: "agente@exemplo.invalid", username: "agente.novo", can_upload_photos: false,
  } }]);
  assert.equal(find((el) => el.localName === "form"), undefined, "gravou: a janela fecha");
  says("Credencial cadastrada");
  says("Aguardando envio: o e-mail para agente@exemplo.invalid ainda não saiu.");
  await unmount();
});

test("CRED-LINK-17 Aguardando envio com Reenviar link; 503 mantém o estado e relê; Enviar link de nova senha no lugar de Trocar senha", async () => {
  const future = new Date(Date.now() + 3_600_000).toISOString();
  credentials = [
    credential("c1", "Aguarda", { accessStatus: "AWAITING_SEND" }),
    credential("c2", "Recebeu", { accessStatus: "LINK_SENT", accessLinkExpiresAt: future }),
    credential("c3", "Venceu", { accessStatus: "LINK_SENT" }),
    credential("c4", "Criou"),
    credential("c5", "Suspensa", { status: "SUSPENDED", accessStatus: "AWAITING_SEND" }),
    credential("c6", "Revogada", { status: "REVOKED", accessStatus: "AWAITING_SEND" }),
  ];
  const unmount = await mount();
  for (const label of ["Link enviado", "Link vencido", "Senha criada"]) says(label);
  assert.match(text(card("Aguardando envio")), /^1Aguardando envio/, "só a credencial em uso conta");

  await openRow("Venceu");
  button("Reenviar link");
  await openRow("Criou");
  button("Enviar link de nova senha");
  silent("Trocar senha");
  for (const agent of ["Suspensa", "Revogada"]) {
    await openRow(agent);
    for (const label of ["Reenviar link", "Enviar link de nova senha"]) assert.equal(find(isButton(label)), undefined, `${label} em ${agent}`);
  }

  await click(card("Aguardando envio"));
  says("1 registro(s)");
  await openRow("Aguarda");
  answers = [refusal(503, "delivery_unavailable")];
  reads = [];
  await click(button("Reenviar link"));
  assert.deepEqual(posts, [{ path: "/authority-credentials/c1/access-link", body: undefined }]);
  says("O e-mail não foi enviado: o envio está desligado ou fora do ar. Nada mudou na credencial.");
  silent("texto do servidor");
  silent("Link enviado para");
  assert.deepEqual(reads, ["/authority-credentials"], "releu a lista");
  assert.match(text(card("Aguardando envio")), /^1/, "continua aguardando");

  answers = [refusal(429, "delivery_rate_limited")];
  await click(button("Reenviar link"));
  says("O limite de envios do link foi atingido e o e-mail não foi enviado.");
  says("Tente de novo daqui a 20 minutos.");

  const sent = { ...credentials[0]!, accessStatus: "LINK_SENT", accessLinkExpiresAt: future };
  answers = [() => { credentials = [sent, ...credentials.slice(1)]; return reply(200, { data: sent }); }];
  await click(button("Reenviar link"));
  says("Link enviado para c1@exemplo.invalid. Ele vale 24 horas e uma vez só.");
  silent("O e-mail não foi enviado");
  assert.match(text(card("Aguardando envio")), /^0/);
  await unmount();
});

test("CRED-LINK-18 credencial antiga sem telefone e e-mail mostra traço e pede e-mail para enviar o link", async () => {
  credentials = [credential("c1", "Antiga", { agentPhone: null, agentEmail: null }), credential("c2", "Atual")];
  const unmount = await mount();
  await openRow("Antiga");
  for (const label of ["Telefone", "E-mail"]) {
    assert.equal(text(one((el) => (el.getAttribute("class") ?? "") === "pat-ab-detail-field" && text(el).startsWith(label), label)), `${label}—`);
  }
  says("Para enviar o link é preciso o e-mail do agente");
  assert.equal(find(isButton("Enviar link de nova senha")), undefined);
  await openRow("Atual");
  says("(11) 98888-7777");
  silent("Para enviar o link é preciso o e-mail do agente");
  button("Enviar link de nova senha");
  await unmount();
});

test("foto: gestor liga e desliga e sem gestão o interruptor não aparece", async () => {
  credentials = [credential("foto1", "Agente foto")];
  const unmount = await mount();
  await openRow("Agente foto");
  const toggle = () => one((el) => el.localName === "input" && el.getAttribute("role") === "switch", "interruptor de foto");
  assert.equal(propsOf(toggle()).checked, false);
  for (const next of [true, false]) {
    answers = [() => { credentials = [credential("foto1", "Agente foto", { canUploadPhotos: next })]; return reply(200, { data: credentials[0] }); }];
    await act(async () => (propsOf(toggle()).onChange as () => void)());
    await settle();
    assert.equal(propsOf(toggle()).checked, next);
  }
  assert.deepEqual(posts, [
    { path: "/authority-credentials/foto1/photo-upload", body: { can_upload_photos: true } },
    { path: "/authority-credentials/foto1/photo-upload", body: { can_upload_photos: false } },
  ]);
  await unmount();
  const denied = await mount(["yard:read"]);
  assert.equal(find((el) => el.localName === "input" && el.getAttribute("role") === "switch"), undefined);
  assert.ok(!reads.includes("/authority-credentials"));
  await denied();
});

test("A-15 / M-02B-02 / M-02B-A15 situação ACTIVE/SUSPENDED/REVOKED na lista, filtros de KPI e bloqueio sem gestão", async () => {
  credentials = [
    credential("a-1", "Agente Ativo", { status: "ACTIVE" }),
    credential("s-1", "Agente Suspenso", { status: "SUSPENDED" }),
    credential("r-1", "Agente Revogado", { status: "REVOKED" }),
  ];
  const unmount = await mount();
  try {
    const rowOf = (agent: string) => one((el) => el.localName === "tr" && typeof propsOf(el).onClick === "function" && text(el).includes(agent), `linha de ${agent}`);
    assert.match(text(rowOf("Agente Ativo")), /Ativa/);
    assert.doesNotMatch(text(rowOf("Agente Ativo")), /Suspensa|Revogada/);
    assert.match(text(rowOf("Agente Suspenso")), /Suspensa/);
    assert.doesNotMatch(text(rowOf("Agente Suspenso")), /Ativa|Revogada/);
    assert.match(text(rowOf("Agente Revogado")), /Revogada/);

    await openRow("Agente Ativo");
    button("Suspender");
    button("Revogar");
    silent("Reativar");
    await openRow("Agente Suspenso");
    button("Reativar");
    button("Revogar");
    silent("Suspender");
    await openRow("Agente Revogado");
    says("Revogada definitivamente");
    silent("Reativar");
    assert.equal(find(isButton("Revogar")), undefined);

    await click(card("Suspensas"));
    says("1 registro(s)");
    says("Agente Suspenso");
    silent("Agente Ativo");
    silent("Agente Revogado");

    await click(card("Ativas"));
    says("1 registro(s)");
    says("Agente Ativo");
    silent("Agente Suspenso");

    await click(card("Revogadas"));
    says("1 registro(s)");
    says("Agente Revogado");
    silent("Agente Ativo");
  } finally {
    await unmount();
  }

  const denied = await mount(["yard:read"]);
  try {
    says("Acesso não permitido");
    assert.equal(find(isButton("Nova credencial")), undefined, "sem authority_credentials:manage o botão Nova credencial some");
    assert.equal(reads.includes("/authority-credentials"), false, "sem permissão não consulta credenciais");
  } finally {
    await denied();
  }
});

test("T-02B-01 carregamento, erro, nova tentativa, lista vazia e paginação", async () => {
  let resolveList!: (response: Response) => void;
  pendingList = new Promise<Response>((resolve) => { resolveList = resolve; });
  credentials = [];
  const close = await mount();
  try {
    says("Carregando");
    await act(async () => {
      resolveList(reply(503, { error: { code: "UNAVAILABLE", message: "Indisponível" } }));
      await pendingList;
    });
    await settle();
    says("Não foi possível carregar as credenciais");
    silent("Nenhuma credencial cadastrada");
    pendingList = undefined;
    await click(button("Tentar novamente"));
    says("Nenhuma credencial cadastrada");
    assert.equal(reads.filter((path) => path === "/authority-credentials").length, 2);
  } finally {
    pendingList = undefined;
    await close();
  }

  credentials = Array.from({ length: 151 }, (_, index) => credential(String(index), "Pessoa " + String(index).padStart(3, "0")));
  const closeList = await mount();
  try {
    says("Pessoa 000");
    silent("Pessoa 150");
    await click(one((el) => el.getAttribute("aria-label") === "Próxima página", "avançar"));
    silent("Pessoa 000");
    await click(one((el) => el.getAttribute("aria-label") === "Página anterior", "voltar"));
    says("Pessoa 000");
  } finally {
    await closeList();
  }
});
