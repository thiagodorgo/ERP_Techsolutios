import assert from "node:assert/strict";
import test from "node:test";

import {
  LegacyRetentionError,
  LegacyRetentionService,
  type LegacyRetentionOrderRepository,
  type LegacyTemporaryObjectRemover,
} from "../src/modules/legacy-archive/retention.service.js";

const base = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  policyKey: "technical-v1",
  reason: "temporary_copy_accepted",
  requestedBy: "00000000-0000-4000-8000-000000000002",
  approvedBy: "00000000-0000-4000-8000-000000000003",
  approvedAt: new Date("2026-12-01T10:00:00Z"),
  candidates: [{ reference: "tmp-object-1", role: "temporary" as const, checksumSha256: "a".repeat(64), sizeBytes: 7n }],
};

test("B-LEG-M14-12: temporário gera ordem e manifesto sem expor caminho", async () => {
  const events: string[] = [];
  const repository: LegacyRetentionOrderRepository = {
    async createPlanned(input) { events.push(`planned:${input.tenantId}`); return { id: "order-1" }; },
    async markExecuted(input) { events.push(`executed:${input.manifest.length}`); },
  };
  const remover: LegacyTemporaryObjectRemover = { async removeTemporary(reference) { events.push(`removed:${reference}`); } };
  const result = await new LegacyRetentionService(repository, remover, () => new Date("2026-12-01T11:00:00Z")).execute(base);
  assert.deepEqual(events, [`planned:${base.tenantId}`, "removed:tmp-object-1", "executed:1"]);
  assert.equal(result.manifest[0]?.checksumSha256, "a".repeat(64));
  assert.equal(JSON.stringify(result).includes("tenantId"), false);
});

test("B-LEG-M14-12: original, backup e arquivo são recusados antes do removedor", async () => {
  let removed = 0;
  const repository: LegacyRetentionOrderRepository = {
    async createPlanned() { return { id: "order-1" }; },
    async markExecuted() {},
  };
  const remover: LegacyTemporaryObjectRemover = { async removeTemporary() { removed += 1; } };
  for (const role of ["original", "official_backup", "historical_archive"] as const) {
    await assert.rejects(
      new LegacyRetentionService(repository, remover).execute({ ...base, candidates: [{ ...base.candidates[0]!, role }] }),
      (error: unknown) => error instanceof LegacyRetentionError && error.reason === "protected_object",
    );
  }
  assert.equal(removed, 0);
});

test("B-LEG-M14-12: solicitante não aprova a própria ordem", async () => {
  const repository = { async createPlanned() { return { id: "x" }; }, async markExecuted() {} };
  const remover = { async removeTemporary() {} };
  await assert.rejects(
    new LegacyRetentionService(repository, remover).execute({ ...base, approvedBy: base.requestedBy }),
    (error: unknown) => error instanceof LegacyRetentionError && error.reason === "self_approval",
  );
});
