import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import {
  M03_CONTRACT_VERSION,
  M03_FLOW_CONTRACTS,
  M03_INTERNAL_ERROR_RESPONSE,
  M03_POWER_PERMISSIONS,
  M03_SCREEN_PERMISSIONS,
} from "../src/modules/charging/m03-access.contract.js";
import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { createServiceCatalogRouter } from "../src/modules/service-catalog/service-catalog.routes.js";
import { createTariffRouter } from "../src/modules/tariffs/tariff.routes.js";

function headers(role: string): Record<string, string> {
  return {
    "x-tenant-id": randomUUID(),
    "x-user-id": randomUUID(),
    "x-role": role,
  };
}

async function withChargeRouter(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await close(server);
  }
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test("B-LEG-M03-01 registra poderes e telas no catálogo fechado", () => {
  assert.equal(M03_CONTRACT_VERSION, "m03_access@2026-12-16.b-leg-m03-06a");
  for (const permission of [...Object.values(M03_POWER_PERMISSIONS), ...Object.values(M03_SCREEN_PERMISSIONS)]) {
    assert.ok(PERMISSION_CATALOG.includes(permission), permission);
  }
});
test("matriz M03 preserva a autoridade sem quitação e separa Financeiro de custódia", () => {
  const release = ROLE_PERMISSIONS.legacy_release_operator;
  assert.ok(release.includes("charging:settle"));
  assert.ok(release.includes("charging:online_payment"));
  assert.ok(release.includes("impound_payments:read"));
  assert.ok(release.includes("screen:impound_settlement"));

  const supervisor = ROLE_PERMISSIONS.legacy_yard_supervisor;
  assert.ok(supervisor.includes("charging:project"));
  assert.ok(supervisor.includes("charging:reverse_settlement"));
  assert.ok(supervisor.includes("impound_payments:cancel"));
  assert.ok(supervisor.includes("impound_payments:requery"));

  const authority = ROLE_PERMISSIONS.legacy_unit_authority_manager;
  assert.ok(authority.includes("charging:read"));
  assert.ok(authority.includes("charging:create"));
  assert.ok(authority.includes("charging:project"));
  assert.ok(authority.includes("screen:impound_charges"));
  for (const forbidden of [
    "charging:settle",
    "charging:online_payment",
    "charging:reverse_settlement",
    "impound_payments:cancel",
    "screen:impound_settlement",
    "screen:impound_online_payment",
  ] as const) {
    assert.ok(!authority.includes(forbidden), forbidden);
  }

  const finance = ROLE_PERMISSIONS.legacy_finance;
  assert.ok(finance.includes("legacy_archive:read_financial"));
  assert.ok(finance.includes("screen:financial_receipt_detail"));
  // D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA: o Financeiro recebe no caixa, sem estornar nem cobrar on-line.
  assert.ok(finance.includes("charging:settle"));
  assert.ok(!finance.includes("charging:reverse_settlement"));
  assert.ok(!finance.includes("charging:online_payment"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("service_catalog:read"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("screen:billing_catalog"));
  assert.equal(ROLE_PERMISSIONS.legacy_unit_authority_manager.includes("charging:settle"), false);
});

test("endpoint exige poder e tela: chave de leitura sem screen recebe 403", async () => {
  await withChargeRouter(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${randomUUID()}/charges`, {
      headers: headers("field_technician"),
    });
    const body = await response.json() as { error?: { reason?: string; message?: string } };
    assert.equal(response.status, M03_INTERNAL_ERROR_RESPONSE.status);
    assert.equal(body.error?.reason, M03_INTERNAL_ERROR_RESPONSE.reason);
    assert.match(body.error?.message ?? "", /screen:impound_charges/);
  });
});

test("gate de catálogo não intercepta rotas posteriores no prefixo comum", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createServiceCatalogRouter());
  app.use("/api/v1", createTariffRouter());
  app.get("/api/v1/commissions/probe", (_request, response) => response.sendStatus(204));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/commissions/probe`, {
      headers: headers("field_technician"),
    });
    assert.equal(response.status, 204);
  } finally {
    await close(server);
  }
});

test("autoridade em URL direta não quita", async () => {
  await withChargeRouter(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${randomUUID()}/charges/settle`, {
      method: "POST",
      headers: { ...headers("legacy_unit_authority_manager"), "content-type": "application/json" },
      body: "{}",
    });
    const body = await response.json() as { error?: { reason?: string; message?: string } };
    assert.equal(response.status, 403);
    assert.equal(body.error?.reason, "permission_required");
    assert.match(body.error?.message ?? "", /charging:settle/);
  });
});

test("menu de catálogo exige cumulativamente poder, módulo e tela", () => {
  const base = {
    tenantId: randomUUID(),
    roles: ["legacy_unit_manager"],
    enabledModules: ["master_data"],
  } as const;
  const withoutScreen = getMenuForCurrentUser({ ...base, permissions: ["service_catalog:read"] });
  assert.ok(!withoutScreen.some((item) => item.path === "/cadastros/servicos"));
  const withoutBilling = getMenuForCurrentUser({
    ...base,
    permissions: ["service_catalog:read", "screen:registry.serviceCatalog"],
  });
  assert.ok(!withoutBilling.some((item) => item.path === "/cadastros/servicos"));
  const withBothScreens = getMenuForCurrentUser({
    ...base,
    permissions: ["service_catalog:read", "screen:registry.serviceCatalog", M03_SCREEN_PERMISSIONS.billingCatalog],
  });
  assert.ok(withBothScreens.some((item) => item.path === "/cadastros/servicos"));
});

test("GET /service-catalog exige billing_catalog além da leitura de Serviços", async () => {
  const app = express();
  app.use("/api/v1", createServiceCatalogRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/service-catalog`;
    assert.equal((await fetch(url, { headers: headers("viewer") })).status, 403);
    assert.equal((await fetch(url, { headers: headers("finance") })).status, 200);
  } finally {
    await close(server);
  }
});

test("contrato conserva 007 e acrescenta 006, além de 012, 013, 015, 017–023, 025 e 034", () => {
  assert.deepEqual(Object.keys(M03_FLOW_CONTRACTS), ["007", "012", "013", "015", "017", "018", "019", "020", "021", "022", "023", "025", "034", "006"]);
  for (const [flow, contract] of Object.entries(M03_FLOW_CONTRACTS)) {
    assert.ok(contract.errorCodes.length > 0, flow);
    assert.match(contract.idempotency, /^(resource_state|tenant_actor_client_action|provider_event)$/, flow);
  }
});
