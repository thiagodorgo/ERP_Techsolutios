import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

const SCREEN = "screen:registry.costCenters";
const PATH = "/cadastros/centros-de-custo";

type Attempt = {
  readonly method: "GET" | "POST" | "PATCH";
  readonly routePath: string;
  readonly resourcePath: string;
  readonly action: "cost_centers:read" | "cost_centers:create" | "cost_centers:update";
};

const ATTEMPTS: readonly Attempt[] = [
  { method: "GET", routePath: "/", resourcePath: "/api/v1/cost-centers", action: "cost_centers:read" },
  { method: "POST", routePath: "/", resourcePath: "/api/v1/cost-centers", action: "cost_centers:create" },
  { method: "PATCH", routePath: "/:costCenterId", resourcePath: "/api/v1/cost-centers/cc-1", action: "cost_centers:update" },
];

test("T-06 catálogo classifica GET/POST/PATCH de centros de custo para a tela correta", () => {
  for (const attempt of ATTEMPTS) {
    assert.deepEqual(
      screensForOperation(attempt.method, attempt.resourcePath).map((screen) => screen.permission),
      [SCREEN],
      `${attempt.method} ${attempt.resourcePath}`,
    );
  }
});

test("T-06 legacy finance exige ação, tela e caminho; negação não chama o serviço", async () => {
  for (const attempt of ATTEMPTS) {
    const allowed = await run(attempt, [attempt.action, SCREEN], PATH);
    assert.deepEqual(allowed, { status: 0, reason: "", nextCalls: 1 }, `${attempt.method} permitido`);

    const noHeader = await run(attempt, [attempt.action, SCREEN], undefined);
    assert.deepEqual(noHeader, { status: 403, reason: "screen_permission_required", nextCalls: 0 });

    const wrongPath = await run(attempt, [attempt.action, SCREEN], "/cadastros/financeiras");
    assert.deepEqual(wrongPath, { status: 403, reason: "screen_permission_required", nextCalls: 0 });

    const noAction = await run(attempt, [SCREEN], PATH);
    assert.deepEqual(noAction, { status: 403, reason: "permission_required", nextCalls: 0 });

    const noScreen = await run(attempt, [attempt.action], PATH);
    assert.deepEqual(noScreen, { status: 403, reason: "screen_permission_required", nextCalls: 0 });
  }
});

test("T-11 smoke descobre o teste dedicado sem exceção por nome", () => {
  const testUrl = new URL("../frontend/tests/b-rap-centros-custo.test.tsx", import.meta.url);
  assert.equal(existsSync(testUrl), true);
  const runner = readFileSync(new URL("../frontend/scripts/run-smoke.mjs", import.meta.url), "utf8");
  assert.match(runner, /SMOKE_TEST_FILE = \/\\\.test\\\.tsx\?\$\//);
  assert.doesNotMatch(runner, /b-rap-centros-custo/);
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
    baseUrl: "/api/v1/cost-centers",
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
