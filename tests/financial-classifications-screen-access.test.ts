import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

// Trem de 20/12: a chave do #984 passou a abrir a tela única do #1001 (D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO);
// o caminho /cadastros/historicos-bancarios nunca teve rota no App.
const PATH = "/cadastros/classificacoes-financeiras";
const SCREEN_PERMISSION = "screen:registry.financialClassifications";
const TENANT_ID = randomUUID();
const USER_ID = randomUUID();

test("[CA-01] GET compartilhado não vira operação da tela e /finance permanece autorizado", async () => {
  assert.equal(screensForOperation("GET", "/api/v1/financial-categories").length, 0);
  const result = await call("GET", "/api/v1/financial-categories", "/finance", ["financial_categories:read"]);
  assert.equal(result.status, 200, result.reason);
});

test("[CA-01] POST/PATCH exigem a chave da tela e aceitam as permissões de ação", async () => {
  const name = `Histórico ${randomUUID().slice(0, 8)}`;
  const allowedCreate = await call("POST", "/api/v1/financial-categories", PATH, [
    "financial_categories:create",
    SCREEN_PERMISSION,
  ], { name, kind: "HISTORICO" });
  assert.equal(allowedCreate.status, 201, allowedCreate.reason);
  assert.equal(typeof allowedCreate.id, "string");

  const deniedCreate = await call("POST", "/api/v1/financial-categories", PATH, ["financial_categories:create"], {
    name: `${name} sem tela`,
    kind: "HISTORICO",
  });
  assert.equal(deniedCreate.status, 403);
  assert.equal(deniedCreate.reason, "screen_permission_required");

  const allowedPatch = await call(
    "PATCH",
    `/api/v1/financial-categories/${allowedCreate.id}`,
    PATH,
    ["financial_categories:update", SCREEN_PERMISSION],
    { isActive: false },
  );
  assert.equal(allowedPatch.status, 200, allowedPatch.reason);

  const deniedPatch = await call(
    "PATCH",
    `/api/v1/financial-categories/${allowedCreate.id}`,
    PATH,
    ["financial_categories:update"],
    { isActive: true },
  );
  assert.equal(deniedPatch.status, 403);
  assert.equal(deniedPatch.reason, "screen_permission_required");
});

async function call(
  method: string,
  endpoint: string,
  screenPath: string,
  permissions: readonly string[],
  body?: unknown,
): Promise<{ status: number; reason?: string; id?: string }> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": TENANT_ID,
        "x-user-id": USER_ID,
        "x-role": "legacy_finance",
        "x-screen-path": screenPath,
        "x-permissions": permissions.join(","),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json()) as { data?: { id?: string }; error?: { reason?: string } };
    return { status: response.status, reason: payload.error?.reason, id: payload.data?.id };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}
