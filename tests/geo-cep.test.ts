import assert from "node:assert/strict";
import test from "node:test";

import { CepError, CepService, type CepProvider } from "../src/modules/geo/index.js";

test("B-LEG-M01-03: CEP preenche endereço e usa cache sem segunda chamada", async () => {
  let calls = 0;
  const provider: CepProvider = { lookup: async (cep) => {
    calls += 1;
    return { cep, logradouro: "Praça da Sé", complemento: "", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" };
  } };
  const service = new CepService(provider);
  assert.equal((await service.lookup("01001-000")).logradouro, "Praça da Sé");
  assert.equal((await service.lookup("01001000")).ibge, "3550308");
  assert.equal(calls, 1);
});

test("B-LEG-M01-03: CEP inexistente é 404 e provedor fora do ar preserva fallback manual", async () => {
  await assert.rejects(() => new CepService({ lookup: async () => undefined }).lookup("01001000"), (error: unknown) => error instanceof CepError && error.statusCode === 404);
  await assert.rejects(
    () => new CepService({ lookup: async () => { throw new CepError(503, "cep_provider_unavailable", "digite manualmente"); } }).lookup("01001000"),
    (error: unknown) => error instanceof CepError && error.statusCode === 503 && /manualmente/.test(error.message),
  );
});
