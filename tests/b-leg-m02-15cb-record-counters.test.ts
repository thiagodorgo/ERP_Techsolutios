import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyArchiveController } from "../src/modules/legacy-archive/legacy-archive.controller.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import type { LegacyArchiveDetailInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { FakeLegacyArchiveRepository, historicalRecord, TENANT_A, USER_ADMIN } from "./legacy-archive-test-support.js";

const input = { screen: "yard", sourceTable: "vistoriacarro", includeMediaCounters: true } as const satisfies LegacyArchiveDetailInput;
const actor: AuthenticatedActor = {
  tenantId: TENANT_A, userId: USER_ADMIN, roles: ["manager"],
  permissions: ["legacy_archive:read", "legacy_archive:read_yard"], explicitPermissions: false,
};
const linked = historicalRecord({
  source_table: "vistoriacarro", source_key: "internal-inspection-key",
  payload_schema_version: "vistoriacarro@1", payload: { vi_id: 1 },
});
const unlinked = { ...linked, id: "30000000-0000-4000-8000-000000000002" };
const other = historicalRecord({ id: "30000000-0000-4000-8000-000000000003" });

function fixture() {
  const repository = new class extends FakeLegacyArchiveRepository {
    override records = [linked, unlinked, other];
    counterReads: Array<[string, string]> = [];

    async mediaCounters() { throw new Error("O detalhe não recebe origem do cliente."); }

    async mediaCountersForRecord(tenantId: string, recordId: string) {
      this.counterReads.push([tenantId, recordId]);
      return recordId === linked.id ? [{
        counter_column: "vef_nome_foto_adicional", declared_count: 3, found_count: 0,
        source_key: "internal-counter-origin",
      }] : [];
    }
  }();
  const service = new LegacyArchiveService(repository, undefined, undefined, undefined, {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  return { service, repository };
}

test("15c-b: linked record returns declared 3 found 0 without attachments or origin fields", async () => {
  const { service, repository } = fixture();
  const controller = new LegacyArchiveController(async () => service, async () => "UTC");
  const requestFor = (option?: string) => ({
    tenantContext: actor,
    params: { recordId: linked.id },
    query: {
      screen: input.screen,
      source_table: input.sourceTable,
      ...(option === undefined ? {} : { include_media_counters: option }),
    },
  }) as Request;
  const { data: plain } = await controller.get(requestFor());
  assert.deepEqual(await controller.get(requestFor("false")), { data: plain });
  await assert.rejects(controller.get(requestFor("1")), { reason: "include_media_counters_invalid" });
  assert.deepEqual(repository.counterReads, []);
  const { data: detail } = await controller.get(requestFor("true"));
  assert.deepEqual(detail, {
    ...plain,
    media_counters: [{ counter_column: "vef_nome_foto_adicional", declared: 3, found: 0, difference: 3 }],
  });
  assert.deepEqual(repository.counterReads, [[TENANT_A, linked.id]]);
});

test("15c-b: unlinked record keeps ordinary detail", async () => {
  const { service, repository } = fixture();
  const detail = await service.get(actor, unlinked.id, input);
  assert.equal(Object.hasOwn(detail, "media_counters"), false);
  assert.deepEqual(repository.counterReads, [[TENANT_A, unlinked.id]]);
});

test("15c-b: either missing key or a non-M02 record skips the counter lookup", async () => {
  const { service, repository } = fixture();
  for (const permission of actor.permissions) {
    const detail = await service.get({ ...actor, permissions: [permission] }, linked.id, input);
    assert.equal(Object.hasOwn(detail, "media_counters"), false);
  }

  const detail = await service.get(actor, other.id, { ...input, sourceTable: "status_veiculos" });
  assert.equal(Object.hasOwn(detail, "media_counters"), false);
  assert.deepEqual(repository.counterReads, []);
});
