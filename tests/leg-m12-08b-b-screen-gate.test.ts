import assert from "node:assert/strict";
import test from "node:test";

import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

const SCREEN = "screen:registry.financialClassifications";
const PATH = "/cadastros/classificacoes-financeiras";

type Attempt = {
  readonly method: "GET" | "POST" | "PATCH";
  readonly baseUrl: "/api/v1/cost-centers" | "/api/v1/financial-categories";
  readonly routePath: string;
  readonly resourcePath: string;
  readonly action:
    | "cost_centers:read"
    | "cost_centers:create"
    | "cost_centers:update"
    | "financial_categories:read"
    | "financial_categories:create"
    | "financial_categories:update";
};

const ATTEMPTS: readonly Attempt[] = [
  { method: "GET", baseUrl: "/api/v1/cost-centers", routePath: "/", resourcePath: "/api/v1/cost-centers", action: "cost_centers:read" },
  { method: "POST", baseUrl: "/api/v1/cost-centers", routePath: "/", resourcePath: "/api/v1/cost-centers", action: "cost_centers:create" },
  { method: "PATCH", baseUrl: "/api/v1/cost-centers", routePath: "/:costCenterId", resourcePath: "/api/v1/cost-centers/cc-1", action: "cost_centers:update" },
  { method: "POST", baseUrl: "/api/v1/financial-categories", routePath: "/", resourcePath: "/api/v1/financial-categories", action: "financial_categories:create" },
  { method: "PATCH", baseUrl: "/api/v1/financial-categories", routePath: "/:financialCategoryId", resourcePath: "/api/v1/financial-categories/fc-1", action: "financial_categories:update" },
];

// Trem de 20/12 (D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO + CA-01 do #984): as LEITURAS de financial-categories são
// compartilhadas (ex.: /finance) e ficam fora de qualquer tela; a chave segue escondendo só menu e rota
// (D-DONO-2012-CHAVE-DE-TELA). Escrita de categorias e todas as operações de centros de custo são da tela única.
const SHARED_READS: readonly Attempt[] = [
  { method: "GET", baseUrl: "/api/v1/financial-categories", routePath: "/", resourcePath: "/api/v1/financial-categories", action: "financial_categories:read" },
  { method: "GET", baseUrl: "/api/v1/financial-categories", routePath: "/origin-usage", resourcePath: "/api/v1/financial-categories/origin-usage", action: "financial_categories:read" },
  { method: "GET", baseUrl: "/api/v1/financial-categories", routePath: "/:financialCategoryId", resourcePath: "/api/v1/financial-categories/fc-1", action: "financial_categories:read" },
];

test("T-B1 leituras de financial-categories não pertencem a tela nenhuma e passam sem a chave", async () => {
  for (const attempt of SHARED_READS) {
    assert.deepEqual(screensForOperation(attempt.method, attempt.resourcePath), [], `${attempt.method} ${attempt.resourcePath}`);
    const fromFinance = await run(attempt, [attempt.action], "/finance");
    assert.deepEqual(fromFinance, { status: 0, reason: "", nextCalls: 1 }, `${attempt.resourcePath} a partir de /finance`);
    const noAction = await run(attempt, [SCREEN], PATH);
    assert.deepEqual(noAction, { status: 403, reason: "permission_required", nextCalls: 0 });
  }
});

test("T-B1 portão classifica GET/POST/PATCH das classificações financeiras para a tela correta", () => {
  for (const attempt of ATTEMPTS) {
    assert.deepEqual(
      screensForOperation(attempt.method, attempt.resourcePath).map((screen) => screen.permission),
      [SCREEN],
      `${attempt.method} ${attempt.resourcePath}`,
    );
  }
});

test("T-B1 portão exige ação e a chave da tela, com qualquer página; negação não chama o serviço", async () => {
  for (const attempt of ATTEMPTS) {
    const allowed = await run(attempt, [attempt.action, SCREEN], PATH);
    assert.deepEqual(allowed, { status: 0, reason: "", nextCalls: 1 }, `${attempt.method} permitido`);

    const noHeader = await run(attempt, [attempt.action, SCREEN], undefined);
    assert.deepEqual(noHeader, { status: 0, reason: "", nextCalls: 1 }, "a página informada não decide");

    const wrongPath = await run(attempt, [attempt.action, SCREEN], "/cadastros/tags");
    assert.deepEqual(wrongPath, { status: 0, reason: "", nextCalls: 1 });
    for (const path of [undefined, "/cadastros/tags"]) {
      const noKey = await run(attempt, [attempt.action], path);
      assert.deepEqual(noKey, { status: 403, reason: "screen_permission_required", nextCalls: 0 });
    }

    const noAction = await run(attempt, [SCREEN], PATH);
    assert.deepEqual(noAction, { status: 403, reason: "permission_required", nextCalls: 0 });

    const noScreen = await run(attempt, [attempt.action], PATH);
    assert.deepEqual(noScreen, { status: 403, reason: "screen_permission_required", nextCalls: 0 });
  }
});

async function run(attempt: Attempt, permissions: readonly string[], screenPath: string | undefined) {
  const middleware = requirePermission(attempt.action);
  let status = 0;
  let reason = "";
  let nextCalls = 0;
  const response = {
    status(code: number) { status = code; return this; },
    json(body: { error?: { reason?: string } }) { reason = body.error?.reason ?? ""; return this; },
  };
  await middleware({
    method: attempt.method,
    baseUrl: attempt.baseUrl,
    route: { path: attempt.routePath },
    path: attempt.routePath,
    header: (name: string) => name.toLowerCase() === "x-screen-path" ? screenPath : undefined,
    tenantContext: {
      tenantId: "organization-a",
      userId: "finance-user",
      roles: ["legacy_finance"],
      permissions,
      explicitPermissions: false,
    },
  } as never, response as never, (() => { nextCalls += 1; }) as never);
  return { status, reason, nextCalls };
}
