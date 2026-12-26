import assert from "node:assert/strict";
import test from "node:test";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";

test("evidencia: executor da organizacao nao importa para outra organizacao", async () => {
  let calls = 0;
  const service = new LegacyImportService({ run: async () => { calls += 1; return {}; } } as never);
  const actor = { tenantId: "org-a", userId: "user-a", roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true } as never;
  assert.throws(() => service.run(actor, { tenantId: "org-b" } as never), (error: any) => error.statusCode === 403);
  assert.equal(calls, 0);
  await service.run(actor, { tenantId: "org-a" } as never);
  assert.equal(calls, 1);
  const platform = { tenantId: "platform", userId: "platform", roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true } as never;
  await service.run(platform, { tenantId: "org-b" } as never);
  assert.equal(calls, 2);
});
