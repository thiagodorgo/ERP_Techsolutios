import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { env } from "../src/config/env.js";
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
      findFirst: async () => ({ ...issue }),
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

test("T-12: decisão M05 preserva a allowlist do DTO, do log HTTP, da auditoria e do erro", async (t) => {
  const logs: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, "write", (...args: Parameters<typeof write>) => {
    const line = String(args[0]);
    if (!line.startsWith('{"level":')) return write(...args);
    logs.push(line);
    return true;
  });
  const previousLevel = env.LOG_LEVEL;
  env.LOG_LEVEL = "info";
  t.after(() => { env.LOG_LEVEL = previousLevel; });
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({
    tenantId: tenant.id, name: "Operador sintético", email: "t12@example.invalid", roles: ["tenant_admin"],
  });
  const current = fixture(tenant.id, "M05_E01");
  const privateFields = {
    source_key_ref: "origem-interna-t12",
    amount: "7843.21",
    bank_account: "conta-antiga-t12",
    storage_path: "/acervo-privado/t12",
    url: "https://acervo.example.invalid/t12",
    token: "token-sintetico-t12",
    base64: "bTA1LXByaXZhZG8tMTI=",
  };
  Object.assign(current.issue, privateFields);
  const app = createApp(new MemoryCoreSaasAdapter(core), {
    resolveLegacyImportIssuesService: async () => current.service,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const route = `/api/v1/legacy-import/issues/${current.issue.id}/resolve`;
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`;

  async function decide(permissions: readonly Permission[]) {
    return fetch(`${endpoint}?trace=${privateFields.token}`, {
      method: "POST",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
        "x-role": "tenant_admin", "x-permissions": permissions.join(","),
      },
      body: JSON.stringify({ state: "resolved", resolution_note: "Revisão sintética." }),
    });
  }

  const denied = await decide(m14);
  assert.equal(denied.status, 403);
  const error = await denied.json();
  assert.equal(error.error.reason, "payouts_reconcile_required");
  assert.deepEqual(Object.keys(error.error).sort(), ["code", "message", "reason"]);
  assert.equal(current.issue.state, "open");
  assert.deepEqual(current.audits, []);

  const decided = await decide([...m14, reconcile]);
  assert.equal(decided.status, 200);
  const { data } = await decided.json();
  assert.equal(data.issueCode, "M05_E01");
  assert.equal(data.state, "resolved");
  assert.equal(current.audits.length, 1);
  const audit = current.audits[0] as { data: { action: string; entity_id: string; metadata: unknown } };
  assert.equal(audit.data.action, "legacy_import.issue.decided");
  assert.equal(audit.data.entity_id, current.issue.id);
  assert.deepEqual(audit.data.metadata, { issue_code: "M05_E01", previous_state: "open", next_state: "resolved" });

  const requestLogs = logs.flatMap(line => line.trim().split("\n")).map(line => JSON.parse(line))
    .filter(entry => entry.req?.path === route);
  assert.deepEqual(requestLogs.map(entry => entry.res?.statusCode), [403, 200]);
  for (const entry of requestLogs) {
    assert.deepEqual([Object.keys(entry).sort(), Object.keys(entry.req).sort(), Object.keys(entry.res).sort()], [
      ["hostname", "level", "msg", "pid", "req", "res", "responseTime", "time"], ["method", "path"], ["statusCode"],
    ]);
  }
  for (const [surface, output] of Object.entries({ data, error, audit, logs })) {
    for (const [field, value] of Object.entries(privateFields)) {
      assert.ok(!JSON.stringify(output).includes(value), `${surface} expôs ${field}`);
    }
  }
  assert.deepEqual(Object.keys(data).sort(), [
    "archiveRecordId", "createdAt", "id", "importBatchId", "issueCode", "reason",
    "resolutionNote", "resolvedAt", "resolvedBy", "severity", "sourceTable", "state",
  ]);
});

test("T-11: organização, autor e alçada enviados no corpo não mudam quem decide nem onde", async (t) => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const [own, foreign] = ["A", "B"].map((name) => core.createTenant({ name: `Organização sintética ${name}`, modules: [] }));
  const user = core.createUser({ tenantId: own!.id, name: "Usuário sintético", email: "t11@example.invalid", roles: ["tenant_admin"] });
  const current = fixture(own!.id, "M05_E01");
  const calls: Parameters<LegacyImportIssuesService["resolve"]>[] = [];
  const resolve = current.service.resolve.bind(current.service);
  current.service.resolve = (...args) => { calls.push(args); return resolve(...args); };
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyImportIssuesService: async () => current.service });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(done => server.once("listening", done));
  t.after(() => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/issues/${current.issue.id}/resolve`;
  const decide = (permissions: readonly Permission[]) => fetch(`${url}?tenant_id=${foreign!.id}`, {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-tenant-id": own!.id, "x-user-id": user.id,
      "x-role": "tenant_admin", "x-permissions": permissions.join(","),
    },
    body: JSON.stringify({
      state: "resolved", resolution_note: "Decisão sintética.", tenant_id: foreign!.id, tenantId: foreign!.id,
      actorUserId: "outro-usuario", canReconcilePayouts: true,
    }),
  });

  assert.equal((await decide(m14)).status, 403);
  current.assertUnchanged();
  assert.equal((await decide([...m14, reconcile])).status, 200);
  assert.equal(calls.length, 2);
  for (const [actor, issueId, input] of calls) {
    assert.deepEqual([actor.tenantId, actor.userId, issueId], [own!.id, user.id, current.issue.id]);
    assert.deepEqual(input, { state: "resolved", resolutionNote: "Decisão sintética." });
  }
  const [audit] = current.audits as { data: { tenant_id: string; actor_user_id: string } }[];
  assert.deepEqual([audit?.data.tenant_id, audit?.data.actor_user_id], [own!.id, user.id]);
});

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
  assert.deepEqual(inspectM05PayoutSummary(undefined), { summary: undefined, blocked: false });
  assert.deepEqual(inspectM05PayoutSummary({ ...balanced, rowsArchived: null }), { summary: undefined, blocked: true });
});
