import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";
import { persistYardHold } from "../src/modules/legacy-import/importers/yard-hold.js";
import {
  LEGACY_IMPORT_ISSUE_REASON_AFTER_DECISION_ACTION,
  legacyIssueKeyRef,
} from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { LEGACY_IMPORT_SCOPES } from "../src/modules/legacy-import/legacy-import.types.js";

test("T-16: acervo anterior, espera única, união de razões e decisão preservada na carga de pátios", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "T-16 exige PostgreSQL");
  const client = createPrismaClient(url);
  try {
    const tenant = await client.tenant.create({ data: { name: "Carga de pátios", slug: `patios-${randomUUID()}` } });
    const tenantId = tenant.id;
    const actor = await withTenantRls(client, tenantId, (tx) => tx.user.create({
      data: { tenant_id: tenantId, name: "Operador", email: `${randomUUID()}@example.test` },
    }));
    const sourceSystem = "legado-teste";
    const rows = ["N", "S"].map((pa_apagado, index) => ({
      pa_id: `00${index + 7}`, pa_empresa: "10", pa_descricao: "Pátio", pa_endereco: null, pa_apagado,
    }));
    const criteriaByCompany = new Map([["10", {
      yardGroupId: "grupo", financialAccountId: "conta", cityIbgeCode: "3550308",
      zipCode: "01001-000", timezone: "America/Sao_Paulo",
    }]]);
    const decisions = projectYardCreation({
      patios: rows, criteriaByCompany, validatedBranchByCompany: new Map([["10", "filial"]]),
    });
    const [active, deleted] = decisions;
    assert.ok(active?.kind === "hold_missing_criteria" && deleted?.kind === "hold_missing_criteria");

    const createBatch = () => withTenantRls(client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId, source_snapshot: randomUUID(), extractor_version: "1",
          transformer_version: "1", dictionary_version: "1", scope: LEGACY_IMPORT_SCOPES[0],
        },
      });
      return { sourceSystem, importBatchId: batch.id, actorUserId: actor.id };
    });
    const batch = await createBatch();
    const otherBatch = await createBatch();
    const persist = (input: typeof batch, decision: typeof active) =>
      withTenantRls(client, tenantId, (tx) => persistYardHold(tx, tenantId, input, decision));
    const missing = { message: "legacy_yard_original_missing" };
    await assert.rejects(persist(batch, active), missing);

    const originals = await withTenantRls(client, tenantId, async (tx) => {
      const records = [];
      for (const row of rows) {
        records.push(await tx.historicalRecord.create({
          data: {
            tenant_id: tenantId, import_batch_id: batch.importBatchId, source_system: sourceSystem,
            source_table: "patios", source_key: row.pa_id, record_class: "historical",
            period_state: "open", payload_schema_version: "patios@1", payload: row,
          },
        }));
      }
      return records;
    });
    await assert.rejects(persist(otherBatch, active), missing);
    await assert.rejects(persist({ ...batch, sourceSystem: "outra-origem" }, active), missing);
    const where = { tenant_id: tenantId };
    const issues = () => withTenantRls(client, tenantId, (tx) => tx.legacyImportIssue.findMany({ where }));
    assert.deepEqual(await issues(), []);

    for (const decision of [active, deleted, active, deleted]) await persist(batch, decision);
    const opened = await issues();
    assert.equal(opened.length, 2);
    for (const row of rows) {
      const ref = legacyIssueKeyRef(sourceSystem, "patios", row.pa_id);
      const issue = opened.find((item) => item.source_key_ref === ref);
      assert.ok(issue);
      assert.equal(issue.import_batch_id, batch.importBatchId);
      assert.equal(issue.source_table, "patios");
      assert.equal(issue.issue_code, "hold_missing_criteria");
      assert.equal(issue.severity, "review");
      assert.equal(issue.state, "open");
      assert.equal(issue.reason, "Falta o campo address.");
    }

    const [withoutBranch] = projectYardCreation({
      patios: [rows[0]], criteriaByCompany, validatedBranchByCompany: new Map(),
    });
    assert.ok(withoutBranch?.kind === "hold_missing_criteria");
    await persist(batch, withoutBranch);
    await persist(batch, withoutBranch);
    const merged = (await issues()).find((item) => item.source_key_ref === legacyIssueKeyRef(sourceSystem, "patios", "007"));
    assert.ok(merged);
    assert.equal(merged.reason, "Falta o campo address.;Falta o campo branch_id.");

    const decided = await withTenantRls(client, tenantId, (tx) => tx.legacyImportIssue.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: merged.id } },
      data: { state: "accepted", resolution_note: "Original aceito", resolved_by: actor.id, resolved_at: new Date() },
    }));
    const [withoutGroup] = projectYardCreation({
      patios: [rows[0]], criteriaByCompany: new Map(), validatedBranchByCompany: new Map([["10", "filial"]]),
    });
    assert.ok(withoutGroup?.kind === "hold_missing_criteria");
    await persist(batch, withoutGroup);
    await persist(batch, withoutGroup);

    await withTenantRls(client, tenantId, async (tx) => {
      assert.equal(await tx.legacyImportIssue.count({ where }), 2);
      assert.deepEqual(await tx.legacyImportIssue.findFirst({ where: { ...where, id: decided.id } }), decided);
      const history = await tx.auditLog.findMany({
        where: { ...where, entity_id: decided.id, action: LEGACY_IMPORT_ISSUE_REASON_AFTER_DECISION_ACTION },
        select: { metadata: true },
      });
      assert.deepEqual(history, [{ metadata: {
        issue_code: "hold_missing_criteria", state: "accepted", new_reasons: ["Falta o campo yard_group_id."],
      } }]);
      assert.deepEqual(await tx.historicalRecord.findMany({ where, orderBy: { source_key: "asc" } }), originals);
      assert.equal(await tx.yard.count({ where }), 0);
      assert.equal(await tx.legacyRecordMap.count({ where: { ...where, target_model: "Yard" } }), 0);
    });
  } finally {
    await client.$disconnect();
  }
});
