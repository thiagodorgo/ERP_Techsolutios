import assert from "node:assert/strict";
import test from "node:test";
import { parseIssuerSetting } from "../src/modules/fiscal/fiscal.validators.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { toIssuerSettingDto } from "../src/modules/fiscal/fiscal.dto.js";
const body = { scopeType: "TENANT", issuerDocument: "00000000000191", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test", effectiveFrom: "2026-12-01" };

test("T-SEL-06 configuração antiga escolhe Nacional sem ativar privada", () => {
  const parsed = parseIssuerSetting(body);
  assert.equal(parsed.providerCode, "NATIONAL");
  assert.equal(parsed.providerEnvironment, "sandbox");
  assert.equal(parsed.providerContractVersion, "1.02");
});
test("T-SEL-06 seleção privada rejeita contrato desconhecido e segredo no identificador", () => {
  assert.throws(() => parseIssuerSetting({ ...body, providerCode: "NFEIO", providerContractVersion: "unknown", providerEmitterId: "company-test" }));
  assert.throws(() => parseIssuerSetting({ ...body, providerCode: "NFEIO", providerContractVersion: "nfeio-v1", providerEmitterId: "https://credential.invalid/?token=secret" }));
});
test("T-ORIG-07 versão fiscal nova preserva seleção da versão anterior", async () => {
  const repo = new InMemoryFiscalRepository();
  const input = { ...parseIssuerSetting({ ...body, providerCode: "FOCUSNFE", providerContractVersion: "focus-v2", providerRoute: "municipal" }), tenantId: "org-test", createdBy: "actor-test" };
  const first = await repo.createIssuerSetting(input);
  const second = await repo.createIssuerSetting({ ...input, supersedesSettingId: first.id, providerCode: "PLUGNOTAS", providerContractVersion: "2.4.2" });
  assert.equal((await repo.findIssuerSettingById("org-test", first.id))?.providerCode, "FOCUSNFE");
  assert.equal(second.providerCode, "PLUGNOTAS"); assert.equal(second.status, "DRAFT");
  assert.equal(await repo.findIssuerSettingById("other-org", first.id), undefined);
  const dto = toIssuerSettingDto(first);
  assert.equal(dto.providerCode, "FOCUSNFE");
  assert.equal("credentialSecretRef" in dto, false);
});

test("T-SEL-06 perfil fiscal versionado aceita apenas códigos e rejeita segredo", () => {
  const profile = { regimeTributario: "simples_nacional", codigoOpcaoSimplesNacional: "3", regimeEspecialTributacao: "0", tributacaoIss: "1", cTribNac: "010101", ibsCbs: { enviar: false } };
  const selected = parseIssuerSetting({ ...body, providerCode: "FOCUSNFE", providerFiscalProfile: profile });
  assert.deepEqual(selected.providerFiscalProfile, profile);
  assert.throws(() => parseIssuerSetting({ ...body, providerFiscalProfile: { api_token: "synthetic-secret" } }));
  assert.throws(() => parseIssuerSetting({ ...body, providerFiscalProfile: { cTribNac: "synthetic-secret" } }));
});
