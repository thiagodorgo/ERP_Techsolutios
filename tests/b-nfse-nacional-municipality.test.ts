import assert from "node:assert/strict";
import test from "node:test";

import {
  checkNationalNfseMunicipality,
  type NationalNfseMunicipalityCheck,
  type NationalNfseMunicipalityParameters,
  type NationalNfseMunicipalityParametersPort,
} from "../src/modules/fiscal/providers/national/national-nfse.municipality.js";
import { NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY } from "../src/modules/fiscal/providers/national/national-nfse.contract.js";

const authorizedService = {
  municipalityCode: "3550308",
  nationalTaxCode: "010101",
  requiredParameterNames: ["issRate", "issWithholding"],
} as const;

// Fixture sintética da visão normalizada de convênio e parâmetros por serviço.
const confirmedMunicipality = {
  municipalityCode: authorizedService.municipalityCode,
  adhesion: "confirmed",
  service: {
    nationalTaxCode: authorizedService.nationalTaxCode,
    parameters: { issRate: "2.00", issWithholding: false },
  },
} as const satisfies NationalNfseMunicipalityParameters;

const unavailable = {
  kind: "unavailable",
  status: 422,
  code: NATIONAL_ERROR_CODE_UNAVAILABLE_MUNICIPALITY,
} as const;

async function check(
  response: NationalNfseMunicipalityParameters | null | Error,
  input: NationalNfseMunicipalityCheck = authorizedService,
) {
  const calls: unknown[] = [];
  const port: NationalNfseMunicipalityParametersPort = {
    async lookup(service) {
      calls.push(service);
      if (response instanceof Error) throw response;
      return response;
    },
  };

  const result = await checkNationalNfseMunicipality(port, input);
  assert.deepEqual(calls, [{
    municipalityCode: input.municipalityCode,
    nationalTaxCode: input.nationalTaxCode,
  }]);
  return result;
}

test("T-NAC-F2-MUN-01 | libera adesão confirmada com parâmetros do serviço autorizado", async () => {
  assert.deepEqual(await check(confirmedMunicipality), { kind: "eligible" });
});

test("T-NAC-F2-MUN-02 | recusa não adesão e adesão inconclusiva mesmo com parâmetros", async () => {
  for (const adhesion of ["not_adhered", "unknown"] as const) {
    assert.deepEqual(await check({ ...confirmedMunicipality, adhesion }), unavailable);
  }
});

test("T-NAC-F2-MUN-03 | recusa ausência de parâmetros mesmo com adesão confirmada", async () => {
  const { service } = confirmedMunicipality;
  for (const parameters of [
    null,
    {},
    { issRate: "2.00" },
    { issRate: null, issWithholding: false },
    { issRate: "  ", issWithholding: false },
  ]) {
    assert.deepEqual(await check({ ...confirmedMunicipality, service: { ...service, parameters } }), unavailable);
  }
});

test("T-NAC-F2-MUN-04 | recusa consulta indisponível sem expor detalhes", async () => {
  for (const response of [null, new Error("detalhe interno do emissor")]) {
    assert.deepEqual(await check(response), unavailable);
  }
});

test("T-NAC-F2-MUN-05 | recusa código divergente do município ou do serviço", async () => {
  assert.deepEqual(await check({ ...confirmedMunicipality, municipalityCode: "3304557" }), unavailable);
  assert.deepEqual(await check({
    ...confirmedMunicipality,
    service: { ...confirmedMunicipality.service, nationalTaxCode: "010201" },
  }), unavailable);
});

test("T-NAC-F2-MUN-06 | recusa convênio sem configuração para o serviço", async () => {
  assert.deepEqual(await check({ ...confirmedMunicipality, service: null }), unavailable);
});

test("T-NAC-F2-MUN-07 | exige requisitos do serviço definidos pelo servidor", async () => {
  assert.deepEqual(await check(confirmedMunicipality, {
    ...authorizedService,
    requiredParameterNames: [...authorizedService.requiredParameterNames, "issRegime"],
  }), unavailable);

  let queried = false;
  const result = await checkNationalNfseMunicipality({
    async lookup() {
      queried = true;
      return confirmedMunicipality;
    },
  }, { ...authorizedService, requiredParameterNames: [] });
  assert.deepEqual(result, unavailable);
  assert.equal(queried, false);
});
