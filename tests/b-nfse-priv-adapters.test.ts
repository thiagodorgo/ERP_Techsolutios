import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import { createNfseIssuerRegistry } from "../src/modules/fiscal/nfse-provider.registry.js";
import { FocusNfseIssuer } from "../src/modules/fiscal/providers/focusnfe/focusnfe.adapter.js";
import { NfeIoNfseIssuer } from "../src/modules/fiscal/providers/nfeio/nfeio.adapter.js";
import { PlugNotasNfseIssuer } from "../src/modules/fiscal/providers/plugnotas/plugnotas.adapter.js";
import type { PrivateNfseBinding, PrivateNfseRequest, PrivateNfseResponse } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";
import { PROVIDER_CATALOG } from "../src/modules/subscription-billing/providers/provider.catalog.js";

const binding: PrivateNfseBinding = {
  tenantId: "org-test", issuerSettingId: "setting-v1", providerCode: "FOCUSNFE", environment: "sandbox",
  contractVersion: "focus-v2", credentialSecretRef: "vault-ref", active: true,
  emitterId: "company-test", route: "municipal", taxProfile: { municipalRegistration: "12345" },
};
const request = {
  stableKey: "nfse-document-test", issuer: { document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: "vault-ref" },
  recipient: { role: "OWNER" as const, partyId: "party-test", displayName: "Empresa de teste", documentType: "CNPJ" as const,
    documentKey: "00000000000191", street: "Rua de teste", number: "1", neighborhood: "Centro", city: "Cidade de teste", state: "SP", postalCode: "01000000", ibgeCode: "3550308" },
  service: { serviceCode: "010101", nationalServiceCode: "010101", municipalServiceCode: "1.01", description: "Serviço de teste", amountCents: "12345", issCents: "246", ratePercent: "2", isWithheld: false, regime: "normal", taxCode: "ISS", provisionMunicipalityCode: "3550308", issuerMunicipalityCode: "3550308", businessDate: "2026-12-30", competence: "2026-12-30" },
};
function rig(provider: "FOCUSNFE" | "NFEIO" | "PLUGNOTAS", responses: PrivateNfseResponse[] = [], enabled = true, overrides: Partial<PrivateNfseBinding> = {}) {
  const calls: PrivateNfseRequest[] = []; let secrets = 0;
  const versions = { FOCUSNFE: "focus-v2", NFEIO: "nfeio-v1", PLUGNOTAS: "2.4.2" };
  const selected = { ...binding, providerCode: provider, contractVersion: versions[provider], taxProfile: { regimeTributario: "normal", municipalRegistration: "12345", issTipoTributacao: "1", issExigibilidade: "1" }, ...overrides };
  const deps = { enabled, binding: selected, readSecret: async () => { secrets++; return "synthetic-secret"; },
    transport: async (input: PrivateNfseRequest) => { calls.push(input); const response = responses.shift(); if (!response) throw new Error("unexpected request"); return response; } };
  const issuer = provider === "FOCUSNFE" ? new FocusNfseIssuer(deps) : provider === "NFEIO" ? new NfeIoNfseIssuer(deps) : new PlugNotasNfseIssuer(deps);
  const context = { ...request.issuer, issuerSettingId: binding.issuerSettingId, tenantId: binding.tenantId };
  return { issuer, selected, calls, context, secrets: () => secrets };
}

test("T-OFF-01 stand-by não lê segredo nem toca rede", async () => {
  for (const provider of ["FOCUSNFE", "NFEIO", "PLUGNOTAS"] as const) {
    const r = rig(provider, [], false);
    await assert.rejects(r.issuer.issue(request), { code: "nfse_dispatch_closed" });
    await assert.rejects(r.issuer.lookup(request.stableKey), { code: "nfse_dispatch_closed" });
    await assert.rejects(r.issuer.queryStatus(r.context, { stableKey: request.stableKey }), { code: "nfse_dispatch_closed" });
    await assert.rejects(r.issuer.cancel({ issuer: r.context, target: { stableKey: request.stableKey }, stableKey: "cancel-test", reason: "Cancelamento solicitado no teste" }), { code: "nfse_dispatch_closed" });
    assert.equal(r.calls.length, 0); assert.equal(r.secrets(), 0);
  }
});
test("T-F-03 Focus congela rota municipal/nacional e ciclo completo", async () => {
  const r = rig("FOCUSNFE", [{ status: 202, body: { ref: request.stableKey, status: "processando_autorizacao" } },
    { status: 200, body: { status: "autorizado", numero: "42" } }, { status: 202, body: { status: "processando_cancelamento" } }]);
  assert.deepEqual(await r.issuer.issue(request), { kind: "accepted", externalId: request.stableKey });
  assert.equal(r.calls[0].path, "/nfse?ref=nfse-document-test");
  assert.equal((r.calls[0].body as any).servico.valor_servicos, 123.45);
  assert.equal((r.calls[0].body as any).servico.aliquota, 0.02);
  assert.equal((r.calls[0].body as any).servico.iss_retido, false);
  assert.deepEqual(await r.issuer.queryStatus(r.context, { externalId: request.stableKey }), { kind: "confirmed", number: "42" });
  assert.equal(r.calls[1].path, "/nfse/nfse-document-test");
  assert.deepEqual(await r.issuer.cancel({ issuer: r.context, target: { externalId: request.stableKey }, stableKey: "cancel-test", reason: "Cancelamento solicitado no teste" }), { kind: "accepted" });
  assert.equal(r.calls[2].method, "DELETE");
});
test("T-N-04 NFE.io recupera 202 por externalId e baixa bytes", async () => {
  const r = rig("NFEIO", [{ status: 202, location: "/v1/companies/company-test/serviceinvoices/invoice-test", body: { id: "invoice-test", flowStatus: "WaitingSend" } },
    { status: 200, body: [{ id: "invoice-test", externalId: request.stableKey, flowStatus: "Issued", number: "42" }] },
    { status: 200, bytes: new TextEncoder().encode("%PDF-test"), contentType: "application/pdf" }]);
  assert.deepEqual(await r.issuer.issue(request), { kind: "accepted", externalId: "invoice-test" });
  assert.equal((r.calls[0].body as any).externalId, request.stableKey);
  assert.equal((r.calls[0].body as any).servicesAmount, 123.45);
  assert.deepEqual(await r.issuer.lookup(request.stableKey), { found: true, externalId: "invoice-test" });
  assert.equal(r.calls[1].path, "/v1/companies/company-test/serviceinvoices/external/nfse-document-test");
  const pdf = await r.issuer.fetchPdf({ tenantId: binding.tenantId, issuerSettingId: binding.issuerSettingId, yardId: "yard-test", externalId: "invoice-test" });
  assert.equal(new TextDecoder().decode(pdf.bytes), "%PDF-test"); assert.equal(r.calls.filter(c => c.method === "POST").length, 1);
});
test("T-P-05 PlugNotas preserva idIntegracao e protocolo", async () => {
  const r = rig("PLUGNOTAS", [{ status: 201, body: { documents: [{ id: "invoice-test", idIntegracao: request.stableKey }] } },
    { status: 200, body: { data: { protocol: "protocol-test" } } }, { status: 200, body: { data: { status: "CONCLUIDO", protocol: "protocol-test" } } }]);
  assert.deepEqual(await r.issuer.issue(request), { kind: "accepted", externalId: "invoice-test" });
  assert.equal((r.calls[0].body as any[]).length, 1); assert.equal((r.calls[0].body as any[])[0].idIntegracao, request.stableKey);
  assert.deepEqual(await r.issuer.cancel({ issuer: r.context, target: { externalId: "invoice-test" }, stableKey: "cancel-test", reason: "Cancelamento solicitado no teste" }), { kind: "accepted", providerEventId: "protocol-test" });
  assert.deepEqual(await r.issuer.lookupCancel(r.context, "protocol-test", { externalId: "invoice-test" }), { found: true, outcome: "accepted", providerEventId: "protocol-test" });
  assert.equal(r.calls[2].path, "/nfse/cancelar/status/protocol-test");
});
test("T-AUD-09 resposta desconhecida ou incompleta não autoriza nem vaza texto livre", async () => {
  for (const provider of ["FOCUSNFE", "NFEIO", "PLUGNOTAS"] as const) {
    const r = rig(provider, [{ status: 400, body: { message: "synthetic-secret <xml> Dados pessoais" } }]);
    const status = await r.issuer.issue(request);
    assert.deepEqual(status, { kind: "rejected", code: "private_provider_rejected" });
    assert.doesNotMatch(JSON.stringify(status), /synthetic-secret|<xml>|Dados pessoais/);
  }
});
test("T-SEL-06 contexto de outra organização recusa antes do segredo", async () => {
  const r = rig("NFEIO");
  await assert.rejects(r.issuer.queryStatus({ ...r.context, tenantId: "other-org" }, { externalId: "invoice-test" }), { code: "nfse_dispatch_closed" });
  assert.equal(r.secrets(), 0); assert.equal(r.calls.length, 0);
});
test("T-WH-08 NFE.io verifica os bytes exatos do aviso antes de devolver referência", async () => {
  const rawBody = Buffer.from(JSON.stringify({ id: "invoice-test", externalId: request.stableKey, flowStatus: "Issued" }));
  const signature = `sha1=${createHmac("sha1", "synthetic-secret").update(rawBody).digest("hex")}`;
  const r = rig("NFEIO");
  assert.equal((await r.issuer.verifyWebhook({ rawBody, headers: { "x-hub-signature": signature } })).ok, true);
  assert.deepEqual(await r.issuer.verifyWebhook({ rawBody: Buffer.concat([rawBody, Buffer.from(" ")]), headers: { "x-hub-signature": signature } }), { ok: false });
  assert.equal(r.calls.length, 0);
});
test("T-PORT-01 registry preserva Nacional padrão e não cria privada desligada", async () => {
  const national = new ClosedNfseIssuer(); let builds = 0;
  const registry = createNfseIssuerRegistry({ enabled: false, national, createPrivate: () => { builds++; return rig("FOCUSNFE").issuer; } });
  assert.equal(registry.resolve(), national);
  assert.ok(registry.resolve(binding) instanceof ClosedNfseIssuer);
  assert.equal(builds, 0);
});

test("T-CONTRACT-12 estado de outro fornecedor não confirma nota", async () => {
  const r = rig("FOCUSNFE", [{ status: 200, body: { status: "Issued", number: "42" } }]);
  assert.deepEqual(await r.issuer.queryStatus(r.context, { externalId: "invoice-test" }), { kind: "other", text: "private_provider_unknown_status" });
});
test("T-CONTRACT-12 Focus autorizado exige o campo numero do contrato Focus", async () => {
  const r = rig("FOCUSNFE", [{ status: 200, body: { status: "autorizado", number: "42" } }]);
  assert.deepEqual(await r.issuer.queryStatus(r.context, { externalId: "invoice-test" }), { kind: "other", text: "private_provider_incomplete" });
});

test("T-F-03 Focus Nacional exige perfil aprovado e DPS antes de ler segredo", async () => {
  const r = rig("FOCUSNFE", [{ status: 202, body: { ref: request.stableKey } }], true, { route: "national" });
  await assert.rejects(r.issuer.issue(request), { code: "private_fiscal_data_incomplete" });
  assert.equal(r.secrets(), 0); assert.equal(r.calls.length, 0);
});
test("T-F-03 Focus Nacional usa campos aprovados e número reservado", async () => {
  const r = rig("FOCUSNFE", [{ status: 202, body: { ref: request.stableKey } }], true, { route: "national", taxProfile: { regimeTributario: "simples_nacional", codigoOpcaoSimplesNacional: "3", regimeEspecialTributacao: "0", tributacaoIss: "1", cTribNac: "010101", ibsCbs: { enviar: false } } });
  const document = { dpsNumber: "17", dpsSeries: "1" } as import("../src/modules/fiscal/fiscal-document.types.js").FiscalDocument;
  assert.deepEqual(await r.issuer.issue(request, document), { kind: "accepted", externalId: request.stableKey });
  assert.equal(r.calls[0].path, "/nfsen?ref=nfse-document-test");
  assert.equal((r.calls[0].body as any).numero_dps, "17");
  assert.equal((r.calls[0].body as any).codigo_opcao_simples_nacional, "3");
  assert.equal((r.calls[0].body as any).valor_servico, 123.45);
});

test("T-F-03 PDF Focus aceita URL do host contratado e conserva bytes", async () => {
  const r = rig("FOCUSNFE", [{ status: 200, body: { status: "autorizado", numero: "42", url_danfse: new URL("/arquivos/fixture-test.pdf", PROVIDER_CATALOG.focusnfe.hosts.production).href } }, { status: 200, bytes: new TextEncoder().encode("%PDF-test"), contentType: "application/pdf" }], true, { environment: "production" });
  const result = await r.issuer.fetchPdf({ tenantId: binding.tenantId, issuerSettingId: binding.issuerSettingId, yardId: "yard-test", externalId: "invoice-test" });
  assert.equal(Buffer.from(result.bytes).toString(), "%PDF-test"); assert.equal(r.calls[1].path, "/arquivos/fixture-test.pdf");
});

test("T-F-03 código nacional vem do serviço congelado e não do padrão do emitente", async () => {
  const r = rig("FOCUSNFE", [{ status: 202, body: { ref: request.stableKey } }], true, { route: "national", taxProfile: { regimeTributario: "simples_nacional", codigoOpcaoSimplesNacional: "3", regimeEspecialTributacao: "0", tributacaoIss: "1", cTribNac: "999999", ibsCbs: { enviar: false } } });
  const input = { ...request, service: { ...request.service, nationalServiceCode: "010101" } };
  const document = { dpsNumber: "17", dpsSeries: "1" } as import("../src/modules/fiscal/fiscal-document.types.js").FiscalDocument;
  await r.issuer.issue(input, document);
  assert.equal((r.calls[0].body as any).codigo_tributacao_nacional_iss, "010101");
});

test("T-P-05 PlugNotas serializa os tipos de ISS da especificação 2.4.2", async () => {
  const r = rig("PLUGNOTAS", [{ status: 201, body: { documents: [{ id: "invoice-test" }] } }]);
  await r.issuer.issue(request);
  const iss = (r.calls[0].body as any[])[0].servico[0].iss;
  assert.equal(iss.aliquota, 2); assert.equal(iss.tipoTributacao, 1); assert.equal(iss.exigibilidade, 1); assert.equal(iss.retido, false);
});
test("T-P-05 consulta resumida usa numeroNfse e não o número do RPS", async () => {
  const r = rig("PLUGNOTAS", [{ status: 200, body: [{ situacao: "CONCLUIDO", numero: 99, numeroNfse: "42" }] }]);
  assert.deepEqual(await r.issuer.queryStatus(r.context, { externalId: "invoice-test" }), { kind: "confirmed", number: "42" });
  assert.equal(r.calls[0].path, "/nfse/consultar/invoice-test");
});
test("T-P-05 cancelamento usa motivo e lê data.protocol e data.status", async () => {
  const r = rig("PLUGNOTAS", [{ status: 200, body: { data: { protocol: "protocol-test" } } }, { status: 200, body: { data: { status: "CONCLUIDO", protocol: "protocol-test" } } }]);
  const reason = "Cancelamento solicitado no teste";
  assert.deepEqual(await r.issuer.cancel({ issuer: r.context, target: { externalId: "invoice-test" }, stableKey: "cancel-test", reason }), { kind: "accepted", providerEventId: "protocol-test" });
  assert.deepEqual(r.calls[0].body, { motivo: reason });
  assert.deepEqual(await r.issuer.lookupCancel(r.context, "protocol-test", { externalId: "invoice-test" }), { found: true, outcome: "accepted", providerEventId: "protocol-test" });
});

test("T-N-04 aceite 202 sem corpo usa Location da empresa congelada", async () => {
  const r = rig("NFEIO", [{ status: 202, location: "/v1/companies/company-test/serviceinvoices/invoice-test" }]);
  assert.deepEqual(await r.issuer.issue(request), { kind: "accepted", externalId: "invoice-test" });
  const missing = rig("NFEIO", [{ status: 202, body: { id: "invoice-test" } }]);
  assert.deepEqual(await missing.issuer.issue(request), { kind: "unknown" });
  assert.equal(missing.calls.length, 1);
});
test("T-N-04 recuperação usa endpoint external e filtra serviceInvoices", async () => {
  const r = rig("NFEIO", [{ status: 200, body: { serviceInvoices: [{ id: "not-the-invoice", externalId: "different-ref", flowStatus: "Issued" }, { id: "invoice-test", externalId: request.stableKey, flowStatus: "WaitingSend" }], page: 1 } }]);
  assert.deepEqual(await r.issuer.lookup(request.stableKey), { found: true, externalId: "invoice-test" });
  assert.equal(r.calls[0].path, "/v1/companies/company-test/serviceinvoices/external/nfse-document-test");
});

test("T-IDEM-11 conflito 409 permanece incerto até consultar o provedor", async () => {
  for (const provider of ["FOCUSNFE", "NFEIO", "PLUGNOTAS"] as const) {
    const r = rig(provider, [{ status: 409, body: { message: "synthetic private response" } }]);
    assert.deepEqual(await r.issuer.issue(request), { kind: "unknown" }); assert.equal(r.calls.length, 1);
  }
});
test("T-WH-08 NFE.io aceita o hexadecimal maiúsculo documentado sem alterar os bytes", async () => {
  const rawBody = Buffer.from(JSON.stringify({ id: "invoice-test", externalId: request.stableKey, flowStatus: "Issued" }));
  const signature = `sha1=${createHmac("sha1", "synthetic-secret").update(rawBody).digest("hex").toUpperCase()}`;
  const r = rig("NFEIO");
  assert.equal((await r.issuer.verifyWebhook({ rawBody, headers: { "x-hub-signature": signature } })).ok, true);
});

test("T-AUD-09 erro HTTP na consulta não declara a nota rejeitada", async () => {
  const r = rig("NFEIO", [{ status: 400, body: { message: "synthetic-secret <xml> Dados pessoais" } }]);
  await assert.rejects(r.issuer.queryStatus(r.context, { externalId: "invoice-test" }), (error: unknown) => {
    assert.equal((error as { code: string }).code, "private_provider_lookup_failed");
    assert.match(String(error), /Não foi possível confirmar/);
    assert.doesNotMatch(String(error), /synthetic-secret|<xml>|Dados pessoais/); return true;
  });
});
test("T-IDEM-11 referência Focus já existente exige consulta sem rejeitar a emissão", async () => {
  const r = rig("FOCUSNFE", [{ status: 422, body: { mensagem: "Esta referência já existe" } }]);
  assert.deepEqual(await r.issuer.issue(request), { kind: "unknown" });
});

test("T-P-05 erro HTTP na consulta de protocolo não confirma cancelamento", async () => {
  const r = rig("PLUGNOTAS", [{ status: 400, body: { data: { status: "CONCLUIDO", protocol: "protocol-test" } } }]);
  await assert.rejects(r.issuer.lookupCancel(r.context, "protocol-test", { externalId: "invoice-test" }),
    (error: unknown) => (error as { code: string }).code === "private_provider_lookup_failed");
});
