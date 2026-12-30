import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { LegacyImportIssuesController } from "../src/modules/legacy-import/legacy-import-issues.controller.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportIssueCode } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import type { LegacyImportIssueRepository, ResolveLegacyImportIssueInput } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { LegacyImportIssueRepositoryError } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

const orgScope = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
const yardBranches = { listYardBranches: async () => [] };

test("B-LEG-M14-06 HTTP: lista exige as duas chaves e não expõe payload nem chave original", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["finance"] });
  const service = new LegacyImportIssuesService(new RouteIssueRepository(tenant.id), orgScope, yardBranches);
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyImportIssuesService: async () => service });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": "finance",
    "x-permissions": "legacy_import:read,legacy_import:read_holds",
  };
  try {
    const response = await fetch(`${base}/api/v1/legacy-import/issues`, { headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.summary, { total: 1, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 1 }], unidentifiedVehicles: 0, lastLoad: null });
    assert.equal(body.data.length, 1);
    const filtered = await fetch(`${base}/api/v1/legacy-import/issues?issue_code=TEST_ROW`, { headers });
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json();
    assert.deepEqual(filteredBody.data, []);
    assert.deepEqual(filteredBody.summary, { total: 0, byCode: [], unidentifiedVehicles: 0, lastLoad: null });
    const scoped = await fetch(`${base}/api/v1/legacy-import/issues?origin=others&situation=review`, { headers });
    assert.equal(scoped.status, 200);
    const review = await scoped.json();
    assert.equal(review.data.length, 1);
    assert.deepEqual(review.view, { total: 1, open: 1, blocking: 0, review: 1, decided: 0 });
    const yards = await fetch(`${base}/api/v1/legacy-import/issues?origin=patios`, { headers });
    const empty = await yards.json();
    assert.deepEqual(empty.data, []);
    assert.equal(empty.view.total, 0);
    const blocked = await fetch(`${base}/api/v1/legacy-import/issues?origin=others&situation=blocking`, { headers });
    const blocking = await blocked.json();
    assert.deepEqual(blocking.data, []);
    assert.equal(blocking.view.total, 0);
    assert.equal(blocking.view.review, 1);
    const invalid = await fetch(`${base}/api/v1/legacy-import/issues?origin=invalid`, { headers });
    assert.equal(invalid.status, 400);
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(serialized, /opaque-reference|sourceKeyRef/);
    for (const forbidden of ["payload", "source_key\"", "tenant_id", "base64", "storage_key"]) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }
    const onlyRead = await fetch(`${base}/api/v1/legacy-import/issues`, {
      headers: { ...headers, "x-permissions": "legacy_import:read" },
    });
    assert.equal(onlyRead.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("EM-1130 T-22 (f) HTTP: M05_E07 sem payouts:reconcile dá 403 e não grava; outro código segue", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["tenant_admin"] });
  const headers = {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": "tenant_admin",
    // Ator com autorização M14 e sem a permissão de conciliação de repasse.
    "x-permissions": "legacy_import:read,legacy_import:hold_resolve,legacy_import:read_holds",
    "content-type": "application/json",
  };
  const body = JSON.stringify({ state: "resolved", resolution_note: "Perfil de repasse conferido." });

  const gated = new RouteIssueRepository(tenant.id, "M05_E07");
  const gatedServer = await startIssueApp(core, gated);
  try {
    const response = await fetch(`${gatedServer.base}/api/v1/legacy-import/issues/${randomUUID()}/resolve`, {
      method: "POST", headers, body,
    });
    assert.equal(response.status, 403);
    const payload = await response.json();
    assert.equal(payload.error.reason, "payouts_reconcile_required");
    assert.equal(gated.writes, 0);
  } finally {
    await gatedServer.close();
  }

  const plain = new RouteIssueRepository(tenant.id, "DATE_IMPOSSIBLE");
  const plainServer = await startIssueApp(core, plain);
  try {
    const response = await fetch(`${plainServer.base}/api/v1/legacy-import/issues/${randomUUID()}/resolve`, {
      method: "POST", headers, body,
    });
    assert.equal(response.status, 200);
    assert.equal(plain.writes, 1);
  } finally {
    await plainServer.close();
  }
});

async function startIssueApp(core: CoreSaasRegistry, repository: LegacyImportIssueRepository) {
  const { createApp } = await import("../src/app.js");
  const service = new LegacyImportIssuesService(repository, orgScope, yardBranches);
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyImportIssuesService: async () => service });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

for (const code of ["M05_E01", "M05_E02", "M05_E03", "M05_E05", "M05_E06"] as const) {
  test(`T-REP-F3-GATE HTTP ${code}: sem conciliação não decide`, async () => {
    await exercisePayoutDecision(code, false, 403);
  });
}

test("T-REP-F3-GATE HTTP E01 com conciliação não consulta perfil", async () => {
  await exercisePayoutDecision("M05_E01", true, 200);
});

for (const state of ["resolved", "accepted"] as const) {
  test(`T-05 HTTP E02 ${state} permanece aberta sem prova do acervo`, async () => {
    await exercisePayoutDecision("M05_E02", true, 409, state);
  });
}

test("T-REP-F3-GATE HTTP E07 com perfil inválido recusa", async () => {
  await exercisePayoutDecision("M05_E07", true, 409);
});

test("T-REP-F3-GATE HTTP código comum usa apenas gate genérico", async () => {
  await exercisePayoutDecision("DATE_IMPOSSIBLE", false, 200);
});

async function exercisePayoutDecision(code: LegacyImportIssueCode, reconcile: boolean, expected: number, state: "resolved" | "accepted" = "resolved") {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["tenant_admin"] });
  const now = new Date();
  const issue = { id: randomUUID(), tenant_id: tenant.id, import_batch_id: randomUUID(), source_table: "patios", source_key_ref: "synthetic", issue_code: code, severity: "review", state: "open", reason: "Pendente", resolution_note: null, resolved_by: null, resolved_at: null, created_by: null, updated_by: null, created_at: now, updated_at: now };
  const original = structuredClone(issue);
  let audits = 0;
  let profileQueries = 0;
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => { profileQueries++; return profileQueries === 1 ? [{ yard_id: randomUUID() }] : []; },
    legacyImportIssue: {
      findFirst: async () => issue,
      findFirstOrThrow: async () => issue,
      updateMany: async ({ data }: { data: object }) => { Object.assign(issue, data); return { count: 1 }; },
    },
    auditLog: { create: async () => { audits++; } },
  };
  const repository = new PrismaLegacyImportIssueRepository({ $transaction: async (fn: (value: typeof tx) => unknown) => fn(tx) } as never);
  const server = await startIssueApp(core, repository);
  try {
    const response = await fetch(`${server.base}/api/v1/legacy-import/issues/${issue.id}/resolve`, {
      method: "POST",
      headers: { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin", "x-permissions": `legacy_import:read,legacy_import:hold_resolve,legacy_import:read_holds${reconcile ? ",payouts:reconcile" : ""}`, "content-type": "application/json" },
      body: JSON.stringify({ state, resolution_note: "Decisão sintética." }),
    });
    assert.equal(response.status, expected, code);
    if (expected !== 200) {
      const payload = await response.json();
      assert.equal(payload.error.reason, code === "M05_E07" ? "payout_profile_missing" : code === "M05_E02" && reconcile ? "test_recipient_archive_proof_required" : "payouts_reconcile_required");
      assert.deepEqual(issue, original);
      assert.equal(audits, 0);
    } else {
      assert.equal(issue.state, "resolved");
      assert.equal(audits, 1);
    }
    assert.equal(profileQueries, code === "M05_E07" ? 2 : Number(code === "M05_E02" && reconcile));
  } finally {
    await server.close();
  }
}

class RouteIssueRepository implements LegacyImportIssueRepository {
  writes = 0;
  private readonly batchId = randomUUID();
  constructor(
    private readonly tenantId: string,
    private readonly issueCode: LegacyImportIssueCode = "DATE_IMPOSSIBLE",
  ) {}
  async list(tenantId: string, filters: import("../src/modules/legacy-import/legacy-import-issues.repository.js").LegacyImportIssueListFilters = {}) {
    assert.equal(tenantId, this.tenantId);
    const now = new Date();
    if ((filters.batchId && filters.batchId !== this.batchId) || (filters.issueCode && filters.issueCode !== this.issueCode) || (filters.state && filters.state !== "open")) return [];
    return [{
      id: randomUUID(), tenant_id: tenantId, import_batch_id: this.batchId, source_table: "veiculos",
      source_key_ref: "opaque-reference", issue_code: this.issueCode, severity: "review", state: "open",
      reason: "Data inválida preservada para decisão humana.", resolution_note: null, resolved_by: null,
      resolved_at: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
    }];
  }
  async summary(tenantId: string, filters: import("../src/modules/legacy-import/legacy-import-issues.repository.js").LegacyImportIssueListFilters) {
    const issues = await this.list(tenantId, filters);
    const selected = issues.filter((issue: { import_batch_id: string; issue_code: string; state: string }) =>
      (!filters.batchId || issue.import_batch_id === filters.batchId) &&
      (!filters.issueCode || issue.issue_code === filters.issueCode) &&
      (!filters.state || issue.state === filters.state));
    return { total: selected.length, byCode: selected.length ? [{ issueCode: this.issueCode, count: selected.length }] : [], unidentifiedVehicles: 0, lastLoad: null };
  }
  async listWithSummary(tenantId: string, filters: import("../src/modules/legacy-import/legacy-import-issues.repository.js").LegacyImportIssueListFilters) {
    return { data: await this.list(tenantId, filters), summary: await this.summary(tenantId, filters) };
  }
  async countOpenBlockingIssues() { return 0; }
  async resolveIssue(tenantId: string, issueId: string, input: ResolveLegacyImportIssueInput) {
    assert.equal(tenantId, this.tenantId);
    if (this.issueCode === "M05_E07" && !input.canReconcilePayouts) {
      throw new LegacyImportIssueRepositoryError("payouts_reconcile_required");
    }
    this.writes += 1;
    const now = new Date();
    return {
      id: issueId, tenant_id: tenantId, import_batch_id: randomUUID(), source_table: "veiculos",
      source_key_ref: "opaque-reference", issue_code: this.issueCode, severity: "review", state: input.state,
      reason: "Data inválida preservada para decisão humana.", resolution_note: input.resolutionNote,
      resolved_by: input.actorUserId, resolved_at: now, created_by: null, updated_by: input.actorUserId,
      created_at: now, updated_at: now,
    } as never;
  }
}

test("F5: a resposta da lista oferece resumo de contagens", async () => {
  const service = new LegacyImportIssuesService(new RouteIssueRepository("tenant-synthetic"), orgScope, yardBranches);
  const actor = { tenantId: "tenant-synthetic", userId: "user-synthetic", permissions: ["legacy_import:read", "legacy_import:read_holds"] } as never;
  const controller = new LegacyImportIssuesController(async () => service);
  const result = await controller.list({ tenantContext: actor, query: {} } as never);
  assert.ok("summary" in result, "resumo ausente");
});
