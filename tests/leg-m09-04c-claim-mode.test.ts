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
