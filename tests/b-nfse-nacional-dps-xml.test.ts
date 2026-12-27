// B-NFSE-NACIONAL · F2 — T-NAC-02 (recorte do XML): builder local da DPS v1.02.
//
// Fixture sintética validada contra o XSD oficial v1.02 do Padrão Nacional (esquemas-xsd-v1.02-20261208.zip,
// documentação pública gov.br/nfse): nomes de elemento, ordem e facets seguem DPS_v1.02.xsd,
// tiposComplexos_v1.02.xsd (TCDPS/TCInfDPS/TCInfoPrestador/TCInfoPessoa/TCServ/TCCServ/TCInfoValores) e
// tiposSimples_v1.02.xsd (TSIdDPS, TSSerieDPS, TSNumDPS, TSDec15V2, TSDateTimeUTC, TSData, TSCodMunIBGE,
// TSCodTribNac, TSCEP, TSCPF, TSCNPJ, enums tpAmb/finNFSe/indDest/opSimpNac/regEspTrib).
// O namespace é o OFICIAL do leiaute nacional v1.02 ("http://www.sped.fazenda.gov.br/nfse",
// targetNamespace de DPS_v1.02.xsd) — conserto G2 da junta (j1dpsxml-2712): a DPS e a fixture usam o
// namespace oficial, validado contra o XSD; o marcador sintético de F0 foi reconciliado no contrato.
// Dados fictícios; valores monetários viajam como string decimal validada da cobrança — nunca Number.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  buildNationalDpsXml,
  formatNationalDpsDecimalAmount,
  NationalDpsXmlError,
  type NationalDpsBuildInput,
} from "../src/modules/fiscal/providers/national/national-nfse.xml.js";
import {
  assertSupportedContractDocument,
  formatNationalDpsIdentifier,
  NationalContractError,
  NFS_E_NATIONAL_V102_NAMESPACE,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";

// Identificação nacional PERSISTIDA (F1): mesma reserva da fixture de tests/b-nfse-nacional-dps.test.ts.
const RESERVED = {
  municipalityCode: "3550308",
  registrationType: "cnpj",
  registration: "12345678000190",
  series: "00023",
  number: "1",
  dpsId: "DPS355030821234567800019000023000000000000001",
} as const;

function fixture(overrides: Partial<NationalDpsBuildInput> = {}): NationalDpsBuildInput {
  return {
    identification: { ...RESERVED },
    environment: "2",
    emittedAt: new Date("2026-12-27T12:00:00Z"),
    applicationVersion: "ERP-FISCAL 1.0",
    competenceDate: "2026-12-27",
    issuer: {
      documentType: "CNPJ",
      documentKey: "12345678000190",
      name: "Pátio Sintético Emissor LTDA",
      municipalRegistration: "123456",
      address: {
        street: "Rua Teste",
        number: "1",
        neighborhood: "Centro",
        municipalityCode: "3550308",
        postalCode: "01001000",
      },
      taxRegime: { simplesNacional: "1", specialRegime: "0" },
    },
    recipient: {
      documentType: "CPF",
      documentKey: "39053344705",
      name: "Tomador sintético",
      address: {
        street: "Rua Teste",
        number: "1",
        neighborhood: "Centro",
        municipalityCode: "3550308",
        postalCode: "01001000",
      },
    },
    service: {
      provisionMunicipalityCode: "3550308",
      nationalTaxCode: "060400",
      description: 'Remoção & guarda de veículo <pátio> "sintético"',
    },
    amountCents: "1001",
    ...overrides,
  };
}

// Bytes esperados — DPS mínima do fluxo ERP na ordem exata da sequência TCInfDPS do XSD oficial v1.02.
const ESPERADO = `<?xml version="1.0" encoding="UTF-8"?>
<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">
  <infDPS Id="DPS355030821234567800019000023000000000000001">
    <tpAmb>2</tpAmb>
    <dhEmi>2026-12-27T12:00:00+00:00</dhEmi>
    <verAplic>ERP-FISCAL 1.0</verAplic>
    <serie>00023</serie>
    <nDPS>1</nDPS>
    <dCompet>2026-12-27</dCompet>
    <tpEmit>1</tpEmit>
    <finNFSe>0</finNFSe>
    <cLocEmi>3550308</cLocEmi>
    <prest>
      <CNPJ>12345678000190</CNPJ>
      <IM>123456</IM>
      <xNome>Pátio Sintético Emissor LTDA</xNome>
      <end>
        <endNac>
          <cMun>3550308</cMun>
          <CEP>01001000</CEP>
        </endNac>
        <xLgr>Rua Teste</xLgr>
        <nro>1</nro>
        <xBairro>Centro</xBairro>
      </end>
      <regTrib>
        <opSimpNac>1</opSimpNac>
        <regEspTrib>0</regEspTrib>
      </regTrib>
    </prest>
    <toma>
      <CPF>39053344705</CPF>
      <xNome>Tomador sintético</xNome>
      <end>
        <endNac>
          <cMun>3550308</cMun>
          <CEP>01001000</CEP>
        </endNac>
        <xLgr>Rua Teste</xLgr>
        <nro>1</nro>
        <xBairro>Centro</xBairro>
      </end>
    </toma>
    <indDest>0</indDest>
    <serv>
      <locPrest>
        <cLocPrestacao>3550308</cLocPrestacao>
      </locPrest>
      <cServ>
        <cTribNac>060400</cTribNac>
        <xDescServ>Remoção &amp; guarda de veículo &lt;pátio&gt; &quot;sintético&quot;</xDescServ>
      </cServ>
    </serv>
    <valores>
      <vServPrest>
        <vServ>10.01</vServ>
      </vServPrest>
    </valores>
  </infDPS>
</DPS>`;

function assertAscending(xml: string, tags: readonly string[]): void {
  let last = -1;
  for (const tag of tags) {
    const at = xml.indexOf(tag);
    assert.ok(at > last, `campo ${tag} fora da ordem do XSD v1.02 (posição ${at}, anterior ${last})`);
    last = at;
  }
}

test("T-NAC-02 recorte XML | fixture validada contra o XSD v1.02 produz os bytes esperados e passa no contrato", () => {
  const xml = buildNationalDpsXml(fixture());
  assert.equal(xml, ESPERADO);
  // Namespace OFICIAL do leiaute nacional v1.02 (targetNamespace de DPS_v1.02.xsd), fixado no contrato.
  assert.ok(xml.includes(`xmlns="${NFS_E_NATIONAL_V102_NAMESPACE}"`));
  assert.ok(xml.includes('xmlns="http://www.sped.fazenda.gov.br/nfse"'), "o namespace oficial é literal no XML");
  // Validação de contrato (versão 1.02 + namespace + limites + XML proibido): não lança.
  assertSupportedContractDocument(xml);
  // Ordem oficial TCInfDPS (XSD v1.02), sequência estrita dos filhos presentes.
  assertAscending(xml, [
    "<tpAmb>", "<dhEmi>", "<verAplic>", "<serie>", "<nDPS>", "<dCompet>", "<tpEmit>",
    "<finNFSe>", "<cLocEmi>", "<prest>", "<toma>", "<indDest>", "<serv>", "<valores>",
  ]);
  // Ordem oficial TCInfoPrestador: (CNPJ|CPF), IM, xNome, end, regTrib; endNac antes de xLgr/nro/xBairro.
  assertAscending(xml, ["<CNPJ>", "<IM>", "<xNome>", "<end>", "<endNac>", "<xLgr>", "<nro>", "<xBairro>", "<regTrib>"]);
  // Ordem oficial TCServ/TCCServ e TCInfoValores/TCVServPrest.
  assertAscending(xml, ["<locPrest>", "<cLocPrestacao>", "<cServ>", "<cTribNac>", "<xDescServ>", "<valores>", "<vServPrest>", "<vServ>"]);
  // Dinheiro: dois decimais exatos, da cobrança, sem ponto flutuante.
  assert.match(xml, /<vServ>10\.01<\/vServ>/);
});

test("T-NAC-02 recorte XML | duas chamadas para o mesmo documento devolvem os mesmos bytes", () => {
  const first = buildNationalDpsXml(fixture());
  const second = buildNationalDpsXml(fixture());
  assert.equal(first, ESPERADO);
  assert.equal(second, first);
  assert.equal(Buffer.compare(Buffer.from(first, "utf8"), Buffer.from(second, "utf8")), 0);
});

test("T-NAC-02 recorte XML | emissor CPF usa o elemento CPF e a identificação reservada compatível", () => {
  const identification = {
    municipalityCode: "3550308",
    registrationType: "cpf",
    registration: "39053344705",
    series: "00023",
    number: "7",
    dpsId: formatNationalDpsIdentifier({
      municipalityCode: "3550308",
      registrationType: "cpf",
      registration: "39053344705",
      series: "00023",
      number: "7",
    }),
  } as const;
  const base = fixture();
  const xml = buildNationalDpsXml(fixture({
    identification: { ...identification },
    issuer: { ...base.issuer, documentType: "CPF", documentKey: "39053344705", municipalRegistration: undefined },
  }));
  // Regra oficial TSIdDPS: "DPS" + Cód.Mun(7) + Tipo(1) + Inscrição(14, CPF completado com zeros à esquerda) + Série(5) + Número(15).
  assert.equal(identification.dpsId, "DPS" + "3550308" + "1" + "00039053344705" + "00023" + "000000000000007");
  assert.equal(identification.dpsId.length, 45);
  assert.ok(xml.includes(`<infDPS Id="${identification.dpsId}">`));
  assert.ok(xml.includes("<prest>\n      <CPF>39053344705</CPF>"));
  assert.ok(!xml.includes("<CNPJ>"));
  assertSupportedContractDocument(xml);
});

test("T-NAC-02 recorte XML | identificação divergente é recusada sem construir declaração", () => {
  const reserved = fixture();
  // dpsId adulterado contra os componentes reservados (sufixo trocado de ...001 para ...002).
  assert.throws(
    () => buildNationalDpsXml(fixture({
      identification: {
        ...RESERVED,
        dpsId: RESERVED.dpsId.slice(0, 44) + "2",
      },
    })),
    (error: unknown) => error instanceof NationalContractError && error.kind === "malformed_dps_identifier",
  );
  // Componentes inválidos (município fora de 7 dígitos) — validação da fonte do contrato.
  assert.throws(
    () => buildNationalDpsXml(fixture({
      identification: { ...RESERVED, municipalityCode: "0", dpsId: "irrelevante" },
    })),
    (error: unknown) => error instanceof NationalContractError && error.kind === "malformed_dps_identifier",
  );
  // Documento do emitente divergente da inscrição reservada.
  assert.throws(
    () => buildNationalDpsXml(fixture({
      issuer: { ...reserved.issuer, documentKey: "12345678000270" },
    })),
    (error: unknown) => error instanceof NationalDpsXmlError && error.field === "issuer.documentKey",
  );
  // Tipo de inscrição do emitente divergente do reservado (CPF x CNPJ).
  assert.throws(
    () => buildNationalDpsXml(fixture({
      issuer: { ...reserved.issuer, documentType: "CPF" },
    })),
    (error: unknown) => error instanceof NationalDpsXmlError && error.field === "issuer.documentType",
  );
});

test("T-NAC-02 recorte XML | dados inconsistentes são recusados sem construir declaração", () => {
  const base = fixture();
  const cases: Array<[string, () => string]> = [
    ["tpAmb", () => buildNationalDpsXml(fixture({ environment: "3" as never }))],
    ["verAplic", () => buildNationalDpsXml(fixture({ applicationVersion: "v".repeat(21) }))],
    ["verAplic", () => buildNationalDpsXml(fixture({ applicationVersion: "" }))],
    ["dCompet", () => buildNationalDpsXml(fixture({ competenceDate: "27/12/2026" }))],
    ["dCompet", () => buildNationalDpsXml(fixture({ competenceDate: "2026-02-30" }))],
    ["dhEmi", () => buildNationalDpsXml(fixture({ emittedAt: new Date(NaN) }))],
    // Série de 5 dígitos começando em 9 viola TSSerieDPS ([0-9]{1,4}|[0-8][0-9]{4}),
    // ainda que o dpsId seja recomposto coerente com os componentes.
    ["serie", () => buildNationalDpsXml(fixture({
      identification: {
        ...RESERVED,
        series: "99999",
        dpsId: formatNationalDpsIdentifier({ ...RESERVED, series: "99999" }),
      },
    }))],
    // Número "0" viola TSNumDPS ([1-9][0-9]{0,14}); a fonte do contrato já o recusa na recomposição.
    ["nDPS", () => buildNationalDpsXml(fixture({
      identification: { ...RESERVED, number: "0" },
    }))],
    ["toma.CPF", () => buildNationalDpsXml(fixture({
      recipient: { ...base.recipient, documentKey: "3905334470" },
    }))],
    ["toma.CNPJ", () => buildNationalDpsXml(fixture({
      recipient: { ...base.recipient, documentType: "CNPJ", documentKey: "1234567800019x" },
    }))],
    ["toma.xNome", () => buildNationalDpsXml(fixture({ recipient: { ...base.recipient, name: "" } }))],
    ["toma.CEP", () => buildNationalDpsXml(fixture({
      recipient: { ...base.recipient, address: { ...base.recipient.address, postalCode: "0100100" } },
    }))],
    ["cLocPrestacao", () => buildNationalDpsXml(fixture({
      service: { ...base.service, provisionMunicipalityCode: "355030" },
    }))],
    ["cTribNac", () => buildNationalDpsXml(fixture({
      service: { ...base.service, nationalTaxCode: "06040" },
    }))],
    // TSDesc2000 exige ao menos um caractere não-espaço (pattern [\s\S]*[^\s][\s\S]*).
    ["xDescServ", () => buildNationalDpsXml(fixture({
      service: { ...base.service, description: "   " },
    }))],
    ["opSimpNac", () => buildNationalDpsXml(fixture({
      issuer: { ...base.issuer, taxRegime: { simplesNacional: "4" as never, specialRegime: "0" } },
    }))],
    ["regEspTrib", () => buildNationalDpsXml(fixture({
      issuer: { ...base.issuer, taxRegime: { simplesNacional: "1", specialRegime: "7" as never } },
    }))],
    ["amountCents", () => buildNationalDpsXml(fixture({ amountCents: "-1001" }))],
    ["amountCents", () => buildNationalDpsXml(fixture({ amountCents: "10.01" }))],
    ["amountCents", () => buildNationalDpsXml(fixture({ amountCents: "abc" }))],
    ["amountCents", () => buildNationalDpsXml(fixture({ amountCents: "" }))],
    ["amountCents", () => buildNationalDpsXml(fixture({ amountCents: "0001001" }))],
  ];
  for (const [field, run] of cases) {
    assert.throws(run, (error: unknown) => {
      assert.ok(
        error instanceof NationalDpsXmlError || error instanceof NationalContractError,
        `${field}: erro de tipo inesperado`,
      );
      if (error instanceof NationalDpsXmlError) {
        const expected = field.split(".").pop()!;
        assert.ok(error.field.includes(expected), `${field}: campo relatado ${error.field}`);
      }
      return true;
    }, `caso ${field} deveria ser recusado`);
  }
});

test("T-NAC-02 recorte XML | limites monetários do TSDec15V2: dois decimais, teto de 15 dígitos inteiros", () => {
  assert.equal(formatNationalDpsDecimalAmount("1001"), "10.01");
  assert.equal(formatNationalDpsDecimalAmount("0"), "0.00");
  assert.equal(formatNationalDpsDecimalAmount("5"), "0.05");
  assert.equal(formatNationalDpsDecimalAmount("12345678901234567"), "123456789012345.67");
  assert.throws(() => formatNationalDpsDecimalAmount("123456789012345678"), NationalDpsXmlError);
  const big = buildNationalDpsXml(fixture({ amountCents: "12345678901234567" }));
  assert.ok(big.includes("<vServ>123456789012345.67</vServ>"));
  assert.match(big, /<vServ>\d{1,15}\.\d{2}<\/vServ>/);
});

test("T-NAC-02 recorte XML | valores textuais são escapados nos cinco caracteres XML", () => {
  const base = fixture();
  const xml = buildNationalDpsXml(fixture({
    recipient: { ...base.recipient, name: `Tomador <&> "Sintético" 'Pátio'` },
    service: { ...base.service, description: "Guarda & remoção <10 dias> \"taxa\" 'diária'" },
  }));
  assert.ok(xml.includes("<xNome>Tomador &lt;&amp;&gt; &quot;Sintético&quot; &apos;Pátio&apos;</xNome>"));
  assert.ok(xml.includes("<xDescServ>Guarda &amp; remoção &lt;10 dias&gt; &quot;taxa&quot; &apos;diária&apos;</xDescServ>"));
  assertSupportedContractDocument(xml);
});

test("T-NAC-02 recorte XML | dinheiro sem ponto flutuante: o builder não usa conversão numérica", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/modules/fiscal/providers/national/national-nfse.xml.ts", import.meta.url)),
    "utf8",
  );
  assert.doesNotMatch(source, /\bNumber\s*\(|parseFloat|parseInt/);
});
