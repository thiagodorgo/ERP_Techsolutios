import assert from "node:assert/strict";
import test from "node:test";

import { RlsPrismaChecklistRepository } from "../src/modules/checklists/checklist-prisma.repository.js";

test("APP-CIENCIA-WRAPPER — a unidade de organização encaminha a finalidade da assinatura", async () => {
  const repository = new RlsPrismaChecklistRepository({} as never);
  const calls: unknown[][] = [];
  Object.defineProperty(repository, "withTenant", {
    value: async (tenantId: string, work: (delegate: { createAttachment(...args: unknown[]): Promise<null> }) => Promise<unknown>) => {
      assert.equal(tenantId, "tenant-local");
      return work({ createAttachment: async (...args) => { calls.push(args); return null; } });
    },
  });
  const data = { componentId: "component", fileUrl: "local://test", metadata: {} };
  await repository.createAttachment("tenant-local", "run", "actor", data, "acknowledgement_signature");
  await repository.createAttachment("tenant-local", "run", "actor", data);
  assert.equal(calls[0]?.[4], "acknowledgement_signature");
  assert.equal(calls[1]?.[4], undefined);
});

test("APP-CIENCIA-AREA — assinatura declara a vistoria como área separada e usa chaves existentes", async () => {
  const { classifyYardArea } = await import("../src/modules/navigation/yard-areas.js");
  const area = classifyYardArea("POST", "/api/v1/mobile/checklist-runs/run/acknowledgement-signature");
  assert.equal(area.class, "SEPARA");
  assert.deepEqual([...area.reach].sort(), ["checklist_runs:acknowledge", "checklist_runs:execute_collection_exception", "impound:yard_exit_checklist_execute"].sort());
});
