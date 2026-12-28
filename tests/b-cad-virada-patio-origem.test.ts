import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import * as repository from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import type { LegacyImportIssueScope } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const tenantId = "ab23ed21-c95b-48d1-9680-155d021cca72";
const issueId = "5b158c47-0d01-4d73-b5f1-e56172bbdde4";
const importBatchId = "43c65860-0566-47df-a99f-adacfdc13aaa";
const issue = {
  import_batch_id: importBatchId, source_table: "patios", issue_code: "hold_missing_criteria",
  source_key_ref: legacyIssueKeyRef("synthetic", "patios", "42"),
};
const scope: LegacyImportIssueScope = {
  access: {
    organizationWide: true,
    branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
  },
  readableBranchIds: new Set(),
};
const row = {
  pa_id: 42, pa_empresa: "2", pa_descricao: "Pátio A", pa_endereco: "Rua A", pa_end_num: 11,
  pa_end_comp: null, pa_bairro: "Centro", pa_cidade: "Cidade", pa_uf: "SP", pa_apagado: "N",
};
const origin = {
  source_system: "synthetic", source_key: "42", target_yard_legacy_id: "0042",
  payload: { ...row, pa_email: "contato@example.invalid", pa_conta_num: "123" },
};

function transaction(current: typeof issue | null, origins: readonly (
  Omit<typeof origin, "target_yard_legacy_id"> & { target_yard_legacy_id: string | null }
)[] = []) {
  const calls: string[] = [];
  const tx = {
    legacyImportIssue: {
      findFirst: async ({ where }: { where: object }) => {
        calls.push("issue");
        assert.deepEqual(where, { tenant_id: tenantId, id: issueId });
        return current;
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...parameters: unknown[]) => {
      if (strings.join("").includes("WITH candidate_issues")) {
        calls.push("scope");
        return current ? [current] : [];
      }
      calls.push("origin");
      assert.deepEqual(parameters, [importBatchId, tenantId, issue.source_key_ref]);
      return origins;
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, calls };
}

test("T-17 origem: devolve só os campos do projetor após consultar o escopo da decisão", async () => {
  const { tx, calls } = transaction(issue, [origin]);
  const restricted = { ...scope, access: { ...scope.access, organizationWide: false } };
  const result = await repository.readYardHoldSourceInTransaction(tx, tenantId, issueId, restricted);
  assert.deepEqual(result, { importBatchId, sourceSystem: "synthetic", row });
  assert.deepEqual(calls, ["scope", "origin"]);
});

test("T-17 origem: uma espera de lote sem pátio alvo usa a identidade do arquivo", async () => {
  const { tx, calls } = transaction(issue, [{ ...origin, target_yard_legacy_id: null }]);
  assert.deepEqual(await repository.readYardHoldSourceInTransaction(tx, tenantId, issueId, scope), {
    importBatchId, sourceSystem: "synthetic", row,
  });
  assert.deepEqual(calls, ["issue", "origin"]);
});

test("T-17 origem: ausência, ambiguidade ou identidade divergente impedem a projeção", async () => {
  for (const origins of [[], [origin, origin], [{ ...origin, target_yard_legacy_id: "43" }],
    [{ ...origin, payload: { ...origin.payload, pa_id: 43 } }]]) {
    const { tx } = transaction(issue, origins);
    assert.equal(await repository.readYardHoldSourceInTransaction(tx, tenantId, issueId, scope), null);
  }
});

test("T-17 origem: tipo diferente ou espera fora do alcance sequer consulta a origem", async () => {
  for (const current of [{ ...issue, source_table: "veiculos" }, { ...issue, issue_code: "TEST_ROW" }, null]) {
    const { tx, calls } = transaction(current);
    const restricted = { ...scope, access: { ...scope.access, organizationWide: false } };
    assert.equal(await repository.readYardHoldSourceInTransaction(tx, tenantId, issueId, restricted), null);
    assert.deepEqual(calls, ["scope"]);
  }
});
