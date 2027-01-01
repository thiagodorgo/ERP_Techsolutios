import assert from "node:assert/strict";
import test from "node:test";

import { env } from "../src/config/env.js";
import {
  createNationalNfseChannel,
  resolveNationalNfseProductionChannel,
} from "../src/modules/fiscal/providers/national/national-nfse.channel.js";

import { nationalNfseTlsCredential as credential } from "./fixtures/national-nfse-tls-credential.js";

const issuer = {
  documentType: "CNPJ" as const,
  documentKey: "00000000000000",
  name: "Prestador de teste",
  municipalRegistration: "IMTESTE",
  taxRegime: { simplesNacional: "1" as const, specialRegime: "0" as const },
  nationalTaxCode: "010204",
};

function deps(overrides: Partial<Parameters<typeof createNationalNfseChannel>[0]> = {}) {
  return {
    enabled: true,
    environment: "2" as const,
    applicationVersion: "1.0.0",
    certificates: { async getTlsCredential() { return credential; } },
    signer: { async signDps() { throw new Error("não assina no teste"); } },
    signCancellation: async () => "signed",
    resolveIssuer: async () => issuer,
    resolveActionIssuer: async () => ({
      documentType: "CNPJ" as const,
      documentKey: "00000000000000",
      environment: "2" as const,
    }),
    listActiveOrganizations: async () => ["org-fake"],
    municipalityEvidence: { requiredParameterNames: ["issRate"], port: { lookup: async () => null } },
    ...overrides,
  };
}

test("CA-Y5-NAC-5 · a fábrica de produção devolve undefined com a flag OFF", async () => {
  const previous = env.NFSE_NATIONAL_ENABLED;
  env.NFSE_NATIONAL_ENABLED = false;
  try {
    assert.equal(await resolveNationalNfseProductionChannel(), undefined);
  } finally {
    env.NFSE_NATIONAL_ENABLED = previous;
  }
});

test("CA-Y5-NAC-5 · flag ON sem certificado produz canal fechado (nenhuma rede/job)", async () => {
  const previous = env.NFSE_NATIONAL_ENABLED;
  env.NFSE_NATIONAL_ENABLED = true;
  try {
    const channel = await resolveNationalNfseProductionChannel();
    assert.ok(channel, "a fábrica monta a composição mesmo antes da credencial");
    assert.equal(await channel.channelEnabled(), false, "sem certificado o canal recusa ligar");
    assert.deepEqual(await channel.listActiveOrganizations(), [], "nenhuma organização sem identidade aprovada");
    assert.equal(await channel.issuer.resolveDps({} as never), undefined, "sem identidade não resolve DPS");
    assert.equal(await channel.issuer.resolveAction({ tenantId: "t", document: "d" } as never), undefined, "sem identidade não resolve ação");
  } finally {
    env.NFSE_NATIONAL_ENABLED = previous;
  }
});

test("CA-Y5-NAC-5 · canal composto abre com certificado e resolve DPS/ação pela fábrica", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2030-01-01T00:00:00Z"));
  const channel = createNationalNfseChannel(deps());
  assert.equal(await channel.channelEnabled(), true);

  const dps = await channel.issuer.resolveDps({ tenantId: "t", issuerSettingId: "i" } as never);
  assert.ok(dps);
  assert.equal(dps.issuer.documentKey, "00000000000000");
  assert.equal(dps.nationalTaxCode, "010204");
  assert.equal(typeof dps.client.issue, "function");

  const action = await channel.issuer.resolveAction({ tenantId: "t", document: "00000000000000" } as never);
  assert.ok(action);
  assert.equal(action.documentKey, "00000000000000");
  assert.equal(await action.signCancellation(undefined as never), "signed");
});

test("CA-Y5-NAC-5 · canal desligado não consulta o certificado", async () => {
  let probes = 0;
  const channel = createNationalNfseChannel(deps({
    enabled: false,
    certificates: { async getTlsCredential() { probes += 1; return credential; } },
  }));
  assert.equal(await channel.channelEnabled(), false);
  assert.equal(await channel.channelEnabled(), false);
  assert.equal(probes, 0, "OFF não toca a porta de certificado");
});