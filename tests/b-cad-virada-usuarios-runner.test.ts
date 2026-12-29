import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { LegacyImportBatch } from "@prisma/client";

import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

test("T-18/M-18: a reconciliação usa os pátios materializados e envia só alcance explícito", async () => {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const branchId = randomUUID();
  const yard7 = randomUUID();
  const yard8 = randomUUID();
  const lease = { batchId, generation: 1n, ownerToken: randomUUID() };
  const blank = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  const users = [
    { ...blank, us_id: "1", us_patio: "0", us_setor: "20" },
    { ...blank, us_id: "2", us_patio: "7", us_email: "inválido" },
    { ...blank, us_id: "3", us_patio: "0" },
    { ...blank, us_id: "4", us_setor: "20" },
  ].map((row) => ({
    ...row,
    us_nome: "Pessoa sintética", us_empresa: "10", us_empresa_acesso: "10",
    us_status: "S", us_nivel: "P1", us_email: row.us_email ?? `pessoa-${row.us_id}@example.invalid`,
  }));
  const tables = [
    { name: "patios", keyColumns: ["pa_id"], rows: [{ pa_id: "007", pa_empresa: "10" }, { pa_id: "8", pa_empresa: "10" }] },
    { name: "usuarios", keyColumns: ["us_id"], rows: users },
  ];
  const input: RunLegacyImportInput = {
    tenantId, sourceSystem: "patio_legacy", sourceSnapshot: "fixture",
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    targetYardLegacyId: "7", sourceOrganizationMapVersion: "aprovado", sourceOrganizationMap: { "10": branchId },
    tables, manifest: { patios: 2, usuarios: 4 },
    columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]!).map((column) => ({
      table: name, column, itemId: column, description: column, usage: "", destination: "historical_record",
    }))),
    yardProjection: { criteriaByCompany: new Map() },
    userProjection: {
      cutoverAt: new Date("2026-12-27T12:00:00Z"),
      businessTimeZone: "America/Sao_Paulo",
      profileMap: syntheticLegacyProfileMap([{ legacyProfileKey: "P1", categories: "CONS" }]),
      activityByUser: new Map(users.map(({ us_id }) => [us_id, {
        occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: `evento-${us_id}`, unambiguous: true,
      }])),
      yardLegacyIdsBySector: new Map([["20", ["7", "8"]]]),
      chosenYardLegacyIdsByUser: new Map([["1", ["7"]]]),
    },
  };

  const events: string[] = [];
  const persisted = new Map<string, { status: string; yards: readonly string[] }>();
  let batch = {
    id: batchId, checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
  } as unknown as LegacyImportBatch;
  const repository = {
    async listTenantBranches() { return [{ id: branchId, kind: "FILIAL", status: "active" }]; },
    async readLegacyImportBranchBinding() { return null; },
    async createBatchAndAcquireLease() { return { batch, lease }; },
    async commitTable(_tenant, commit) {
      batch = { ...batch, checkpoint: { nextTableIndex: commit.nextTableIndex } };
      return { batch, records: [] };
    },
    async projectYards() {
      events.push("pátios");
      return new Map([["007", yard7]]);
    },
    async listRecordMapsBySource(_tenant, _source, _table, key) {
      assert.deepEqual(events, ["pátios"]);
      return key === "8" ? [{ target_model: "Yard", target_id: yard8 } as never] : [];
    },
    async persistCutoverUser(scopedTenant, projection, fence) {
      assert.equal(scopedTenant, tenantId);
      assert.strictEqual(fence, lease);
      assert.equal(events[0], "pátios");
      const { decision, yardIds } = projection;
      persisted.set(decision.sourceKey, { status: decision.status, yards: yardIds });
      return {
        kind: decision.status === "awaiting_invitation" ? "entered" : "held",
        reason: decision.reason,
      };
    },
    async findBatch() { return batch; },
    async countOpenBlockingIssues() { return 0; },
    async finishBatchAndReleaseLease(_tenant, _id, finish) {
      events.push("fecho");
      return { ...batch, checkpoint: finish.checkpoint as LegacyImportBatch["checkpoint"], state: "done" };
    },
  } satisfies Partial<LegacyImportRepository>;

  const result = await new LegacyImportBatchRunner(repository as LegacyImportRepository).run(input);

  assert.deepEqual(events, ["pátios", "fecho"]);
  assert.deepEqual(persisted, new Map([
    ["1", { status: "awaiting_invitation", yards: [yard7] }],
    ["2", { status: "identity_pending", yards: [] }],
    ["3", { status: "scope_pending", yards: [] }],
    ["4", { status: "awaiting_invitation", yards: [yard7, yard8] }],
  ]));
  assert.deepEqual(Object.keys((result.checkpoint as { users: object }).users).sort(), ["1", "2", "3", "4"]);
});
