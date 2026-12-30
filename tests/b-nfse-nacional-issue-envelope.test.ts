import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import type { FiscalDocument } from "../src/modules/fiscal/fiscal-document.types.js";
import { NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";
import { NationalNfseIssuer } from "../src/modules/fiscal/providers/national/national-nfse.issuer.js";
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
const accessKey = "355030822" + "00000000000001" + "0000000000042" + "261200001" + "0000" + "5";
const dps = {
  dpsId: id,
  xml: `<DPS xmlns="${ns}" versao="1.02"><infDPS Id="${id}">
    <tpAmb>1</tpAmb>
    <dhEmi>2026-12-28T07:00:00-03:00</dhEmi><verAplic>fixture</verAplic>
    <serie>1</serie><nDPS>123</nDPS><dCompet>2026-12-28</dCompet>
    <tpEmit>1</tpEmit><finNFSe>0</finNFSe><cLocEmi>3550308</cLocEmi>
    <prest><CNPJ>00000000000001</CNPJ><IM>12345</IM><xNome>Emitente sintético</xNome>
    <end><endNac><cMun>3550308</cMun><CEP>00000000</CEP></endNac><xLgr>Rua sintética</xLgr>
    <nro>1</nro><xCpl>Sala 1</xCpl><xBairro>Bairro</xBairro></end>
    <fone>11900000000</fone><email>fiscal@example.invalid</email>
    <regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>
    <toma><CNPJ>00000000000002</CNPJ><xNome>Tomador sintético</xNome></toma><indDest>0</indDest>
    <serv><locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
    <cServ><cTribNac>010101</cTribNac><xDescServ>Serviço sintético</xDescServ></cServ></serv>
    <valores><vServPrest><vServ>10.00</vServ></vServPrest></valores>
    </infDPS>${signed}</DPS>`,
};
const xml = `<NFSe xmlns="${ns}" versao="1.02"><infNFSe Id="NFS${accessKey}">
  <xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao><nNFSe>42</nNFSe>
  <cLocIncid>3550308</cLocIncid><xLocIncid>São Paulo</xLocIncid><xTribNac>Serviço</xTribNac>
  <verAplic>fixture-servidor</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><procEmi>1</procEmi>
  <cStat>100</cStat><dhProc>2026-12-28T07:00:01-03:00</dhProc><nDFSe>99</nDFSe>
  <emit><CNPJ>00000000000001</CNPJ><IM>12345</IM><xNome>Emitente sintético</xNome><enderNac>
  <xLgr>Rua sintética</xLgr><nro>1</nro><xCpl>Sala 1</xCpl><xBairro>Bairro</xBairro>
  <cMun>3550308</cMun><UF>SP</UF><CEP>00000000</CEP>
  </enderNac><fone>11900000000</fone><email>fiscal@example.invalid</email></emit>
  <valores><vBC>10.00</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>0.50</vISSQN><vTotalRet>0.00</vTotalRet><vLiq>10.00</vLiq></valores>
  ${dps.xml}</infNFSe>${signed}</NFSe>`;
const metadata = { tipoAmbiente: 1, versaoAplicativo: "fixture", dataHoraProcessamento: "2026-12-28T10:00:01Z" };
const success = {
  ...metadata, idDps: id, chaveAcesso: accessKey, nfseXmlGZipB64: gzipSync(xml).toString("base64"),
};
const refusal = (...codes: string[]) => ({ ...metadata, idDPS: id, erros: codes.map((codigo) => ({ codigo })) });
const unknown = { kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN } as const;
const reconcile = { ...unknown, reason: "reconciliation_required" } as const;
const ruleReconciliation = (ruleCode: string) => ({ ...reconcile, ruleCode });

function assertReconciliation(result: Awaited<ReturnType<typeof issueRaw>>, message?: string) {
  assert.ok(result.kind === "unknown", message);
  assert.equal(result.code, reconcile.code, message);
  assert.equal(result.reason, reconcile.reason, message);
}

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

function issueWithNfse(returnedXml: string, chaveAcesso = accessKey, sentDps = dps) {
  return issueRaw(201, JSON.stringify({
    ...success, idDps: sentDps.dpsId, chaveAcesso, nfseXmlGZipB64: gzipSync(returnedXml).toString("base64"),
  }), sentDps);
}

const withMunicipalTax = (taxation: string, retention = "1", rate = "") => ({
  ...dps,
  xml: dps.xml.replace("</valores>", `<trib><tribMun><tribISSQN>${taxation}</tribISSQN><tpRetISSQN>${retention}</tpRetISSQN>${rate}</tribMun><totTrib><indTotTrib>0</indTotTrib></totTrib></trib></valores>`),
});
const exempt = withMunicipalTax("2");
const incidenceFields = "<cLocIncid>3550308</cLocIncid><xLocIncid>São Paulo</xLocIncid>";
const taxAmounts = "<vBC>10.00</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>0.50</vISSQN><vTotalRet>0.00</vTotalRet>";
const retained = withMunicipalTax("1", "2", "<pAliq>5.00</pAliq>");
const retainedXml = xml.replace(dps.xml, retained.xml).replace("<vTotalRet>0.00", "<vTotalRet>0.50")
  .replace("<vLiq>10.00", "<vLiq>9.50");
const taxable = withMunicipalTax("1");
const atRecipient = {
  ...taxable,
  xml: taxable.xml.replace("010101</cTribNac>", "170501</cTribNac>").replace(
    "</toma>", "<end><endNac><cMun>3509502</cMun><CEP>00000000</CEP></endNac><xLgr>Rua</xLgr><nro>1</nro><xBairro>Bairro</xBairro></end></toma>",
  ),
};
const recipientIncidenceXml = xml.replace(dps.xml, atRecipient.xml).replace(
  incidenceFields, "<cLocIncid>3509502</cLocIncid><xLocIncid>Campinas</xLocIncid>",
);
const atProvision = {
  ...taxable, xml: taxable.xml.replace("010101</cTribNac>", "070201</cTribNac>")
    .replace("3550308</cLocPrestacao>", "3509502</cLocPrestacao>"),
};
const provisionXml = xml.replace(dps.xml, atProvision.xml).replace("<xLocPrestacao>São Paulo", "<xLocPrestacao>Campinas");
const atSea = { ...taxable, xml: taxable.xml.replace("3550308</cLocPrestacao>", "0000000</cLocPrestacao>") };
const seaXml = xml.replace(dps.xml, atSea.xml).replace("<xLocPrestacao>São Paulo", "<xLocPrestacao>Águas Marítimas");
const exemptXml = xml.replace(dps.xml, exempt.xml).replace(incidenceFields, "").replace(taxAmounts, "");
const providerRegimes = [
  { rule: "E1302", source: "RN 54", field: "MEI", sent: { ...taxable, xml: taxable.xml.replace("<opSimpNac>1", "<opSimpNac>2") } },
  { rule: "E1307", source: "RN 56", field: "regime especial", sent: { ...taxable, xml: taxable.xml.replace("<regEspTrib>0", "<regEspTrib>1") } },
  { rule: "E1311", source: "RN 57", field: "exigibilidade suspensa", sent: {
    ...taxable, xml: taxable.xml.replace("<tpRetISSQN>", "<exigSusp><tpSUSP>1</tpSUSP><nProcesso>123</nProcesso></exigSusp><tpRetISSQN>"),
  } },
];
const alphaKey = accessKey.slice(0, 45) + "A1Z93";
const changedMunicipalityKey = "3509502" + accessKey.slice(7);

// Anexo I v1.02 de 10/12. RN = RN DPS_NFS-e 1.02. Leiaute = LEIAUTE DPS_NFS-e 1.02.
const correlationCases: readonly {
  rule: string;
  source: string;
  field: string;
  good: string;
  bad: string;
  goodKey?: string;
  badKey?: string;
  sent?: typeof dps;
  badSent?: typeof dps;
}[] = [
  { rule: "E1263", source: "RN 7 / Leiaute 5 / TSIdNFSe", field: "chave/DV",
    good: xml, bad: xml.replace(accessKey, accessKey.slice(0, -1) + "6"), badKey: accessKey.slice(0, -1) + "6" },
  { rule: "E1263", source: "Leiaute 5 / TSIdNFSe", field: "chave com código alfanumérico",
    good: xml.replace(accessKey, alphaKey), goodKey: alphaKey,
    bad: xml.replace(accessKey, alphaKey.slice(0, -1) + "4"), badKey: alphaKey.slice(0, -1) + "4" },
  { rule: "E1263", source: "RN 7", field: "chave/município",
    good: xml, bad: xml.replace(accessKey, changedMunicipalityKey), badKey: changedMunicipalityKey },
  { rule: "E1263", source: "RN 7 / Leiaute 8", field: "nNFSe",
    good: xml, bad: xml.replace("<nNFSe>42", "<nNFSe>43") },
  { rule: "E0004", source: "RN 156", field: "serie",
    good: xml, bad: xml.replace("<serie>1", "<serie>2") },
  { rule: "E0004", source: "RN 156", field: "nDPS",
    good: xml, bad: xml.replace("<nDPS>123", "<nDPS>124") },
  { rule: "E0004", source: "RN 156", field: "nDPS diverge do Id nas duas DPS",
    good: xml, bad: xml.replace("<nDPS>123", "<nDPS>124"), badSent: { ...dps, xml: dps.xml.replace("<nDPS>123", "<nDPS>124") } },
  { rule: "E0015", source: "RN 164", field: "dCompet",
    good: xml, bad: xml.replace("<dCompet>2026-12-28", "<dCompet>2026-12-27") },
  { rule: "LEIAUTE-151", source: "Leiaute 151", field: "toma/CNPJ",
    good: xml, bad: xml.replace("00000000000002</CNPJ>", "00000000000003</CNPJ>") },
  { rule: "E1313", source: "RN 15", field: "município de incidência em águas marítimas",
    sent: atSea, good: seaXml, bad: seaXml.replace("<cLocIncid>3550308", "<cLocIncid>3509502") },
  { rule: "E1317", source: "RN 16", field: "município de incidência da prestação",
    sent: atProvision,
    good: provisionXml.replace(incidenceFields, "<cLocIncid>3509502</cLocIncid><xLocIncid>Campinas</xLocIncid>"),
    bad: provisionXml },
  { rule: "E1321", source: "RN 17", field: "município de incidência do tomador",
    sent: atRecipient, good: recipientIncidenceXml,
    bad: recipientIncidenceXml.replace("<cLocIncid>3509502</cLocIncid><xLocIncid>Campinas</xLocIncid>", incidenceFields) },
  { rule: "E1301", source: "RN 12", field: "incidência em DPS imune",
    sent: exempt, good: exemptXml, bad: exemptXml.replace("<xTribNac>", incidenceFields + "<xTribNac>") },
  { rule: "E1305", source: "RN 13", field: "incidência em DPS tributável", sent: taxable,
    good: xml.replace(dps.xml, taxable.xml), bad: xml.replace(dps.xml, taxable.xml).replace(incidenceFields, "") },
  { rule: "E1325", source: "RN 18", field: "município de incidência do prestador",
    good: xml, bad: xml.replace("<cLocIncid>3550308", "<cLocIncid>3509502") },
  ...[taxAmounts, "<vISSQN>0.00</vISSQN>", "<vBC>10.00</vBC>",
    "<pAliqAplic>0.00</pAliqAplic>", "<vTotalRet>0.00</vTotalRet>"].map((field) => ({
    rule: "E1303", source: "RN 55", field, sent: exempt, good: exemptXml,
    bad: exemptXml.replace("<vLiq>", field + "<vLiq>"),
  })),
  ...["3", "4"].map((taxation) => {
    const sent = withMunicipalTax(taxation);
    const good = exemptXml.replace(exempt.xml, sent.xml);
    return { rule: "E1303", source: "RN 55", field: `tribISSQN=${taxation}`, sent, good,
      bad: good.replace("<vLiq>", taxAmounts + "<vLiq>") };
  }),
  ...providerRegimes.map(({ rule, source, field, sent }) => {
    const bad = xml.replace(dps.xml, sent.xml);
    return { rule, source, field, sent, good: bad.replace(taxAmounts, ""), bad };
  }),
  { rule: "E1295", source: "RN 61", field: "base",
    good: xml, bad: xml.replace("<vBC>10.00", "<vBC>9.00") },
  { rule: "E1300", source: "RN 63", field: "limite da alíquota",
    good: xml, bad: xml.replace("<pAliqAplic>5.00", "<pAliqAplic>6.00") },
  { rule: "LEIAUTE-47", source: "Leiaute 47", field: "alíquota da DPS",
    sent: retained, good: retainedXml, bad: retainedXml.replace("<pAliqAplic>5.00", "<pAliqAplic>4.00") },
  { rule: "E1289", source: "RN 64", field: "ISSQN calculado",
    good: xml, bad: xml.replace("<vISSQN>0.50", "<vISSQN>0.40") },
  { rule: "E1506", source: "RN 65", field: "retenção",
    sent: retained, good: retainedXml, bad: retainedXml.replace("<vTotalRet>0.50", "<vTotalRet>0.00") },
  { rule: "E1506", source: "RN 65", field: "ISSQN ausente com retenção",
    sent: retained, good: retainedXml, bad: xml.replace(dps.xml, retained.xml).replace("<vISSQN>0.50</vISSQN>", "") },
  { rule: "E1508", source: "RN 66", field: "valor líquido",
    sent: retained, good: retainedXml, bad: retainedXml.replace("<vLiq>9.50", "<vLiq>10.00") },
];

for (const { rule, source, field, good, bad, goodKey = accessKey, badKey, sent = dps, badSent = sent } of correlationCases) {
  test(`CA-02 tabela ${rule} · ${source} · ${field}`, async () => {
    assert.notEqual(bad, good);
    assert.deepEqual(await issueWithNfse(bad, badKey, badSent), ruleReconciliation(rule));
    assert.deepEqual(await issueWithNfse(good, goodKey, sent), {
      kind: "confirmed", accessKey: goodKey, number: "42", xml: good,
    });
  });
}

// Anexo I v1.02, RN 54–66. Cada linha usa uma nota completa, inclusive quando o valor é zero.
const valueRules = [
  { field: "vBC", rule: "E1295", required: "apuração normal", forbidden: "RN 54–57",
    expected: "10.00", changed: "9.00", sent: taxable, good: xml.replace(dps.xml, taxable.xml) },
  { field: "pAliqAplic", rule: "LEIAUTE-47", required: "apuração normal com pAliq", forbidden: "RN 54–57",
    expected: "5.00", changed: "4.00", sent: retained, good: retainedXml },
  { field: "vISSQN", rule: "E1289", required: "base e alíquota na operação tributada", forbidden: "RN 54–57",
    expected: "0.50", changed: "0.40", sent: taxable, good: xml.replace(dps.xml, taxable.xml) },
  { field: "vTotalRet", rule: "E1506", required: "retenção positiva", forbidden: "RN 54–57",
    expected: "0.50", changed: "0.00", sent: retained, good: retainedXml },
  { field: "vLiq", rule: "E1508", required: "sempre", forbidden: "segunda ocorrência",
    expected: "9.50", changed: "10.00", sent: retained, good: retainedXml },
] as const;

for (const { field, rule, required, forbidden, expected, changed, sent, good } of valueRules) {
  test(`J1-7 ${rule} ${field} · ${required} · ${forbidden}`, async () => {
    const element = `<${field}>${expected}</${field}>`;
    assert.ok(good.includes(element));
    assert.deepEqual(await issueWithNfse(good, accessKey, sent), {
      kind: "confirmed", accessKey, number: "42", xml: good,
    });
    const wrong = good.replace(element, `<${field}>${changed}</${field}>`);
    assert.deepEqual(await issueWithNfse(wrong, accessKey, sent), ruleReconciliation(rule), "trocado");
    assert.deepEqual(await issueWithNfse(good.replace(element, ""), accessKey, sent), ruleReconciliation(rule), "ausente");
    if (field === "vLiq") {
      assertReconciliation(await issueWithNfse(good.replace(element, element + element), accessKey, sent));
    } else {
      const prohibited = exemptXml.replace("<vLiq>", element + "<vLiq>");
      assert.deepEqual(await issueWithNfse(prohibited, accessKey, exempt), ruleReconciliation("E1303"));
    }
  });
}

test("J1-7 admite ausência de vTotalRet sem retenção e exige alíquota mesmo sem pAliq na DPS", async () => {
  const noRetention = xml.replace(dps.xml, taxable.xml).replace("<vTotalRet>0.00</vTotalRet>", "");
  assert.deepEqual(await issueWithNfse(noRetention, accessKey, taxable), {
    kind: "confirmed", accessKey, number: "42", xml: noRetention,
  });
  const zero = noRetention.replace("<pAliqAplic>5.00", "<pAliqAplic>0.00").replace("<vISSQN>0.50", "<vISSQN>0.00");
  assert.deepEqual(await issueWithNfse(zero, accessKey, taxable), {
    kind: "confirmed", accessKey, number: "42", xml: zero,
  });
  assert.deepEqual(await issueWithNfse(zero.replace("<vISSQN>0.00</vISSQN>", ""), accessKey, taxable),
    ruleReconciliation("E1289"));
  const noRate = noRetention.replace("<pAliqAplic>5.00</pAliqAplic>", "");
  assert.deepEqual(await issueWithNfse(noRate, accessKey, taxable), ruleReconciliation("E1289"));
});

test("J1-7 exige incidência e descrição separadamente na operação tributável", async () => {
  const good = xml.replace(dps.xml, taxable.xml);
  for (const field of ["cLocIncid", "xLocIncid"]) {
    const element = new RegExp(`<${field}>[^<]+</${field}>`);
    assert.deepEqual(await issueWithNfse(good.replace(element, ""), accessKey, taxable), ruleReconciliation("E1305"), field);
    const present = good.match(element);
    assert.ok(present);
    const prohibited = exemptXml.replace("<xTribNac>", present[0] + "<xTribNac>");
    assert.deepEqual(await issueWithNfse(prohibited, accessKey, exempt), ruleReconciliation("E1301"));
  }
});

// Anexo I 10/12, LEIAUTE DPS_NFS-e 1.02, linhas 4–105. Só o trecho anterior à DPS é alterado.
const envelopeXml = xml.slice(0, xml.indexOf(dps.xml));
// Condições da presença no fluxo de emissão. Nos campos sempre obrigatórios,
// a forma proibida é uma segunda ocorrência. Valores têm tabela específica acima.
const checkedLeaves = [
  ["xLocEmi", "São Paulo", "Campinas"],
  ["xLocPrestacao", "São Paulo", "Campinas"],
  ["nNFSe", "42", "43"],
  ["cLocIncid", "3550308", "3509502", "tributável", "imune, exportação ou não incidência"],
  ["xLocIncid", "São Paulo", "Campinas", "com cLocIncid", "sem cLocIncid"],
  ["ambGer", "2", "1"],
  ["tpEmis", "1", "2"],
  ["procEmi", "1", "2", "opcional", "fora da API"],
  ["cStat", "100", "101"],
  ["emit/CNPJ", "00000000000001", "00000000000009", "prestador CNPJ", "prestador CPF"],
  ["emit/IM", "12345", "98765", "com IM na DPS", "sem IM na DPS"],
  ["emit/xNome", "Emitente sintético", "Outro emitente"],
  ["emit/enderNac/xLgr", "Rua sintética", "Outra rua"],
  ["emit/enderNac/nro", "1", "2"],
  ["emit/enderNac/xCpl", "Sala 1", "Sala 2", "com xCpl na DPS", "sem xCpl na DPS"],
  ["emit/enderNac/xBairro", "Bairro", "Outro bairro"],
  ["emit/enderNac/cMun", "3550308", "3509502"],
  ["emit/enderNac/CEP", "00000000", "00000100"],
  ["emit/fone", "11900000000", "11911111111", "com fone na DPS", "sem fone na DPS"],
  ["emit/email", "fiscal@example.invalid", "outro@example.invalid", "com email na DPS", "sem email na DPS"],
  ["valores/vBC", "10.00", "9.00"],
  ["valores/pAliqAplic", "5.00", "4.00"],
  ["valores/vISSQN", "0.50", "0.40"],
  ["valores/vTotalRet", "0.00", "1.00"],
  ["valores/vLiq", "10.00", "9.00"],
] as const;

// Leiaute 5–50. Os campos do provedor sem equivalente na DPS têm validação própria.
const providerOnly = ["xTribNac", "verAplic", "dhProc", "nDFSe", "UF"];
test("J1-7 toda folha vinculada da fixture tem linha na tabela", () => {
  const fields = [...envelopeXml.matchAll(/<(\w+)>[^<]+<\/\1>/g)].map((match) => match[1]);
  const covered = checkedLeaves.map(([path]) => path.split("/").at(-1));
  assert.deepEqual(fields.sort(), [...covered, ...providerOnly].sort());
  assert.deepEqual(valueRules.map(({ field }) => field).sort(),
    checkedLeaves.filter(([path]) => path.startsWith("valores/")).map(([path]) => path.split("/")[1]).sort());
});

for (const [path, original, changed, required = "sempre", forbidden = "segunda ocorrência"] of checkedLeaves) {
  test(`CA-02 confere NFS-e/${path} · ${required} · ${forbidden}`, async () => {
    const name = path.split("/").at(-1);
    const element = `<${name}>${original}</${name}>`;
    assert.ok(envelopeXml.includes(element));
    const replacements = [`<${name}>${changed}</${name}>`, element + element];
    // procEmi é opcional. A retenção positiva é exercitada na tabela de valores.
    if (required !== "opcional" && path !== "valores/vTotalRet") replacements.push("");
    for (const replacement of replacements) {
      const returnedXml = envelopeXml.replace(element, replacement) + xml.slice(envelopeXml.length);
      assertReconciliation(await issueWithNfse(returnedXml), replacement);
    }
  });
}

test("J1-7 proíbe informação opcional do emitente sem origem na DPS", async () => {
  for (const [path, value, , , forbidden] of checkedLeaves) {
    if (!forbidden?.endsWith("na DPS")) continue;
    const name = path.split("/").at(-1);
    const element = `<${name}>${value}</${name}>`;
    const sent = { ...dps, xml: dps.xml.replace(element, "") };
    const prohibited = xml.replace(dps.xml, sent.xml);
    const good = prohibited.replace(element, "");
    assert.deepEqual(await issueWithNfse(good, accessKey, sent), {
      kind: "confirmed", accessKey, number: "42", xml: good,
    });
    assertReconciliation(await issueWithNfse(prohibited, accessKey, sent), name);
  }
});

test("J1-7 não aceita descrição municipal ou NBS sem código correspondente", async () => {
  for (const [field, code] of [["xTribMun", "cTribMun"], ["xNBS", "cNBS"]]) {
    const description = `<${field}>Descrição</${field}>`;
    const prohibited = xml.replace("</xTribNac>", "</xTribNac>" + description);
    assertReconciliation(await issueWithNfse(prohibited), field);
    const value = code === "cTribMun" ? "001" : "123456789";
    const sent = { ...dps, xml: dps.xml.replace("<xDescServ>", `<${code}>${value}</${code}><xDescServ>`) };
    const good = prohibited.replace(dps.xml, sent.xml);
    assert.deepEqual(await issueWithNfse(good, accessKey, sent), {
      kind: "confirmed", accessKey, number: "42", xml: good,
    });
    assertReconciliation(await issueWithNfse(good.replace(description, ""), accessKey, sent), field);
    assertReconciliation(await issueWithNfse(good.replace(description, description + description), accessKey, sent), field);
  }
});

test("J1-7 valida o par local e descrição mesmo sem tribMun na DPS", async () => {
  for (const [field, rule] of [["cLocIncid", "E1329"], ["xLocIncid", "E1327"]]) {
    const missing = xml.replace(new RegExp(`<${field}>[^<]+</${field}>`), "");
    assert.deepEqual(await issueWithNfse(missing), ruleReconciliation(rule));
  }
});

const keyParts = [
  ["município", 0, "3509502"],
  ["ambiente gerador", 7, "1"],
  ["tipo de inscrição", 8, "1"],
  ["inscrição federal", 9, "00000000000009"],
  ["número da nota", 23, "0000000000043"],
  ["ano e mês de emissão", 36, "2611"],
  ["série da DPS", 40, "00002"],
  ["código alfanumérico", 45, "A001"],
  ["DV", 49, "6"],
] as const;

for (const [part, start, changed] of keyParts) {
  test(`CA-02 confere chave por ${part} mesmo quando o Id XML usa a mesma chave`, async () => {
    const otherKey = accessKey.slice(0, start) + changed + accessKey.slice(start + changed.length);
    assertReconciliation(await issueWithNfse(xml.replace(accessKey, otherKey), otherKey));
    const missing = accessKey.slice(0, start) + accessKey.slice(start + changed.length);
    assertReconciliation(await issueWithNfse(xml.replace(accessKey, missing), missing));
    const duplicated = accessKey.slice(0, start) + changed + accessKey.slice(start);
    assertReconciliation(await issueWithNfse(xml.replace(accessKey, duplicated), duplicated));
  });
}

test("CA-02 confere emitente mesmo quando a chave usa a mesma inscrição divergente", async () => {
  const otherKey = accessKey.slice(0, 9) + "00000000000009" + accessKey.slice(23);
  const changed = envelopeXml.replace("00000000000001</CNPJ>", "00000000000009</CNPJ>").replace(accessKey, otherKey);
  assert.deepEqual(await issueWithNfse(changed + xml.slice(envelopeXml.length), otherKey), reconcile);
});

test("CA-02 confere CPF e preenchimento da inscrição federal na chave", async () => {
  const cpf = "00000000011";
  const cpfField = `<CPF>${cpf}</CPF>`;
  const cnpjField = "<CNPJ>00000000000001</CNPJ>";
  const cpfId = id.slice(0, 10) + "1" + cpf.padStart(14, "0") + id.slice(25);
  const cpfKey = accessKey.slice(0, 8) + "1" + cpf.padStart(14, "0") + accessKey.slice(23, -1) + "2";
  const cpfDps = { dpsId: cpfId, xml: dps.xml.replace(id, cpfId).replace(cnpjField, cpfField) };
  const cpfNfse = xml.replace(dps.xml, cpfDps.xml).replace(cnpjField, cpfField).replace(accessKey, cpfKey);
  assert.deepEqual(await issueWithNfse(cpfNfse, cpfKey, cpfDps), {
    kind: "confirmed", accessKey: cpfKey, number: "42", xml: cpfNfse,
  });
  for (const replacement of ["", cpfField + cnpjField]) {
    assertReconciliation(await issueWithNfse(cpfNfse.replace(cpfField, replacement), cpfKey, cpfDps));
  }
  assertReconciliation(await issueWithNfse(cpfNfse.replace(cpfField, cnpjField), cpfKey, cpfDps));
  assertReconciliation(await issueWithNfse(xml.replace(cnpjField, cnpjField + cpfField)));
  const changed = cpfNfse.replace(cpfField, "<CPF>00000000019</CPF>");
  assert.deepEqual(await issueWithNfse(changed, cpfKey, cpfDps), reconcile);
});

test("CA-02 exige Id do XML igual à chave do JSON", async () => {
  const differentCode = accessKey.slice(0, 45) + "A001" + accessKey.slice(49);
  assert.deepEqual(await issueWithNfse(xml.replace(accessKey, differentCode)), reconcile);
});

test("CA-02 distingue competência da DPS e mês de geração gravado na chave", async () => {
  const sent = { ...dps, xml: dps.xml.replace("<dCompet>2026-12-28", "<dCompet>2026-11-30") };
  const matching = xml.replace(dps.xml, sent.xml);
  assert.deepEqual(await issueWithNfse(matching, accessKey, sent), {
    kind: "confirmed", accessKey, number: "42", xml: matching,
  });
  const wrongKey = accessKey.slice(0, 36) + "2611" + accessKey.slice(40);
  assertReconciliation(await issueWithNfse(matching.replace(accessKey, wrongKey), wrongKey, sent));
});

test("CA-02 confere ISS calculado, descontos e retenções declaradas", async () => {
  const sent = { ...dps, xml: dps.xml.replace("</vServPrest>", `</vServPrest>
    <vDescCondIncond><vDescIncond>1.00</vDescIncond><vDescCond>0.50</vDescCond></vDescCondIncond>
    <trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>2</tpRetISSQN><pAliq>5.00</pAliq></tribMun>
    <tribFed><vRetIRRF>1.00</vRetIRRF></tribFed><totTrib><indTotTrib>0</indTotTrib></totTrib></trib>`) };
  const matching = xml.replace(dps.xml, sent.xml)
    .replace("<vBC>10.00", "<vBC>9.00").replace("<vISSQN>0.50", "<vISSQN>0.45")
    .replace("<vTotalRet>0.00", "<vTotalRet>1.45").replace("<vLiq>10.00", "<vLiq>7.05");
  assert.deepEqual(await issueWithNfse(matching, accessKey, sent), {
    kind: "confirmed", accessKey, number: "42", xml: matching,
  });
  assert.deepEqual(await issueWithNfse(matching.replace("<vLiq>7.05", "<vLiq>7.50"), accessKey, sent), ruleReconciliation("E1508"));
});

test("CA-02 concilia quando o envelope contém folha ou atributo desconhecido", async () => {
  for (const changed of [
    envelopeXml.replace("<emit>", "<emit><outraInscricao>123</outraInscricao>"),
    envelopeXml.replace("</valores>", "<vServ>999.00</vServ></valores>"),
    envelopeXml.replace("</valores>", "<vCalcBM>1.00</vCalcBM></valores>"),
    envelopeXml.replace("<nNFSe>", '<nNFSe origem="local">'),
    envelopeXml.replace("<nNFSe>", '<nNFSe xmlns="urn:outro">'),
    envelopeXml.replace("<emit>", "<emit>texto misto"),
    envelopeXml + "<grupo><folha>valor</folha></grupo>",
  ]) {
    assert.deepEqual(await issueWithNfse(changed + xml.slice(envelopeXml.length)), reconcile);
  }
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
    assertReconciliation(await issue(201, replyWithDps(changed).body), "folha alterada");
    assertReconciliation(await issue(201, replyWithDps(replaceLeaf("")).body), "folha ausente");
    assertReconciliation(await issue(201, replyWithDps(replaceLeaf(element + element)).body), "folha repetida");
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
  for (const field of ["serie", "nDPS", "dCompet", "cLocEmi", "prest", "toma", "cTribNac", "xDescServ", "vServ"]) {
    const incomplete = dps.xml.replace(new RegExp(`<${field}>[^]*?</${field}>`), "");
    const { body } = replyWithDps(incomplete);
    assertReconciliation(await issueRaw(201, JSON.stringify(body), { ...dps, xml: incomplete }), field);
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
    assertReconciliation(await issue(201, { ...success, nfseXmlGZipB64 }), replacement);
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

test("[CA-02] lookup DPS segue a chave encontrada e valida a DPS na nota recuperada", async () => {
  const calls: string[] = [];
  const client = new NationalNfseHttpClient(async ({ method, url }) => {
    calls.push(method + " " + new URL(url).pathname);
    return calls.length === 1
      ? Response.json({ ...metadata, idDps: id, chaveAcesso: accessKey })
      : Response.json(success);
  });
  const result = await new NationalNfseAdapter(client).lookupDps(dps);
  assert.deepEqual(result, { kind: "confirmed", dpsId: id, accessKey, number: "42", xml });
  assert.deepEqual(calls, ["GET /v2/dps/" + id, "GET /v2/nfse/" + accessKey]);
});

test("[CA-02] lookup DPS não confirma uma nota com outra DPS", async () => {
  let calls = 0;
  const client = new NationalNfseHttpClient(async () => {
    calls += 1;
    return calls === 1
      ? Response.json({ ...metadata, idDps: id, chaveAcesso: accessKey })
      : Response.json({ ...success, nfseXmlGZipB64: gzipSync(xml.replace(id, otherId)).toString("base64") });
  });
  assert.deepEqual(await new NationalNfseAdapter(client).lookupDps(dps), { found: false });
  assert.equal(calls, 2);
});

const cancelIssuer = { documentType: "CNPJ", documentKey: "00000000000001", municipalRegistration: "12345", environment: "1" } as const;
const requestId = "PRE" + accessKey + "101101";
const eventId = "EVT" + accessKey + "101101001";
const cancelReason = "Justificativa sintética de cancelamento";
const cancelRequestXml = '<pedRegEvento xmlns="' + ns + '" versao="1.02"><infPedReg Id="' + requestId + '">' +
  '<tpAmb>1</tpAmb><verAplic>fixture</verAplic><dhEvento>2026-12-28T07:00:00-03:00</dhEvento>' +
  '<CNPJAutor>00000000000001</CNPJAutor><chNFSe>' + accessKey + '</chNFSe>' +
  '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>9</cMotivo><xMotivo>' + cancelReason +
  '</xMotivo></e101101></infPedReg>' + signed + '</pedRegEvento>';
const cancelEventXml = '<evento xmlns="' + ns + '" versao="1.02"><infEvento Id="' + eventId + '">' +
  '<verAplic>fixture</verAplic><ambGer>2</ambGer><nSeqEvento>001</nSeqEvento>' +
  '<dhProc>2026-12-28T07:00:01-03:00</dhProc><nDFSe>99</nDFSe>' +
  cancelRequestXml + '</infEvento>' + signed + '</evento>';
const cancelEventEnvelope = (eventXml: string) => ({
  ...metadata, eventoXmlGZipB64: gzipSync(eventXml).toString("base64"),
});

test("[CA-03] cancelamento pendente consulta o evento oficial sem repetir POST", async () => {
  const calls: string[] = [];
  const adapter = new NationalNfseAdapter(new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push(method + " " + new URL(url).pathname);
    if (method === "POST") {
      const { pedidoRegistroEventoXmlGZipB64 } = JSON.parse(body ?? "{}");
      assert.equal(gunzipSync(Buffer.from(pedidoRegistroEventoXmlGZipB64, "base64")).toString("utf8"), cancelRequestXml);
      return new Response(null, { status: 503 });
    }
    return Response.json(cancelEventEnvelope(cancelEventXml));
  }));
  assert.deepEqual(await adapter.cancel(accessKey, cancelIssuer, cancelReason, cancelRequestXml), { kind: "unknown" });
  assert.deepEqual(await adapter.queryCancellation(accessKey, cancelIssuer), { kind: "accepted", providerEventId: eventId });
  const events = "/v2/nfse/" + accessKey + "/eventos";
  assert.deepEqual(calls, ["POST " + events, "GET " + events + "/101101/1"]);
});

test("[CA-03] cancelamento só aceita evento correlacionado e expõe só código de recusa definitivo", async () => {
  const otherEvent = cancelEventXml.replace("<nSeqEvento>001", "<nSeqEvento>002");
  const cases = [
    [201, cancelEventEnvelope(cancelEventXml), { kind: "accepted", providerEventId: eventId }],
    [201, cancelEventEnvelope(otherEvent), { kind: "unknown" }],
    [201, success, { kind: "unknown" }],
    [400, { ...metadata, erro: { codigo: "E0844", descricao: "restrito" } }, { kind: "rejected", code: "E0844" }],
    [400, { ...metadata, erro: { codigo: "E0822" } }, { kind: "rejected", code: "E0822" }],
    [400, { ...metadata, erro: { codigo: "E0840" } }, { kind: "unknown" }],
  ] as const;
  for (const [status, response, expected] of cases) {
    const adapter = new NationalNfseAdapter(new NationalNfseHttpClient(async () => Response.json(response, { status })));
    assert.deepEqual(await adapter.cancel(accessKey, cancelIssuer, cancelReason, cancelRequestXml), expected);
  }
});

test("[CA-02] ausência da DPS exige 404 oficial em GET e HEAD", async () => {
  for (const headStatus of [404, 200, 403]) {
    const calls: string[] = [];
    const adapter = new NationalNfseAdapter(new NationalNfseHttpClient(async ({ method }) => {
      calls.push(method);
      return method === "GET"
        ? Response.json({ ...metadata, erro: { codigo: "E9999" } }, { status: 404 })
        : new Response(null, { status: headStatus });
    }));
    assert.deepEqual(await adapter.lookupDps(dps), headStatus === 404
      ? { kind: "not_found", dpsId: id }
      : { found: false });
    assert.deepEqual(calls, ["GET", "HEAD"]);
  }
});

test("[CA-02] lookup DPS recusa chave de retorno associada a outro identificador", async () => {
  const calls: string[] = [];
  const client = new NationalNfseHttpClient(async ({ url }) => {
    calls.push(new URL(url).pathname);
    return calls.length === 1
      ? Response.json({ ...metadata, idDps: otherId, chaveAcesso: accessKey })
      : Response.json(success);
  });
  assert.deepEqual(await new NationalNfseAdapter(client).lookupDps(dps), { found: false });
  assert.deepEqual(calls, ["/v2/dps/" + id]);
});

test("[CA-02] porta de emissão assina a DPS reservada e bloqueia alteração do valor pelo assinador", async () => {
  const date = new Date("2026-12-28T10:00:00Z");
  const document = {
    id: "nfse", tenantId: "org", processId: "processo", chargeId: "cobranca", yardId: "patio",
    providerCode: "NATIONAL", providerContractVersion: "1.02", documentType: "NFSE",
    dpsId: id, dpsSeries: "1", dpsNumber: "123", status: "DRAFT",
    totalAmount: "10.00", currency: "BRL", recipientRole: "OWNER",
    recipientSnapshot: {
      role: "OWNER", partyId: "tomador", displayName: "Tomador sintético", documentType: "CNPJ", documentKey: "00000000000002",
      street: "Rua Teste", number: "1", neighborhood: "Centro", city: "São Paulo", state: "SP",
      postalCode: "01001000", ibgeCode: "3550308",
    },
    classificationId: "classificacao", taxRuleId: "regra", issuerSettingId: "emissor",
    serviceSnapshot: {
      serviceCode: "01.01", description: "Serviço sintético", amountCents: "1000", issCents: "50", ratePercent: "5",
      regime: "1", taxCode: "ISS", provisionMunicipalityCode: "3550308", issuerMunicipalityCode: "3550308",
      businessDate: "2026-12-28", competence: "2026-12",
    },
    actorId: "operador", clientActionId: "emissao", payloadDigest: "sintetico",
    createdAt: date, updatedAt: date, dispatchState: "PENDING",
  } as const satisfies FiscalDocument;
  let alterValue = false;
  const calls: string[] = [];
  const sentXml: string[] = [];
  const client = new NationalNfseHttpClient(async ({ method, body }) => {
    const sent = JSON.parse(body ?? "{}");
    calls.push(method);
    const xmlSent = gunzipSync(Buffer.from(sent.dpsXmlGZipB64, "base64")).toString("utf8");
    sentXml.push(xmlSent);
    assert.ok(xmlSent.includes(signed));
    assert.match(xmlSent, /<vServ>10\.00<\/vServ>/);
    return new Response(null, { status: 503 });
  });
  let resolutions = 0;
  let expectedDocument: FiscalDocument = document;
  let signatures = 0;
  let channelOpen = true;
  let closeDuringResolution = false;
  const issuer = new NationalNfseIssuer({
    async resolveDps(reserved) {
      resolutions += 1;
      if (closeDuringResolution) channelOpen = false;
      assert.equal(reserved, expectedDocument);
      return {
        client, environment: "1", applicationVersion: "fixture", nationalTaxCode: "010101",
        issuer: { documentType: "CNPJ", documentKey: "00000000000001", taxRegime: { simplesNacional: "1", specialRegime: "0" } },
        signer: {
          async signDps({ xml: signable, dpsId }) {
            signatures += 1;
            assert.equal(dpsId, id);
            const payload = alterValue ? signable.replace("<vServ>10.00", "<vServ>90.00") : signable;
            return payload.replace("</DPS>", signed + "</DPS>");
          },
        },
      };
    },
    async resolveAction() { return undefined; },
  });
  const request = {
    stableKey: "stable",
    issuer: { document: "00000000000001", municipalityCode: "3550308", credentialSecretRef: "opaque" },
    recipient: document.recipientSnapshot,
    service: { ...document.serviceSnapshot, municipalServiceCode: "0101" },
  };
  const assertOpen = async () => {
    if (!channelOpen) throw new NfseDispatchClosedError();
  };
  channelOpen = false;
  await assert.rejects(issuer.issue(request, document, assertOpen), { code: "nfse_dispatch_closed" });
  await assert.rejects(issuer.lookupNationalDps(id, document, assertOpen), { code: "nfse_dispatch_closed" });
  assert.equal(resolutions, 0);
  assert.equal(signatures, 0);

  channelOpen = true;
  closeDuringResolution = true;
  await assert.rejects(issuer.issue(request, document, assertOpen), { code: "nfse_dispatch_closed" });
  assert.equal(resolutions, 1);
  assert.equal(signatures, 0);
  assert.deepEqual(calls, []);

  channelOpen = true;
  closeDuringResolution = false;
  assert.equal((await issuer.issue(request, document)).kind, "unknown");
  assert.deepEqual(calls, ["POST"]);
  alterValue = true;
  await assert.rejects(issuer.issue(request, document), { code: "nfse_dispatch_closed" });
  assert.deepEqual(calls, ["POST"]);

  alterValue = false;
  expectedDocument = { ...document, providerCode: null };
  assert.equal((await issuer.issue(request, expectedDocument)).kind, "unknown");
  assert.deepEqual(calls, ["POST", "POST"]);
  assert.equal(sentXml[0], sentXml[1]);
});
