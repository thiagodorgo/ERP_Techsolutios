import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { DEFAULT_ROLES, getRolePermissions, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportIssueCode } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { inspectM05PayoutSummary } from "../src/modules/legacy-import/reconciliation.service.js";

const m14 = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"] as const;
const reconcile = "payouts:reconcile";
const financial = ["M05_E01", "M05_E02", "M05_E03", "M05_E05", "M05_E06"] as const;

function fixture(tenantId: string, code: LegacyImportIssueCode, recordClass?: string) {
  const now = new Date();
  const issue = {
    id: randomUUID(), tenant_id: tenantId, import_batch_id: randomUUID(), source_table: "patios",
    source_key_ref: "synthetic", issue_code: code, severity: "review", state: "open", reason: "Pendente",
    resolution_note: null, resolved_by: null, resolved_at: null, created_by: null, updated_by: null,
    created_at: now, updated_at: now,
  };
  const original = structuredClone(issue);
  const audits: unknown[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async () => recordClass ? [{ id: randomUUID(), record_class: recordClass }] : [],
    legacyImportIssue: {
      findFirst: async () => issue,
      findFirstOrThrow: async () => issue,
      updateMany: async ({ data }: { data: object }) => {
        Object.assign(issue, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async (entry: unknown) => audits.push(entry) },
  };
  const repository = new PrismaLegacyImportIssueRepository({
    $transaction: async (run: (transaction: typeof tx) => unknown) => run(tx),
  } as never);
  const service = new LegacyImportIssuesService(
    repository,
    { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    { listYardBranches: async () => [] },
  );
  return {
    service, issue, audits,
    assertUnchanged() {
      assert.deepEqual(issue, original);
      assert.deepEqual(audits, []);
    },
  };
}

test("T-10: apenas finance e tenant_admin recebem a chave no catálogo", () => {
  assert.deepEqual(DEFAULT_ROLES.filter(role => getRolePermissions(role).includes(reconcile)).sort(), [
    "finance", "tenant_admin",
  ]);
});

test("T-10: rota M05 exige os dois portões e só fecha E02 com prova do acervo", async (t) => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["tenant_admin"] });
  let active: ReturnType<typeof fixture>;
  const app = createApp(new MemoryCoreSaasAdapter(core), {
    resolveLegacyImportIssuesService: async () => active.service,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/issues`;

  async function decide(code: LegacyImportIssueCode, permissions: readonly Permission[], state = "resolved", recordClass?: string) {
    active = fixture(tenant.id, code, recordClass);
    const response = await fetch(`${base}/${active.issue.id}/resolve`, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
        "x-role": "tenant_admin", "x-permissions": permissions.join(","),
      },
      body: JSON.stringify({ state, resolution_note: "Decisão sintética." }),
    });
    const body = await response.json() as { error?: { reason: string } };
    if (response.status !== 200) active.assertUnchanged();
    else {
      assert.equal(active.issue.state, state);
      assert.equal(active.audits.length, 1);
    }
    return { status: response.status, reason: body.error?.reason };
  }

  for (const code of financial) {
    for (const state of ["resolved", "accepted"]) {
      await t.test(`${code} ${state} sem payouts:reconcile → 403 sem escrita`, async () => {
        assert.deepEqual(await decide(code, m14, state), { status: 403, reason: "payouts_reconcile_required" });
      });
    }
    await t.test(`${code} com ambos os portões`, async () => {
      assert.deepEqual(await decide(code, [...m14, reconcile], "resolved", "test"), {
        status: 200, reason: undefined,
      });
    });
  }
  for (const recordClass of [undefined, "historical"]) {
    assert.deepEqual(await decide("M05_E02", [...m14, reconcile], "accepted", recordClass), {
      status: 409, reason: "test_recipient_archive_proof_required",
    });
  }
  assert.deepEqual(await decide("M05_E01", ["legacy_import:read", "legacy_import:read_holds", reconcile]), { status: 403, reason: "permission_required" });
  assert.deepEqual(await decide("M05_E04", m14), { status: 200, reason: undefined });
});

for (const role of ["super_admin", "platform_admin"] as const) {
  test(`T-10: ${role} não decide E01 mesmo com claims inconsistentes`, async () => {
    const tenantId = randomUUID();
    const current = fixture(tenantId, "M05_E01");
    await assert.rejects(current.service.resolve({
      tenantId, userId: randomUUID(), roles: [role], explicitPermissions: true, permissions: [...m14, reconcile],
    }, current.issue.id, { state: "resolved", resolutionNote: "Decisão sintética." }), {
      statusCode: 403, reason: "payouts_reconcile_required",
    });
    current.assertUnchanged();
  });
}

test("T-09: relatório por lote projeta apenas contadores e bloqueia diferença de uma linha", () => {
  const summary = {
    version: 1, rowsRead: 8, rowsArchived: 7, draftsCreated: 3,
    issuesByCode: { M05_E01: 1, M05_E02: 2, M05_E03: 3, M05_E04: 4, M05_E05: 5, M05_E06: 6 },
  };
  assert.deepEqual(inspectM05PayoutSummary({
    ...summary, payload: "privado", issuesByCode: { ...summary.issuesByCode, extra: "privado" },
  }), { summary, blocked: true });
  const balanced = { ...summary, rowsArchived: 8 };
  assert.deepEqual(inspectM05PayoutSummary(balanced), { summary: balanced, blocked: false });
});
