import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { readYardHoldSourceInTransaction } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import type { LegacyImportIssueScope } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-17 origem DB: recupera o original de outra carga com a referência e o pátio certos", {
  skip: !databaseUrl && "Executado no backend-postgres do CI.",
}, async () => {
  const db = createPrismaClient(databaseUrl!);
  const rollback = new Error("rollback de fixture");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({ data: { name: "Carga sintética", slug: `origem-${randomUUID()}` } });
      const tenantId = tenant.id;
      await setTenantRlsContext(tx, tenantId);
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial A", code: "A" } });
      const createBatch = (sourceSnapshot: string, targetYardLegacyId?: string) => tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId, source_snapshot: sourceSnapshot, extractor_version: "1",
          transformer_version: "1", dictionary_version: "1", scope: "yard",
          target_yard_legacy_id: targetYardLegacyId,
        },
      });
      const previous = await createBatch("arquivo anterior");
      const current = await createBatch("nova carga", "42");
      const differentTarget = await createBatch("outro pátio", "43");
      const sourceSystem = "sintético";
      const row = { pa_id: 42, pa_empresa: "2", pa_descricao: "Pátio A", pa_endereco: "Rua A", pa_end_num: 11 };
      const archive = {
        tenant_id: tenantId, import_batch_id: previous.id, branch_id: branch.id,
        source_system: sourceSystem, source_table: "patios",
        record_class: "historical", period_state: "open", payload_schema_version: "patios@1",
      };
      await tx.historicalRecord.createMany({ data: [
        { ...archive, source_key: "42", payload: { ...row, pa_email: "contato@example.invalid" } },
        { ...archive, import_batch_id: current.id, source_key: "43", payload: { ...row, pa_id: 43 } },
      ] });
      const createHold = (batchId: string, system: string, sourceKey: string, issueCode = "hold_missing_criteria") =>
        tx.legacyImportIssue.create({
          data: {
            tenant_id: tenantId, import_batch_id: batchId, source_table: "patios",
            source_key_ref: legacyIssueKeyRef(system, "patios", sourceKey),
            issue_code: issueCode, reason: "Origem sintética", severity: "review",
          },
        });
      const held = await createHold(current.id, sourceSystem, "42");
      const missing = await createHold(current.id, sourceSystem, "99");
      const wrongSystem = await createHold(current.id, "outro sistema", "42");
      const wrongType = await createHold(current.id, sourceSystem, "42", "TEST_ROW");
      const wrongTarget = await createHold(differentTarget.id, sourceSystem, "42");
      const scope: LegacyImportIssueScope = {
        access: {
          organizationWide: false, branchIds: new Set([branch.id]),
          yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
        },
        readableBranchIds: new Set([branch.id]),
      };
      assert.deepEqual(await readYardHoldSourceInTransaction(tx, tenantId, held.id, scope), {
        importBatchId: current.id, sourceSystem, row,
      });
      const orgScope = { ...scope, access: { ...scope.access, organizationWide: true } };
      for (const issue of [missing, wrongSystem, wrongType, wrongTarget]) {
        assert.equal(await readYardHoldSourceInTransaction(tx, tenantId, issue.id, orgScope), null, issue.id);
      }
      throw rollback;
    }, { timeout: 20_000 }), (error) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
