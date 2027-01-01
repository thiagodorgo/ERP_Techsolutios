import assert from "node:assert/strict";
import test from "node:test";
import type { NfseIssueRequest } from "../src/modules/fiscal/nfse-issuer.port.js";
import { FocusNfseIssuer } from "../src/modules/fiscal/providers/focusnfe/focusnfe.adapter.js";
import { NfeIoNfseIssuer } from "../src/modules/fiscal/providers/nfeio/nfeio.adapter.js";
import { PlugNotasNfseIssuer } from "../src/modules/fiscal/providers/plugnotas/plugnotas.adapter.js";
import { createPrivateNfseTransport } from "../src/modules/fiscal/providers/private/private-nfse.http.js";
import type { PrivateNfseBinding, PrivateNfseProvider } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

const request: NfseIssueRequest = {
  stableKey: "nfse-document-test",
  issuer: { document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: "secret://test" },
  recipient: { role: "OWNER", partyId: "party-test", displayName: "Empresa de teste", documentType: "CNPJ", documentKey: "00000000000191", street: "Rua de teste", number: "1", neighborhood: "Centro", city: "Cidade de teste", state: "SP", postalCode: "01000000", ibgeCode: "3550308" },
  service: { serviceCode: "010101", municipalServiceCode: "1.01", description: "Serviço de teste", amountCents: "12345", issCents: "246", ratePercent: "2", isWithheld: false, regime: "normal", taxCode: "ISS", provisionMunicipalityCode: "3550308", issuerMunicipalityCode: "3550308", businessDate: "2026-12-30", competence: "2026-12" },
};
function binding(providerCode: PrivateNfseProvider): PrivateNfseBinding {
  return { tenantId: "org-test", issuerSettingId: "setting-test", providerCode,
    environment: "sandbox", contractVersion: { FOCUSNFE: "focus-v2", NFEIO: "nfeio-v1", PLUGNOTAS: "2.4.2" }[providerCode], emitterId: "company-test",
    credentialSecretRef: request.issuer.credentialSecretRef, active: true, route: "municipal",
    taxProfile: { municipalRegistration: "12345", issTipoTributacao: "1", issExigibilidade: "1" } };
}

test("T-OFF-WIRE três provedores desligados bloqueiam todas as operações sem segredo nem fetch", async () => {
  for (const Adapter of [FocusNfseIssuer, NfeIoNfseIssuer, PlugNotasNfseIssuer]) {
    const provider = Adapter === FocusNfseIssuer ? "FOCUSNFE" : Adapter === NfeIoNfseIssuer ? "NFEIO" : "PLUGNOTAS";
    let reads = 0; let calls = 0;
    const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => { calls++; return new Response("{}"); } });
    const issuer = new Adapter({ enabled: false, binding: binding(provider), readSecret: async () => { reads++; return "synthetic-secret"; }, transport });
    const context = { ...request.issuer, tenantId: "org-test", issuerSettingId: "setting-test" };
    const target = { externalId: "invoice-test" };
    const artifact = { ...context, externalId: "invoice-test", yardId: "yard-test" };
    for (const operation of [
      () => issuer.issue(request), () => issuer.lookup(request.stableKey),
      () => issuer.queryStatus(context, target),
      () => issuer.cancel({ issuer: context, target, stableKey: "cancel-test", reason: "Cancelamento solicitado no teste" }),
      () => issuer.lookupCancel(context, "protocol-test", target),
      () => issuer.fetchPdf(artifact), () => issuer.fetchXml(artifact),
    ]) await assert.rejects(operation(), { code: "nfse_dispatch_closed" });
    assert.deepEqual(await issuer.verifyWebhook({ rawBody: Buffer.from("{}"), headers: {} }), { ok: false });
    assert.deepEqual(await issuer.replace(), { kind: "unsupported" });
    assert.equal(reads, 0); assert.equal(calls, 0);
  }
});

test("T-IDEM-WIRE Focus conserva ambiguidade de referência duplicada através do transporte", async () => {
  let calls = 0;
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => {
    calls++;
    return new Response(JSON.stringify({ mensagem: "Esta referência já existe", detalhe: "synthetic-private-detail" }),
      { status: 422, headers: { "content-type": "application/json" } });
  } });
  const issuer = new FocusNfseIssuer({ enabled: true, binding: binding("FOCUSNFE"), readSecret: async () => "synthetic-secret", transport });
  assert.deepEqual(await issuer.issue(request), { kind: "unknown" });
  assert.equal(calls, 1);
});

test("T-F-WIRE Focus conserva rejeição fiscal sem expor mensagem externa", async () => {
  const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => new Response(
    JSON.stringify({ mensagem: "synthetic-private-detail" }), { status: 422, headers: { "content-type": "application/json" } }) });
  const issuer = new FocusNfseIssuer({ enabled: true, binding: binding("FOCUSNFE"), readSecret: async () => "synthetic-secret", transport });
  assert.deepEqual(await issuer.issue(request), { kind: "rejected", code: "private_provider_rejected" });
});

for (const ratePercent of ["", "NaN", "Infinity", "-1", "100.000001", "1e2", " 2 ", "0x10"]) {
  test(`T-P-RATE PlugNotas recusa alíquota inválida ${JSON.stringify(ratePercent)} antes do segredo e da rede`, async () => {
    let reads = 0; let calls = 0;
    const transport = createPrivateNfseTransport({ enabled: true, fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ documents: [{ id: "invoice-test" }] }), { status: 201, headers: { "content-type": "application/json" } });
    } });
    const issuer = new PlugNotasNfseIssuer({ enabled: true, binding: binding("PLUGNOTAS"), readSecret: async () => { reads++; return "synthetic-secret"; }, transport });
    await assert.rejects(issuer.issue({ ...request, service: { ...request.service, ratePercent } }), { code: "private_fiscal_rate_invalid" });
    assert.equal(reads, 0); assert.equal(calls, 0);
  });
}

test("T-P-RATE PlugNotas preserva percentual e centavos no JSON enviado", async () => {
  for (const [ratePercent, expected] of [["0", 0], ["2.123456", 2.123456], ["100", 100]] as const) {
    const bodies: unknown[] = [];
    const transport = createPrivateNfseTransport({ enabled: true, fetch: async (_url, options) => {
      bodies.push(JSON.parse(String(options?.body)));
      return new Response(JSON.stringify({ documents: [{ id: "invoice-test" }] }), { status: 201, headers: { "content-type": "application/json" } });
    } });
    const issuer = new PlugNotasNfseIssuer({ enabled: true, binding: binding("PLUGNOTAS"), readSecret: async () => "synthetic-secret", transport });
    assert.deepEqual(await issuer.issue({ ...request, service: { ...request.service, ratePercent } }), { kind: "accepted", externalId: "invoice-test" });
    assert.equal(bodies.length, 1);
    const payload = bodies[0] as { idIntegracao: string; servico: { valor: { servico: number }; iss: { aliquota: number } } }[];
    assert.equal(payload[0].idIntegracao, request.stableKey);
    assert.equal(payload[0].servico[0].valor.servico, 123.45);
    assert.equal(payload[0].servico[0].iss.aliquota, expected);
  }
});
