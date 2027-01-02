// Ensaio de 02/01, S4 e S5: a renovação da sessão é uma só entre as abas e só a recusa do servidor encerra a sessão.
import assert from "node:assert/strict";
import test, { beforeEach, type TestContext } from "node:test";

import { installMiniDom } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
installMiniDom();
const storage = await import("../src/modules/auth/auth.storage");
const { apiRequest } = await import("../src/services/api/client");
const { mockSession } = await import("../src/mocks/auth/context");
// Duas cópias do serviço no mesmo armazenamento: cada uma tem a sua renovação em memória, como duas abas.
const servicePath = "../src/modules/auth/auth.service.ts";
const abaA = (await import(servicePath)) as typeof import("../src/modules/auth/auth.service");
const abaB = (await import(`${servicePath}?aba=b`)) as typeof abaA;

const BUSY = "O sistema está ocupado. Tente de novo.";
type Session = import("../src/modules/auth/types").AuthSession;

const session = (patch: Partial<Session> = {}): Session => ({
  ...mockSession,
  accessToken: "acesso-1",
  refreshToken: "renova-1",
  sessionId: "sessao-1",
  mustChangePassword: false,
  ...patch,
});
const renewed = () => Response.json({ data: {
  accessToken: "acesso-2", refreshToken: "renova-2", tokenType: "Bearer", expiresIn: 900, sessionId: "sessao-1",
} });
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done)); };

/** O mínimo do `navigator.locks`: um por vez, na ordem de chegada, e quem espera pode desistir. */
function installLocks() {
  let last: Promise<unknown> = Promise.resolve();
  const request = (_name: string, { signal }: { signal: AbortSignal }, run: () => Promise<unknown>) => {
    const turn = last.then(() => { signal.throwIfAborted(); return run(); });
    last = turn.catch(() => undefined);
    return Promise.race([turn, new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)))]);
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "node", locks: { request } } });
}

/** A renovação responde quando o teste mandar; o prazo do cliente (`signal`) derruba a que ficou pendurada. */
function holdRenewals(t: TestContext) {
  const answers: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, "fetch", (_url: unknown, init?: RequestInit) => new Promise<Response>((done, fail) => {
    answers.push(done);
    init?.signal?.addEventListener("abort", () => fail(new DOMException("prazo", "AbortError")));
  }));
  return answers;
}

beforeEach(() => {
  installLocks();
  storage.clearStoredAuthSession();
  storage.setStoredAuthSession(session());
});

test("S4 · duas abas ao mesmo tempo: uma chamada, as duas com a sessão nova", async (t) => {
  const answers = holdRenewals(t);
  const both = Promise.all([abaA.refreshSession(), abaB.refreshSession()]);
  await settle();
  const calls = answers.length;
  answers.forEach((answer) => answer(renewed()));
  const [a, b] = await both;
  assert.equal(calls, 1);
  assert.equal(answers.length, 1);
  assert.deepEqual([a.accessToken, b.accessToken], ["acesso-2", "acesso-2"]);
  assert.equal(storage.getPreviousRefreshOwner("acesso-1")?.user.id, mockSession.user.id);
});

test("S4 · aproveitar a renovação de outra aba registra a credencial que esta aba ainda usava", async (t) => {
  const calls = holdRenewals(t);
  let release!: () => void;
  const busy = new Promise<void>((done) => { release = done; });
  void navigator.locks.request("outra-aba", { signal: new AbortController().signal }, () => busy);
  const pending = abaA.refreshSession();
  await settle();
  // A outra aba grava direto no armazenamento comum; a memória desta aba não fica sabendo.
  window.localStorage.setItem(storage.authSessionStorageKey, JSON.stringify(session({ accessToken: "acesso-2", refreshToken: "renova-2" })));
  release();
  assert.equal((await pending).accessToken, "acesso-2");
  assert.equal(calls.length, 0);
  assert.equal(storage.getPreviousRefreshOwner("acesso-1")?.user.id, mockSession.user.id);
});

const changes: Array<[string, Session | null]> = [
  ["sair", null],
  ["trocar de organização", session({ tenant: { ...mockSession.tenant!, id: "outra-organizacao" }, accessToken: "acesso-org", refreshToken: "renova-org" })],
  ["entrar de novo", session({ sessionId: "sessao-2", accessToken: "acesso-novo", refreshToken: "renova-nova" })],
  ["entrar outra pessoa", session({ user: { ...mockSession.user, id: "outra-pessoa" }, accessToken: "acesso-outra", refreshToken: "renova-outra" })],
];
const change = (next: Session | null) => next ? storage.setStoredAuthSession(next) : storage.clearStoredAuthSession();

for (const [name, next] of changes) {
  test(`S4 · ${name} durante a espera não é desfeito`, async (t) => {
    const answers = holdRenewals(t);
    const first = abaA.refreshSession().catch((error: Error) => error);
    const second = abaB.refreshSession().catch((error: Error) => error);
    await settle();
    change(next);
    answers.forEach((answer) => answer(renewed()));
    assert.ok(await first instanceof Error);
    assert.ok(await second instanceof Error);
    assert.equal(answers.length, 1);
    assert.deepEqual(storage.getStoredAuthSession(), next);
  });

  test(`S4 · ${name} durante a resposta não é desfeito`, async (t) => {
    const answers = holdRenewals(t);
    const only = abaA.refreshSession().catch((error: Error) => error);
    await settle();
    change(next);
    answers[0](renewed());
    assert.ok(await only instanceof Error);
    assert.deepEqual(storage.getStoredAuthSession(), next);
  });
}

test("S4 · aba pendurada solta a vez no prazo e a outra renova", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = holdRenewals(t);
  const first = abaA.refreshSession().catch((error: Error) => error);
  const second = abaB.refreshSession();
  await settle();
  assert.equal(answers.length, 1);
  t.mock.timers.tick(30_000);
  const error = await first;
  assert.equal((error as Error).message, BUSY);
  await settle();
  assert.equal(answers.length, 2);
  answers[1](renewed());
  assert.equal((await second).accessToken, "acesso-2");
});

test("S4 · a vez que nunca chega termina no prazo, com a sessão mantida", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = holdRenewals(t);
  void navigator.locks.request("outra-aba", { signal: new AbortController().signal }, () => new Promise(() => undefined));
  const pending = abaA.refreshSession().catch((error: Error) => error);
  await settle();
  t.mock.timers.tick(35_000);
  assert.equal((await pending as Error).message, BUSY);
  assert.equal(answers.length, 0);
  assert.deepEqual(storage.getStoredAuthSession(), session());
});

test("S4 · navegador sem controle de vez renova direto", async (t) => {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "node" } });
  t.mock.method(globalThis, "fetch", async () => renewed());
  assert.equal((await abaA.refreshSession()).accessToken, "acesso-2");
});

const failures: Array<[string, () => Promise<Response>]> = [
  ...[429, 500, 502, 503].map((status): [string, () => Promise<Response>] => [String(status), async () => Response.json({}, { status })]),
  ["rede caída", async () => { throw new TypeError("fetch failed"); }],
  ["resposta ilegível", async () => new Response("<html>", { status: 200 })],
];

for (const [name, answer] of failures) {
  test(`S5 · ${name} na renovação mantém a sessão`, async (t) => {
    t.mock.method(globalThis, "fetch", answer);
    await assert.rejects(abaA.refreshSession(), { message: BUSY });
    assert.deepEqual(storage.getStoredAuthSession(), session());
  });
}

for (const status of [400, 401, 403]) {
  test(`S5 · ${status} na renovação encerra a sessão`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json({}, { status }));
    await assert.rejects(abaA.refreshSession(), { message: "Sessão expirada. Faça login novamente." });
    assert.equal(storage.getStoredAuthSession(), null);
  });
}

test("S5 · pedido com a renovação ocupada: avisa que está ocupado e a volta seguinte funciona", async (t) => {
  let busy = true;
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    const path = String(url);
    seen.push(path.includes("/auth/refresh") ? "renovação" : "pedido");
    if (path.includes("/auth/refresh")) return busy ? Response.json({}, { status: 503 }) : renewed();
    const token = new Headers(init?.headers).get("Authorization");
    return token === "Bearer acesso-2" ? Response.json({ data: "ok" }) : Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
  });

  await assert.rejects(apiRequest("/patios"), { status: 503, message: BUSY });
  assert.deepEqual(storage.getStoredAuthSession(), session());
  busy = false;
  assert.deepEqual(await apiRequest("/patios"), { data: "ok" });
  assert.deepEqual(seen, ["pedido", "renovação", "pedido", "renovação", "pedido"]);
});
