import assert from "node:assert/strict";
import test from "node:test";
import { createPrivateNfseTransport } from "../src/modules/fiscal/providers/private/private-nfse.http.js";
import { PROVIDER_CATALOG } from "../src/modules/subscription-billing/providers/provider.catalog.js";

const focusOrigin = new URL(PROVIDER_CATALOG.focusnfe.hosts.production).origin;
const nfeIoOrigin = new URL(PROVIDER_CATALOG.nfeio.hosts.sandbox).origin;

test("T-OFF-01 transporte privado nasce desligado e não chama fetch", async () => {
  let calls = 0;
  const transport = createPrivateNfseTransport({ fetch: async () => { calls++; return new Response("{}"); } });
  await assert.rejects(transport({ provider: "FOCUSNFE", environment: "sandbox", method: "GET", path: "/nfse/test", headers: {} }), { code: "nfse_dispatch_closed" });
  assert.equal(calls, 0);
});
test("T-CONTRACT-12 transporte usa só o host contratado e recusa redirecionamento", async () => {
  const urls: string[] = [];
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async (url, options) => { urls.push(String(url)); assert.equal(options?.redirect, "manual"); return new Response(null, { status: 302, headers: { Location: "https://example.invalid/synthetic" } }); } });
  const request = { provider: "NFEIO" as const, environment: "sandbox" as const, method: "GET" as const, path: "/v1/companies/company-test/serviceinvoices", headers: {} };
  await assert.rejects(transport(request), { code: "private_provider_unavailable" });
  assert.equal(urls[0], `${nfeIoOrigin}/v1/companies/company-test/serviceinvoices`);
  await assert.rejects(transport({ ...request, path: "//example.invalid/test" }));
  assert.equal(urls.length, 1);
});
test("T-CONTRACT-12 transporte mantém bytes e entrega Retry-After sem repetir", async () => {
  let calls = 0;
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => { calls++; return calls === 1 ? new Response("%PDF-test", { headers: { "content-type": "application/pdf" } }) : new Response(null, { status: 429, headers: { "retry-after": "12" } }); } });
  const request = { provider: "PLUGNOTAS" as const, environment: "sandbox" as const, method: "GET" as const, path: "/nfse/pdf/invoice-test", headers: {} };
  assert.equal(Buffer.from((await transport(request)).bytes!).toString(), "%PDF-test");
  assert.deepEqual(await transport(request), { status: 429, retryAfterMs: 12000 }); assert.equal(calls, 2);
});

test("T-CONTRACT-12 arquivo Focus usa a raiz do host sem prefixar v2", async () => {
  const urls: string[] = [];
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async url => { urls.push(String(url)); return new Response("%PDF-test", { headers: { "content-type": "application/pdf" } }); } });
  await transport({ provider: "FOCUSNFE", environment: "production", method: "GET", path: "/arquivos/fixture-test.pdf", headers: {} });
  assert.deepEqual(urls, [`${focusOrigin}/arquivos/fixture-test.pdf`]);
});

test("T-N-04 transporte conserva Location de 202 com JSON vazio", async () => {
  const location = "/v1/companies/company-test/serviceinvoices/invoice-test";
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => new Response(null, { status: 202, headers: { location, "content-type": "application/json" } }) });
  assert.deepEqual(await transport({ provider: "NFEIO", environment: "sandbox", method: "POST", path: "/v1/companies/company-test/serviceinvoices", headers: {}, body: {} }), { status: 202, location });
});
