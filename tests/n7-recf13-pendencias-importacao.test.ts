import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { Prisma, type LegacyImportIssue } from "@prisma/client";

import { canAccessRequiredYard, resolveUserAccessScope, type PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  LegacyImportIssueRepositoryError,
  type LegacyImportIssueListFilters,
  type LegacyImportIssueRepository,
  type LegacyImportIssueScope,
  type ResolveLegacyImportIssueInput,
} from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef, LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const tenantId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const branchX = randomUUID();
const branchY = randomUUID();
const actor = {
  tenantId, userId: randomUUID(),
  permissions: ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"],
} as const as never;
const resolveInput = { state: "resolved", resolutionNote: "Conferido" } as const;
const yardGrant = [{ scope_type: "YARD", yard_id: yardA }];
const organizationGrant = [{ scope_type: "ORGANIZATION" }];
const branchGrant = [{ scope_type: "BRANCH", branch_id: branchX }];
const now = new Date(0);

function world(grants: readonly PersistedUserAccessScope[] = yardGrant, withReader = true) {
  const batchId = randomUUID();
  function issue(key: string, scope: readonly { yardId?: string; branchId?: string }[], overrides: Partial<LegacyImportIssue> = {}) {
    const row: LegacyImportIssue = {
      id: randomUUID(), tenant_id: tenantId, import_batch_id: batchId, source_table: "veiculos",
      source_key_ref: legacyIssueKeyRef("synthetic", "veiculos", key),
      issue_code: "DATE_IMPOSSIBLE", state: "open", severity: "review", reason: "Dados sintéticos",
      resolution_note: null, resolved_by: null, resolved_at: null, created_by: null, updated_by: null,
      created_at: now, updated_at: now, ...overrides,
    };
    return { row, scope };
  }

  const own = issue("own", [{ yardId: yardA, branchId: branchX }]);
  const other = issue("other", [{ yardId: yardB, branchId: branchX }], { state: "resolved" });
  const branch = issue("branch", [{ branchId: branchX }]);
  const outsideBranch = issue("outside-branch", [{ branchId: branchY }]);
  const orphan = issue("orphan", []);
  const ambiguous = issue("ambiguous", [{ yardId: yardA }, { yardId: yardB }]);
  const ownResolved = issue("own-resolved", [{ yardId: yardA }], { state: "resolved", issue_code: "TEST_ROW", import_batch_id: randomUUID() });
  const rows = [own, other, branch, outsideBranch, orphan, ambiguous, ownResolved];
  let scopeReads = 0;
  let repositoryCalls = 0;

  function visible(item: typeof own, scope?: LegacyImportIssueScope) {
    if (!scope || scope.access.organizationWide) return true;
    if (item.scope.length !== 1) return false;
    const [record] = item.scope;
    return record.yardId
      ? canAccessRequiredYard(scope.access, record.yardId)
      : !!record.branchId && scope.readableBranchIds.has(record.branchId);
  }

  const repository: LegacyImportIssueRepository = {
    async list(tenant: string, filters: LegacyImportIssueListFilters, scope?: LegacyImportIssueScope) {
      repositoryCalls++;
      return rows.filter((item) => item.row.tenant_id === tenant && visible(item, scope))
        .map((item) => item.row)
        .filter((row) => (!filters.batchId || row.import_batch_id === filters.batchId) &&
          (!filters.issueCode || row.issue_code === filters.issueCode) &&
          (!filters.state || row.state === filters.state));
    },
    async listWithSummary(tenant, filters, scope?: LegacyImportIssueScope) {
      return { data: await this.list(tenant, filters, scope), summary: await this.summary(tenant, filters, scope) };
    },
    async summary(tenant, filters, scope?: LegacyImportIssueScope) {
      const selected = await this.list(tenant, filters, scope);
      const byCode = [...new Set(selected.map((row) => row.issue_code))].sort()
        .map((issueCode) => ({ issueCode, count: selected.filter((row) => row.issue_code === issueCode).length }));
      return { total: selected.length, byCode, unidentifiedVehicles: 0, lastLoad: null };
    },
    async resolveIssue(tenant, id, input: ResolveLegacyImportIssueInput, scope?: LegacyImportIssueScope) {
      repositoryCalls++;
      const item = rows.find(({ row }) => row.tenant_id === tenant && row.id === id);
      if (!item || !visible(item, scope)) throw new LegacyImportIssueRepositoryError("issue_not_found");
      if (item.row.state !== "open") throw new LegacyImportIssueRepositoryError("issue_already_decided");
      item.row.state = input.state;
      return item.row;
    },
    async countOpenBlockingIssues() { repositoryCalls++; return 1; },
  };
  const scopeReader = { async listByUserForTenant() { scopeReads++; return grants; } };
  const yardBranches = { async listYardBranches() { return [{ yardId: yardA, branchId: branchX }]; } };
  const service = new LegacyImportIssuesService(repository, withReader ? scopeReader : undefined, yardBranches);
  return {
    service, batchId, own, other, branch, outsideBranch, orphan, ambiguous, ownResolved,
    get scopeReads() { return scopeReads; },
    get repositoryCalls() { return repositoryCalls; },
  };
}

test("T-F13/list: lista e resumo aplicam o alcance uma vez por chamada e ocultam o hash", async () => {
  const w = world();
  const result = await w.service.listWithSummary(actor, {});
  assert.deepEqual(result.data.map((row) => row.id), [w.own.row.id, w.branch.row.id, w.ownResolved.row.id]);
  // CA-13: ator com recorte de pátio não recebe o resumo na lista.
  assert.equal(Object.hasOwn(result, "summary"), false);
  assert.equal(w.scopeReads, 1);
  assert.deepEqual(await w.service.list(actor, {}), result.data);
  assert.deepEqual(await w.service.summary(actor, {}), {
    total: 3, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }, { issueCode: "TEST_ROW", count: 1 }],
    unidentifiedVehicles: 0, lastLoad: null,
  });
  assert.equal(w.scopeReads, 3);
  assert.equal(JSON.stringify(result).includes(w.own.row.source_key_ref), false);
});

test("T-F13/resolve-own-yard", async () => {
  const w = world();
  const result = await w.service.resolve(actor, w.own.row.id, resolveInput);
  assert.equal(result.state, "resolved");
  assert.equal(w.own.row.state, "resolved");
  assert.equal(w.scopeReads, 1);
  assert.equal(JSON.stringify(result).includes(w.own.row.source_key_ref), false);
});

test("T-F13/resolve-other-404: uma decisão anterior de outro pátio é indistinguível de id ausente", async () => {
  const w = world();
  for (const id of [w.other.row.id, randomUUID()]) {
    await assert.rejects(w.service.resolve(actor, id, resolveInput), { statusCode: 404, reason: "issue_not_found" });
  }
  assert.equal(w.other.row.state, "resolved");
});

for (const key of ["orphan", "ambiguous"] as const) {
  test(`T-F13/${key}-org-only`, async () => {
    const restricted = world();
    assert.equal((await restricted.service.list(actor, {})).some((row) => row.id === restricted[key].row.id), false);
    await assert.rejects(restricted.service.resolve(actor, restricted[key].row.id, resolveInput),
      { statusCode: 404, reason: "issue_not_found" });
    const org = world(organizationGrant);
    assert.equal((await org.service.list(actor, {})).some((row) => row.id === org[key].row.id), true);
    assert.equal((await org.service.resolve(actor, org[key].row.id, resolveInput)).state, "resolved");
  });
}

test("T-F13/branch-without-yard", async () => {
  for (const grants of [yardGrant, branchGrant]) {
    const w = world(grants);
    assert.equal((await w.service.resolve(actor, w.branch.row.id, resolveInput)).state, "resolved");
    await assert.rejects(w.service.resolve(actor, w.outsideBranch.row.id, resolveInput),
      { statusCode: 404, reason: "issue_not_found" });
  }
});

test("T-F13/no-grant", async () => {
  const w = world([]);
  assert.deepEqual(await w.service.listWithSummary(actor, {}), { data: [] });
  await assert.rejects(w.service.resolve(actor, w.own.row.id, resolveInput),
    { statusCode: 404, reason: "issue_not_found" });
});

for (const [name, filters, keys] of [
  ["batch_id", (w: ReturnType<typeof world>) => ({ batchId: w.batchId }), ["own", "branch"]],
  ["issue_code", () => ({ issueCode: "DATE_IMPOSSIBLE" as const }), ["own", "branch"]],
  ["state", () => ({ state: "resolved" as const }), ["ownResolved"]],
] as const) {
  test(`T-F13/filter-${name}`, async () => {
    const w = world();
    const result = await w.service.listWithSummary(actor, filters(w));
    assert.deepEqual(result.data.map((row) => row.id), keys.map((key) => w[key].row.id));
    assert.equal(Object.hasOwn(result, "summary"), false);
    assert.equal((await w.service.summary(actor, filters(w))).total, keys.length);
  });
}

test("T-F13/SVC: leitor ausente retorna 503 sem consultar e o fechamento permanece interno", async () => {
  const w = world([], false);
  for (const operation of [
    () => w.service.list(actor, {}),
    () => w.service.listWithSummary(actor, {}),
    () => w.service.summary(actor, {}),
    () => w.service.resolve(actor, w.own.row.id, resolveInput),
  ]) {
    await assert.rejects(operation, { statusCode: 503, reason: "scope_reader_unavailable" });
  }
  assert.equal(w.repositoryCalls, 0);
  await assert.rejects(w.service.assertBatchCanClose(tenantId, w.batchId), { statusCode: 409 });
  assert.equal(w.repositoryCalls, 1);
});

function scopedRepository(queryResult: readonly unknown[] = []) {
  const queries: Prisma.Sql[] = [];
  let transactions = 0;
  let context = false;
  const tx = {
    $executeRaw: async () => { context = true; },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      assert.equal(context, true);
      queries.push(Prisma.sql(strings, ...values));
      return queryResult;
    },
    // O resumo seleciona a última carga concluída (state "done"); este fake não tem nenhuma.
    legacyImportBatch: { findFirst: async () => null },
    legacyImportIssue: {
      findMany: async () => [{ id: "unrestricted" }],
      findFirst: async () => ({ state: "resolved" }),
    },
    legacyRecordMap: { groupBy: async () => [] },
  };
  const client = { $transaction: async (operation: (client: typeof tx) => unknown) => {
    transactions++;
    context = false;
    return operation(tx);
  } };
  return {
    repository: new PrismaLegacyImportIssueRepository(client as never),
    queries,
    get transactions() { return transactions; },
  };
}

const queryScope: LegacyImportIssueScope = {
  access: resolveUserAccessScope([{ type: "YARD", resourceId: yardA }]),
  readableBranchIds: new Set([branchX]),
};

test("T-F13/SQL-list: consulta paginável recebe filtros, pátio e filial antes da projeção", async () => {
  const { repository, queries } = scopedRepository();
  const batchId = randomUUID();
  assert.deepEqual(await repository.list(tenantId, { batchId, issueCode: "TEST_ROW", state: "open" }, queryScope), []);
  assert.equal(queries.length, 1);
  const [query] = queries;
  assert.match(query.text, /WHERE i\.tenant_id = \$\d+::uuid AND i\.import_batch_id = \$\d+::uuid AND i\.issue_code = \$\d+ AND i\.state = \$\d+/);
  assert.deepEqual(query.values, [tenantId, batchId, "TEST_ROW", "open", tenantId, [branchX], [yardA]]);
});

test("T-F13/SQL-resolve: exclusão ocorre na transação antes do estado da decisão", async () => {
  const w = scopedRepository();
  const issueId = randomUUID();
  await assert.rejects(w.repository.resolveIssue(tenantId, issueId, {
    ...resolveInput, actorUserId: randomUUID(), canReconcilePayouts: false,
  }, queryScope), { reason: "issue_not_found" });
  assert.equal(w.transactions, 1);
  assert.equal(w.queries.length, 1);
  assert.match(w.queries[0].text, /AND i\.id = \$\d+::uuid/);
  assert.match(w.queries[0].text, /AND r\.source_table IN \(SELECT DISTINCT source_table FROM candidate_issues\)/);
  assert.ok(w.queries[0].values.includes(issueId));
});

test("T-F13/SQL-orphan: o banco exige um vínculo único antes de aplicar o alcance", async () => {
  const { repository, queries } = scopedRepository();
  await repository.list(tenantId, {}, queryScope);
  const { text } = queries[0];
  assert.match(text, /HAVING \(count\(DISTINCT r\.id\) = 1/);
  assert.match(text, /OR \(i\.issue_code = 'M05_E03' AND i\.source_table IN \('patio_split', 'itens_planilha_setor_split'\)\)\)\s+AND CASE count\(DISTINCT y\.yard_id\)/);
  assert.match(text, /WHEN 0 THEN bool_or\(r\.branch_id = ANY\([^)]+\)\)\s+WHEN 1 THEN bool_or\(y\.yard_id = ANY\([^)]+\)\)\s+ELSE FALSE/);
});

test("T-F13/SQL-hash: a consulta usa sistema, tabela e chave com o mesmo formato da carga", async () => {
  const { repository, queries } = scopedRepository();
  await repository.list(tenantId, {}, queryScope);
  assert.match(queries[0].text, /encode\(sha256\(convert_to\(r\.source_system \|\| chr\(10\) \|\| r\.source_table \|\| chr\(10\) \|\| r\.source_key, 'UTF8'\)\), 'hex'\)/);
  assert.match(queries[0].text, /r\.source_table = i\.source_table AND r\.key_ref = i\.source_key_ref/);
});

test("T-F13/SQL-summary: agregação usa a mesma seleção SQL, inclusive quando não há concessão", async () => {
  const w = scopedRepository();
  const scope = { access: resolveUserAccessScope([]), readableBranchIds: new Set<string>() };
  const result = await w.repository.listWithSummary(tenantId, {}, scope);
  assert.deepEqual(result, { data: [], summary: { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null } });
  assert.equal(w.transactions, 1);
  const [list, summary] = w.queries;
  assert.deepEqual(list.values, [tenantId, tenantId, [], []]);
  assert.deepEqual(summary.values, list.values);
  assert.match(summary.text, /FROM scoped_issues GROUP BY issue_code/);
  const summarySelection = summary.text.slice(0, summary.text.indexOf('SELECT issue_code AS'));
  const listSelection = list.text.slice(0, list.text.indexOf('SELECT * FROM scoped_issues'));
  assert.equal(summarySelection.trimEnd(), listSelection.trimEnd());
});
