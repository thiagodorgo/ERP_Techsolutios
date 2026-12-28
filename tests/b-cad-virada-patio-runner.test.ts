import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { LegacyImportBatch } from "@prisma/client";

import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { projectYardCreation, type LegacyYardCreationDecision, type LegacyYardCreationInput } from "../src/modules/legacy-import/importers/yard-creation.js";
import type { LegacyImportRepository, ProjectLegacyYardsInput } from "../src/modules/legacy-import/legacy-import.types.js";

test("T-16: o lote arquiva pátios, resolve filiais e projeta criação ou espera sob a mesma lease", async () => {
  const tenantId = randomUUID();
  const branchId = randomUUID();
  const actorUserId = randomUUID();
  const batchId = randomUUID();
  const lease = { batchId, ownerToken: randomUUID(), generation: 1n };
  const criteriaByCompany: LegacyYardCreationInput["criteriaByCompany"] = new Map([["10", {
    yardGroupId: randomUUID(), financialAccountId: randomUUID(),
    cityIbgeCode: "3550308", zipCode: "01001-000", timezone: "America/Sao_Paulo",
  }]]);
  const rows = [
    { pa_id: "007", pa_empresa: "10", pa_descricao: "Ativo", pa_endereco: "Rua A", pa_apagado: "N" },
    { pa_id: "008", pa_empresa: "10", pa_descricao: "Inativo", pa_endereco: "Rua B", pa_apagado: "S" },
    { pa_id: "009", pa_empresa: "10", pa_descricao: "Incompleto", pa_endereco: null, pa_apagado: "N" },
  ];
  const emptyTables = Array.from({ length: 26 }, (_, index) => ({
    name: `fixture_${index}`, keyColumns: ["id"], rows: [],
  }));
  const tables = [{ name: "patios", keyColumns: ["pa_id"], rows }, ...emptyTables];
  const input: RunLegacyImportInput = {
    tenantId, actorUserId, sourceSystem: "legacy-synthetic", sourceSnapshot: "synthetic-snapshot",
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    sourceOrganizationMapVersion: "approved-v1", sourceOrganizationMap: { "10": branchId },
    branchProjection: { sectorRows: [], uopRows: [] },
    yardProjection: { criteriaByCompany },
    tables,
    columns: tables.flatMap(({ name }) => (name === "patios" ? Object.keys(rows[0]!) : ["id"])
      .map((column) => ({ table: name, column, itemId: `${name}.${column}`, description: column, usage: "", destination: "historical_record" }))),
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
  };
  let batch = {
    id: batchId, checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n,
    rows_skipped_structure_only: 0n,
  } as unknown as LegacyImportBatch;
  const events: string[] = [];
  const decisions: LegacyYardCreationDecision[] = [];
  const repository = {
    async listTenantBranches(scopedTenant, ids) {
      assert.equal(scopedTenant, tenantId);
      assert.deepEqual(ids, [branchId]);
      return [{ id: branchId, kind: "FILIAL", status: "active" }];
    },
    async readLegacyImportBranchBinding() { return null; },
    async createBatchAndAcquireLease() { return { batch, lease }; },
    async commitTable(scopedTenant, commit, fence) {
      assert.equal(scopedTenant, tenantId);
      assert.strictEqual(fence, lease);
      if (commit.table === "patios") {
        assert.deepEqual(commit.records.map(({ sourceKey, branchId }) => [sourceKey, branchId]), [
          ["007", branchId], ["008", branchId], ["009", branchId],
        ]);
        assert.equal(commit.records[2]?.payload.pa_endereco, null);
        events.push("acervo");
      }
      batch = { ...batch, checkpoint: { nextTableIndex: commit.nextTableIndex, lastTable: commit.table } };
      return { batch, records: [] };
    },
    async projectBranches(scopedTenant, projection, fence) {
      assert.equal(scopedTenant, tenantId);
      assert.equal(projection.importBatchId, batchId);
      assert.strictEqual(fence, lease);
      events.push("filiais");
    },
    async findBatch() { return batch; },
    async countOpenBlockingIssues() { return 0; },
    async finishBatchAndReleaseLease(scopedTenant, id, finish, fence) {
      assert.equal(scopedTenant, tenantId);
      assert.equal(id, batchId);
      assert.strictEqual(fence, lease);
      events.push("fecho");
      return { ...batch, checkpoint: finish.checkpoint as LegacyImportBatch["checkpoint"], state: "done" };
    },
    async projectYards(
      scopedTenant: string,
      projection: ProjectLegacyYardsInput,
      fence: typeof lease,
    ) {
      assert.equal(scopedTenant, tenantId);
      assert.equal(projection.sourceSystem, input.sourceSystem);
      assert.equal(projection.importBatchId, batchId);
      assert.equal(projection.actorUserId, actorUserId);
      assert.strictEqual(fence, lease);
      assert.deepEqual(projection.patios, rows);
      assert.deepEqual(projection.validatedBranchByCompany, new Map([["10", branchId]]));
      assert.strictEqual(projection.criteriaByCompany, criteriaByCompany);
      decisions.push(...projectYardCreation(projection));
      events.push("pátios");
      return new Map<string, string | null>([["007", "yard-7"], ["008", "yard-8"], ["009", null]]);
    },
  } satisfies Pick<LegacyImportRepository,
    "listTenantBranches" | "readLegacyImportBranchBinding" | "createBatchAndAcquireLease" | "commitTable" |
    "projectBranches" | "findBatch" | "countOpenBlockingIssues" | "finishBatchAndReleaseLease" | "projectYards"
  >;

  const result = await new LegacyImportBatchRunner(repository as LegacyImportRepository).run(input);

  assert.equal(result.state, "done");
  assert.deepEqual(events, ["acervo", "filiais", "pátios", "fecho"]);
  const criteria = criteriaByCompany.get("10");
  assert.deepEqual(decisions.map((decision) => decision.kind === "create"
    ? [decision.sourceKey, decision.sourceTable, decision.payload.active, decision.payload.branchId,
      decision.payload.financialAccountId, decision.payload.cityIbgeCode, decision.payload.address]
    : [decision.sourceKey, decision.sourceTable, decision.kind, decision.severity, decision.field]), [
    ["007", "patios", true, branchId, criteria?.financialAccountId, "3550308", "Rua A"],
    ["008", "patios", false, branchId, criteria?.financialAccountId, "3550308", "Rua B"],
    ["009", "patios", "hold_missing_criteria", "review", "address"],
  ]);
});
