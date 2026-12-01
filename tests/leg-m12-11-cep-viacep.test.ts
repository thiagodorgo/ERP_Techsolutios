// B-LEG-M12-11 — CEP pelo ViaCEP (emenda ENDERECO-E-CEP, D-MIG-CEP-VIACEP).
// Prova o serviço único de CEP sem chamada real: provedor falso em teste. O teste fica VERMELHO sem o
// serviço/rota (nada de `assert.fail` fixo: chama o serviço e a rota de verdade).

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import {
  CepError,
  CepService,
  ViaCepProvider,
  createGeoRouter,
  type CepAddress,
  type CepProvider,
} from "../src/modules/geo/index.js";

const SAMPLE: CepAddress = {
  cep: "01001000",
  logradouro: "Praça da Sé",
  complemento: "lado ímpar",
  bairro: "Sé",
  cidade: "São Paulo",
  uf: "SP",
  ibge: "3550308",
};

class FakeProvider implements CepProvider {
  calls = 0;
  constructor(private readonly impl: (cep: string) => Promise<CepAddress>) {}
  async lookup(cep: string): Promise<CepAddress> {
    this.calls += 1;
    return this.impl(cep);
  }
}

const okProvider = () => new FakeProvider(async () => SAMPLE);

test("CepService normaliza o CEP, preenche o endereço e guarda em cache", async () => {
  const provider = okProvider();
  const service = new CepService(provider);

  const first = await service.lookup("01001-000");
  assert.equal(first.cep, "01001000");
  assert.equal(first.logradouro, "Praça da Sé");
  assert.equal(first.bairro, "Sé");
  assert.equal(first.cidade, "São Paulo");
  assert.equal(first.uf, "SP");
  assert.equal(first.ibge, "3550308");

  const second = await service.lookup("01001000");
  assert.deepEqual(second, first);
  assert.equal(provider.calls, 1, "segunda consulta vem do cache");
});

test("CepService rejeita CEP sem 8 dígitos com erro claro", async () => {
  const service = new CepService(okProvider());
  for (const raw of ["123", "1234567", "abc", "", "010010000"]) {
    await assert.rejects(() => service.lookup(raw), (error: unknown) => {
      assert.ok(error instanceof CepError, String(raw));
      assert.equal((error as CepError).statusCode, 400, String(raw));
      assert.equal((error as CepError).reason, "invalid_cep", String(raw));
      return true;
    });
  }
});

test("CepService propaga CEP não encontrado e traduz queda do provedor em 503", async () => {
  const notFound = new CepService(new FakeProvider(async () => { throw new CepError(404, "CEP_NOT_FOUND", "cep_not_found", "CEP não encontrado."); }));
  await assert.rejects(() => notFound.lookup("01001000"), (error: unknown) => {
    assert.ok(error instanceof CepError);
    assert.equal((error as CepError).statusCode, 404);
    assert.equal((error as CepError).reason, "cep_not_found");
    return true;
  });

  const down = new CepService(new FakeProvider(async () => { throw new Error("fetch failed"); }));
  await assert.rejects(() => down.lookup("01001000"), (error: unknown) => {
    assert.ok(error instanceof CepError);
    assert.equal((error as CepError).statusCode, 503);
    assert.equal((error as CepError).reason, "cep_provider_unavailable");
    return true;
  });
});

test("ViaCepProvider parseia a resposta, trata erro=true e falha do HTTP", async () => {
  const ok = new ViaCepProvider({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ logradouro: "Praça da Sé", complemento: "", bairro: "Sé", localidade: "São Paulo", uf: "sp", ibge: "3550308" }) }) });
  assert.deepEqual(await ok.lookup("01001000"), { cep: "01001000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" });

  const erro = new ViaCepProvider({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ erro: "true" }) }) });
  await assert.rejects(() => erro.lookup("01001000"), (error: unknown) => {
    assert.ok(error instanceof CepError);
    assert.equal((error as CepError).statusCode, 404);
    assert.equal((error as CepError).reason, "cep_not_found");
    return true;
  });

  const httpDown = new ViaCepProvider({ fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) });
  await assert.rejects(() => httpDown.lookup("01001000"), (error: unknown) => {
    assert.ok(error instanceof CepError);
    assert.equal((error as CepError).statusCode, 503);
    assert.equal((error as CepError).reason, "cep_provider_unavailable");
    return true;
  });
});

// ───────────────────────────────────────────────────────────────── rota (sem chamada real)

function makeApp(provider: CepProvider) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createGeoRouter(() => provider));
  return app;
}

const LEGACY = { "x-user-id": "usr_cep", "x-role": "manager", "x-tenant-id": "ten_cep" } as const;

async function withApi(provider: CepProvider, callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = makeApp(provider).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function getCep(baseUrl: string, path: string, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/api/v1${path}`, { headers });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

test("rota /geo/cep/:cep autenticada devolve o endereço do provedor falso", async () => {
  await withApi(okProvider(), async (baseUrl) => {
    const found = await getCep(baseUrl, "/geo/cep/01001-000", LEGACY);
    assert.equal(found.status, 200);
    assert.equal(found.body.data.cep, "01001000");
    assert.equal(found.body.data.logradouro, "Praça da Sé");
    assert.equal(found.body.data.bairro, "Sé");
    assert.equal(found.body.data.cidade, "São Paulo");
    assert.equal(found.body.data.uf, "SP");
    assert.equal(found.body.data.ibge, "3550308");
  });
});

test("rota exige autenticação e rejeita CEP inválido", async () => {
  await withApi(okProvider(), async (baseUrl) => {
    const anonymous = await getCep(baseUrl, "/geo/cep/01001000");
    assert.equal(anonymous.status, 401);

    const invalid = await getCep(baseUrl, "/geo/cep/123", LEGACY);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_cep");
  });
});

test("rota reaproveita o cache do mesmo CEP entre requisições reais", async () => {
  const provider = okProvider();
  await withApi(provider, async (baseUrl) => {
    const first = await getCep(baseUrl, "/geo/cep/01001-000", LEGACY);
    assert.equal(first.status, 200);
    const second = await getCep(baseUrl, "/geo/cep/01001-000", LEGACY);
    assert.equal(second.status, 200);
    assert.equal(second.body.data.cep, "01001000");
    assert.equal(provider.calls, 1, "a segunda requisição vem do cache, não do provedor");
  });
});

test("rota devolve 404 para CEP não encontrado e 503 quando o provedor cai", async () => {
  const notFound = new FakeProvider(async () => { throw new CepError(404, "CEP_NOT_FOUND", "cep_not_found", "CEP não encontrado."); });
  await withApi(notFound, async (baseUrl) => {
    const response = await getCep(baseUrl, "/geo/cep/99999999", LEGACY);
    assert.equal(response.status, 404);
    assert.equal(response.body.error.reason, "cep_not_found");
  });

  const down = new FakeProvider(async () => { throw new Error("network down"); });
  await withApi(down, async (baseUrl) => {
    const response = await getCep(baseUrl, "/geo/cep/01001000", LEGACY);
    assert.equal(response.status, 503);
    assert.equal(response.body.error.reason, "cep_provider_unavailable");
  });
});
