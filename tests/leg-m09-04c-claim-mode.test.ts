import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import * as removalQueue from "../src/modules/authority/authority-removal-queue.service.js";
import {
  createMemoryTenantSettingService,
  getMemoryTenantSettingRepositoryForTests,
  resetTenantSettingRuntimeForTests,
} from "../src/modules/tenant-settings/tenant-setting.service.js";
import { TenantSettingError } from "../src/modules/tenant-settings/tenant-setting.types.js";

const key = "dispatch.removal.assignment_mode";
const organizationA = { tenantId: "organization-a", userId: "user-a", roles: [], permissions: [] };
const organizationB = { tenantId: "organization-b", userId: "user-b", roles: [], permissions: [] };

afterEach(resetTenantSettingRuntimeForTests);

test("T-18 · missing assignment mode defaults to ASSIGN", async () => {
  assert.equal(await removalQueue.readRemovalAssignmentMode(organizationA), "ASSIGN");
});

test("T-24 · each organization reads its own assignment mode", async () => {
  const settings = createMemoryTenantSettingService();
  await settings.upsert(organizationA, key, { value: "CLAIM" });

  assert.equal(await removalQueue.readRemovalAssignmentMode(organizationA), "CLAIM");
  assert.equal(await removalQueue.readRemovalAssignmentMode(organizationB), "ASSIGN");

  await settings.upsert(organizationB, key, { value: "ASSIGN" });
  assert.equal(await removalQueue.readRemovalAssignmentMode(organizationB), "ASSIGN");
  assert.equal(await removalQueue.readRemovalAssignmentMode(organizationA), "CLAIM");
});

test("T-18 · invalid and empty stored modes resolve to ASSIGN", async () => {
  const repository = getMemoryTenantSettingRepositoryForTests();
  for (const value of ["unexpected", "claim", " CLAIM ", "", " "]) {
    await repository.upsert({ tenantId: organizationA.tenantId, key, value });
    assert.equal(await removalQueue.readRemovalAssignmentMode(organizationA), "ASSIGN", JSON.stringify(value));
  }
});

test("T-18 · unexpected settings errors reject the mode read", async (t) => {
  const repository = getMemoryTenantSettingRepositoryForTests();
  const errors = [
    new Error("settings read failed"),
    new TenantSettingError(404, "UNEXPECTED_NOT_FOUND", "not_found", "Unexpected lookup failure."),
  ];
  for (const error of errors) {
    const read = t.mock.method(repository, "findByKey", async () => { throw error; });
    try {
      await assert.rejects(async () => removalQueue.readRemovalAssignmentMode(organizationA), (actual) => actual === error);
    } finally {
      read.mock.restore();
    }
  }
});

test("T-26 · quadro e tomada usam a concessão nominal do técnico de campo", async (t) => {
  const { default: express } = await import("express");
  const { createAuthorityRemovalQueueRouter } = await import("../src/modules/authority/authority-removal-queue.routes.js");
  const app = express();
  const callId = "22222222-2222-2222-2222-222222222222";
  const acceptedAt = new Date("2026-12-28T00:00:00Z");
  const claims = {
    list: async (_actor: unknown, filter: { limit: number; offset: number }) => ({
      items: [{ id: callId }], total: 1, ...filter,
    }),
    claim: async () => ({ kind: "accepted", callId, workOrderId: callId, dispatchId: callId, acceptedAt }),
  };
  app.use(express.json(), createAuthorityRemovalQueueRouter(async () =>
    ({ claims }) as unknown as removalQueue.AuthorityRemovalQueueService));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = "http://127.0.0.1:" + address.port + "/authority-removals";
  const request = (role: string, path: string, method: string) => fetch(root + path, {
    method,
    headers: { "x-tenant-id": callId, "x-user-id": callId, "x-roles": role },
  });

  const page = await request("field_technician", "/claims?limit=3", "GET");
  assert.equal(page.status, 200);
  assert.deepEqual(await page.json(), { data: [{ id: callId }], pagination: { total: 1, limit: 3, offset: 0 } });

  const taken = await request("field_technician", "/" + callId + "/claim", "POST");
  assert.equal(taken.status, 200);
  assert.deepEqual(await taken.json(), {
    data: { kind: "accepted", callId, dispatchId: callId, workOrderId: callId, acceptedAt: acceptedAt.toISOString() },
  });

  for (const role of ["manager", "operator", "field_dispatcher"]) {
    assert.equal((await request(role, "/claims", "GET")).status, 403, role);
    assert.equal((await request(role, "/" + callId + "/claim", "POST")).status, 403, role);
  }
});
