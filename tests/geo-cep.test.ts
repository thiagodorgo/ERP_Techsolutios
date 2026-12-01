import assert from "node:assert/strict";
import test from "node:test";

import { CepError, CepService, ViaCepProvider, type CepProvider } from "../src/modules/geo/index.js";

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

test("B-LEG-M01-03 (A1): provedor que devolve corpo não-JSON vira 503, não SyntaxError", async () => {
  const provider = new ViaCepProvider();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<html>erro</html>", { status: 200 })) as typeof fetch;
  try {
    await assert.rejects(
      () => provider.lookup("01001000"),
      (error: unknown) => error instanceof CepError && error.statusCode === 503 && /manualmente/.test(error.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("B-LEG-M01-03 (A1): GET /geo/cep anônimo é recusado com 401 antes da validação", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/geo/cep/123`);
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal((body as { error: { reason: string } }).error.reason, "jwt_required");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("B-LEG-M01-03: CEP inexistente é 404 e provedor fora do ar preserva fallback manual", async () => {
  await assert.rejects(() => new CepService({ lookup: async () => undefined }).lookup("01001000"), (error: unknown) => error instanceof CepError && error.statusCode === 404);
  await assert.rejects(
    () => new CepService({ lookup: async () => { throw new CepError(503, "cep_provider_unavailable", "digite manualmente"); } }).lookup("01001000"),
    (error: unknown) => error instanceof CepError && error.statusCode === 503 && /manualmente/.test(error.message),
  );
});
