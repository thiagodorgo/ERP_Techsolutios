import assert from "node:assert/strict";
import test from "node:test";

import { ViaCepProvider, type CepProvider, type CepProviderResult } from "../src/modules/registry/geo/cep.provider.js";
import { CepService, parseCep } from "../src/modules/registry/geo/cep.service.js";
import { CepError } from "../src/modules/registry/geo/cep.types.js";

class FakeProvider implements CepProvider {
  constructor(readonly result: CepProviderResult) {}
  lookup(): Promise<CepProviderResult> {
    return Promise.resolve(this.result);
  }
}

const VIA_CEP_PAYLOAD = {
  cep: "01001-000",
  logradouro: "Praça da Sé",
  complemento: "lado ímpar",
  bairro: "Sé",
  localidade: "São Paulo",
  uf: "SP",
  ibge: "3550308",
};

const SAMPLE = {
  cep: "01001-000",
  logradouro: "Praça da Sé",
  complemento: "lado ímpar",
  bairro: "Sé",
  cidade: "São Paulo",
  uf: "SP",
  ibge: "3550308",
};

test("parseCep aceita 8 dígitos e normaliza; recusa formas inválidas", () => {
  assert.equal(parseCep("01001-000"), "01001000");
  assert.equal(parseCep("01001000"), "01001000");
  for (const value of ["", "123", "123456789", "abc", undefined]) {
    assert.throws(() => parseCep(value), (e: unknown) => e instanceof CepError && e.statusCode === 400 && e.reason === "invalid_cep");
  }
});

test("serviço devolve o endereço completo quando o provedor encontra", async () => {
  const svc = new CepService(new FakeProvider({ status: "found", address: SAMPLE }));
  assert.deepEqual(await svc.lookupByCep("01001000"), SAMPLE);
});

test("serviço mapeia not_found → 404 CEP_NOT_FOUND", async () => {
  const svc = new CepService(new FakeProvider({ status: "not_found" }));
  await assert.rejects(() => svc.lookupByCep("01001000"), (e: unknown) => e instanceof CepError && e.statusCode === 404 && e.code === "CEP_NOT_FOUND");
});

test("serviço mapeia unavailable → 503 CEP_PROVIDER_UNAVAILABLE", async () => {
  const svc = new CepService(new FakeProvider({ status: "unavailable" }));
  await assert.rejects(() => svc.lookupByCep("01001000"), (e: unknown) => e instanceof CepError && e.statusCode === 503 && e.code === "CEP_PROVIDER_UNAVAILABLE");
});

test("ViaCepProvider: resposta JSON válida vira CepAddress", async () => {
  const provider = new ViaCepProvider({
    baseUrl: "https://fake.invalid",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => VIA_CEP_PAYLOAD }),
  });
  assert.deepEqual(await provider.lookup("01001000"), { status: "found", address: SAMPLE });
});

test("ViaCepProvider: erro=true → not_found", async () => {
  const provider = new ViaCepProvider({
    baseUrl: "https://fake.invalid",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ erro: "true" }) }),
  });
  assert.deepEqual(await provider.lookup("01001000"), { status: "not_found" });
});

test("ViaCepProvider: rede caída → unavailable (sem chamada real no CI)", async () => {
  const provider = new ViaCepProvider({
    baseUrl: "https://fake.invalid",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.deepEqual(await provider.lookup("01001000"), { status: "unavailable" });
});

test("ViaCepProvider: cache deduplica a mesma consulta (fetch chamado uma vez)", async () => {
  let calls = 0;
  const provider = new ViaCepProvider({
    baseUrl: "https://fake.invalid",
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => VIA_CEP_PAYLOAD };
    },
  });
  await provider.lookup("01001000");
  await provider.lookup("01001000");
  assert.equal(calls, 1);
});
test("ViaCepProvider: indisponibilidade transitória NÃO fica em cache — recuperação refaz o fetch", async () => {
  let calls = 0;
  const provider = new ViaCepProvider({
    baseUrl: "https://fake.invalid",
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new Error("ECONNREFUSED");
      return { ok: true, status: 200, json: async () => VIA_CEP_PAYLOAD };
    },
  });
  assert.deepEqual(await provider.lookup("01001000"), { status: "unavailable" });
  assert.deepEqual(await provider.lookup("01001000"), { status: "found", address: SAMPLE });
  assert.equal(calls, 2);
});
