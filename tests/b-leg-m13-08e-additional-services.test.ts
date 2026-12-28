import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { InMemoryAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";
import type { AdditionalServiceCatalogItem } from "../src/modules/subscription-billing/additional-services/additional-service.types.js";
import { createSubscriptionBillingPlatformRouter } from "../src/modules/subscription-billing/subscription-billing.platform.routes.js";
import { getMemoryTenantLookupForTests } from "../src/modules/subscription-billing/subscription-billing.service.js";
import { createSubscriptionBillingTenantRouter } from "../src/modules/subscription-billing/subscription-billing.tenant.routes.js";

const platformPath = "/api/v1/platform/billing/additional-services";
const tenantPath = "/api/v1/billing/subscription/additional-services";
const platform = { "x-user-id": "catalog-platform", "x-role": "platform_admin" };
const platformReader = { ...platform, "x-permissions": "platform:billing:read" };
const customer = { "x-tenant-id": "catalog-customer", "x-user-id": "catalog-user", "x-role": "tenant_admin" };
const customerWithoutBilling = { ...customer, "x-permissions": "tenant_settings:update" };
const configuration = {
  code: "catalog-fixture",
  label: "Serviço de teste",
  description: "Descrição de teste",
  active: true,
  unitPrice: "9876543210.19",
};

test("T-08E-01: catálogo aplica portas da plataforma e allowlist do cliente", async (t) => {
  const repository = new InMemoryAdditionalServiceRepository();
  const service = new AdditionalServiceService(repository);
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform/billing", createSubscriptionBillingPlatformRouter(async () => service));
  app.use("/api/v1", createSubscriptionBillingTenantRouter(async () => service));
  getMemoryTenantLookupForTests().upsert({ id: "catalog-customer", slug: "catalog-customer" });
  getMemoryTenantLookupForTests().upsert({ id: "catalog-system", slug: "platform" });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;

  async function request(method: string, path: string, actor: Record<string, string>, data?: unknown) {
    const response = await fetch(origin + path, {
      method,
      headers: { ...actor, "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return { status: response.status, body: await response.json() };
  }

  assert.deepEqual(await request("GET", tenantPath, customer), { status: 200, body: { data: [] } });
  assert.equal((await request("GET", platformPath, customer)).status, 403);
  assert.equal((await request("GET", platformPath, { ...platform, "x-permissions": "platform:billing:manage" })).status, 403);
  assert.equal((await request("POST", platformPath, platformReader, configuration)).status, 403);
  assert.equal((await request("POST", platformPath, customer, configuration)).status, 403);

  const created = await request("POST", platformPath, platform, configuration);
  assert.deepEqual(created, { status: 201, body: { data: configuration } });
  assert.equal((await request("POST", platformPath, platform, configuration)).status, 409);

  const internalItem = {
    ...configuration,
    code: "catalog-public",
    unitPrice: "0.00",
    internalNote: "campo interno de fixture",
  };
  await repository.create(internalItem);
  await repository.create({ ...configuration, code: "catalog-hidden", active: false });

  const denied = await request("GET", tenantPath, customerWithoutBilling);
  assert.equal(denied.status, 403, "M-07: sem billing:read a organização recebe 403");
  assert.equal(denied.body.error.reason, "permission_required");
  const platformAsCustomer = await request("GET", tenantPath, { ...platform, "x-tenant-id": "catalog-customer" });
  assert.equal(platformAsCustomer.status, 403);
  assert.equal(platformAsCustomer.body.error.reason, "platform_actor_not_a_customer");
  const systemOrganization = await request("GET", tenantPath, { ...customer, "x-tenant-id": "catalog-system" });
  assert.equal(systemOrganization.status, 403);
  assert.equal(systemOrganization.body.error.reason, "platform_actor_not_a_customer");
  const override = await request("GET", tenantPath + "?tenantId=catalog-other", customer);
  assert.equal(override.status, 400);
  assert.equal(override.body.error.reason, "tenant_id_not_allowed");

  const edited = { ...configuration, label: "Serviço revisado", unitPrice: "12.30" };
  const itemPath = platformPath + "/" + configuration.code;
  const patch = { label: edited.label, unitPrice: "12.3" };
  assert.equal((await request("PATCH", itemPath, platformReader, patch)).status, 403);
  assert.equal((await request("PATCH", itemPath, customer, patch)).status, 403);
  assert.equal((await request("PATCH", platformPath + "/unknown", platform, patch)).status, 404);
  assert.deepEqual(await request("PATCH", itemPath, platform, patch), { status: 200, body: { data: edited } });
  assert.deepEqual(await request("GET", tenantPath, customer), {
    status: 200,
    body: { data: [publicDto(edited), publicDto(internalItem)] },
  });

  for (const unitPrice of [12.3, "-0.01", "NaN", "1e2", "12.301", "10000000000.00"]) {
    const invalid = await request("PATCH", itemPath, platform, { unitPrice });
    assert.equal(invalid.status, 400, "preço inválido: " + JSON.stringify(unitPrice));
  }
  assert.equal((await request("PATCH", itemPath, platform, {})).status, 400);

  const deactivated = { ...edited, active: false };
  assert.deepEqual(await request("PATCH", itemPath, platform, { active: false }), {
    status: 200,
    body: { data: deactivated },
  });
  assert.deepEqual(await request("GET", tenantPath, customer), {
    status: 200,
    body: { data: [publicDto(internalItem)] },
  });
  const adminList = await request("GET", platformPath, platformReader);
  assert.equal(adminList.status, 200);
  assert.deepEqual(adminList.body.data.map(({ code, active, unitPrice }: AdditionalServiceCatalogItem) => ({
    code, active, unitPrice,
  })), [
    { code: configuration.code, active: false, unitPrice: edited.unitPrice },
    { code: "catalog-hidden", active: false, unitPrice: configuration.unitPrice },
    { code: internalItem.code, active: true, unitPrice: internalItem.unitPrice },
  ]);
});

function publicDto({ code, label, description, unitPrice }: AdditionalServiceCatalogItem) {
  return { code, label, description, unitPrice };
}
