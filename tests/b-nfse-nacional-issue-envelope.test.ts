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
    <dhEmi>2026-12-28T07:00:00-03:00</dhEmi><dCompet>2026-12-28</dCompet>
    <prest><CNPJ>00000000000001</CNPJ></prest>
    <serv><locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
    <cServ><cTribNac>010101</cTribNac><xDescServ>Serviço sintético</xDescServ></cServ></serv>
    <valores><vServPrest><vServ>10.00</vServ></vServPrest></valores>
    </infDPS>${signed}</DPS>`,
};
const xml = `<NFSe xmlns="${ns}" versao="1.02"><infNFSe Id="NFS${accessKey}">
  <xLocPrestacao>São Paulo</xLocPrestacao><nNFSe>42</nNFSe><xTribNac>Serviço</xTribNac>
  <cStat>100</cStat><dhProc>2026-12-28T07:00:01-03:00</dhProc>
  <emit><CNPJ>00000000000001</CNPJ><xNome>Emitente sintético</xNome><enderNac>
  <xLgr>Rua sintética</xLgr><nro>1</nro><xBairro>Bairro</xBairro><cMun>3550308</cMun><CEP>00000000</CEP>
  </enderNac></emit><valores><vLiq>10.00</vLiq></valores>${dps.xml}</infNFSe>${signed}</NFSe>`;
const metadata = { tipoAmbiente: 2, versaoAplicativo: "fixture", dataHoraProcessamento: "2026-12-28T10:00:01Z" };
const success = {
  ...metadata, idDps: id, chaveAcesso: accessKey, nfseXmlGZipB64: gzipSync(xml).toString("base64"),
};
const refusal = (...codes: string[]) => ({ ...metadata, idDPS: id, erros: codes.map((codigo) => ({ codigo })) });
const unknown = { kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN } as const;

async function issue(status: number, response: unknown) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push({ method, url, body });
    return new Response(JSON.stringify(response), { status });
  });
  const result = await new NationalNfseAdapter(client).issue(dps);
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://sefin.nfse.gov.br/v2/nfse");
  const sent = JSON.parse(request.body ?? "{}");
  assert.deepEqual(Object.keys(sent), ["dpsXmlGZipB64"]);
  assert.equal(gunzipSync(Buffer.from(sent.dpsXmlGZipB64, "base64")).toString("utf8"), dps.xml);
  return result;
}

test("confirma nota vinculada à DPS assinada, chave e número do XML", async () => {
  assert.deepEqual(await issue(201, success), { kind: "confirmed", accessKey, number: "42", xml });
});

test("E0014 exige conciliação obrigatória", async () => {
  for (const error of [refusal("E0014"), refusal("E0001", "E0014")]) {
    assert.deepEqual(await issue(400, error), { ...unknown, reason: "reconciliation_required" });
  }
});

test("E0001 correlacionado é recusa definitiva documentada", async () => {
  assert.deepEqual(await issue(400, refusal("E0001")), { kind: "rejected", code: NATIONAL_ERROR_CODE_REJECTED });
});

test("código fora da lista ou recusa sem vínculo permanece unknown", async () => {
  assert.deepEqual(await issue(400, refusal("E0001", "X9999")), unknown);
  assert.deepEqual(await issue(400, { ...refusal("E0001"), idDPS: otherId }), unknown);
});

test("HTTP 5xx permanece unknown mesmo com recusa conhecida", async () => {
  assert.deepEqual(await issue(500, refusal("E0001")), unknown);
});

test("GZip truncado ou acima do limite descomprimido permanece unknown", async () => {
  for (const bytes of [
    gzipSync(xml).subarray(0, -4),
    gzipSync(xml + " ".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES)),
  ]) {
    assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64: bytes.toString("base64") }), unknown);
  }
});

test("DPS diferente no XML ou no envelope permanece unknown", async () => {
  const differentXml = gzipSync(xml.replace(id, otherId)).toString("base64");
  assert.deepEqual(await issue(201, { ...success, nfseXmlGZipB64: differentXml }), unknown);
  assert.deepEqual(await issue(201, { ...success, idDps: otherId }), unknown);
});

test("controle de vínculo: nota válida de outra DPS nunca confirma a DPS enviada", async () => {
  const differentXml = gzipSync(xml.replace(id, otherId)).toString("base64");
  assert.deepEqual(await issue(201, { ...success, idDps: otherId, nfseXmlGZipB64: differentXml }), unknown);
});
