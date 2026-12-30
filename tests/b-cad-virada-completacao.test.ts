import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createLegacyImportRunOperation } from "../src/modules/legacy-import/legacy-import-run.runtime.js";
import type { LegacyImportBatch } from "@prisma/client";
import type { Response } from "express";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";

test("CA-F10-3: a carga só oferece a janela para o tipo de cadastro que o operador pode criar", async (t) => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const id = randomUUID();
  const row = { pa_id: 7, pa_empresa: "10", pa_descricao: "Pátio sintético" };
  const approved = {
    tenantId, reference: "fixture", sourceSnapshot: "fixture", sourceSystem: "patio_legacy",
    scope: "archive", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1",
    sourceOrganizationMapVersion: "1", sourceOrganizationMap: { "10": randomUUID() },
    tables: [{ name: "patios", keyColumns: ["pa_id"], rows: [row] }], manifest: { patios: 1 },
    columns: Object.keys(row).map((column) => ({
      column, itemId: column, table: "patios", destination: "historical_record" as const, description: "", usage: "",
    })),
  };
  const run = createLegacyImportRunOperation({
    approvedSource: { async findApproval() { return approved; }, async readSnapshot() { return approved; } },
    async resolveReach() { return resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]); },
    async resolveTarget() { return { repository: {} as never, async findExistingBatch() { return null; } }; },
  });
  let sourceTable = "patios";
  t.mock.method(LegacyImportBatchRunner.prototype, "run", async () => ({
    id, state: "done", rows_read: 1n, rows_held: 1n, rows_written: 0n, rows_skipped_structure_only: 0n,
    checkpoint: { countsByType: [{ sourceTable, sourceCount: 1, holdCount: 1, enteredCount: 0 }] },
  } as LegacyImportBatch));
  async function path(permission: Permission) {
    let result: { completionPath?: string } | undefined;
    const response = { json({ data }: { data: typeof result }) { result = data; } } as Response;
    await run({
      tenantId, userId, roles: ["tenant_admin"], explicitPermissions: true,
      permissions: ["legacy_import:run", "legacy_import:hold_resolve", "legacy_import:read", "legacy_import:read_holds", permission],
    }, { targetYardLegacyId: "7", dryRun: false }, response, {} as never);
    return result?.completionPath;
  }
  const expected = "/legacy-import/holds?completar=" + id;
  assert.equal(await path("yard:create"), expected);
  assert.equal(await path("users.manage"), undefined);
  sourceTable = "usuarios";
  assert.equal(await path("users.manage"), expected);
  assert.equal(await path("yard:create"), undefined);
  sourceTable = "veiculos";
  assert.equal(await path("yard:create"), undefined);
});
