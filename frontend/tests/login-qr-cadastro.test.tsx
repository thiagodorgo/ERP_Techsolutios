import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { elements, installMiniDom, MiniDomNode, propsOf, serialize, text, type MiniDomElement } from "./helpers/mini-dom";
import { decodeQr, modulesFromPath } from "./helpers/qr-decode";

// D-DONO-2812-QR-NO-MFA — o cadastro do segundo fator no login, montado de verdade no DOM mínimo. A chave é falsa.
//   T-Q1 o QR code, LIDO de volta, é igual ao endereço que o servidor mandou, preto no branco e com margem de 4 módulos;
//   T-Q2 a chave só aparece quando a pessoa pede, em grupos de 4, e o Copiar leva a chave sem espaços;
//   T-Q3 o campo aceita só números, no máximo 6, e colar "123 456" funciona;
//   T-Q4 vencida, a tela explica como recomeçar; o aviso do servidor tem o mesmo efeito; envio em andamento não é cortado;
//   T-Q5 código errado diz o que conferir e limpa o campo;
//   T-Q6 os códigos de recuperação: Copiar e Baixar em texto, e só entra quem marcou que guardou;
//   T-Q7 no login inteiro, o prazo e o motivo da recusa chegam à tela do cadastro;
//   T-Q8 a chave sai também do ESTADO da página ao vencer, ao voltar e ao passar para os códigos de recuperação;
//   T-Q9 o atalho do celular leva exatamente o endereço do servidor, só enquanto a etapa vale, e a chave não chega à URL
//        da página nem ao armazenamento;
//   T-Q10 o botão da alternativa anuncia se está aberta e vem antes do Copiar na ordem do Tab.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { SecondFactorEnrollmentStep } = await import("../src/pages/login/SecondFactorEnrollmentStep");
const { LoginPage } = await import("../src/pages/LoginPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
};

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const URI = `otpauth://totp/ERP%20Techsolutions%3Apessoa%40empresa.example?secret=${SECRET}&issuer=ERP%20Techsolutions&digits=6&period=30`;
const CODES = Array.from({ length: 10 }, (_, index) => `FA15A-${index}0000-FA15A-0000${index}`);

const CONFIRMED = {
  authenticated: true, access_token: "a", refresh_token: "b", token_type: "Bearer", session_id: "s", must_change_password: false,
  refresh_expires_at: "2026-12-29T00:00:00Z", expires_in: 900,
  user: { id: "u", tenant_id: "t", email: "pessoa@empresa.example", name: "Pessoa", status: "active" },
  tenant: { id: "t", name: "Org", status: "active" }, roles: [{ id: "r", key: "manager", name: "P" }], permissions: ["dashboard:read"],
  recovery_codes: CODES,
};

type StepProps = Parameters<typeof SecondFactorEnrollmentStep>[0];
let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

async function mount(node: unknown) {
  const container = dom.doc.createElement("div") as MiniDomElement;
  const root = createRoot(container as never);
  await act(async () => root.render(node as never));
  unmount = async () => act(async () => root.unmount());
  return { container, render: (next: unknown) => act(async () => root.render(next as never)) };
}

const step = (over: Partial<StepProps> = {}) =>
  h(SecondFactorEnrollmentStep, {
    enrollment: { secret: SECRET, otpauthUri: URI },
    busy: false,
    error: "",
    recoveryCodes: [],
    onConfirm: async () => {},
    onFinish: () => {},
    onBack: () => {},
    ...over,
  });

const button = (root: MiniDomElement, label: string) => {
  const found = elements(root, (el) => el.tagName.toLowerCase() === "button" && text(el).trim() === label)[0];
  assert.ok(found, `o botão "${label}" existe`);
  return found;
};
const click = (el: MiniDomElement) => act(async () => { await (propsOf(el).onClick as (event: unknown) => unknown)({ preventDefault() {} }); });
const byId = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
const type = (root: MiniDomElement, id: string, value: string) =>
  act(async () => { (propsOf(byId(root, id)).onChange as (event: unknown) => void)({ target: { value } }); });
const submit = (root: MiniDomElement) =>
  act(async () => { await (propsOf(elements(root, (el) => el.tagName.toLowerCase() === "form")[0]).onSubmit as (event: unknown) => unknown)({ preventDefault() {} }); });

function stubClipboard(): string[] {
  const copied: string[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value: string) => { copied.push(value); } } } });
  return copied;
}

test("T-Q1 o QR code lido de volta é igual ao endereço do servidor, preto no branco e com margem", async () => {
  const { container } = await mount(step());
  const svg = elements(container, (el) => el.tagName.toLowerCase() === "svg" && el.getAttribute("role") === "img")[0];
  assert.ok(svg, "o QR code está na tela");
  assert.ok(svg.getAttribute("aria-label"), "e tem nome para o leitor de tela");
  const [back, front] = elements(svg, (el) => el.tagName.toLowerCase() === "path");
  assert.equal(back.getAttribute("fill"), "white");
  assert.equal(front.getAttribute("fill"), "black");
  const size = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
  assert.equal(decodeQr(modulesFromPath(front.getAttribute("d")!, size, 4)), URI);
});

test("T-Q2 a chave fica escondida até a pessoa pedir; aparece em grupos de 4 e o Copiar leva sem espaços", async () => {
  const copied = stubClipboard();
  const { container } = await mount(step());
  assert.doesNotMatch(serialize(container), /JBSW/, "nem no texto nem em atributo");
  await click(button(container, "Não consigo ler o QR"));
  assert.match(text(container), /JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP/);
  await click(button(container, "Copiar"));
  assert.deepEqual(copied, [SECRET]);
  assert.match(text(container), /Copiado\./);
  await click(button(container, "Mostrar o QR code"));
  assert.doesNotMatch(serialize(container), /JBSW/);
});

test("T-Q3 o campo tem rótulo, aceita só números, no máximo 6, e colar com espaço funciona", async () => {
  const sent: string[] = [];
  const { container } = await mount(step({ onConfirm: async (code) => { sent.push(code); } }));
  const label = elements(container, (el) => el.tagName.toLowerCase() === "label")[0];
  assert.equal(text(label), "Código de 6 números");
  assert.equal(label.getAttribute("for"), "enroll-code");
  assert.equal(byId(container, "enroll-code").getAttribute("maxlength"), null, "sem maxlength, que cortaria o texto colado");
  const value = () => propsOf(byId(container, "enroll-code")).value;

  await type(container, "enroll-code", SECRET);
  assert.equal(value(), "3333", "da chave colada por engano só entram os números");
  await submit(container);
  assert.deepEqual(sent, [], "incompleto não é enviado");
  assert.equal(propsOf(button(container, "Confirmar")).disabled, true);

  await type(container, "enroll-code", "123 456");
  assert.equal(value(), "123456");
  await type(container, "enroll-code", "12345678");
  assert.equal(value(), "123456");
  await submit(container);
  assert.deepEqual(sent, ["123456"]);
});

test("T-Q4 vencida, a tela explica como recomeçar; envio em andamento não é cortado", async () => {
  let back = 0;
  const past = Date.now() - 1;
  const { container, render } = await mount(step({ expiresAt: Date.now() + 60_000 }));
  assert.match(text(container), /Esta tela vale por 5 minutos, até \d{2}:\d{2}\./);

  const now = Date.now;
  try {
    Date.now = () => now() + 61_000;
    await act(async () => { for (const tick of dom.intervals) tick.fn?.(); });
  } finally {
    Date.now = now;
  }
  assert.match(text(container), /O tempo acabou/, "vence sozinha, sem a pessoa mexer");

  await render(step({ expiresAt: past, busy: true }));
  assert.ok(byId(container, "enroll-code"), "com envio em andamento, a tela espera a resposta");

  await render(step({ expiresAt: past, onBack: () => { back += 1; } }));
  assert.match(text(container), /O tempo acabou/);
  assert.match(text(container), /apague a entrada/);
  assert.equal(byId(container, "enroll-code"), undefined);
  await click(button(container, "Entrar de novo"));
  assert.equal(back, 1);

  await render(step({ expiresAt: Date.now() + 60_000, failure: "expired", error: "x" }));
  assert.match(text(container), /O tempo acabou/, "o servidor também pode dizer que venceu");

  await render(step({ expiresAt: past, recoveryCodes: CODES }));
  assert.match(text(container), /Guarde seus códigos/, "cadastro feito não vence");
});

test("T-Q5 código errado diz o que conferir, em alerta ligado ao campo, e limpa o campo", async () => {
  const { container, render } = await mount(step());
  await type(container, "enroll-code", "123456");
  await render(step({ error: "O código informado não confere.", failure: "invalid_code" }));
  const alert = elements(container, (el) => el.getAttribute("role") === "alert")[0];
  assert.match(text(alert), /O código não confere\. .*entrada mais nova.*hora do celular/);
  assert.ok(byId(container, "enroll-code").getAttribute("aria-describedby")!.split(" ").includes(alert.getAttribute("id")!));
  assert.equal(propsOf(byId(container, "enroll-code")).value, "");
  await render(step({ error: "Muitas tentativas.", failure: "rate_limited" }));
  assert.equal(text(elements(container, (el) => el.getAttribute("role") === "alert")[0]), "Muitas tentativas.");
});

test("T-Q6 os códigos de recuperação: Copiar, Baixar em texto, e só entra quem guardou", async () => {
  const copied = stubClipboard();
  const blobs: Blob[] = [];
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => { blobs.push(blob as Blob); return "blob:teste"; };
  const createElement = dom.doc.createElement.bind(dom.doc);
  const names: unknown[] = [];
  let finished = 0;
  try {
    const { container } = await mount(step({ recoveryCodes: CODES, onFinish: () => { finished += 1; } }));
    assert.equal(elements(container, (el) => el.tagName.toLowerCase() === "code").length, 10);
    await click(button(container, "Copiar"));
    assert.deepEqual(copied[0].split("\r\n"), CODES);

    dom.doc.createElement = ((name: string) => {
      const el = createElement(name);
      return Object.assign(el, { click: () => names.push((el as unknown as { download?: string }).download) });
    }) as typeof dom.doc.createElement;
    await click(button(container, "Baixar"));
    dom.doc.createElement = createElement;
    assert.deepEqual(names, ["codigos-de-recuperacao.txt"]);
    assert.match(blobs[0].type, /^text\/plain/);
    const file = await blobs[0].text();
    for (const code of CODES) assert.ok(file.includes(code));

    assert.equal(propsOf(button(container, "Entrar")).disabled, true);
    const box = elements(container, (el) => el.localName === "input")[0];
    await act(async () => { (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: true } }); });
    assert.equal(propsOf(button(container, "Entrar")).disabled, false);
    await click(button(container, "Entrar"));
    assert.equal(finished, 1);
  } finally {
    dom.doc.createElement = createElement;
    URL.createObjectURL = createObjectURL;
  }
});

/** Tudo o que os componentes montados guardam (props e estado), lido da árvore atual do React. */
function retained(container: MiniDomElement): string {
  type Fiber = { memoizedState?: unknown; memoizedProps?: unknown; child: Fiber | null; sibling: Fiber | null };
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
  assert.ok(key, "a raiz do React está no contêiner");
  const root = (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key].stateNode.current;
  const seen = new Set<unknown>();
  const found: string[] = [];
  const collect = (value: unknown, depth: number) => {
    if (typeof value === "string") found.push(value);
    if (!value || typeof value !== "object" || value instanceof MiniDomNode || seen.has(value) || depth > 40) return;
    seen.add(value);
    // `_owner` leva à árvore anterior, que o React guarda para reaproveitar: não é o estado da página.
    for (const [name, item] of Object.entries(value)) if (name !== "_owner") collect(item, depth + 1);
  };
  const walk = (fiber: Fiber | null) => {
    for (let current = fiber; current; current = current.sibling) {
      collect(current.memoizedState, 0);
      collect(current.memoizedProps, 0);
      walk(current.child);
    }
  };
  walk(root);
  return found.join("\n");
}

/** O login inteiro, já na etapa do cadastro, com o servidor falso. */
async function withLoginAtEnrollment(run: (container: MiniDomElement, server: { confirmError: string | null }) => Promise<void>) {
  const server: { confirmError: string | null } = { confirmError: "invalid_mfa_code" };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/auth/login")) return json(401, { error: { code: "MFA_ENROLLMENT_REQUIRED", challenge_token: "passe-falso", challenge_expires_in: 300, methods: ["totp"] } });
    if (path.endsWith("/challenge/enroll")) return json(200, { data: { secret: SECRET, otpauth_uri: URI } });
    if (server.confirmError) return json(401, { error: { code: server.confirmError } });
    return json(200, { data: CONFIRMED });
  }) as typeof fetch;
  try {
    const { container } = await mount(h(MemoryRouter, { initialEntries: ["/login"] }, h(AuthProvider, null, h(LoginPage))));
    await settle();
    await type(container, "login-email", "pessoa@empresa.example");
    await type(container, "login-password", "senha-falsa");
    await submit(container);
    await settle();
    await run(container, server);
  } finally {
    globalThis.fetch = original;
  }
}

test("T-Q7 no login inteiro, o prazo e o motivo da recusa chegam à tela; recomeçar volta ao login", async () => {
  await withLoginAtEnrollment(async (container, server) => {
    assert.match(text(container), /Esta tela vale por 5 minutos, até \d{2}:\d{2}\./);

    await type(container, "enroll-code", "123456");
    await submit(container);
    await settle();
    assert.match(text(container), /confira a hora do celular/);

    server.confirmError = "invalid_or_expired_challenge";
    await type(container, "enroll-code", "123456");
    await submit(container);
    await settle();
    assert.match(text(container), /O tempo acabou/);
    await click(button(container, "Entrar de novo"));
    assert.ok(byId(container, "login-password"), "de volta ao login");
    assert.doesNotMatch(text(container), /não confere|O tempo/, "sem recado velho");
  });
});

test("T-Q8 vencida pelo relógio, a chave sai do estado da página e a explicação continua na tela", async () => {
  await withLoginAtEnrollment(async (container) => {
    assert.match(retained(container), /JBSW/, "controle: enquanto a etapa vale, o leitor acha a chave");
    const now = Date.now;
    try {
      Date.now = () => now() + 301_000;
      await act(async () => { for (const tick of dom.intervals) tick.fn?.(); });
      await settle();
    } finally {
      Date.now = now;
    }
    assert.match(text(container), /O tempo acabou/);
    assert.doesNotMatch(retained(container), /JBSW/);
  });
});

test("T-Q8 vencida pelo servidor, ao voltar e nos códigos de recuperação, a chave também sai", async () => {
  await withLoginAtEnrollment(async (container, server) => {
    server.confirmError = "invalid_or_expired_challenge";
    await type(container, "enroll-code", "123456");
    await submit(container);
    await settle();
    assert.match(text(container), /O tempo acabou/);
    assert.doesNotMatch(retained(container), /JBSW/, "vencida");
  });
  await unmount?.();
  await withLoginAtEnrollment(async (container) => {
    await click(button(container, "Voltar"));
    assert.ok(byId(container, "login-password"));
    assert.doesNotMatch(retained(container), /JBSW/, "voltar");
  });
  await unmount?.();
  await withLoginAtEnrollment(async (container, server) => {
    server.confirmError = null;
    await type(container, "enroll-code", "123456");
    await submit(container);
    await settle();
    assert.match(text(container), /Guarde seus códigos/);
    assert.match(retained(container), /FA15A/, "controle: os códigos estão no estado");
    assert.doesNotMatch(retained(container), /JBSW/, "códigos de recuperação");
  });
});

test("T-Q9 o atalho do celular é o endereço do servidor, some com a etapa, e a chave não vai à URL nem ao armazenamento", async () => {
  const links = (root: MiniDomElement) => elements(root, (el) => (el.getAttribute("href") ?? "").startsWith("otpauth:"));
  const written: string[] = [];
  const store = { getItem: () => null, setItem: (name: string, value: unknown) => void written.push(`${name}=${String(value)}`), removeItem() {}, clear() {} };
  const { localStorage } = window;
  Object.assign(window, { localStorage: store, sessionStorage: store });
  try {
    await withLoginAtEnrollment(async (container, server) => {
      const pageUrl = window.location.href;
      assert.equal(links(container).length, 0, "fechado, não existe");
      await click(button(container, "Não consigo ler o QR"));
      assert.equal(links(container).length, 1);
      assert.equal(links(container)[0].getAttribute("href"), URI);
      assert.equal(links(container)[0].getAttribute("rel"), "noreferrer");
      assert.equal(window.location.href, pageUrl);
      assert.doesNotMatch(String(window.location.href), /JBSW|otpauth/);
      server.confirmError = "invalid_or_expired_challenge";
      await type(container, "enroll-code", "123456");
      await submit(container);
      await settle();
      assert.equal(links(container).length, 0, "vencida, não existe");
      window.sessionStorage.setItem("controle", "1");
      assert.deepEqual(written.filter((line) => line.startsWith("controle")), ["controle=1"], "controle: a gravação é vista");
      assert.doesNotMatch(written.join("\n"), /JBSW|otpauth/);
    });
  } finally {
    Object.assign(window, { localStorage, sessionStorage: undefined });
  }
});

test("T-Q10 a alternativa ao QR anuncia aberta ou fechada, aponta o que abre e vem antes do Copiar", async () => {
  const { container } = await mount(step());
  const toggle = button(container, "Não consigo ler o QR");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  const target = toggle.getAttribute("aria-controls")!;
  assert.ok(byId(container, target), "o trecho apontado existe mesmo fechado");
  await click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.match(text(byId(container, target)), /JBSW Y3DP/);
  const order = elements(container, (el) => ["button", "a", "input"].includes(el.localName));
  assert.equal(order[order.indexOf(toggle) + 1], button(container, "Copiar"), "o próximo Tab é o Copiar");
});
