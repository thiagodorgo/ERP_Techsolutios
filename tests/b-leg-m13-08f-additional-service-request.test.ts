import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { InMemoryAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";
import { getMemoryTenantLookupForTests } from "../src/modules/subscription-billing/subscription-billing.service.js";
import { createSubscriptionBillingTenantRouter } from "../src/modules/subscription-billing/subscription-billing.tenant.routes.js";

test("solicitação exige billing read e tenant settings update e conserva o snapshot no replay", async (t) => {
  const repository = new InMemoryAdditionalServiceRepository();
  await repository.create({ code: "gravame", label: "Gravame", description: "Consulta", unitPrice: "12.30", active: true });
  await repository.create({ code: "renajud", label: "Renajud", description: "Consulta", unitPrice: "20.00", active: true });

  let submissions = 0;
  const service = new AdditionalServiceService(repository);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createSubscriptionBillingTenantRouter(async () => {
    submissions++;
    return service;
  }));
  getMemoryTenantLookupForTests().upsert({ id: "requests-customer", slug: "requests-customer" });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function submit(body: unknown, permissions = "billing:read,tenant_settings:update") {
    const response = await fetch("http://127.0.0.1:" + port + "/api/v1/billing/subscription/additional-service-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "requests-customer",
        "x-user-id": "requests-actor",
        "x-role": "tenant_admin",
        "x-permissions": permissions,
      },
      body: JSON.stringify(body),
    });
    const bodyIsJson = response.headers.get("content-type")?.includes("application/json");
    return { status: response.status, body: bodyIsJson ? await response.json() : await response.text() };
  }

  const input = { code: "gravame", client_action_id: "request-1" };
  assert.equal((await submit(input, "tenant_settings:update")).status, 403);
  assert.equal((await submit(input, "billing:read")).status, 403);
  assert.equal(submissions, 0);
  assert.equal((await submit({ ...input, tenant_id: "another" })).status, 400);

  const created = await submit(input);
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.data, {
    id: created.body.data.id,
    code: "gravame",
    label: "Gravame",
    unitPrice: "12.30",
    createdAt: created.body.data.createdAt,
  });
  assert.match(created.body.data.id, /^[0-9a-f-]{36}$/i);
  assert.ok(Number.isFinite(Date.parse(created.body.data.createdAt)));

  await repository.update(input.code, { active: false, label: "Alterado", unitPrice: "99.00" });
  assert.deepEqual(await submit(input), { status: 200, body: created.body });
  assert.equal((await submit({ ...input, code: "renajud" })).status, 409);
  assert.deepEqual(await submit(input), { status: 200, body: created.body });
  assert.equal((await submit({ ...input, client_action_id: "request-2" })).status, 404);
});

test("T-08F-02: falha interna de persistência responde 500 sem expor o erro", async () => {
  const repository = new InMemoryAdditionalServiceRepository();
  const service = new AdditionalServiceService(repository);
  const failure = new Error("additional_service_request_write_failed");
  repository.submit = async () => { throw failure; };

  await assert.rejects(
    service.createRequest(
      { tenantId: "requests-customer", userId: "requests-actor" },
      { code: "gravame", client_action_id: "request-failed" },
    ),
    { statusCode: 500, code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." },
  );
});
