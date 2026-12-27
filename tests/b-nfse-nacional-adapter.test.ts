import assert from "node:assert/strict";
import test from "node:test";

import {
  NationalNfseAdapter,
  type NationalNfseIssueEnvelope,
} from "../src/modules/fiscal/providers/national/national-nfse.adapter.js";
import {
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import {
  FIXTURE_ACCESS_KEY_V102,
  FIXTURE_DPS_V102,
  FIXTURE_NFSE_V102,
  NS,
} from "./helpers/fake-providers/nfse-national.js";

const dps = { dpsId: "dps-sintetica", xml: FIXTURE_DPS_V102 };
const confirmed = {
  kind: "confirmed",
  accessKey: FIXTURE_ACCESS_KEY_V102,
  number: "42",
  xml: FIXTURE_NFSE_V102,
} as const;
const unknown = { kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN };

// Protocolo exclusivo deste teste. O único documento reconhecido é a fixture integral.
const fakeEnvelope: NationalNfseIssueEnvelope = {
  encode: (request) => JSON.stringify({ synthetic: request }),
  decode: ({ body }) => JSON.parse(body),
  verifyConfirmation: (request, result) =>
    request.dpsId === dps.dpsId && request.xml === dps.xml &&
    result.xml === confirmed.xml && result.accessKey === confirmed.accessKey &&
    result.number === confirmed.number,
};

async function issue(reply: Response | Error, envelope = fakeEnvelope) {
  const calls: string[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push(method + " " + url + " " + body);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const result = await new NationalNfseAdapter(client, envelope).issue(dps);
  assert.deepEqual(calls, ["POST https://sefin.nfse.gov.br/v2/nfse " + JSON.stringify({ synthetic: dps })]);
  return result;
}

test("T-NAC-F2-CONFIRMACAO | devolve apenas a nota verificada e completa", async () => {
  const response = new Response(JSON.stringify({ ...confirmed, raw: "privado" }), { status: 201 });
  assert.deepEqual(await issue(response), confirmed);
});

test("T-NAC-F2-CONFIRMACAO | confirmação ilegível ou incompleta continua recuperável", async () => {
  for (const fields of [
    { accessKey: "B".repeat(50) },
    { number: "43" },
    { xml: FIXTURE_NFSE_V102.replace("</Nfse>", "") },
  ]) {
    const response = new Response(JSON.stringify({ ...confirmed, ...fields }));
    assert.deepEqual(await issue(response), unknown, JSON.stringify(fields));
  }
});

test("T-NAC-F2-CONFIRMACAO | exige campos completos e a F0 antes da verificação integral", async () => {
  const envelope = { ...fakeEnvelope, verifyConfirmation: () => true };
  for (const fields of [
    { accessKey: undefined },
    { accessKey: "A".repeat(49) },
    { accessKey: "!".repeat(50) },
    { number: undefined },
    { number: " " },
    { xml: undefined },
    { xml: "" },
    { xml: FIXTURE_NFSE_V102.replace(NS, "urn:outro") },
    { xml: FIXTURE_NFSE_V102.replace("1.02", "1.01") },
    { xml: "<!DOCTYPE Nfse>" + FIXTURE_NFSE_V102 },
    { xml: "<!ENTITY x 'privado'>" + FIXTURE_NFSE_V102 },
    { xml: FIXTURE_NFSE_V102 + "é".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES / 2) },
  ]) {
    const decoded = JSON.stringify({ ...confirmed, ...fields });
    const decode = () => JSON.parse(decoded);
    const result = await issue(new Response("sintético"), { ...envelope, decode });
    assert.deepEqual(result, unknown, decoded.slice(0, 100));
  }
});

test("T-NAC-F2-INCERTO | falhas e respostas ambíguas fazem um POST sem expor o corpo", async () => {
  const rejection = JSON.stringify({ kind: "rejected", message: "privado" });
  for (const reply of [
    new Response(rejection, { status: 503 }),
    new Response(rejection, { status: 408 }),
    new Error("falha privada do transporte"),
    new Response("privado", { status: 400 }),
    new Response(null, { status: 204 }),
    new Response(JSON.stringify({ kind: "inesperado" })),
    new Response(JSON.stringify(confirmed), { status: 400 }),
  ]) {
    assert.deepEqual(await issue(reply), unknown);
  }
});

test("T-NAC-F2-REJEICAO | somente a rejeição definitiva devolve o código seguro da F0", async () => {
  const body = JSON.stringify({ kind: "rejected", code: "privado", xml: FIXTURE_NFSE_V102 });
  assert.deepEqual(await issue(new Response(body, { status: 422 })), {
    kind: "rejected",
    code: NATIONAL_ERROR_CODE_REJECTED,
  });
});
