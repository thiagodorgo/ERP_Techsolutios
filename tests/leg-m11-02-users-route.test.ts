import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

class LegacySummaryMemoryAdapter extends MemoryCoreSaasAdapter {
  async listLegacyUserSummariesForTenant(tenantId: string) {
    return [{
      reference: "legacy-reconciliation-synthetic",
      userId: null,
      name: "Pessoa Histórica Sintética",
      email: "historico@example.invalid",
      status: "blocked_historical",
      reason: "outside_activity_window",
      lastActivityAt: new Date("2026-01-15T12:00:00.000Z"),
      nextAction: "request_reactivation_review",
      tenantProbe: tenantId,
    }];
  }
}

test("B-LEG-M11-02 Q11: GET /users entrega resumo histórico só a papel autorizado", async () => {
  process.env.LOG_LEVEL = "silent";
  const { createApp } = await import("../src/app.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização Sintética" });
  const admin = registry.createUser({
    tenantId: tenant.id,
    name: "Administrador Sintético",
    email: "admin@example.invalid",
    roles: ["tenant_admin"],
  });
  const app = createApp(new LegacySummaryMemoryAdapter(registry));
  const server = app.listen(0);
  const baseUrl = await baseUrlFor(server);

  try {
    for (const role of ["tenant_admin", "auditor"]) {
      const authorized = await requestJson(baseUrl, tenant.id, admin.id, role);
      assert.equal(authorized.status, 200, role);
      assert.equal(authorized.body.legacyAccounts.length, 1, role);
      assert.deepEqual(
        {
          status: authorized.body.legacyAccounts[0].status,
          reason: authorized.body.legacyAccounts[0].reason,
          nextAction: authorized.body.legacyAccounts[0].nextAction,
        },
        {
          status: "blocked_historical",
          reason: "outside_activity_window",
          nextAction: "request_reactivation_review",
        },
        role,
      );
      assert.equal(authorized.body.legacyAccounts[0].tenantProbe, undefined, role);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("B-LEG-M11-02: permissão geral do arquivo não libera contas antigas", async () => {
  process.env.LOG_LEVEL = "silent";
  const { createApp } = await import("../src/app.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização Sintética" });
  const admin = registry.createUser({
    tenantId: tenant.id,
    name: "Administrador Sintético",
    email: "admin@example.invalid",
    roles: ["tenant_admin"],
  });
  const app = createApp(new LegacySummaryMemoryAdapter(registry));
  const server = app.listen(0);
  const baseUrl = await baseUrlFor(server);

  try {
    for (const role of ["manager", "operator", "finance"]) {
      const unauthorized = await requestJson(baseUrl, tenant.id, admin.id, role);
      assert.equal(unauthorized.status, role === "manager" ? 200 : 403, role);
      assert.equal(unauthorized.body.legacyAccounts, undefined, role);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

async function requestJson(baseUrl: string, tenantId: string, userId: string, role: string) {
  const response = await fetch(`${baseUrl}/api/v1/users`, {
    headers: {
      "x-tenant-id": tenantId,
      "x-user-id": userId,
      "x-role": role,
    },
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function baseUrlFor(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}
