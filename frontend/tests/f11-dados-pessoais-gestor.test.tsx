import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ManagedPersonalData } = await import("../src/modules/users/components/ManagedPersonalData");

test("T-F11-UI · a aptidão do servidor governa Completar e a gravação relê a pendência", async (t) => {
  const deadline = "2030-01-02T12:00:00.000Z";
  const now = new Date("2030-01-02T10:50:00.000Z");
  const status = { userId: "funcionario", falta: ["phone"], prazoEm: deadline, bloqueado: false };
  let editable = false;
  let saved = false;
  let refreshed = 0;
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = String(url).split("/api/v1").at(-1)!;
    const method = init.method ?? "GET";
    requests.push({ method, path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    if (method === "PATCH") saved = true;
    const data = path === "/users/personal-data-status"
      ? saved ? [] : [{ ...status, prazoEm: editable ? null : deadline, editavelSemLogin: editable }]
      : { name: "Funcionário", email: "funcionario@example.invalid" };
    return new Response(JSON.stringify({ data }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = originalFetch;
  });

  const render = (tenantId: string) => act(async () => {
    root.render(createElement(ManagedPersonalData, {
      key: tenantId, context: { tenantId, token: "sessao-teste" }, userId: status.userId, now,
      onSaved: () => { refreshed += 1; },
    }));
  });
  const complete = () => elements(container, (el) => el.localName === "button" && el.textContent === "Completar dados pessoais")[0];

  await render("org-a");
  assert.match(container.textContent, /Restam 1h 10min/);
  assert.equal(Boolean(complete()), false);

  editable = true;
  await render("org-b");
  assert.ok(complete());
  await act(async () => complete()!.click());
  assert.match(container.textContent, /Completar dados de Funcionário/);
  assert.deepEqual(requests.slice(-2).map(({ path }) => path), ["/users/personal-data-status", "/users/funcionario"]);

  const input = elements(container, (el) => el.localName === "input")[0]!;
  assert.equal(propsOf(input).name, "phone");
  await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value: "11999999999" } }));
  const form = elements(container, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  assert.deepEqual(requests.slice(-2), [
    { method: "PATCH", path: "/users/funcionario/personal-data", body: { phone: "11999999999" } },
    { method: "GET", path: "/users/personal-data-status", body: null },
  ]);
  assert.equal(refreshed, 1);
  assert.equal(Boolean(complete()), false);
});
