import assert from "node:assert/strict";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import test from "node:test";

import { createNationalNfseChannel, type NationalNfseChannelDeps } from "../src/modules/fiscal/providers/national/national-nfse.channel.js";
import type { FiscalTlsCredential } from "../src/modules/fiscal/providers/national/national-nfse.mtls.js";
import { nationalNfseTlsCredential as credential } from "./fixtures/national-nfse-tls-credential.js";

function setup(value: FiscalTlsCredential | null, enabled = true) {
  const calls: string[] = [];
  const signals: AbortSignal[] = [];
  const deps: NationalNfseChannelDeps = {
    enabled, environment: "2", applicationVersion: "test",
    certificates: { async getTlsCredential(signal) { signals.push(signal); return value; } },
    signer: { async signDps() { calls.push("sign"); throw new Error("unused"); } },
    signCancellation: async () => { calls.push("cancel"); throw new Error("unused"); },
    resolveIssuer: async () => { calls.push("issuer"); return undefined; },
    resolveActionIssuer: async () => { calls.push("action"); return undefined; },
    listActiveOrganizations: async () => { calls.push("tenants"); return []; },
    municipalityEvidence: { requiredParameterNames: [], port: { lookup: async () => null } },
  };
  return { channel: createNationalNfseChannel(deps), calls, signals, deps };
}

const certificate = new X509Certificate(credential.certPem);
const validFrom = Date.parse(certificate.validFrom);
const validTo = Date.parse(certificate.validTo);
const otherKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey
  .export({ format: "pem", type: "pkcs8" }).toString();

for (const [label, value] of [
  ["certificado ausente", null],
  ["credencial indisponível", { ...credential, available: false }],
  ["certificado inválido", { ...credential, certPem: "invalid" }],
  ["chave inválida", { ...credential, keyPem: "invalid" }],
  ["chave de outro certificado", { ...credential, keyPem: otherKey }],
] as const) {
  test(`T-NAC-05/06 [CA-05/06] prontidão fecha com ${label}`, async (t) => {
    t.mock.method(Date, "now", () => validFrom + 1);
    const { channel, calls, signals } = setup(value);
    assert.equal(await channel.channelEnabled(), false);
    assert.deepEqual(calls, []);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
  });
}

for (const [label, at, expected] of [
  ["antes da vigência", validFrom - 1, false],
  ["início da vigência", validFrom, true],
  ["último instante válido", validTo - 1, true],
  ["instante da expiração", validTo, false],
  ["depois da expiração", validTo + 1, false],
] as const) {
  test(`T-NAC-05/06 [CA-05/06] prontidão verifica ${label}`, async (t) => {
    t.mock.method(Date, "now", () => at);
    const { channel, calls } = setup(credential);
    assert.equal(await channel.channelEnabled(), expected);
    assert.deepEqual(calls, []);
  });
}

test("T-NAC-05/06 [CA-05/06] prontidão revalida credencial renovada e fecha na revogação", async (t) => {
  t.mock.method(Date, "now", () => validFrom + 1);
  const { deps, calls } = setup(credential);
  let current: FiscalTlsCredential | null = { ...credential, certPem: "invalid" };
  const channel = createNationalNfseChannel({
    ...deps, certificates: { async getTlsCredential() { return current; } },
  });
  assert.equal(await channel.channelEnabled(), false);
  current = credential;
  assert.equal(await channel.channelEnabled(), true);
  current = null;
  assert.equal(await channel.channelEnabled(), false);
  assert.deepEqual(calls, []);
});
