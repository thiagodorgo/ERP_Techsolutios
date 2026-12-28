import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as danfse from "../src/modules/fiscal/providers/national/national-danfse.renderer.js";

const {
  renderNationalDanfseFiscalForDrawing,
  renderNationalDanfseForDrawing,
  renderNationalDanfsePdf,
} = danfse;

const xml = Buffer.from('<NFSe versao="1.02"><numero>123</numero></NFSe>');
const digest = createHash("sha256").update(xml).digest("hex");

test("[CA-04] DANFSe só encaminha XML íntegro e marca cancelamento", async (t) => {
  await t.test("XML confirmado íntegro chega ao desenho", () => {
    const result = renderNationalDanfseForDrawing({ xmlBytes: xml, persistedSha256: digest, status: "CONFIRMED" }, (model) => {
      assert.deepEqual(Buffer.from(model.xmlBytes), xml);
      assert.equal(model.cancellationMark, null);
      return "desenho sintetico";
    });
    assert.equal(result, "desenho sintetico");
  });

  for (const [name, bytes, hash, status] of [
    ["byte alterado", Buffer.from(xml.map((byte, i) => i === 0 ? byte ^ 1 : byte)), digest, "CONFIRMED"],
    ["digest ausente", xml, null, "CONFIRMED"],
    ["estado em curso", xml, digest, "PROCESSING"],
  ] as const) {
    await t.test(name, () => {
      let called = false;
      assert.throws(() => renderNationalDanfseForDrawing({ xmlBytes: bytes, persistedSha256: hash, status }, () => {
        called = true;
      }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /^DANFSE_(INTEGRITY|STATUS)_INVALID$/);
        assert.ok(!String(error).includes(xml.toString()));
        return true;
      });
      assert.equal(called, false);
    });
  }

  await t.test("cancelado íntegro entrega marca inequívoca ao desenho", () => {
    renderNationalDanfseForDrawing({ xmlBytes: xml, persistedSha256: digest, status: "CANCELLED" }, (model) => {
      assert.deepEqual(Buffer.from(model.xmlBytes), xml);
      assert.equal(model.cancellationMark, "CANCELADA");
    });
  });
});

const fiscalXml = `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">
  <infNFSe Id="NFS355030812000000000000010000000000042261200001ABCD0">
    <xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao>
    <nNFSe>42</nNFSe><xTribNac>Serviço sintético</xTribNac>
    <verAplic>metadata-ignorada</verAplic><ambGer>1</ambGer><tpEmis>1</tpEmis>
    <cStat>100</cStat><dhProc>2026-12-26T09:04:05-03:00</dhProc><nDFSe>973</nDFSe>
    <emit>
      <CNPJ>00000000000001</CNPJ><IM>12345</IM><xNome>Emitente &amp; Serviços</xNome>
      <enderNac><xLgr>Rua Alfa</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac>
    </emit>
    <valores><vBC>499.10</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>24.96</vISSQN><vTotalRet>32.10</vTotalRet><vLiq>467.00</vLiq></valores>
    <DPS versao="1.02">
      <infDPS Id="DPS355030820000000000000100001000000000000123">
        <tpAmb>2</tpAmb><dhEmi>2026-12-26T09:00:00-03:00</dhEmi><verAplic>metadata-ignorada</verAplic>
        <serie>1</serie><nDPS>123</nDPS><dCompet>2026-12-25</dCompet><tpEmit>1</tpEmit>
        <finNFSe>0</finNFSe><cLocEmi>3550308</cLocEmi>
        <prest><CNPJ>00000000000001</CNPJ><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>
        <toma>
          <CPF>00000000002</CPF><xNome>Tomador Sintético</xNome>
          <end><endNac><cMun>3550308</cMun><CEP>01002000</CEP></endNac>
            <xLgr>Rua Beta</xLgr><nro>20</nro><xCpl>Sala 1</xCpl><xBairro>Centro</xBairro>
          </end>
        </toma>
        <indDest>0</indDest>
        <serv>
          <locPrest><cLocPrestacao>3550308</cLocPrestacao></locPrest>
          <cServ><cTribNac>110101</cTribNac><cTribMun>101</cTribMun><xDescServ>Guarda &#x26; remoção</xDescServ></cServ>
        </serv>
        <valores>
          <vServPrest><vServ>499.10</vServ></vServPrest>
          <trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>2</tpRetISSQN><pAliq>4.00</pAliq></tribMun>
          <totTrib><indTotTrib>0</indTotTrib></totTrib></trib>
        </valores>
      </infDPS>
    </DPS>
  </infNFSe>
  <Signature xmlns="http://www.w3.org/2000/09/xmldsig#">
    <SignedInfo>
      <CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>
      <SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>
      <Reference URI="#NFS355030812000000000000010000000000042261200001ABCD0">
        <DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
        <DigestValue>c2ludGV0aWNv</DigestValue>
      </Reference>
    </SignedInfo>
    <SignatureValue>c2ludGV0aWNv</SignatureValue>
  </Signature>
</NFSe>`;

function fiscalInput(source = fiscalXml, status = "CONFIRMED") {
  const xmlBytes = Buffer.from(source);
  return { xmlBytes, persistedSha256: createHash("sha256").update(xmlBytes).digest("hex"), status };
}

function readDanfsePdf(bytes: Buffer) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.length <= 10_485_760, "limite da entrega fiscal de PDF");
  const pdf = bytes.toString("latin1");
  assert.match(pdf, /^%PDF-1\.[4-7]\n/);
  const trailer = /\nstartxref\n(\d+)\n%%EOF\n$/.exec(pdf);
  assert.ok(trailer);
  const crossReference = /^xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)+)trailer\n/.exec(
    pdf.slice(Number(trailer[1])),
  );
  assert.ok(crossReference);
  const offsets = crossReference[2].trimEnd().split("\n");
  assert.equal(offsets.length + 1, Number(crossReference[1]));
  offsets.forEach((entry, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj\n`, Number(entry.slice(0, 10)))));
  assert.doesNotMatch(pdf, /<\?xml|<NFSe|<infDPS|metadata-ignorada|c2ludGV0aWNv|\/Metadata\b|\/Info\b|\/EmbeddedFiles\b/);

  assert.match(pdf, /\/Encoding \/WinAnsiEncoding/);
  const pages = Array.from(pdf.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)endstream\n/g), (stream) => {
    assert.equal(stream[2].length, Number(stream[1]));
    return Array.from(stream[2].matchAll(/<([0-9A-Fa-f]+)> Tj/g), (text) =>
      // O euro é o único glifo fora de Latin-1 usado por este golden WinAnsi.
      Buffer.from(text[1], "hex").toString("latin1").replace(/\x80/g, "€"));
  });
  assert.ok(pages.length > 0);
  assert.equal(pages.length, [...pdf.matchAll(/\/Type \/Page\b/g)].length);
  return pages;
}

test("[CA-04] T-NAC-04 extrai o golden fiscal do PDF v1.02 e a marca CANCELADA", () => {
  const source = fiscalXml.replace("<verAplic>metadata-ignorada</verAplic>",
    "<verAplic>metadata-ignorada</verAplic><!-- tenant-id-sintetico -->");
  const cancelledInput = fiscalInput(source, "CANCELLED");
  const cancelled = renderNationalDanfsePdf(cancelledInput);
  const pages = readDanfsePdf(cancelled);
  const [firstPage] = pages;
  assert.ok(firstPage.includes("CANCELADA"), "a primeira página deve exibir a marca CANCELADA");
  for (const line of [
    "DANFSE-NATIONAL-1.02",
    "Situação: Cancelada",
    "Chave de acesso: 355030812000000000000010000000000042261200001ABCD0",
    "Número da NFS-e: 42",
    "Emissão: 2026-12-26T09:00:00-03:00",
    "Processamento: 2026-12-26T09:04:05-03:00",
    "Competência: 2026-12-25",
    "EMITENTE",
    "Nome: Emitente & Serviços",
    "CNPJ: 00000000000001",
    "Inscrição municipal: 12345",
    "Logradouro: Rua Alfa, 10",
    "TOMADOR",
    "Nome: Tomador Sintético",
    "CPF: 00000000002",
    "Logradouro: Rua Beta, 20, Sala 1",
    "Município (IBGE): 3550308",
    "CEP: 01002000",
    "SERVIÇO",
    "Descrição: Guarda & remoção",
    "Tributação nacional: 110101 - Serviço sintético",
    "Código municipal: 101",
    "Local da prestação: São Paulo",
    "VALORES E ISS",
    "Valor do serviço (R$): 499.10",
    "Valor líquido (R$): 467.00",
    "Total retido (R$): 32.10",
    "Base do ISS (R$): 499.10",
    "Alíquota do ISS (%): 5.00",
    "Valor do ISS (R$): 24.96",
  ]) assert.ok(firstPage.includes(line), `campo ausente: ${line}`);
  const confirmed = readDanfsePdf(renderNationalDanfsePdf(fiscalInput(source))).flat();
  assert.ok(confirmed.includes("Situação: Confirmada"));
  assert.ok(!confirmed.includes("CANCELADA"));
  const privateValues = ["tenant-id-sintetico", "metadata-ignorada", "c2ludGV0aWNv", cancelledInput.persistedSha256];
  const cancelledPdf = cancelled.toString("latin1");
  const cancelledText = pages.flat().join("\n");
  for (const value of privateValues) {
    assert.ok(!cancelledPdf.includes(value));
    assert.ok(!cancelledPdf.includes(Buffer.from(value).toString("hex")));
    assert.ok(!cancelledText.includes(value));
  }
  assert.deepEqual(renderNationalDanfsePdf(cancelledInput), cancelled);
});

test("[CA-04] T-NAC-04 valida status, digest e XML na entrada do PDF", () => {
  assert.throws(() => renderNationalDanfsePdf(fiscalInput(fiscalXml, "PROCESSING")),
    { message: "DANFSE_STATUS_INVALID" });
  assert.throws(() => renderNationalDanfsePdf({ ...fiscalInput(), persistedSha256: "0".repeat(64) }),
    { message: "DANFSE_INTEGRITY_INVALID" });
  assert.throws(() => renderNationalDanfsePdf(fiscalInput(fiscalXml.replace("</NFSe>", ""))),
    { message: "DANFSE_XML_INVALID" });
});

test("[CA-04] T-NAC-04 pagina a descrição e mantém a marca de cancelamento", () => {
  const description = `${"Ficha sintética de guarda. ".repeat(85)}(fim) / ã €`;
  const source = fiscalXml.replace("Guarda &#x26; remoção", description);
  const pages = readDanfsePdf(renderNationalDanfsePdf(fiscalInput(source, "CANCELLED")));
  assert.ok(pages.length > 1);
  assert.ok(pages.every((page) => page.includes("CANCELADA")));
  const headers = ["DANFSe - Documento Auxiliar da NFS-e", "DANFSE-NATIONAL-1.02", "CANCELADA"];
  const content = pages.flat().filter((line) => !headers.includes(line)).join(" ");
  assert.equal(content.match(/Ficha sintética de guarda\./g)?.length, 85);
  assert.ok(content.includes("(fim) / ã €"));
  assert.ok(content.includes("Valor do ISS (R$): 24.96"));
});

test("[CA-04] T-NAC-04 projeta somente os campos fiscais do DANFSe v1.02", () => {
  assert.deepEqual(renderNationalDanfseFiscalForDrawing(fiscalInput(), (model) => model), {
    accessKey: "355030812000000000000010000000000042261200001ABCD0",
    number: "42",
    issuedAt: "2026-12-26T09:00:00-03:00",
    processedAt: "2026-12-26T09:04:05-03:00",
    competenceDate: "2026-12-25",
    issuer: {
      identification: { type: "CNPJ", value: "00000000000001" },
      municipalRegistration: "12345",
      name: "Emitente & Serviços",
      address: {
        street: "Rua Alfa", number: "10", complement: null, neighborhood: "Centro",
        locality: { municipalityCode: "3550308", state: "SP", postalCode: "01001000" },
      },
    },
    recipient: {
      identification: { type: "CPF", value: "00000000002" },
      municipalRegistration: null,
      name: "Tomador Sintético",
      address: {
        street: "Rua Beta", number: "20", complement: "Sala 1", neighborhood: "Centro",
        locality: { municipalityCode: "3550308", state: null, postalCode: "01002000" },
      },
    },
    service: {
      description: "Guarda & remoção",
      nationalTaxCode: "110101", municipalTaxCode: "101", nationalTaxDescription: "Serviço sintético",
      provisionMunicipalityCode: "3550308", provisionCountryCode: null, provisionLocality: "São Paulo",
    },
    values: { service: "499.10", net: "467.00", totalRetained: "32.10" },
    iss: { base: "499.10", rate: "5.00", amount: "24.96" },
    status: "CONFIRMED",
    cancellationMark: null,
  });
});

test("[CA-04] T-NAC-04 preserva a marca no modelo fiscal cancelado", () => {
  const model = renderNationalDanfseFiscalForDrawing(fiscalInput(fiscalXml, "CANCELLED"), (model) => model);
  assert.equal(model.cancellationMark, "CANCELADA");
  assert.equal(model.status, "CANCELLED");
  assert.equal(model.number, "42");
});

test("[CA-04] T-NAC-04 deixa campos fiscais opcionais ausentes como nulos", () => {
  const source = fiscalXml.replace(/\s*<toma>[\s\S]*?<\/toma>/, "")
    .replace("<vBC>499.10</vBC><pAliqAplic>5.00</pAliqAplic><vISSQN>24.96</vISSQN><vTotalRet>32.10</vTotalRet>", "");
  const model = renderNationalDanfseFiscalForDrawing(fiscalInput(source), (model) => model);
  assert.equal(model.recipient, null);
  assert.deepEqual(model.iss, { base: null, rate: null, amount: null });
  assert.equal(model.values.totalRetained, null);
});


test("[CA-04] T-NAC-04 conserva centavos além da precisão de ponto flutuante", () => {
  const source = fiscalXml.replace("<vServ>499.10</vServ>", "<vServ>999999999999999.99</vServ>");
  const model = renderNationalDanfseFiscalForDrawing(fiscalInput(source), (model) => model);
  assert.equal(model.values.service, "999999999999999.99");
});

for (const [name, input, message] of [
  ["versão incorreta", fiscalInput(fiscalXml.replace('versao="1.02"', 'versao="1.01"')), "DANFSE_XML_INVALID"],
  ["namespace incorreto", fiscalInput(fiscalXml.replace("http://www.sped.fazenda.gov.br/nfse", "urn:outro")), "DANFSE_XML_INVALID"],
  ["XML truncado", fiscalInput(fiscalXml.replace("</NFSe>", "")), "DANFSE_XML_INVALID"],
  ["ISS duplicado", fiscalInput(fiscalXml.replace("</vISSQN>", "</vISSQN><vISSQN>12.34</vISSQN>")), "DANFSE_XML_INVALID"],
  ["digest incorreto precede versão incorreta", {
    ...fiscalInput(fiscalXml.replace('versao="1.02"', 'versao="1.01"')),
    persistedSha256: fiscalInput().persistedSha256,
  }, "DANFSE_INTEGRITY_INVALID"],
] as const) {
  test(`[CA-04] T-NAC-04 rejeita ${name} antes do desenho`, () => {
    let called = false;
    assert.throws(() => renderNationalDanfseFiscalForDrawing(input, () => {
      called = true;
    }), { message });
    assert.equal(called, false);
  });
}
