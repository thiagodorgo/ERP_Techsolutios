import assert from "node:assert/strict";
import test from "node:test";

import {
  createImpoundPayment,
  getCurrentImpoundPayment,
  getImpoundPaymentHistory,
} from "../src/modules/patios/payments/impound-payments.service";
import { ApiError } from "../src/services/api/client";

const apiBaseUrl = "https://erp.example.test/api/v1";
const processId = "processo/1?";
const paymentUrl = `${apiBaseUrl}/impound-processes/processo%2F1%3F/online-payment`;
const context = { token: "test-session" };
const payerName = "Pagador de teste";
const payerDocument = "00000000000";

test.beforeEach(() => {
  process.env.VITE_API_BASE_URL = apiBaseUrl;
  process.env.VITE_USE_MOCKS = "false";
});

for (const method of ["pix", "credit_card"] as const) {
  test(`T-1 envia apenas ${method} e reutiliza a chave em repetição explícita`, async (t) => {
    const clientActionId = `acao-${method}`;
    const intent = {
      id: `intent-${method}`,
      status: "pending",
      amountCents: 12345,
      amountLabel: "R$ 123,45",
      currency: "BRL",
      methods: [method],
      payUrl: "https://checkout.example.test/pay?ref=opaque",
      pixCopyPaste: method === "pix" ? "codigo-pix-opaco" : null,
    };
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ intent }, { status: 202 }));
    const input = { payerName, payerDocument, method, clientActionId, amountCents: 1 };

    const payment = await createImpoundPayment(context, processId, input);
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(payment.id, intent.id);
    assert.equal(payment.status, "pending");
    assert.equal(payment.amountCents, intent.amountCents);
    assert.equal(payment.amountLabel, intent.amountLabel);
    assert.equal(payment.currency, "BRL");
    assert.deepEqual(payment.methods, [method]);
    assert.equal(payment.payUrl, intent.payUrl);
    assert.equal(payment.pixCopyPaste, intent.pixCopyPaste);
    assert.equal(payment.cancelReason, null);

    assert.deepEqual(await createImpoundPayment(context, processId, input), payment);
    assert.equal(fetch.mock.callCount(), 2);
    for (const { arguments: [url, request] } of fetch.mock.calls) {
      assert.equal(url, paymentUrl);
      assert.equal(request.method, "POST");
      assert.equal(new Headers(request.headers).get("Authorization"), "Bearer test-session");
      assert.deepEqual(JSON.parse(request.body), { payerName, payerDocument, methods: [method], clientActionId });
    }
  });
}

for (const { status, code, reason } of [
  { status: 422, code: "ONLINE_PAYMENT_UNAVAILABLE", reason: "channel_disabled" },
  { status: 401, code: "unauthorized", reason: "session_expired" },
]) {
  test(`T-1 propaga ${status} ${reason} sem nova requisição`, async (t) => {
    if (status === 401) {
      // A sessão tem token de renovação para que um retry indevido alcance o transporte.
      const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      const window = Object.assign(new EventTarget(), {
        localStorage: {
          getItem: () => JSON.stringify({ accessToken: "test-session", refreshToken: "test-refresh" }),
          removeItem: () => {},
        },
      });
      Object.defineProperty(globalThis, "window", { configurable: true, value: window });
      t.after(() => {
        if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
        else Reflect.deleteProperty(globalThis, "window");
      });
    }
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code, reason } }, { status }));

    await assert.rejects(
      createImpoundPayment(context, processId, { payerName, payerDocument, method: "pix", clientActionId: "acao-recusada" }),
      (error) => error instanceof ApiError && error.status === status && error.code === code && error.reason === reason,
    );
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test("T-1 consultar cobrança e histórico só envia GET", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json({ data: url === paymentUrl ? { intent: null } : [] }),
  );

  assert.equal(await getCurrentImpoundPayment(context, processId), null);
  assert.deepEqual(await getImpoundPaymentHistory(context, processId), []);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url, request] }) => [url, request.method]), [
    [paymentUrl, "GET"],
    [`${paymentUrl}s`, "GET"],
  ]);
});

test("T-1 rejeita emissão em modo mock sem fabricar intenção", async (t) => {
  process.env.VITE_USE_MOCKS = "true";
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));

  await assert.rejects(
    createImpoundPayment(context, processId, { payerName, payerDocument, method: "pix", clientActionId: "acao-mock" }),
    /exige a API/,
  );
  assert.equal(fetch.mock.callCount(), 0);
});
