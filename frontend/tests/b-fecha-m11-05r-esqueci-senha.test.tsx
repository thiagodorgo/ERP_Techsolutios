import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FECHA-M11-05R (F2) — a tela "Esqueci minha senha" do login, montada DE VERDADE (App real num MemoryRouter, DOM
// mínimo, backend dublado pelo contrato). O mesmo arnês do `marca-login-live.test.tsx`.
//   T-06 · CA-06 — o botão abre o formulário de e-mail; "Enviar link" faz UMA chamada com só o e-mail; o recado
//                 uniforme aparece com role="status"; "Voltar ao login" volta; entrega desligada diz a verdade; erro
//                 de rede mostra o texto fixo.
// Vermelho-controle: sem o bloco o botão só abria o recado estático e não chamava a rota. Mutação M-06: o caminho da
// rota no adaptador.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { App } = await import("../src/App");
const {
  PASSWORD_RECOVERY_DELIVERY_OFF_NOTICE,
  PASSWORD_RECOVERY_SENT_NOTICE,
} = await import("../src/modules/auth/auth.adapter");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act?: ActFn }).act as ActFn;
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  }
};

const EMAIL = "marina.costa@techsolutions.example";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { readonly key: string; readonly body: unknown };
let calls: Call[] = [];

function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const route = routes[key];
    if (route) return route();
    return json(200, { data: [] });
  }) as typeof fetch;
}

const byId = (root: MiniDomNode, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
const buttonNamed = (root: MiniDomNode, name: string) =>
  elements(root, (el) => el.localName === "button" && text(el).trim() === name)[0];

async function click(button: MiniDomElement | undefined) {
  assert.ok(button, "botão ausente");
  await act(() => {
    button.click();
  });
  await settle();
}

async function typeInto(input: MiniDomElement | undefined, value: string) {
  assert.ok(input, "campo ausente");
  await act(() => {
    (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } });
  });
  await settle();
}

async function submitForm(root: MiniDomNode) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário ausente");
  await act(() => {
    (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}

async function withLogin(run: (app: { container: MiniDomElement }) => Promise<void>) {
  consoleErrors.length = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => {
      root.render(h(MemoryRouter, { initialEntries: ["/login"] }, h(App)) as never);
    });
    await settle();
    await run({ container });
    assert.deepEqual(consoleErrors.splice(0), [], "nenhum console.error do React durante o caso");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    dom.storage.clear();
  }
}

const recoveryCall = () => calls.filter((call) => call.key === "POST /auth/password-recovery/request");

test("T-06 · CA-06: Enviar link faz UMA chamada só com o e-mail e mostra o recado uniforme", async () => {
  stubFetch({
    "POST /auth/password-recovery/request": () =>
      json(202, { data: { accepted: true, delivery_enabled: true, message: "If the account is eligible, recovery instructions will be sent." } }),
  });
  await withLogin(async (app) => {
    await click(buttonNamed(app.container, "Esqueci minha senha"));
    const emailField = byId(app.container, "recuperar-email");
    assert.ok(emailField, "o formulário de e-mail abre");
    await typeInto(emailField, EMAIL);
    assert.ok(buttonNamed(app.container, "Enviar link"));
    await submitForm(app.container);
    await settle();

    const sent = recoveryCall();
    assert.equal(sent.length, 1, "T-06: UMA chamada de recuperação");
    assert.deepEqual(sent[0].body, { email: EMAIL }, "T-06: o corpo leva SÓ o e-mail, sem organização");

    const recados = elements(app.container, (el) => el.getAttribute("role") === "status");
    assert.equal(recados.length, 1, "T-06: o recado aparece com role=status");
    assert.equal(text(recados[0]), PASSWORD_RECOVERY_SENT_NOTICE, "T-06: recado uniforme (entrega ligada)");
    assert.ok(recados[0].getAttribute("class")!.includes("ps-login__faixa--ok"), "T-06: com a entrega ligada o recado é verde de sucesso");
    const subtituloEnviado = elements(app.container, (el) => el.getAttribute("class") === "ps-login__sub")[0];
    assert.equal(text(subtituloEnviado), "Confira a sua caixa de entrada", "T-06: depois de enviar com a entrega ligada, o subtítulo aponta para a caixa de entrada");

    assert.ok(buttonNamed(app.container, "Voltar ao login"), "o botão 'Voltar ao login' aparece");
    await click(buttonNamed(app.container, "Voltar ao login"));
    assert.ok(byId(app.container, "login-email"), "voltou ao formulário de entrar");
  });
});

test("T-06b · item 4: com a entrega desligada o recado diz a verdade, sem mandar esperar um e-mail", async () => {
  stubFetch({
    "POST /auth/password-recovery/request": () =>
      json(202, { data: { accepted: true, delivery_enabled: false, message: "If the account is eligible, recovery instructions will be sent." } }),
  });
  await withLogin(async (app) => {
    await click(buttonNamed(app.container, "Esqueci minha senha"));
    await typeInto(byId(app.container, "recuperar-email"), EMAIL);
    assert.ok(buttonNamed(app.container, "Enviar link"));
    await submitForm(app.container);
    await settle();

    assert.equal(recoveryCall().length, 1, "uma chamada mesmo com a entrega desligada");
    const recados = elements(app.container, (el) => el.getAttribute("role") === "status");
    assert.equal(recados.length, 1, "o recado aparece");
    assert.equal(text(recados[0]), PASSWORD_RECOVERY_DELIVERY_OFF_NOTICE, "recado diz a verdade: e-mail não disponível");
    assert.ok(recados[0].getAttribute("class")!.includes("ps-login__faixa--aviso"), "o recado usa o tom de atenção do sistema, não o verde");
    assert.ok(!recados[0].getAttribute("class")!.includes("ps-login__faixa--ok"), "o recado NÃO é verde de sucesso");
    const subtitulo = elements(app.container, (el) => el.getAttribute("class") === "ps-login__sub")[0];
    assert.ok(subtitulo, "o subtítulo existe");
    assert.equal(text(subtitulo), "Peça ao administrador a redefinição do seu acesso", "o subtítulo não promete um link que não vem");
  });
});

test("T-06c · erro de rede (a chamada falha de verdade) mostra o texto fixo", async () => {
  // A chamada REJEITA (falha de rede), não é uma resposta 500: o tratamento do usuário é o mesmo texto fixo.
  stubFetch({
    "POST /auth/password-recovery/request": () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await withLogin(async (app) => {
    await click(buttonNamed(app.container, "Esqueci minha senha"));
    await typeInto(byId(app.container, "recuperar-email"), EMAIL);
    assert.ok(buttonNamed(app.container, "Enviar link"));
    await submitForm(app.container);
    await settle();

    assert.equal(recoveryCall().length, 1);
    const alerts = elements(app.container, (el) => el.getAttribute("role") === "alert");
    assert.equal(alerts.length, 1, "uma faixa de erro");
    assert.equal(text(alerts[0]), "Não foi possível enviar agora. Tente novamente.");
    assert.equal(elements(app.container, (el) => el.getAttribute("role") === "status").length, 0, "nenhum recado de sucesso");
    assert.ok(byId(app.container, "recuperar-email"), "o formulário continua na tela");
  });
});

test("T-06d · resposta 500 também mostra o texto fixo", async () => {
  stubFetch({
    "POST /auth/password-recovery/request": () => json(500, { error: { code: "X", reason: "x" } }),
  });
  await withLogin(async (app) => {
    await click(buttonNamed(app.container, "Esqueci minha senha"));
    await typeInto(byId(app.container, "recuperar-email"), EMAIL);
    assert.ok(buttonNamed(app.container, "Enviar link"));
    await submitForm(app.container);
    await settle();

    assert.equal(recoveryCall().length, 1);
    const alerts = elements(app.container, (el) => el.getAttribute("role") === "alert");
    assert.equal(alerts.length, 1, "uma faixa de erro");
    assert.equal(text(alerts[0]), "Não foi possível enviar agora. Tente novamente.");
    assert.equal(elements(app.container, (el) => el.getAttribute("role") === "status").length, 0, "nenhum recado de sucesso");
    assert.ok(byId(app.container, "recuperar-email"), "o formulário continua na tela");
  });
});