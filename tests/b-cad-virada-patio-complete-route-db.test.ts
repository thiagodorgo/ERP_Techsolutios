import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { ensurePermission } from "./helpers/db-permissions.js";

test("T-17/T-20 DB: POST complete grava cadastro, mapa e decisão juntos e preserva resolve genérico", async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "Executar com o PostgreSQL migrado do backend-postgres.");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { PrismaLegacyImportIssueRepository } = await import("../src/modules/legacy-import/legacy-import-issues-prisma.repository.js");
  const { LegacyImportIssuesService, legacyIssueKeyRef } = await import("../src/modules/legacy-import/legacy-import-issues.service.js");

  const db = createPrismaClient(databaseUrl);
  t.after(() => db.$disconnect());
  const slug = `complete-route-${randomUUID()}`;
  const { id: tenant_id } = await db.tenant.create({ data: { name: "Virada de pátios", slug } });
  const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenant_id, work);
  const sourceSystem = "teste-complete";
  const decisionAction = "legacy_import.issue.decided";
  const attemptAction = "legacy_import.issue.complete_after_decision";
  const where = { tenant_id };

  const runKey = await ensurePermission(db, "legacy_import:run");
  const granted = await Promise.all(["legacy_import:hold_resolve", "legacy_import:read", "legacy_import:read_holds", "yard:create"]
    .map((key) => ensurePermission(db, key)));

  const fixture = await inTenant(async (tx) => {
    const user = await tx.user.create({ data: { ...where, name: "Operador", email: `${slug}@example.invalid`, status: "active" } });
    const role = await tx.role.create({ data: { tenant_id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    await tx.userRoleAssignment.create({ data: { ...where, user_id: user.id, role_id: role.id } });
    await tx.rolePermission.createMany({ data: granted.map(({ id }) => ({ role_id: role.id, permission_id: id })) });
    await tx.userAccessScope.create({ data: {
      ...where, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
    } });
    const branch = await tx.branch.create({ data: { ...where, code: "F01", name: "Filial", kind: "FILIAL", status: "active" } });
    const group = await tx.yardGroup.create({ data: { ...where, name: "Grupo" } });
    const account = await tx.financialAccount.create({ data: { ...where, name: "Conta" } });
    const rollbackAccount = await tx.financialAccount.create({ data: { ...where, name: "Conta para rollback" } });
    const batch = await tx.legacyImportBatch.create({ data: {
      ...where, source_snapshot: slug, extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "archive",
    } });

    async function hold(key: string, issueCode: string) {
      const archive = await tx.historicalRecord.create({ data: {
        ...where, import_batch_id: batch.id, branch_id: branch.id, source_system: sourceSystem,
        source_table: "patios", source_key: key, record_class: "historical", period_state: "open",
        payload_schema_version: "patios@1",
        payload: { pa_id: key, pa_empresa: "10", pa_descricao: `Pátio ${key}`, pa_apagado: "S", pa_email: "original@example.invalid" },
      } });
      const issue = await tx.legacyImportIssue.create({ data: {
        ...where, import_batch_id: batch.id, source_table: "patios", source_key_ref: legacyIssueKeyRef(sourceSystem, "patios", key),
        issue_code: issueCode, severity: "review", reason: "Falta o campo address.",
      } });
      return { archive, issue };
    }

    return {
      user, role, branch, group, account, rollbackAccount, batch,
      valid: await hold("007", "hold_missing_criteria"),
      rollback: await hold("008", "hold_missing_criteria"),
      decided: await hold("009", "hold_missing_criteria"),
      generic: await hold("010", "DATE_IMPOSSIBLE"),
    };
  });
  const failedIssueId = fixture.rollback.issue.id;
  let finalWriteAttempted = false;
  const databaseWithAuditFailure = db.$extends({
    query: { auditLog: { create({ args, query }) {
      if (args.data.entity_id !== failedIssueId || args.data.action !== decisionAction) return query(args);
      finalWriteAttempted = true;
      // Exercita erro do banco no último ato da transação, pela FK de organização da auditoria.
      return query({ ...args, data: { ...args.data, tenant_id: randomUUID() } });
    } } },
  });
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveLegacyImportIssuesService: async () => new LegacyImportIssuesService(
      new PrismaLegacyImportIssueRepository(databaseWithAuditFailure as unknown as typeof db),
      new RlsUserAccessScopeRepository(db),
      new RlsYardBranchReader(db),
    ),
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const token = await signAccessToken({ user_id: fixture.user.id, tenant_id, email: fixture.user.email, roles: ["tenant_admin"] });
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/legacy-import/${path}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const answers = {
    address: "Rua fornecida", yard_group_id: fixture.group.id, financial_account_id: fixture.account.id,
    city_ibge_code: "3550308", zip_code: "01001-000", timezone: "America/Sao_Paulo",
  };
  const complete = (id: string, responseFields: Record<string, unknown> = answers) => post(`holds/${id}/complete`, { answers: responseFields });
  const genericResolve = (id: string) => post(`issues/${id}/resolve`, { state: "accepted", resolution_note: "Decisão manual" });
  const issueState = (id: string) => inTenant((tx) => tx.legacyImportIssue.findFirstOrThrow({ where: { ...where, id } }));

  const id = fixture.valid.issue.id;
  const forbidden = await complete(id);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error.reason, "permission_required");
  assert.deepEqual(await issueState(id), fixture.valid.issue);

  await inTenant((tx) => tx.rolePermission.create({ data: { role_id: fixture.role.id, permission_id: runKey.id } }));
  const invalid = await complete(id, { ...answers, timezone: undefined });
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));
  assert.equal(invalid.body.error.field, "timezone");
  assert.deepEqual(await issueState(id), fixture.valid.issue);
  await inTenant(async (tx) => {
    assert.equal(await tx.yard.count({ where }), 0);
    assert.equal(await tx.legacyRecordMap.count({ where }), 0);
  });

  const created = await complete(id);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const { yardId } = created.body.data;
  assert.equal(typeof yardId, "string");
  assert.deepEqual(created.body, { data: { yardId } });
  const originalDecision = await issueState(id);
  assert.deepEqual(await complete(id), created);
  assert.deepEqual(await issueState(id), originalDecision);
  assert.equal(originalDecision.state, "resolved");
  assert.equal(originalDecision.resolved_by, fixture.user.id);
  assert.ok(originalDecision.resolved_at);
  await inTenant(async (tx) => {
    const yard = await tx.yard.findFirstOrThrow({ where: { ...where, id: yardId } });
    assert.equal(yard.name, "Pátio 007");
    assert.equal(yard.active, false);
    assert.equal(yard.address, answers.address);
    assert.equal(yard.branch_id, fixture.branch.id);
    assert.equal(yard.yard_group_id, fixture.group.id);
    assert.equal(yard.financial_account_id, fixture.account.id);
    assert.equal(await tx.yard.count({ where }), 1);
    assert.deepEqual(await tx.legacyRecordMap.findMany({
      where, select: { source_system: true, source_table: true, source_key: true, target_model: true, target_id: true, relation_type: true, import_batch_id: true },
    }), [{
      source_system: sourceSystem, source_table: "patios", source_key: "007", target_model: "Yard",
      target_id: yardId, relation_type: "1:1", import_batch_id: fixture.batch.id,
    }]);
    assert.deepEqual(await tx.historicalRecord.findFirst({ where: { ...where, id: fixture.valid.archive.id } }), fixture.valid.archive);
    const auditWhere = { ...where, entity_id: id, actor_user_id: fixture.user.id };
    assert.equal(await tx.auditLog.count({ where: { ...auditWhere, action: decisionAction } }), 1);
    assert.equal(await tx.auditLog.count({ where: { ...auditWhere, action: attemptAction } }), 1);
  });

  const auditCountBeforeFailure = await inTenant((tx) => tx.auditLog.count({ where }));
  const failed = await complete(failedIssueId, { ...answers, financial_account_id: fixture.rollbackAccount.id });
  assert.equal(finalWriteAttempted, true);
  assert.ok(failed.status >= 400, JSON.stringify(failed.body));
  assert.deepEqual(await issueState(failedIssueId), fixture.rollback.issue);
  await inTenant(async (tx) => {
    assert.equal(await tx.yard.count({ where }), 1);
    assert.equal(await tx.legacyRecordMap.count({ where }), 1);
    assert.equal(await tx.auditLog.count({ where }), auditCountBeforeFailure);
  });

  const decidedId = fixture.decided.issue.id;
  assert.equal((await genericResolve(decidedId)).status, 200);
  const manualDecision = await issueState(decidedId);
  assert.equal((await complete(decidedId)).status, 409);
  assert.deepEqual(await issueState(decidedId), manualDecision);
  await inTenant(async (tx) => {
    assert.equal(await tx.yard.count({ where }), 1);
    assert.equal(await tx.auditLog.count({ where: { ...where, entity_id: decidedId, action: attemptAction } }), 1);
  });
  const genericId = fixture.generic.issue.id;
  assert.equal((await complete(genericId)).status, 404);
  assert.equal((await genericResolve(genericId)).status, 200);
  assert.equal((await issueState(genericId)).resolution_note, "Decisão manual");
});
