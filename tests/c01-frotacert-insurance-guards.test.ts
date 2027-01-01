import assert from "node:assert/strict";
import test from "node:test";

import { createInsurancePolicyRouter } from "../src/modules/insurance-policies/insurance-policy.routes.js";

test("CONF-3 contas do Seguro compartilham as guardas de leitura e tela antes do roteador financeiro", async () => {
  const router = createInsurancePolicyRouter({} as never);
  const layers = (router as unknown as { stack: Array<{
    route?: unknown;
    path?: string;
    match(path: string): boolean;
    handle: Function;
    name: string;
  }> }).stack.filter(layer => !layer.route && layer.match("/insurance-policies") && layer.path === "/insurance-policies");

  assert.equal(layers.length, 3, "duas guardas locais devem preceder o roteador financeiro");
  assert.equal(layers[2]!.name, "router");
  const request = {
    method: "GET", baseUrl: "/api/v1/insurance-policies", path: "/item/payable", query: {},
    tenantContext: {
      tenantId: "synthetic-organization", userId: "synthetic-person", roles: ["tenant_admin"],
      permissions: ["insurance_policies:read", "screen:fleet.insurance", "financial_titles:read"],
    },
  };
  let nextCalls = 0;
  const response = { status() { throw new Error("O contexto autorizado deve atravessar as guardas."); } };
  for (const layer of layers.slice(0, 2)) await layer.handle(request, response, () => { nextCalls++; });
  assert.equal(nextCalls, 2);
});
