import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import { Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { checkServerIdentity, type SecureContext } from "node:tls";

import { NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";
import { NATIONAL_MAX_REQUEST_BODY_BYTES } from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import {
  NationalNfseHttpClient,
  type NationalNfseTransportRequest,
} from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import {
  createNationalNfseMtlsTransport,
  type FiscalCertificatePort,
} from "../src/modules/fiscal/providers/national/national-nfse.mtls.js";

// Par EC autossinado gerado exclusivamente para este teste, válido de 2026 a 2036.
const credential = {
  available: true,
  keyPem: createPrivateKey({
    key: Buffer.from(
      "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgZhtwvCG3LYJU38XR" +
      "SikuhproOA/5oW8k1hs6NmB0MIOhRANCAARvvkwOu+zbyv0HP7VEWZESnXqO5Qba" +
      "o0GzOP3IjSYH2/5glj7wLil4at1X50EDwmPW9tPrXx0pYmP05zoe2Kc9",
      "base64",
    ),
    format: "der",
    type: "pkcs8",
  }).export({ format: "pem", type: "pkcs8" }).toString(),
  certPem: `-----BEGIN CERTIFICATE-----
MIIBmjCCAUGgAwIBAgIUVKiv+lo8xdI6xI2lcZnlqsjnK4gwCgYIKoZIzj0EAwIw
IzEhMB8GA1UEAwwYU3ludGhldGljIE5GUy1lIFRMUyB0ZXN0MB4XDTI2MTIyODAz
MzUxN1oXDTM2MTIyNTAzMzUxN1owIzEhMB8GA1UEAwwYU3ludGhldGljIE5GUy1l
IFRMUyB0ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEb75MDrvs28r9Bz+1
RFmREp16juUG2qNBszj9yI0mB9v+YJY+8C4peGrdV+dBA8Jj1vbT618dKWJj9Oc6
HtinPaNTMFEwHQYDVR0OBBYEFNmy0wSHuuvgBJkbRifmFPNJoYrPMB8GA1UdIwQY
MBaAFNmy0wSHuuvgBJkbRifmFPNJoYrPMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZI
zj0EAwIDRwAwRAIgYQtUnapkE7LKh22++VRsD9hOLDfpzElABFnZ64hJ7j8CIAXJ
UW7njcHYsxuQYVNnW8jB26wudAtbMAO3yxJJciU6
-----END CERTIFICATE-----`,
};

const target = "https://sefin.nfse.gov.br/v2/nfse";
const opaqueError = { name: "NationalNfseMtlsError", message: "Falha no transporte da NFS-e nacional." };

function outgoing(overrides: Partial<NationalNfseTransportRequest> = {}): NationalNfseTransportRequest {
  return { method: "POST", url: target, redirect: "manual", signal: new AbortController().signal, ...overrides };
}

function setClock(t: TestContext, now = "2030-01-01") {
  t.mock.method(Date, "now", () => Date.parse(now));
}

type ConnectionOptions = RequestOptions & { secureContext: SecureContext };

function setup(t: TestContext, options: {
  enabled?: boolean;
  getTlsCredential?: FiscalCertificatePort["getTlsCredential"];
} = {}) {
  const getTlsCredential: FiscalCertificatePort["getTlsCredential"] = options.getTlsCredential ?? (async () => credential);
  const load = t.mock.fn(getTlsCredential);
  const calls: ConnectionOptions[] = [];
  const bodies: (string | undefined)[] = [];
  const request = new EventEmitter();
  const response = new IncomingMessage(new Socket());
  const connect = t.mock.fn((configuration: ConnectionOptions, onResponse: (message: IncomingMessage) => void) => {
    calls.push(configuration);
    return {
      once: request.once.bind(request),
      end(body?: string) {
        bodies.push(body);
        if (response.statusCode !== undefined) onResponse(response);
      },
    };
  });
  const transport = createNationalNfseMtlsTransport({
    enabled: options.enabled ?? true,
    certificates: { getTlsCredential: load },
    connect,
  });
  return { transport, load, calls, bodies, request, response };
}

test("[T-NAC-06] canal OFF e destinos fora da allowlist não consultam credencial nem conectam", async (t) => {
  setClock(t);
  const off = setup(t, { enabled: false });
  await assert.rejects(off.transport(outgoing()), opaqueError);
  assert.equal(off.load.mock.callCount(), 0);
  assert.equal(off.calls.length, 0);

  const on = setup(t);
  for (const url of [
    "http://sefin.nfse.gov.br/v2/nfse",
    "https://sefin.nfse.gov.br.example/v2/nfse",
    "https://sefin.nfse.gov.br:8443/v2/nfse",
    "https://fiscal@sefin.nfse.gov.br/v2/nfse",
    "https://sefin.nfse.gov.br/v1/nfse",
  ]) {
    await assert.rejects(on.transport(outgoing({ url })), opaqueError);
  }
  await assert.rejects(on.transport(outgoing({ redirect: "follow" })), opaqueError);
  assert.equal(on.load.mock.callCount(), 0);
  assert.equal(on.calls.length, 0);
});

test("[T-NAC-06] credencial marcada indisponível fecha o canal mesmo com material válido", async (t) => {
  setClock(t);
  const { transport, calls, response } = setup(t, {
    getTlsCredential: async () => ({ ...credential, available: false }),
  });
  response.statusCode = 204;
  await assert.rejects(transport(outgoing()), opaqueError);
  assert.equal(calls.length, 0);
});

const testAccessKey = "1".repeat(50);
type ChannelGate = () => Promise<void>;
const tlsOperations = {
  despacho: (client: NationalNfseHttpClient, gate: ChannelGate) => client.issue("{}", gate),
  recuperação: (client: NationalNfseHttpClient, gate: ChannelGate) => client.lookup("DPS-sintetica", "GET", gate),
  consulta: (client: NationalNfseHttpClient, gate: ChannelGate) => client.lookupByAccessKey(testAccessKey, gate),
  reconciliação: (client: NationalNfseHttpClient, gate: ChannelGate) => client.lookupCancellationEvent(testAccessKey, gate),
};

for (const [operation, run] of Object.entries(tlsOperations)) {
  test(`[T-J1-NAC-5-TLS] fechamento durante a carga da credencial impede a conexão · ${operation}`, async (t) => {
    setClock(t);
    let open = true;
    const { transport, load, calls, bodies, response } = setup(t, {
      getTlsCredential: async () => {
        open = false;
        return credential;
      },
    });
    response.statusCode = 204;
    const client = new NationalNfseHttpClient(transport);
    const outcome = await run(client, async () => {
      if (!open) throw new NfseDispatchClosedError();
    }).then(() => "respondeu", (error: unknown) => error);

    assert.equal(load.mock.callCount(), 1);
    assert.equal(calls.length, 0, "a credencial carregada depois do fechamento não autoriza HTTPS");
    assert.deepEqual(bodies, []);
    assert.ok(outcome instanceof NfseDispatchClosedError, "a recusa sem envio deve chegar ao despacho");
  });
}

test("[T-NAC-06] credencial ausente, porta em erro e PEM inválido geram zero conexões", async (t) => {
  setClock(t);
  const mismatchedKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey
    .export({ type: "pkcs8", format: "pem" }).toString();
  for (const getTlsCredential of [
    async () => null,
    async () => { throw new Error("detalhe privado da porta"); },
    async () => ({ ...credential, certPem: "certificado inválido" }),
    async () => ({ ...credential, keyPem: "chave inválida" }),
    async () => ({ ...credential, keyPem: "" }),
    async () => ({ ...credential, keyPem: mismatchedKey }),
  ]) {
    const { transport, calls } = setup(t, { getTlsCredential });
    await assert.rejects(transport(outgoing()), opaqueError);
    assert.equal(calls.length, 0);
  }
});

for (const [condition, now] of [["expirado", "2037-01-01"], ["ainda sem vigência", "2025-01-01"]]) {
  test(`[T-NAC-06] certificado ${condition} gera zero conexões`, async (t) => {
    setClock(t, now);
    const { transport, calls } = setup(t);
    await assert.rejects(transport(outgoing()), opaqueError);
    assert.equal(calls.length, 0);
  });
}

test("[T-NAC-06] destino canônico recebe contexto mTLS, verificação TLS e o mesmo sinal", async (t) => {
  setClock(t);
  const { transport, calls, load, bodies, response } = setup(t);
  const outgoingRequest = outgoing({ body: '{"dpsXmlGZipB64":"exemplo"}' });
  response.statusCode = 200;

  const result = await transport(outgoingRequest);
  assert.equal(calls.length, 1);
  const [configuration] = calls;
  assert.equal(configuration.hostname, "sefin.nfse.gov.br");
  assert.equal(configuration.servername, "sefin.nfse.gov.br");
  assert.equal(configuration.protocol, "https:");
  assert.equal(configuration.path, "/v2/nfse");
  assert.equal(configuration.rejectUnauthorized, true);
  assert.equal(configuration.checkServerIdentity, checkServerIdentity);
  assert.equal(configuration.agent, false);
  assert.equal(configuration.signal, outgoingRequest.signal);
  assert.equal(load.mock.calls[0].arguments[0], outgoingRequest.signal);
  assert.ok(configuration.secureContext);
  assert.deepEqual(bodies, [outgoingRequest.body]);

  response.push(Buffer.from("resposta "));
  response.push(Buffer.from("fiscal"));
  response.push(null);
  assert.equal(await result.text(), "resposta fiscal");
});

test("[T-NAC-06] falha TLS é opaca", async (t) => {
  setClock(t);
  const { transport, request, calls } = setup(t);
  const pending = transport(outgoing());
  await Promise.resolve();
  assert.equal(calls.length, 1);
  request.emit("error", new Error("CERT_HAS_EXPIRED: detalhe privado do handshake"));
  await assert.rejects(pending, opaqueError);
});

test("[T-NAC-06] abortar antes ou durante a consulta da credencial evita a conexão", async (t) => {
  setClock(t);
  const controller = new AbortController();
  const { transport, calls, load } = setup(t, {
    getTlsCredential: async () => {
      controller.abort();
      return credential;
    },
  });
  await assert.rejects(transport(outgoing({ signal: AbortSignal.abort() })), opaqueError);
  assert.equal(load.mock.callCount(), 0);
  await assert.rejects(transport(outgoing({ signal: controller.signal })), opaqueError);
  assert.equal(load.mock.callCount(), 1);
  assert.equal(calls.length, 0);
});

test("[T-NAC-06] erro no fluxo após os cabeçalhos é opaco", async (t) => {
  setClock(t);
  const { transport, response } = setup(t);
  response.statusCode = 200;
  const result = await transport(outgoing());
  const reading = result.text();
  response.destroy(new Error("detalhe privado do socket"));
  await assert.rejects(reading, opaqueError);
});

test("[T-NAC-06] cliente corta o fluxo além do limite e não segue redirecionamento", async (t) => {
  setClock(t);
  const oversized = setup(t);
  oversized.response.statusCode = 200;
  oversized.response.push(Buffer.alloc(NATIONAL_MAX_REQUEST_BODY_BYTES + 1));
  const client = new NationalNfseHttpClient(oversized.transport);
  assert.equal((await client.lookup("DPS1")).kind, "unknown");
  assert.equal(oversized.response.destroyed, true);
  assert.equal(oversized.calls[0].path, "/v2/dps/DPS1");
  assert.deepEqual(oversized.bodies, [undefined]);

  const redirected = setup(t);
  redirected.response.statusCode = 302;
  redirected.response.headers.location = "https://example.invalid/redirect";
  assert.equal((await new NationalNfseHttpClient(redirected.transport).issue("{}")).kind, "unknown");
  assert.equal(redirected.response.destroyed, true);
  assert.equal(redirected.calls.length, 1);
});
