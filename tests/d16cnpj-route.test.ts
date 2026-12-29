// B-LEG-M12-11R · d16cnpj — integração HTTP da rota POST /api/v1/branches/receita-lookup (T-R8).
// Em memória (sem DATABASE_URL): a rota montada no router real de filiais responde com o contrato da §4.1
// até onde não existe banco — 403 sem branches:update, 422 CNPJ inválido e 503 fail-closed sem provedor.
// O fluxo bilhetado (found/cache/teto/estorno) exige Postgres e fica em d16cnpj-db.test.ts.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import test from "node:test";

import express from "express";

import { createBranchRouter } from "../src/modules/branches/branch.routes.js";
import { createMemoryBranchService, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";

const CNPJ_VALIDO = "11222333000181";
const CNPJ_INVALIDO = "11222333000182"; // DV errado

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": "11111111-1111-1111-1111-111111111111",
    "x-user-id": "22222222-2222-2222-2222-222222222222",
    "x-role": "tenant_admin",
    ...extra,
  };
}

async function withServer(app: express.Express, run: (base: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function post(base: string, body: unknown, requestHeaders: Record<string, string>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}/api/v1/branches/receita-lookup`, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as unknown) : undefined };
}

function buildApp() {
  resetBranchRuntimeForTests();
  const service = createMemoryBranchService();
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createBranchRouter(async () => service, {}));
  return app;
}

test("T-R8 rota responde a consulta e não é capturada por outra rota", async () => {
  await withServer(buildApp(), async (base) => {
    const semPermissao = await post(base, { cnpj: CNPJ_VALIDO }, headers({ "x-role": "" }));
    assert.equal(semPermissao.status, 403);
    assert.equal(semPermissao.body.error.reason, "role_required");

    const invalido = await post(base, { cnpj: CNPJ_INVALIDO }, headers());
    assert.equal(invalido.status, 422);
    assert.deepEqual(invalido.body, { error: { code: "RECEITA_INVALID", reason: "invalid_cnpj" } });

    const naoConfigurado = await post(base, { cnpj: CNPJ_VALIDO }, headers());
    assert.equal(naoConfigurado.status, 503);
    assert.equal(naoConfigurado.body.error.code, "RECEITA_UNAVAILABLE");
    assert.equal(naoConfigurado.body.error.reason, "provider_not_configured");
  });
});

test("T-R8 403 sem branches:update: papel sem a chave não consome consulta", async () => {
  await withServer(buildApp(), async (base) => {
    // x-permissions explícito estreita o catálogo do papel a branches:read, sem a chave de escrita da rota.
    const negado = await post(base, { cnpj: CNPJ_VALIDO }, headers({ "x-permissions": "branches:read" }));
    assert.equal(negado.status, 403);
    assert.equal(negado.body.error.reason, "permission_required");
  });
});