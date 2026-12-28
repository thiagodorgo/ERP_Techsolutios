import assert from "node:assert/strict";
import test from "node:test";

import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

const releaseOperations = [
  ["GET", "/api/v1/impound-processes/:processId/release"],
  ["GET", "/api/v1/impound-processes/:processId/release/term"],
  ["POST", "/api/v1/impound-processes/:processId/charges/settle"],
  ["POST", "/api/v1/impound-processes/:processId/release/approve"],
  ["POST", "/api/v1/impound-processes/:processId/release/approve/undo"],
  ["POST", "/api/v1/impound-processes/:processId/release/checks"],
  ["POST", "/api/v1/impound-processes/:processId/release/consume"],
  ["POST", "/api/v1/impound-processes/:processId/release/for-repair/return"],
  ["POST", "/api/v1/impound-processes/:processId/release/for-repair/start"],
  ["POST", "/api/v1/impound-processes/:processId/release/recipient"],
  ["POST", "/api/v1/impound-processes/:processId/release/start"],
] as const;

function screenIds(method: string, route: string): string[] {
  return screensForOperation(method, route, { routeTemplate: true })
    .map((screen) => screen.id)
    .sort();
}

for (const [method, route] of releaseOperations) {
  test(`F2 Liberações é a única tela de ${method} ${route}`, () => {
    assert.deepEqual(screenIds(method, route), ["patios.releases"]);
  });
}

test("F2 GET /api/v1/impound-processes/:processId/inspection mantém Processos e os dois detalhes", () => {
  assert.deepEqual(
    screenIds("GET", "/api/v1/impound-processes/:processId/inspection"),
    ["patios.processDetail", "patios.processes", "patios.yardDetail"],
    "ligações da vistoria no catálogo de telas (screen-access.registry.ts)",
  );
});
