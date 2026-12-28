import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "@prisma/client";

import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";
import { persistYardHold } from "../src/modules/legacy-import/importers/yard-hold.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const tenantId = "organizacao";
const batch = { importBatchId: "lote", sourceSystem: "legado", actorUserId: "operador" };
const origin = {
  tenant_id: tenantId,
  import_batch_id: batch.importBatchId,
  source_system: batch.sourceSystem,
  source_table: "patios",
  source_key: "007",
};

function projectHold(deleted: boolean) {
  const [decision] = projectYardCreation({
    patios: [{ pa_id: "007", pa_empresa: "10", pa_descricao: "Pátio", pa_apagado: deleted ? "S" : "N" }],
    validatedBranchByCompany: new Map([["10", "filial"]]),
    criteriaByCompany: new Map([["10", {
      yardGroupId: "grupo", financialAccountId: "conta", cityIbgeCode: "3550308",
      zipCode: "01001-000", timezone: "America/Sao_Paulo",
    }]]),
  });
  assert.ok(decision?.kind === "hold_missing_criteria");
  assert.equal(decision.field, "address");
  return decision;
}

function transaction(original: typeof origin | null) {
  const issues: unknown[] = [];
  const tx = {
    historicalRecord: {
      findFirst: async ({ where }: { where: typeof origin }) => {
        assert.deepEqual(where, origin);
        return original && { id: "original" };
      },
    },
    legacyImportIssue: {
      findFirst: async () => null,
      create: async ({ data }: { data: unknown }) => { issues.push(data); },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, issues };
}

for (const deleted of [false, true]) {
  test(`T-16: pátio ${deleted ? "apagado" : "ativo"} sem endereço espera com o campo e a referência da origem`, async () => {
    const { tx, issues } = transaction(origin);
    await persistYardHold(tx, tenantId, batch, projectHold(deleted));
    assert.deepEqual(issues, [{
      tenant_id: tenantId,
      import_batch_id: batch.importBatchId,
      source_table: "patios",
      source_key_ref: legacyIssueKeyRef(batch.sourceSystem, "patios", "007"),
      issue_code: "hold_missing_criteria",
      severity: "review",
      reason: "Falta o campo address.",
      created_by: batch.actorUserId,
      updated_by: batch.actorUserId,
    }]);
  });
}

test("T-16: sem o original da carga, a espera falha antes de qualquer escrita", async () => {
  const { tx, issues } = transaction(null);
  await assert.rejects(persistYardHold(tx, tenantId, batch, projectHold(false)), {
    message: "legacy_yard_original_missing",
  });
  assert.deepEqual(issues, []);
});
