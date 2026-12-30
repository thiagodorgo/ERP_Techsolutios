import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { completeLegacyYardInTransaction } from "../src/modules/legacy-import/legacy-import-yard-completion-prisma.js";

const actor: AuthenticatedActor = {
  tenantId: randomUUID(),
  userId: randomUUID(),
  roles: ["tenant_admin"],
  permissions: ["legacy_import:run", "legacy_import:hold_resolve", "yard:create"],
  explicitPermissions: false,
};
const scope = { organizationWide: true };
const issueId = randomUUID();
const batchId = randomUUID();
const yardId = randomUUID();
const sourceKeyRef = legacyIssueKeyRef("legado", "patios", "007");

function setup(state = "open", initialMaps: Array<{ yard_id: string | null }> = []) {
  const calls: string[] = [];
  const audit: Prisma.AuditLogUncheckedCreateInput[] = [];
  const changes: Prisma.LegacyImportIssueUpdateManyMutationInput[] = [];
  const maps = [...initialMaps];
  const tx = {
    legacyImportIssue: {
      async findFirst() {
        calls.push("wait");
        return { import_batch_id: batchId, source_key_ref: sourceKeyRef };
      },
      async updateMany(args: { data: Prisma.LegacyImportIssueUpdateManyMutationInput }) {
        calls.push("decide");
        changes.push(args.data);
        return { count: 1 };
      },
    },
    async $executeRaw() { calls.push("origin lock"); },
    async $queryRaw(query: TemplateStringsArray) {
      if (query.join("").includes("FROM legacy_import_issues")) {
        calls.push("decision lock");
        return [{ state }];
      }
      calls.push("map");
      return [...maps];
    },
    auditLog: {
      async create(args: { data: Prisma.AuditLogUncheckedCreateInput }) {
        calls.push("audit");
        audit.push(args.data);
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, calls, audit, changes, maps };
}

test("T-17: espera aberta resolve somente depois de conferir o cadastro mapeado", async () => {
  const { tx, calls, audit, changes, maps } = setup();
  const result = await completeLegacyYardInTransaction(tx, { actor, issueId, scope }, async (writer, origin) => {
    assert.equal(writer, tx);
    assert.deepEqual(origin, {
      tenantId: actor.tenantId, actorUserId: actor.userId, importBatchId: batchId, sourceKeyRef,
    });
    calls.push("create");
    maps.push({ yard_id: yardId });
  });
  assert.deepEqual(result, { kind: "completed", yardId });
  assert.deepEqual(calls, ["wait", "origin lock", "decision lock", "map", "create", "map", "decide", "audit"]);
  assert.equal(changes.length, 1);
  const decision = changes[0]!;
  assert.equal(decision.state, "resolved");
  assert.equal(decision.resolution_note, "Critérios completados e cadastro de pátio conferido.");
  assert.equal(decision.resolved_by, actor.userId);
  assert.equal(decision.updated_by, actor.userId);
  assert.ok(decision.resolved_at instanceof Date);
  assert.equal(audit[0]?.action, "legacy_import.issue.decided");
});

test("T-17: decisão humana sem mapa registra tentativa e não informa cadastro", async () => {
  const { tx, calls, audit, changes } = setup("accepted");
  const result = await completeLegacyYardInTransaction(tx, { actor, issueId, scope }, async () => {
    calls.push("create");
  });
  assert.deepEqual(result, { kind: "already_decided", yardId: null });
  assert.deepEqual(changes, []);
  assert.equal(calls.includes("create"), false);
  assert.deepEqual(audit, [{
    tenant_id: actor.tenantId, actor_user_id: actor.userId,
    action: "legacy_import.issue.complete_after_decision", entity: "legacy_import_issue", entity_id: issueId,
    metadata: { issue_code: "hold_missing_criteria", state: "accepted" },
  }]);
});

test("T-17: repetição usa o mesmo pátio e só acrescenta histórico", async () => {
  const { tx, calls, audit, changes } = setup("resolved", [{ yard_id: yardId }]);
  const result = await completeLegacyYardInTransaction(tx, { actor, issueId, scope }, async () => {
    calls.push("create");
  });
  assert.deepEqual(result, { kind: "already_decided", yardId });
  assert.deepEqual(changes, []);
  assert.equal(calls.includes("create"), false);
  assert.deepEqual(audit[0]?.metadata, { issue_code: "hold_missing_criteria", state: "resolved" });
});

test("T-17: mapa órfão, ambíguo ou ausente após a criação não fecha a espera", async () => {
  for (const maps of [[], [{ yard_id: null }], [{ yard_id: yardId }, { yard_id: randomUUID() }]]) {
    const state = setup("open", maps);
    await assert.rejects(completeLegacyYardInTransaction(state.tx, { actor, issueId, scope }, async () => {
      state.calls.push("create");
    }), { statusCode: 409, reason: "legacy_import_yard_destination_unavailable" });
    assert.equal(state.calls.includes("create"), maps.length === 0);
    assert.deepEqual(state.changes, []);
    assert.deepEqual(state.audit, []);
  }
});

test("CA-F10-6: complete exige o par de execução do papel, hold_resolve e seleção da organização", async () => {
  const platform: AuthenticatedActor = {
    ...actor, roles: ["platform_admin"], permissions: ["platform:legacy-import:run", "legacy_import:hold_resolve", "yard:create"],
  };
  const denied: Array<{ actor: AuthenticatedActor; scope: typeof scope }> = [
    { actor: { ...actor, permissions: ["legacy_import:run", "legacy_import:hold_resolve"] }, scope },
    { actor: { ...actor, permissions: ["legacy_import:run", "yard:create"] }, scope },
    { actor: { ...actor, permissions: ["legacy_import:hold_resolve", "yard:create"] }, scope },
    { actor: { ...actor, roles: ["finance"] }, scope },
    { actor: { ...platform, permissions: actor.permissions }, scope },
    { actor: { ...platform, tenantId: "platform" }, scope },
    { actor, scope: { organizationWide: false } },
  ];
  const { tx, calls } = setup("open", [{ yard_id: yardId }]);
  for (const candidate of denied) {
    await assert.rejects(completeLegacyYardInTransaction(tx, { ...candidate, issueId }, async () => {
      calls.push("create");
    }), { statusCode: 403, reason: "legacy_import_yard_complete_forbidden" });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await completeLegacyYardInTransaction(tx, { actor: platform, scope, issueId }, async () => {
    calls.push("create");
  }), { kind: "completed", yardId });
  assert.equal(calls.includes("create"), false);
});
