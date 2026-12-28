import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { NationalNfseAdapter } from "../src/modules/fiscal/providers/national/national-nfse.adapter.js";
import {
  NATIONAL_ERROR_CODE_REJECTED,
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import { NationalNfseHttpClient } from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";

// Sefin Nacional Ambiente 2, POST /nfse, leiaute v1.02.
// Swagger: https://sefin.nfse.gov.br/v2/docs/index
// Snapshot: https://github.com/Fm-s/open-nfse/blob/8726d2cbc06596b44a0ec29c82c2b3190814db05/specs/sefin-nacional-v2.openapi.json
// XSD: NFSe_v1.02.xsd e tiposComplexos_v1.02.xsd, NFSe/infNFSe/DPS/infDPS/@Id.
// Anexo I 10/12, aba RN DPS_NFS-e 1.02, regras de E0001 e E0014 nas linhas 154 e 162.
// XML sintético com os campos consumidos pelo leitor, sem certificado ou assinatura real.
const ns = "http://www.sped.fazenda.gov.br/nfse";
const id = "DPS355030820000000000000100001000000000000123";
const otherId = id.slice(0, -1) + "4";
const signed = '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo><Reference><DigestValue>AA==</DigestValue></Reference></SignedInfo><SignatureValue>AA==</SignatureValue></Signature>';
const accessKey = "355030820" + "00000000000001" + "0000000000042" + "000000000" + "0000" + "0";
const dps = {
  dpsId: id,
  xml: `<DPS xmlns="${ns}" versao="1.02"><infDPS Id="${id}">
    <tpAmb>1</tpAmb>
    <dhEmi>2026-12-28T07:00:00-03:00</dhEmi><verAplic>fixture</verAplic>
    <serie>1</serie><nDPS>123</nDPS><dCompet>2026-12-28</dCompet>
    <tpEmit>1</tpEmit><finNFSe>1</finNFSe><cLocEmi>3550308</cLocEmi>
    <prest><CNPJ>00000000000001</CNPJ>
    <regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>
    <toma><CNPJ>00000000000002</CNPJ><xNome>Tomador sintético</xNome></toma><indDest>0</indDest>
    <serv><locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
    <cServ><cTribNac>010101</cTribNac><xDescServ>Serviço sintético</xDescServ></cServ></serv>
    <valores><vServPrest><vServ>10.00</vServ></vServPrest></valores>
    </infDPS>${signed}</DPS>`,
};
const xml = `<NFSe xmlns="${ns}" versao="1.02"><infNFSe Id="NFS${accessKey}">
  <xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao><nNFSe>42</nNFSe><xTribNac>Serviço</xTribNac>
  <cStat>100</cStat><dhProc>2026-12-28T07:00:01-03:00</dhProc>
  <emit><CNPJ>00000000000001</CNPJ><xNome>Emitente sintético</xNome><enderNac>
  <xLgr>Rua sintética</xLgr><nro>1</nro><xBairro>Bairro</xBairro><cMun>3550308</cMun><CEP>00000000</CEP>
  </enderNac></emit><valores><vLiq>10.00</vLiq></valores>${dps.xml}</infNFSe>${signed}</NFSe>`;
const metadata = { tipoAmbiente: 1, versaoAplicativo: "fixture", dataHoraProcessamento: "2026-12-28T10:00:01Z" };
const success = {
  ...metadata, idDps: id, chaveAcesso: accessKey, nfseXmlGZipB64: gzipSync(xml).toString("base64"),
};
const refusal = (...codes: string[]) => ({ ...metadata, idDPS: id, erros: codes.map((codigo) => ({ codigo })) });
const unknown = { kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN } as const;
const reconcile = { ...unknown, reason: "reconciliation_required" } as const;

function issue(status: number, response: unknown) {
  return issueRaw(status, JSON.stringify(response));
}

async function issueRaw(status: number, body: string, sentDps = dps) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const client = new NationalNfseHttpClient(async (request) => {
    calls.push(request);
    return new Response(body, { status });
  });
  const result = await new NationalNfseAdapter(client).issue(sentDps);
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://sefin.nfse.gov.br/v2/nfse");
  const sent = JSON.parse(request.body ?? "{}");
  assert.deepEqual(Object.keys(sent), ["dpsXmlGZipB64"]);
  assert.equal(gunzipSync(Buffer.from(sent.dpsXmlGZipB64, "base64")).toString("utf8"), sentDps.xml);
  return result;
}

test("confirma nota vinculada à DPS assinada, chave e número do XML", async () => {
  const confirmed = { kind: "confirmed", accessKey, number: "42", xml };
  assert.deepEqual(await issue(201, success), confirmed);
  const alertas = [{ codigo: "A0001", descricao: 'Texto com { "codigo": "A0002" }' }, { codigo: "A0002" }];
  assert.deepEqual(await issue(201, { ...success, alertas }), confirmed);
});

function replyWithDps(returnedDps: string) {
  const returnedXml = xml.replace(dps.xml, returnedDps);
  return { returnedXml, body: { ...success, nfseXmlGZipB64: gzipSync(returnedXml).toString("base64") } };
}

// A fixture usa elementos de texto simples. Gere os casos sem fixar uma lista de campos.
const unsignedDps = dps.xml.replace(signed, "");
for (const leaf of unsignedDps.matchAll(/<([A-Za-z][A-Za-z0-9]*)>([^<]+)<\/\1>/g)) {
  const [element, name, value] = leaf;
  const start = leaf.index;
  const replaceLeaf = (replacement: string) =>
    unsignedDps.slice(0, start) + replacement + unsignedDps.slice(start + element.length);
  test(`CA-02 exige conteúdo original da folha ${name} (${start})`, async () => {
    const changedValue = /^[0-9]/.test(value) ? (value[0] === "1" ? "2" : "1") + value.slice(1) : value + " alterado";
    const changed = replaceLeaf(`<${name}>${changedValue}</${name}>`);
    assert.deepEqual(await issue(201, replyWithDps(changed).body), reconcile, "folha alterada");
    assert.deepEqual(await issue(201, replyWithDps(replaceLeaf("")).body), reconcile, "folha ausente");
  });
}

test("CA-02 aceita a mesma DPS com namespace prefixado e sem a assinatura da DPS", async () => {
  const formatted = unsignedDps
    .replace('xmlns=', 'xmlns:n=')
    .replace(/<(\/?)([A-Za-z][A-Za-z0-9]*)/g, "<$1n:$2")
    .replace(/>\s+</g, "><!-- formato --> <")
    .replace("Serviço sintético", "Servi&#231;o sintético");
  const { returnedXml, body } = replyWithDps(formatted);
  assert.deepEqual(await issue(201, body), { kind: "confirmed", accessKey, number: "42", xml: returnedXml });
});

test("CA-02 exige a mesma estrutura e os mesmos atributos da DPS", async () => {
  const field = "<cTribNac>010101</cTribNac>";
  for (const changed of [
    unsignedDps.replace(field, field + field),
    unsignedDps.replace(field, field.replace("<cTribNac>", '<cTribNac unidade="municipal">')),
    unsignedDps.replace(field, field.replace("<cTribNac>", '<cTribNac xmlns="urn:outro">')),
    unsignedDps.replace("<cServ>", "<cServ>texto"),
  ]) {
    assert.deepEqual(await issue(201, replyWithDps(changed).body), reconcile);
  }
});

test("CA-02 exige série, número, município emissor, prestador e tomador nas duas DPS", async () => {
  for (const field of ["serie", "nDPS", "cLocEmi", "prest", "toma"]) {
    const incomplete = dps.xml.replace(new RegExp(`<${field}>[^]*?</${field}>`), "");
    const { body } = replyWithDps(incomplete);
    assert.deepEqual(await issueRaw(201, JSON.stringify(body), { ...dps, xml: incomplete }), reconcile, field);
  }
});

test("E0014 exige conciliação obrigatória", async () => {
  for (const error of [refusal("E0014"), refusal("E0001", "E0014")]) {
    assert.deepEqual(await issue(400, error), reconcile);
  }
});

test("E0001 correlacionado é recusa definitiva documentada", async () => {
  assert.deepEqual(await issue(400, refusal("E0001")), { kind: "rejected", code: NATIONAL_ERROR_CODE_REJECTED });
});

test("código fora da lista ou recusa sem vínculo permanece unknown", async () => {
  assert.deepEqual(await issue(400, refusal("E0001", "X9999")), reconcile);
  assert.deepEqual(await issue(400, { ...refusal("E0001"), idDPS: otherId }), reconcile);
});

test("HTTP 5xx permanece unknown mesmo com recusa conhecida", async () => {
  assert.deepEqual(await issue(500, refusal("E0001")), unknown);
});

test("GZip truncado ou acima do limite descomprimido permanece unknown", async () => {
  for (const bytes of [
    gzipSync(xml).subarray(0, -4),
    gzipSync(xml + " ".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES)),
  ]) {
    assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64: bytes.toString("base64") }), reconcile);
  }
});

test("DPS diferente no XML ou no envelope permanece unknown", async () => {
  const differentXml = gzipSync(xml.replace(id, otherId)).toString("base64");
  assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64: differentXml }), reconcile);
  assert.deepEqual(await issue(201, { ...success, idDps: otherId }), reconcile);
});

test("controle de vínculo: nota válida de outra DPS nunca confirma a DPS enviada", async () => {
  const differentXml = gzipSync(xml.replace(id, otherId)).toString("base64");
  assert.deepEqual(await issue(201, { ...success, idDps: otherId, nfseXmlGZipB64: differentXml }), reconcile);
});

const refusalBody = refusal("E0001");
const fieldCases = [
  { status: 201, body: success, fields: {
    tipoAmbiente: 2, versaoAplicativo: "", dataHoraProcessamento: "ontem",
    idDps: otherId, chaveAcesso: "9".repeat(50), nfseXmlGZipB64: "inválido",
  } },
  { status: 400, body: refusalBody, fields: {
    tipoAmbiente: 2, versaoAplicativo: "", dataHoraProcessamento: "ontem",
    idDPS: otherId, erros: [],
  } },
];

for (const { status, body, fields } of fieldCases) {
  for (const [field, different] of Object.entries(fields)) {
    test(`HTTP ${status} exige ${field} válido, presente e único`, async () => {
      const missing: Record<string, unknown> = { ...body };
      delete missing[field];
      const duplicate = `{${JSON.stringify(field)}:${JSON.stringify(different)},${JSON.stringify(body).slice(1)}`;
      for (const [label, raw] of [
        ["alterado", JSON.stringify({ ...body, [field]: different })],
        ["ausente", JSON.stringify(missing)],
        ["repetido", duplicate],
      ]) {
        assert.deepEqual(await issueRaw(status, raw), reconcile, label);
      }
    });
  }
}

test("HTTP 201 exige tpAmb válido, presente e único na DPS incorporada", async () => {
  const tpAmb = "<tpAmb>1</tpAmb>";
  for (const replacement of ["<tpAmb>2</tpAmb>", "", tpAmb + tpAmb, "<tpAmb>3</tpAmb>"]) {
    const nfseXmlGZipB64 = gzipSync(xml.replace(tpAmb, replacement)).toString("base64");
    assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64 }), reconcile, replacement);
  }
  const homologation = gzipSync(xml.replace(tpAmb, "<tpAmb>2</tpAmb>")).toString("base64");
  assert.deepEqual(await issue(201, { ...success, tipoAmbiente: 2, nfseXmlGZipB64: homologation }), reconcile);
});

test("HTTP 201 exige número fiscal que corresponda à chave da nota", async () => {
  const number = "<nNFSe>42</nNFSe>";
  for (const replacement of ["<nNFSe>43</nNFSe>", "", number + number]) {
    const nfseXmlGZipB64 = gzipSync(xml.replace(number, replacement)).toString("base64");
    assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64 }), reconcile, replacement);
  }
});

test("HTTP 400 exige codigo válido, presente e único em cada erro", async () => {
  const { erros: _erros, ...fields } = refusalBody;
  const fieldsJson = JSON.stringify(fields).slice(1, -1);
  for (const errors of [
    '[{"codigo":"E0001"},{"codigo":"X9999"}]',
    '[{"codigo":"E0001"},{}]',
    '[{"codigo":"E0014","codi\\u0067o":"E0001"}]',
    '[{"codigo":"E0001","codigo":"E0001"}]',
    '[{"codigo":"E0001","descricao":{"aninhado":1,"aninhado":2}}]',
  ]) {
    assert.deepEqual(await issueRaw(400, `{${fieldsJson},"erros":${errors}}`), reconcile, errors);
  }
});

test("HTTP 201 e 400 rejeitam envelopes que misturam os campos das duas formas", async () => {
  assert.deepEqual(await issue(201, { ...success, idDPS: otherId }), reconcile);
  assert.deepEqual(await issue(400, { ...refusalBody, idDps: otherId }), reconcile);
});
