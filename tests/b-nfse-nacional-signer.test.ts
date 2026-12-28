import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSignedDps,
  NationalDpsSigningError,
  type DpsSigningRequest,
} from "../src/modules/fiscal/providers/national/national-nfse.signer.js";
import {
  buildNationalDpsXml,
  type NationalDpsBuildInput,
} from "../src/modules/fiscal/providers/national/national-nfse.xml.js";

function fixture(): NationalDpsBuildInput {
  return {
    identification: {
      municipalityCode: "3550308",
      registrationType: "cnpj",
      registration: "12345678000190",
      series: "00023",
      number: "1",
      dpsId: "DPS355030821234567800019000023000000000000001",
    },
    environment: "2",
    emittedAt: new Date("2026-12-27T12:00:00Z"),
    applicationVersion: "ERP-FISCAL 1.0",
    competenceDate: "2026-12-27",
    issuer: {
      documentType: "CNPJ",
      documentKey: "12345678000190",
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
      description: "Remoção & guarda de veículo",
    },
    amountCents: "1001",
  };
}

test("T-NAC-F2-DPS-SIGN · entrega exatamente a DPS reservada uma vez e conserva o identificador", async () => {
  const input = fixture();
  const dpsId = input.identification.dpsId;
  const xml = buildNationalDpsXml(input);
  const calls: DpsSigningRequest[] = [];
  // O dublê acrescenta um elemento opaco, sem produzir uma assinatura real.
  const response = xml.replace("</DPS>", '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"/></DPS>')
    + "\n<!-- retorno de teste -->";

  const result = await buildSignedDps(input, {
    async signDps(request) {
      calls.push(request);
      return response;
    },
  });

  assert.deepEqual(calls, [{ xml, dpsId }]);
  assert.deepEqual(result, { xml: response, dpsId });
});

test("T-NAC-F2-DPS-SIGN · reserva incoerente falha antes da porta", async () => {
  const input = fixture();
  let calls = 0;
  const invalid = { ...input, identification: { ...input.identification, number: "2" } };

  await assert.rejects(buildSignedDps(invalid, {
    async signDps({ xml }) {
      calls++;
      return xml;
    },
  }), { name: "NationalDpsSigningError", reason: "invalid_dps" });
  assert.equal(calls, 0);
});

test("T-NAC-F2-DPS-SIGN · falha da porta recusa a DPS sem expor XML ou material de assinatura", async () => {
  const preparation = buildSignedDps(fixture(), {
    async signDps({ xml }) {
      throw new Error(xml + " material sintético");
    },
  });

  await assert.rejects(preparation, (error: unknown) => {
    assert.ok(error instanceof NationalDpsSigningError);
    assert.equal(error.reason, "signing_failed");
    assert.equal(error.message, "Falha ao preparar a DPS para assinatura.");
    assert.equal("cause" in error, false);
    assert.deepEqual(Object.keys(error).sort(), ["name", "reason"]);
    return true;
  });
});

const reserved = fixture();
const otherDps = buildNationalDpsXml({
  ...reserved,
  identification: {
    ...reserved.identification,
    number: "2",
    dpsId: "DPS355030821234567800019000023000000000000002",
  },
});
const reservedXml = buildNationalDpsXml(reserved);

for (const [label, response] of [
  ["outra DPS íntegra", otherDps],
  ["documento fiscal com raiz NFSe", reservedXml.replace("<DPS ", "<NFSe ").replace("</DPS>", "</NFSe>")],
  ["infDPS somente em um comentário", reservedXml.replace(/(<infDPS[\s\S]+<\/infDPS>)/, "<!--$1-->")],
  ["infDPS em outro namespace", reservedXml.replace("<infDPS ", '<infDPS xmlns="urn:teste" ')],
  ["dois elementos infDPS", reservedXml.replace(
    "</DPS>",
    otherDps.slice(otherDps.indexOf("<infDPS "), otherDps.indexOf("</DPS>")) + "</DPS>",
  )],
] as const) {
  test(`T-NAC-F2-DPS-SIGN · recusa ${label}`, async () => {
    await assert.rejects(buildSignedDps(reserved, {
      async signDps() {
        return response;
      },
    }), (error: unknown) => {
      assert.ok(error instanceof NationalDpsSigningError);
      assert.equal(error.reason, "invalid_signed_xml");
      assert.equal(error.message, "Falha ao preparar a DPS para assinatura.");
      assert.equal("cause" in error, false);
      assert.deepEqual(Object.keys(error).sort(), ["name", "reason"]);
      return true;
    });
  });
}

for (const [label, response] of [
  ["v1.01", buildNationalDpsXml(fixture()).replace('versao="1.02"', 'versao="1.01"')],
  ["vazio", ""],
] as const) {
  test(`T-NAC-F2-DPS-SIGN · recusa XML ${label} devolvido pela porta`, async () => {
    await assert.rejects(buildSignedDps(fixture(), {
      async signDps() {
        return response;
      },
    }), {
      name: "NationalDpsSigningError",
      reason: "invalid_signed_xml",
      message: "Falha ao preparar a DPS para assinatura.",
    });
  });
}
