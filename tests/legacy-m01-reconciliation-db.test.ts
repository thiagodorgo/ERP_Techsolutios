import "./fixtures/legacy-m01/prisma-mode.js";
import assert from "node:assert/strict";
import test from "node:test";

import { withTenantRls } from "../src/database/rls.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { entrar, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { reconcile } from "./fixtures/legacy-m01/reconcile.js";
import { sentinels } from "./fixtures/legacy-m01/rows.js";
import { createWorld, prepareLoad, readLoad, type Organization } from "./fixtures/legacy-m01/world.js";

test("legacy-m01-reconciliation-db: T-07 dupla execução e divergência de origem", async (t) => {
  const { h, a, b } = await createWorld(t);
  const input = await prepareLoad(h, a, b);
  await input.archive();
  const first = await input.run();
  const saved = await readLoad(h, a);
  const { report } = reconcile(a, input, saved);
  // B-LEG-M06-08: a venda importada do veículo 8 grava um evento de custódia (SALE); cobrança e saída externa seguem em zero.
  assert.deepEqual([saved.custody, saved.charges, saved.outbox], [1, 0, 0]);
  const repeated = await input.run();
  const after = await readLoad(h, a);
  assert.equal(repeated.id, first.id);
  assert.deepEqual([repeated.rows_read, repeated.rows_written, repeated.rows_held, repeated.rows_skipped_structure_only],
    [first.rows_read, first.rows_written, first.rows_held, first.rows_skipped_structure_only]);
  assert.deepEqual(after, saved);
  assert.deepEqual(reconcile(a, input, after).report, report);

  const changed = { ...input.rows[0]!, ve_veic_placa: "XYZ9A87" };
  await assert.rejects(input.archive([changed], false), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /source_record_changed:veiculos:[0-9a-f]{64}$/);
    assert.doesNotMatch(error.message, /XYZ9A87/);
    return true;
  });
  assert.deepEqual(await readLoad(h, a), saved);
  const batch = await h.admin.legacyImportBatch.findUniqueOrThrow({ where: { id: a.batchId } });
  assert.deepEqual(batch, repeated);
});

const permissions = [
  "legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve",
  "legacy_import:read_reconciliation", "impound:read",
] as const;

async function login(h: SessaoRealHarness, org: Organization, key: Role, yardId?: string) {
  const { tenantId } = org;
  const user = key === "tenant_admin" ? org : await novoUsuario(h, tenantId, key, key);
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key } });
  const catalog: readonly string[] = ROLE_PERMISSIONS[key];
  for (const permission of permissions.filter((item) => catalog.includes(item))) {
    const { id } = await ensurePermission(h.admin, permission);
    await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: id } });
  }
  if (key !== "tenant_admin") {
    await h.admin.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: user.userId, scope_type: yardId ? "YARD" : "ORGANIZATION",
      yard_id: yardId, created_by: user.userId, updated_by: user.userId,
    } });
  }
  const session = await entrar(h, { tenantId, email: user.email, password: user.password });
  return { ...user, session, headers: portador(session.accessToken) };
}

test("legacy-m01-reconciliation-db: T-08 RBAC e RLS pela sessão real", async (t) => {
  const { h, a, b, c } = await createWorld(t);
  const service = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(h.client));
  async function load(org: Organization, foreign: Organization) {
    const input = await prepareLoad(h, org, foreign);
    await input.archive();
    await input.run();
    const saved = await readLoad(h, org);
    const { keySnapshot, report } = reconcile(org, input, saved);
    const stored = await service.generate(org.tenantId, org.userId, keySnapshot);
    assert.deepEqual(stored, report.keys);
    const issue = saved.issues.find((row) => row.reason === "patio_nao_mapeado");
    const active = saved.processes.find((row) => row.status === "ACTIVE_CUSTODY");
    const closed = saved.processes.find((row) => row.status === "CLOSED");
    assert.ok(issue);
    assert.ok(active);
    assert.ok(closed);
    return { issue, active, closed, report };
  }
  const first = await load(a, b);
  const second = await load(b, c);
  const admin = await login(h, a, "tenant_admin");
  const finance = await login(h, a, "finance");
  const operator = await login(h, a, "operator", a.yards.get("P1")!);
  const superAdmin = await login(h, b, "super_admin");
  const third = await login(h, c, "tenant_admin");

  const get = (headers: Record<string, string>, path: string) =>
    requestJson(h.baseUrl, `/api/v1/${path}`, { headers });
  const reportPath = (org: Organization) => `legacy-import/batches/${org.batchId}/reconciliation`;
  const listPath = "legacy-import/issues";
  const resolve = (headers: Record<string, string>) => requestJson(h.baseUrl,
    `/api/v1/${listPath}/${first.issue.id}/resolve`, {
      headers, method: "POST", body: { state: "resolved", resolution_note: "Conferência da fixture" },
    });
  const ownIssue = () => h.admin.legacyImportIssue.findUniqueOrThrow({ where: { id: first.issue.id } });
  const audit = () => h.admin.auditLog.findMany({ where: {
    tenant_id: a.tenantId, action: "legacy_import.issue.decided", entity_id: first.issue.id,
  } });

  await t.test("T-08: RLS e relatório agregado da própria organização", async () => {
    const rows = await withTenantRls(h.client, a.tenantId, (tx) =>
      tx.legacyReconciliationResult.findMany({ select: { tenant_id: true, import_batch_id: true } }));
    assert.deepEqual(rows, Array.from({ length: 5 }, () => ({ tenant_id: a.tenantId, import_batch_id: a.batchId })));
    const own = await get(admin.headers, reportPath(a));
    assert.equal(own.status, 200);
    const data = own.body.data as { batchId: string; status: string; integritySha256: string; dimensions: Record<string, unknown> };
    assert.equal(data.batchId, a.batchId);
    assert.equal(data.status, "ready");
    assert.equal(data.integritySha256, first.report.keys.integritySha256);
    assert.deepEqual(data.dimensions.counts, { data: first.report.keys.counts, blockers: [] });
    for (const value of [...sentinels, "Comprador fictício", "Proprietário fictício", "52998224725", "payload"]) {
      assert.equal(JSON.stringify(own.body).includes(value), false);
    }
    assert.equal((await get(finance.headers, reportPath(a))).status, 200);
    assert.equal((await get(third.headers, reportPath(a))).status, 404);
  });

  await t.test("M01-12b: finance sem hold_resolve recebe 403", async () => {
    const list = await get(finance.headers, listPath);
    assert.equal(list.status, 200);
    assert.ok((list.body.data as { id: string }[]).some(({ id }) => id === first.issue.id));
    const denied = await resolve(finance.headers);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error?.reason, "permission_required");
    assert.deepEqual(await ownIssue(), first.issue);
    assert.deepEqual(await audit(), []);
  });

  await t.test("M01-12b: admins de outra organização não leem o lote de A", async (subtest) => {
    const own = await get(superAdmin.headers, reportPath(b));
    assert.equal(own.status, 200);
    assert.equal((own.body.data as { batchId: string }).batchId, b.batchId);
    const other = await get(superAdmin.headers, reportPath(a));
    assert.equal(other.status, 404);
    assert.equal(other.body.error?.reason, "reconciliation_not_found");
    const list = await get(superAdmin.headers, listPath);
    assert.equal(list.status, 200);
    const issues = list.body.data as { id: string; importBatchId: string }[];
    assert.ok(issues.some(({ id }) => id === second.issue.id));
    assert.ok(issues.every(({ importBatchId }) => importBatchId === b.batchId));
    const filtered = await get(superAdmin.headers, `${listPath}?batch_id=${a.batchId}`);
    assert.equal(filtered.status, 200);
    assert.deepEqual(filtered.body.data, []);
    assert.equal((await resolve(superAdmin.headers)).status, 404);
    assert.equal((await resolve(third.headers)).status, 404);
    assert.deepEqual(await ownIssue(), first.issue);
    assert.deepEqual(await audit(), []);

    // A declaração de plataforma no JWT usa a sessão de B e não cria um papel de plataforma no banco.
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const token = await signAccessToken({
      user_id: superAdmin.userId, tenant_id: b.tenantId, email: superAdmin.email,
      roles: ["platform_admin"], session_id: superAdmin.session.sessionId,
    });
    const platform = await get(portador(token), reportPath(a));
    assert.notEqual(platform.status, 200);
    assert.equal(JSON.stringify(platform.body).includes(a.batchId), false);
    subtest.diagnostic(`platform_admin em B: HTTP ${platform.status}`);
  });

  await t.test("M01-12b: processo carregado respeita pátio e organização", async () => {
    const path = `impound-processes/${first.active.id}`;
    const own = await get(admin.headers, path);
    assert.equal(own.status, 200);
    assert.equal((own.body.data as { id: string }).id, first.active.id);
    assert.equal(first.active.yard_id, a.yards.get("P2"));
    assert.equal(first.closed.yard_id, a.yards.get("P1"));
    assert.equal((await get(operator.headers, `impound-processes/${first.closed.id}`)).status, 200);
    for (const user of [operator, superAdmin, third]) {
      const result = await get(user.headers, path);
      assert.equal(result.status, 404);
      assert.equal(result.body.error?.code, "IMPOUND_NOT_FOUND");
    }
  });

  await t.test("T-08: decisão da própria organização gera auditoria sem payload", async () => {
    const decision = await resolve(admin.headers);
    assert.equal(decision.status, 200);
    assert.equal((await ownIssue()).resolved_by, admin.userId);
    const events = await audit();
    assert.equal(events.length, 1);
    assert.equal(events[0]!.actor_user_id, admin.userId);
    assert.deepEqual(events[0]!.metadata, {
      issue_code: first.issue.issue_code, previous_state: "open", next_state: "resolved",
    });
  });
});
