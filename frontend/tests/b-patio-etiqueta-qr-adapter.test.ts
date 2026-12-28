import assert from "node:assert/strict";
import test from "node:test";

import { issueQrLabel, resolveQrLabel } from "../src/modules/patios/processes/qr-label/qr-label.adapter";
import { ApiError } from "../src/services/api/client";

const context = { token: "test-session", tenantId: "test-organization" };
const apiBaseUrl = "https://erp.example.test/api/v1";
const qrCode = " 1:etiqueta.%2F/+=?# ";

test.before(() => {
  process.env.VITE_API_BASE_URL = apiBaseUrl;
  process.env.VITE_USE_MOCKS = "false";
});

test("emite pelo GET autenticado e retorna somente data.code", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: { code: qrCode, processId: "extra" } }),
  );

  assert.equal(await issueQrLabel(context, "processo/ação?lote=1#%"), qrCode);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, `${apiBaseUrl}/impound-processes/processo%2Fa%C3%A7%C3%A3o%3Flote%3D1%23%25/qr-label`);
  assert.equal(init?.method, "GET");
  const headers = new Headers(init?.headers);
  assert.equal(headers.get("Authorization"), "Bearer test-session");
  assert.equal(headers.get("X-Screen-Organization"), "test-organization");
});

test("resolve o código inteiro pelo GET autenticado e retorna somente data.processId", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: { processId: "id-devolvido-pela-api", code: "extra" } }),
  );

  assert.equal(await resolveQrLabel(context, qrCode), "id-devolvido-pela-api");
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, `${apiBaseUrl}/impound-qr/%201%3Aetiqueta.%252F%2F%2B%3D%3F%23%20`);
  assert.equal(init?.method, "GET");
  const headers = new Headers(init?.headers);
  assert.equal(headers.get("Authorization"), "Bearer test-session");
  assert.equal(headers.get("X-Screen-Organization"), "test-organization");
});

for (const status of [401, 403, 404]) {
  test(`propaga ApiError ${status} da resolução sem recorrer ao ID bruto`, async (t) => {
    if (status === 401) {
      // O cliente compartilhado limpa a sessão do navegador depois do 401.
      const window = Object.assign(new EventTarget(), {
        localStorage: { getItem: () => null, removeItem: () => {} },
      });
      const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      Object.defineProperty(globalThis, "window", { configurable: true, value: window });
      t.after(() => {
        if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
        else Reflect.deleteProperty(globalThis, "window");
      });
    }
    const fetch = t.mock.method(globalThis, "fetch", async () =>
      Response.json({ error: { code: "qr_failure" } }, { status }),
    );

    await assert.rejects(
      resolveQrLabel(context, "valor-que-parece-id"),
      (error) => error instanceof ApiError && error.status === status && error.code === "qr_failure",
    );
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(fetch.mock.calls[0].arguments[0], `${apiBaseUrl}/impound-qr/valor-que-parece-id`);
  });
}
