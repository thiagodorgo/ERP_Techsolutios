import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  NationalNfseAdapter,
  type NationalNfseIssueEnvelope,
} from "../src/modules/fiscal/providers/national/national-nfse.adapter.js";
import {
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import { renderNationalDanfseFiscalForDrawing } from "../src/modules/fiscal/providers/national/national-danfse.renderer.js";
import { NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";
import { NationalNfseIssuer } from "../src/modules/fiscal/providers/national/national-nfse.issuer.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import { EVENTO_ACCESS_KEY, eventoIssuer, signedCancelRequestXml } from "./fixtures/national-nfse-eventos-v102.js";
import type { NationalQueryIssuer } from "../src/modules/fiscal/providers/national/national-nfse.query-envelope.js";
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

const consultaKey = "355030812000000000000010000000000042261200001ABCD0";
const outraNotaKey = "355030812000000000000010000000000043261200001ABCD1";

function fiscalXml(chave: string, numero: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="${NS}" versao="1.02">
  <infNFSe Id="NFS${chave}">
    <xLocEmi>Município sintético</xLocEmi><xLocPrestacao>Município sintético</xLocPrestacao>
    <nNFSe>${numero}</nNFSe><xTribNac>Serviço sintético</xTribNac>
    <verAplic>fixture</verAplic><ambGer>1</ambGer><tpEmis>1</tpEmis>
    <cStat>100</cStat><dhProc>2026-12-26T09:04:05-03:00</dhProc><nDFSe>973</nDFSe>
    <emit>
      <CNPJ>00000000000001</CNPJ><xNome>Emitente sintético</xNome>
      <enderNac><xLgr>Rua Alfa</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac>
    </emit>
    <valores><vLiq>467.00</vLiq></valores>
    <DPS versao="1.02">
      <infDPS Id="DPS355030820000000000000100001000000000000123">
        <tpAmb>2</tpAmb><dhEmi>2026-12-26T09:00:00-03:00</dhEmi><verAplic>fixture</verAplic>
        <serie>1</serie><nDPS>123</nDPS><dCompet>2026-12-25</dCompet><tpEmit>1</tpEmit>
        <finNFSe>0</finNFSe><cLocEmi>3550308</cLocEmi>
        <prest><CNPJ>00000000000001</CNPJ><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>
        <indDest>0</indDest>
        <serv><locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
          <cServ><cTribNac>110101</cTribNac><xDescServ>Serviço sintético</xDescServ></cServ>
        </serv>
        <valores>
          <vServPrest><vServ>467.00</vServ></vServPrest>
          <trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun><totTrib><indTotTrib>0</indTotTrib></totTrib></trib>
        </valores>
      </infDPS>
    </DPS>
  </infNFSe>
  <Signature xmlns="http://www.w3.org/2000/09/xmldsig#">
    <SignedInfo>
      <CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>
      <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>
      <Reference URI="#NFS${chave}">
        <DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
        <DigestValue>c2ludGV0aWNv</DigestValue>
      </Reference>
    </SignedInfo>
    <SignatureValue>c2ludGV0aWNv</SignatureValue>
  </Signature>
</NFSe>`;
}

const consultaXml = fiscalXml(consultaKey, "42");

function consultaEnvelope(chaveAcesso = consultaKey, xml = consultaXml) {
  return { chaveAcesso, nfseXmlGZipB64: gzipSync(xml).toString("base64") };
}

const originalIssuer = { documentType: "CNPJ", documentKey: "00000000000001" } as const;

async function query(
  reply: Response | Error,
  accessKey = consultaKey,
  issuer: NationalQueryIssuer = originalIssuer,
) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push({ method, url, body });
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const result = await new NationalNfseAdapter(client, fakeEnvelope).query(accessKey, issuer);
  assert.deepEqual(calls, [{
    method: "GET",
    url: "https://sefin.nfse.gov.br/v2/nfse/" + accessKey,
    body: undefined,
  }]);
  return result;
}

test("T-NAC-03 | consulta confirma a NFS-e v1.02 e devolve os dados do XML fiscal", async () => {
  assert.deepEqual(await query(Response.json(consultaEnvelope())), {
    kind: "confirmed", accessKey: consultaKey, number: "42", xml: consultaXml,
  });
});

test("T-NAC-05 · canal fechado impede resolver a credencial de consulta e cancelamento", async () => {
  let resolutions = 0;
  const issuer = new NationalNfseIssuer({
    resolveDps: async () => undefined,
    resolveAction: async () => {
      resolutions += 1;
      return undefined;
    },
  });
  const context = {
    tenantId: "org-fake", document: originalIssuer.documentKey,
    municipalityCode: "3550308", credentialSecretRef: "fake-ref",
  };
  const target = { externalId: consultaKey };
  const closed = async () => { throw new NfseDispatchClosedError(); };

  await assert.rejects(issuer.queryStatus(context, target, closed), NfseDispatchClosedError);
  await assert.rejects(issuer.lookupCancel(context, "stable", target, closed), NfseDispatchClosedError);
  assert.equal(resolutions, 0);
});

test("T-J1-NAC-5 · consulta não busca evento se o canal fechar durante o GET da nota", async () => {
  const paths: string[] = [];
  let available = true;
  const client = new NationalNfseHttpClient(async ({ url }) => {
    paths.push(new URL(url).pathname);
    available = false;
    return Response.json(consultaEnvelope());
  });
  const issuer = new NationalNfseIssuer({
    resolveDps: async () => undefined,
    resolveAction: async () => ({
      ...originalIssuer, environment: "2", applicationVersion: "fixture", client,
      signCancellation: async () => { throw new Error("assinatura inesperada"); },
    }),
  });

  await assert.rejects(issuer.queryStatus({
    tenantId: "org-fake", document: originalIssuer.documentKey,
    municipalityCode: "3550308", credentialSecretRef: "fake-ref",
  }, { externalId: consultaKey }, async () => {
    if (!available) throw new NfseDispatchClosedError();
  }), NfseDispatchClosedError);
  assert.deepEqual(paths, [`/v2/nfse/${consultaKey}`]);
});

test("T-NAC-03 | consulta recusa outra nota válida devolvida pelo emissor", async () => {
  const outraNota = fiscalXml(outraNotaKey, "43");
  const envelope = consultaEnvelope(outraNotaKey, outraNota);
  assert.deepEqual(await query(Response.json(envelope), outraNotaKey), {
    kind: "confirmed", accessKey: outraNotaKey, number: "43", xml: outraNota,
  });
  assert.deepEqual(await query(Response.json(envelope)), unknown);
});

test("T-NAC-03 | consulta exige XML fiscal válido e vinculado à chave do envelope", async () => {
  for (const [cenario, xml] of [
    ["Id de outra nota", fiscalXml(outraNotaKey, "43")],
    ["número incoerente com a chave", fiscalXml(consultaKey, "43")],
    ["truncado", consultaXml.replace("</NFSe>", "")],
    ["namespace divergente", consultaXml.replace(NS, "urn:outro")],
    ["versão divergente", consultaXml.replace('versao="1.02"', 'versao="1.01"')],
    ["número ambíguo", consultaXml.replace("</nNFSe>", "</nNFSe><nNFSe>43</nNFSe>")],
    ["status desconhecido", consultaXml.replace("<cStat>100</cStat>", "<cStat>999</cStat>")],
  ]) {
    assert.deepEqual(await query(Response.json(consultaEnvelope(consultaKey, xml))), unknown, cenario);
  }
});

test("T-NAC-03 | consulta exige vLiq fiscal não negativo e aceita zero", async () => {
  const withValue = (value: string) => consultaXml.replace("<vLiq>467.00</vLiq>", value);
  for (const value of ["", "<vLiq/>", "<vLiq>-1.00</vLiq>", "<vLiq>1,00</vLiq>",
    "<vLiq>1.001</vLiq>", "<vLiq>1000000000000000.00</vLiq>", "<vLiq>1</vLiq><vLiq>2</vLiq>"]) {
    const xml = withValue(value);
    assert.equal((await query(Response.json(consultaEnvelope(consultaKey, xml)))).kind, "unknown", value || "valores vazio");
  }
  const xml = withValue("<vLiq>0.00</vLiq>");
  assert.equal((await query(Response.json(consultaEnvelope(consultaKey, xml)))).kind, "confirmed");
});

test("T-NAC-03 | consulta exige emitente e prestador da DPS iguais ao emissor original", async () => {
  const document = "<CNPJ>00000000000001</CNPJ>";
  const other = "<CNPJ>00000000000002</CNPJ>";
  const registration = "<IM>123</IM>";
  const registered = { ...originalIssuer, municipalRegistration: "123" };
  const xml = consultaXml.replaceAll(document, document + registration);
  const lookup = (note: string) =>
    query(Response.json(consultaEnvelope(consultaKey, note)), consultaKey, registered);

  assert.equal((await lookup(xml)).kind, "confirmed");
  for (const invalid of [
    xml.replaceAll(document, other),
    xml.replace(document, other),
    xml.replace("<prest>" + document, "<prest>" + other),
    xml.replace(document, ""),
    xml.replace(document, document + "<CPF>00000000001</CPF>"),
    xml.replace(registration, "<IM>456</IM>"),
    xml.replaceAll(registration, ""),
    xml.replace("<prest>" + document + registration, "<prest>" + document),
  ]) {
    assert.equal((await lookup(invalid)).kind, "unknown");
  }
  assert.equal((await query(Response.json(consultaEnvelope(consultaKey, xml)))).kind, "unknown");
  const cpf = { documentType: "CPF", documentKey: "00000000001" } as const;
  const cpfXml = consultaXml.replaceAll(document, "<CPF>00000000001</CPF>");
  const reply = () => Response.json(consultaEnvelope(consultaKey, cpfXml));
  assert.equal((await query(reply(), consultaKey, cpf)).kind, "confirmed");
  assert.equal((await query(reply(), consultaKey, { ...cpf, documentKey: "00000000002" })).kind, "unknown");
});

for (const [scenario, xml, accepted] of [
  ["XML íntegro", consultaXml, true],
  ["vServ ausente", consultaXml.replace("<vServ>467.00</vServ>", ""), false],
  ["vServ negativo", consultaXml.replace("<vServ>467.00</vServ>", "<vServ>-1.00</vServ>"), false],
  ["vServ vazio", consultaXml.replace("<vServ>467.00</vServ>", "<vServ/>"), false],
  ["serv ausente", consultaXml.replace(/<serv>[\s\S]*?<\/serv>/, ""), false],
  ["vLiq vazio", consultaXml.replace("<vLiq>467.00</vLiq>", "<vLiq/>"), false],
  ["emitente divergente", consultaXml.replace("<CNPJ>00000000000001</CNPJ>", "<CNPJ>00000000000002</CNPJ>"), false],
  ["assinatura vazia", consultaXml.replace(/(<Signature xmlns="[^"]+">)[\s\S]*?(<\/Signature>)/, "$1$2"), false],
  ["SignatureValue vazio", consultaXml.replace("<SignatureValue>c2ludGV0aWNv</SignatureValue>", "<SignatureValue/>"), false],
  ["DigestValue vazio", consultaXml.replace("<DigestValue>c2ludGV0aWNv</DigestValue>", "<DigestValue/>"), false],
  ["chave divergente", fiscalXml(outraNotaKey, "43"), false],
] as const) {
  test("T-NAC-03 | consulta e projeção fiscal · " + scenario, async () => {
    const xmlBytes = Buffer.from(xml);
    const input = {
      xmlBytes,
      persistedSha256: createHash("sha256").update(xmlBytes).digest("hex"),
      status: "CONFIRMED",
      expectedIdentity: { accessKey: consultaKey, originalIssuer },
    };
    let projection = "accepted";
    try {
      renderNationalDanfseFiscalForDrawing(input, (model) => model);
    } catch (error) {
      assert.equal((error as Error).message, "DANFSE_XML_INVALID");
      projection = "refused";
    }
    const lookup = await query(Response.json(consultaEnvelope(consultaKey, xml)));
    assert.deepEqual(
      { lookup: lookup.kind, projection },
      accepted ? { lookup: "confirmed", projection: "accepted" } : { lookup: "unknown", projection: "refused" },
    );
    if (accepted) assert.deepEqual(lookup, { kind: "confirmed", accessKey: consultaKey, number: "42", xml });
    else assert.deepEqual(lookup, unknown);
  });
}

test("T-NAC-03 | consulta mantém transporte, ausência e resposta desconhecida recuperáveis", async () => {
  for (const [cenario, reply] of [
    ["falha de transporte", new Error("falha privada do transporte")],
    ["sem corpo", new Response(null, { status: 204 })],
    ["JSON inválido", new Response("{")],
    ["resposta de erro", Response.json(consultaEnvelope(), { status: 404 })],
    ["envelope sem chave", Response.json({ nfseXmlGZipB64: consultaEnvelope().nfseXmlGZipB64 })],
    ["envelope de evento", Response.json({ chaveAcesso: consultaKey, eventoXmlGZipB64: consultaEnvelope().nfseXmlGZipB64 })],
    ["Base64 inválido", Response.json({ ...consultaEnvelope(), nfseXmlGZipB64: "!!!!" })],
    ["sem GZip", Response.json({ ...consultaEnvelope(), nfseXmlGZipB64: Buffer.from(consultaXml).toString("base64") })],
  ] as const) {
    assert.deepEqual(await query(reply), unknown, cenario);
  }
});

// ---------------------------------------------------------------------------
// T-NAC-03 · F3 — cancelamento nacional pelo adaptador com dublê de transporte.
// Envelopes: fixture oficial v1.02 (Swagger snapshot 8726d2c + Anexo II 20261208).
// ---------------------------------------------------------------------------
import {
  EVENTO_ACCESS_KEY,
  EVENTO_OTHER_ACCESS_KEY,
  cancelEventId,
  cancelEventXml,
  cancelRequestId,
  eventoErrorEnvelope,
  eventoIssuer,
  eventoSuccessEnvelope,
  signedCancelRequestXml,
} from "./fixtures/national-nfse-eventos-v102.js";

const cancelReason = "Erro na emissao da NFS-e sintetica";
const signedCancelRequest = signedCancelRequestXml({ reason: cancelReason });
const acceptedOutcome = { kind: "accepted", providerEventId: cancelEventId() };

type TransportCall = { method: string; url: string; body?: string };

async function cancelViaTransport(
  reply: Response | Error,
  options: {
    accessKey?: string;
    issuer?: typeof eventoIssuer;
    reason?: string;
    signedXml?: string;
  } = {},
) {
  const accessKey = options.accessKey ?? EVENTO_ACCESS_KEY;
  const calls: TransportCall[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push({ method, url, body });
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const result = await new NationalNfseAdapter(client).cancel(
    accessKey,
    options.issuer ?? eventoIssuer,
    options.reason ?? cancelReason,
    options.signedXml ?? signedCancelRequest,
  );
  return { result, calls };
}

async function queryCancellationViaTransport(
  reply: Response | Error,
  accessKey = EVENTO_ACCESS_KEY,
  issuer: typeof eventoIssuer = eventoIssuer,
) {
  const calls: TransportCall[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push({ method, url, body });
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const result = await new NationalNfseAdapter(client).queryCancellation(accessKey, issuer);
  return { result, calls };
}

test("T-NAC-03 | cancelamento envia o pedido oficial e aceita só o evento correlacionado", async () => {
  const { result, calls } = await cancelViaTransport(new Response(eventoSuccessEnvelope(), { status: 201 }));
  assert.deepEqual(result, acceptedOutcome);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `https://sefin.nfse.gov.br/v2/nfse/${EVENTO_ACCESS_KEY}/eventos`);
  const envelope = JSON.parse(calls[0].body ?? "");
  assert.deepEqual(Object.keys(envelope), ["pedidoRegistroEventoXmlGZipB64"]);
  assert.equal(gunzipSync(Buffer.from(envelope.pedidoRegistroEventoXmlGZipB64, "base64")).toString("utf8"), signedCancelRequest);
});

test("T-NAC-03 | cancelamento devolve código saneado somente para recusa definitiva oficial", async () => {
  // Anexo II, RN EVENTO_PED.REG.EVENTO linhas 32–36 e 41.
  for (const code of ["E0820", "E0822", "E0823", "E0824", "E0827", "E0844"]) {
    const { result } = await cancelViaTransport(new Response(eventoErrorEnvelope(code), { status: 400 }));
    assert.deepEqual(result, { kind: "rejected", code }, code);
  }
  // Duplicidade (E0802/E1805), evento já vinculado (E0840) e demais códigos NÃO são definitivos:
  // o reenvio pode encontrar o evento registrado; a decisão fica recuperável.
  for (const code of ["E0802", "E0840", "E1805", "E1827", "E1831", "E9999"]) {
    const { result } = await cancelViaTransport(new Response(eventoErrorEnvelope(code), { status: 400 }));
    assert.deepEqual(result, { kind: "unknown" }, code);
  }
});

test("T-NAC-03 | resposta ambígua do cancelamento permanece recuperável", async () => {
  const sucesso = JSON.parse(eventoSuccessEnvelope());
  for (const [cenario, reply] of [
    ["falha de transporte", new Error("falha privada do transporte")],
    ["serviço indisponível", new Response(eventoErrorEnvelope("E0822"), { status: 503 })],
    ["timeout do emissor", new Response(eventoErrorEnvelope("E0822"), { status: 408 })],
    ["sem corpo", new Response(null, { status: 204 })],
    ["JSON inválido", new Response("{", { status: 201 })],
    ["chave JSON duplicada", new Response(`{"tipoAmbiente":2,"tipoAmbiente":2}`, { status: 201 })],
    ["ambiente divergente do emissor", Response.json({ ...sucesso, tipoAmbiente: 1 }, { status: 201 })],
    ["sem versaoAplicativo", Response.json({ ...sucesso, versaoAplicativo: undefined }, { status: 201 })],
    ["dataHoraProcessamento inválida", Response.json({ ...sucesso, dataHoraProcessamento: "amanhã" }, { status: 201 })],
    ["sem eventoXmlGZipB64", Response.json({ ...sucesso, eventoXmlGZipB64: undefined }, { status: 201 })],
    ["evento e erro juntos", Response.json({ ...sucesso, erro: { codigo: "E0820" } }, { status: 201 })],
    ["base64 inválido", Response.json({ ...sucesso, eventoXmlGZipB64: "!!!!" }, { status: 201 })],
    ["sem gzip", Response.json({ ...sucesso, eventoXmlGZipB64: Buffer.from("<evento/>").toString("base64") }, { status: 201 })],
    ["400 com evento junto do erro", new Response(JSON.stringify({ ...sucesso, erro: { codigo: "E0822" } }), { status: 400 })],
    ["400 sem erro", Response.json({ ...sucesso, eventoXmlGZipB64: undefined }, { status: 400 })],
    ["400 com código não oficial", new Response(eventoErrorEnvelope("X1"), { status: 400 })],
    ["recusa definitiva em 422", new Response(eventoErrorEnvelope("E0822"), { status: 422 })],
  ] as const) {
    assert.deepEqual((await cancelViaTransport(reply)).result, { kind: "unknown" }, cenario);
  }
});

test("T-NAC-03 | evento registrado de outra nota, outra sequência ou outro autor não confirma", async () => {
  for (const [cenario, eventXml] of [
    ["evento de outra chave", cancelEventXml({ accessKey: EVENTO_OTHER_ACCESS_KEY })],
    ["sequência 002", cancelEventXml({ sequence: "002" })],
    ["Id EVT incoerente com a sequência", cancelEventXml({ eventId: cancelEventId(EVENTO_ACCESS_KEY, "002") })],
    ["Id EVT de outra chave", cancelEventXml({ eventId: cancelEventId(EVENTO_OTHER_ACCESS_KEY) })],
    ["autor divergente", cancelEventXml({ issuer: { ...eventoIssuer, documentKey: "00000000000002" } })],
    ["motivo divergente do pedido enviado", cancelEventXml({ reason: "Outro motivo qualquer para a nota" })],
    ["evento truncado", cancelEventXml().replace("</evento>", "")],
    ["evento sem assinatura", cancelEventXml({ eventSignature: null })],
    ["pedido interno sem assinatura", cancelEventXml({ requestXml: signedCancelRequestXml({ signature: null }) })],
    ["versão 1.01", cancelEventXml().replace('versao="1.02"', 'versao="1.01"')],
    ["namespace divergente", cancelEventXml().replace(/http:\/\/www\.sped\.fazenda\.gov\.br\/nfse/g, "urn:outro")],
    ["SignatureValue vazio", cancelEventXml().replace("<SignatureValue>c2ludGV0aWNv</SignatureValue>", "<SignatureValue/>")],
    ["DigestValue vazio", cancelEventXml().replace("<DigestValue>c2ludGV0aWNv</DigestValue>", "<DigestValue/>")],
    ["DTD proibida", "<!DOCTYPE evento>" + cancelEventXml()],
    ["nSeqEvento ausente", cancelEventXml().replace("<nSeqEvento>001</nSeqEvento>", "")],
    ["nDFSe inválido", cancelEventXml({ nDFSe: "0" })],
    ["ambGer inválido", cancelEventXml({ ambGer: "3" })],
    ["dhProc inválido", cancelEventXml({ dhProc: "ontem" })],
    ["verAplic do evento vazio", cancelEventXml({ verAplic: "" })],
  ] as const) {
    const reply = new Response(eventoSuccessEnvelope(eventXml), { status: 201 });
    assert.deepEqual((await cancelViaTransport(reply)).result, { kind: "unknown" }, cenario);
  }
});

test("T-NAC-03 | pedido inválido bloqueia o cancelamento antes de qualquer contato", async () => {
  for (const [cenario, options] of [
    ["pedido sem assinatura", { signedXml: signedCancelRequestXml({ signature: null }) }],
    ["Id PRE de outra chave", { signedXml: signedCancelRequestXml({ requestId: cancelRequestId(EVENTO_OTHER_ACCESS_KEY) }) }],
    ["chave do pedido divergente do parâmetro", { signedXml: signedCancelRequestXml({ accessKey: EVENTO_OTHER_ACCESS_KEY }) }],
    ["autor divergente do emissor original", { signedXml: signedCancelRequestXml({ issuer: { ...eventoIssuer, documentKey: "00000000000002" } }) }],
    ["autor CPF para emissor CNPJ", { signedXml: signedCancelRequestXml({ issuer: { documentType: "CPF", documentKey: "00000000001", environment: "2" } }) }],
    ["motivo fora do pedido enviado", { reason: "Motivo diferente do pedido assinado" }],
    ["motivo curto demais (<15)", { signedXml: signedCancelRequestXml({ reason: "curto" }) }],
    ["motivo com controle", {
      reason: "Motivo com\tcontrole sintético",
      signedXml: signedCancelRequestXml({ reason: "Motivo com\tcontrole sintético" }),
    }],
    ["cMotivo fora do enum oficial", { signedXml: signedCancelRequestXml({ cMotivo: "3" }) }],
    ["xDesc divergente", { signedXml: signedCancelRequestXml({ xDesc: "Outra descrição" }) }],
    ["tpAmb divergente do emissor", { signedXml: signedCancelRequestXml({ issuer: { ...eventoIssuer, environment: "1" } }) }],
    ["versão 1.01", { signedXml: signedCancelRequest.replace('versao="1.02"', 'versao="1.01"') }],
    ["DTD proibida", { signedXml: "<!DOCTYPE pedRegEvento>" + signedCancelRequest }],
    ["XML truncado", { signedXml: signedCancelRequest.replace("</pedRegEvento>", "") }],
  ] as const) {
    const { result, calls } = await cancelViaTransport(new Response(eventoSuccessEnvelope(), { status: 201 }), options);
    assert.deepEqual(result, { kind: "unknown" }, cenario);
    assert.deepEqual(calls, [], cenario + " não pode tocar a rede");
  }
});

test("T-NAC-03 | consulta de eventos reconcilia pela variante oficial sem repetir POST", async () => {
  const { result, calls } = await queryCancellationViaTransport(new Response(eventoSuccessEnvelope(), { status: 200 }));
  assert.deepEqual(result, acceptedOutcome);
  assert.deepEqual(calls, [{
    method: "GET",
    url: `https://sefin.nfse.gov.br/v2/nfse/${EVENTO_ACCESS_KEY}/eventos/101101/1`,
    body: undefined,
  }]);

  // Ausência oficial (404 ResponseErro) e respostas inválidas conservam a incerteza — CANCELLING.
  for (const [cenario, reply] of [
    ["nenhum evento encontrado", new Response(eventoErrorEnvelope("E1831"), { status: 404 })],
    ["evento de outra nota", new Response(eventoSuccessEnvelope(cancelEventXml({ accessKey: EVENTO_OTHER_ACCESS_KEY })), { status: 200 })],
    ["envelope sem evento", Response.json({ tipoAmbiente: 2, versaoAplicativo: "fixture", dataHoraProcessamento: "2026-12-28T12:00:00+00:00" })],
    ["evento corrompido", new Response(eventoSuccessEnvelope("<evento/>"), { status: 200 })],
    ["falha de transporte", new Error("falha privada do transporte")],
    ["servidor em erro", new Response(eventoErrorEnvelope("E0822"), { status: 503 })],
  ] as const) {
    const uncertain = await queryCancellationViaTransport(reply);
    assert.deepEqual(uncertain.result, { kind: "unknown" }, cenario);
    assert.equal(uncertain.calls.filter((call) => call.method === "POST").length, 0, cenario);
  }
});

test("T-NAC-03 | consulta de eventos exige a identidade do emissor original", async () => {
  const otherIssuer = { ...eventoIssuer, documentKey: "00000000000002" };
  assert.deepEqual(
    (await queryCancellationViaTransport(new Response(eventoSuccessEnvelope(), { status: 200 }), EVENTO_ACCESS_KEY, otherIssuer)).result,
    { kind: "unknown" },
  );
  const cpfIssuer = { documentType: "CPF", documentKey: "00000000001", environment: "2" } as const;
  const cpfEvent = cancelEventXml({ issuer: cpfIssuer, requestXml: signedCancelRequestXml({ issuer: cpfIssuer }) });
  const cpfReply = () => new Response(eventoSuccessEnvelope(cpfEvent), { status: 200 });
  assert.deepEqual((await queryCancellationViaTransport(cpfReply(), EVENTO_ACCESS_KEY, cpfIssuer)).result, {
    kind: "accepted",
    providerEventId: cancelEventId(),
  });
  assert.deepEqual((await queryCancellationViaTransport(cpfReply())).result, { kind: "unknown" });
});

test("T-NAC-05 · cancelamento direto revalida o canal depois da assinatura", async () => {
  let open = true;
  let resolutions = 0;
  let signed = 0;
  let requests = 0;
  const client = new NationalNfseHttpClient(async () => {
    requests += 1;
    return new Response(null, { status: 204 });
  });
  const reason = "Erro na emissao da NFS-e sintetica";
  const now = new Date("2026-12-28T11:00:00Z");
  const channels = {
    assertChannelOpen: async () => {
      if (!open) throw new NfseDispatchClosedError();
    },
    resolveDps: async () => undefined,
    resolveAction: async () => {
      resolutions += 1;
      return {
        ...eventoIssuer, applicationVersion: "fixture", client,
        signCancellation: async () => {
          signed += 1;
          open = false;
          return signedCancelRequestXml({ reason });
        },
      };
    },
  };
  const issuer = new NationalNfseIssuer(channels, () => now);
  const request = {
    issuer: {
      tenantId: "org-fake", document: eventoIssuer.documentKey,
      municipalityCode: "3550308", credentialSecretRef: "fake-ref",
    },
    target: { externalId: EVENTO_ACCESS_KEY }, stableKey: "stable", reason,
  };

  await assert.rejects(issuer.cancel(request), NfseDispatchClosedError);
  await assert.rejects(issuer.cancel(request), NfseDispatchClosedError);
  assert.deepEqual({ resolutions, signed, requests }, { resolutions: 1, signed: 1, requests: 0 });
});
