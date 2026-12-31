import assert from "node:assert/strict";
import test from "node:test";
import { handlePrivateNfseWebhook } from "../src/modules/fiscal/providers/private/private-nfse.webhook.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";
import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
const selection: PrivateNfseBinding = { tenantId: "org-test", issuerSettingId: "setting-test", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: "secret://test", active: true, emitterId: "company-test", route: "municipal" };
const id = "00000000-0000-4000-8000-000000000001";
test("T-WH-08 assinatura inválida não consulta documento nem adquire lease", async () => {
  let reads = 0; let leases = 0;
  const result = await handlePrivateNfseWebhook(selection, { rawBody: new Uint8Array(), headers: {} }, {
    verify: async () => ({ ok: false }), find: async () => { reads++; return undefined; }, claim: async () => { leases++; return undefined; }, refresh: async () => {},
  });
  assert.equal(result, "unauthorized"); assert.equal(reads, 0); assert.equal(leases, 0);
});
test("T-WH-08 aviso autenticado consulta a organização e replay não muda terminal", async () => {
  let refreshes = 0;
  const document = { id, tenantId: selection.tenantId, issuerSettingId: selection.issuerSettingId, providerCode: "NFEIO", providerContractVersion: "nfeio-v1", status: "PROCESSING", dispatchState: "DONE" } as FiscalDocument;
  let current = document;
  const deps = { verify: async () => ({ ok: true as const, externalRef: `nfse-${id}`, eventId: "event-test" }),
    find: async (tenant: string, key: string) => tenant === selection.tenantId && key === id ? current : undefined,
    claim: async () => current, refresh: async () => { refreshes++; current = { ...current, status: "CONFIRMED" }; } };
  assert.equal(await handlePrivateNfseWebhook(selection, { rawBody: new Uint8Array(), headers: {} }, deps), "accepted");
  assert.equal(await handlePrivateNfseWebhook(selection, { rawBody: new Uint8Array(), headers: {} }, deps), "ignored");
  assert.equal(refreshes, 1); assert.equal(current.status, "CONFIRMED");
});
