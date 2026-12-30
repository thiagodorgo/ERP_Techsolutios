import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
} from "./helpers/users-seg-desativado-sessao.js";
import { gravarAlcance } from "./helpers/work-order-yard.js";

const reconcile = "payouts:reconcile";
const m14 = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"];

test("T-10 db: matriz migrada, decisão E01 e 404 de outra organização sem escrita", { timeout: 180_000 }, async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL obrigatório após migrate deploy");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  const h = await montarSessaoReal(url);
  const db = h.admin;
  try {
    const grants = async () => {
      const rows = await db.rolePermission.findMany({
        where: { permission: { key: reconcile }, role: { tenant_id: null } },
        select: { role: { select: { key: true } } },
      });
      return rows.map(row => row.role.key).sort();
    };
    assert.equal(await db.permission.count({ where: { key: reconcile } }), 1);
    const allowed = ["finance", "tenant_admin"];
    assert.deepEqual((await grants()).filter(key => !allowed.includes(key)), []);
    // Uma base migrada vazia pode ainda não ter os papéis de sistema.
    execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], {
      cwd: new URL("..", import.meta.url), stdio: "pipe", timeout: 90_000,
    });
    assert.deepEqual(await grants(), allowed);

    const permissions = await db.permission.findMany({ where: { key: { in: [...m14, reconcile] } } });
    assert.equal(permissions.length, 4);
    async function session(tenantId: string, roleKey: string, user: { userId: string; email: string; password: string }) {
      const role = await db.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: roleKey } });
      const keys = permissions.filter(p => p.key !== reconcile || allowed.includes(roleKey));
      await db.rolePermission.createMany({
        data: keys.map(p => ({ role_id: role.id, permission_id: p.id })),
        skipDuplicates: true,
      });
      await gravarAlcance(db, tenantId, user.userId, "empresa");
      const { accessToken } = await entrar(h, { tenantId, email: user.email, password: user.password });
      return { tenantId, userId: user.userId, headers: portador(accessToken) };
    }

    const orgA = await novaOrganizacao(h, "m05-owner", { roleKey: "tenant_admin" });
    const orgB = await novaOrganizacao(h, "m05-other", { roleKey: "tenant_admin" });
    const owner = await session(orgA.tenantId, "tenant_admin", orgA);
    const other = await session(orgB.tenantId, "tenant_admin", orgB);
    const manager = await session(orgA.tenantId, "manager", await novoUsuario(h, orgA.tenantId, "m05-manager", "manager"));
    const batch = await db.legacyImportBatch.create({ data: {
      tenant_id: owner.tenantId, source_snapshot: "sintetico", extractor_version: "1",
      transformer_version: "1", dictionary_version: "1", scope: "finance",
    } });
    const issue = await db.legacyImportIssue.create({ data: {
      tenant_id: owner.tenantId, import_batch_id: batch.id, source_table: "patios",
      source_key_ref: randomUUID(), issue_code: "M05_E01", severity: "blocking", reason: "Conferir repasse.",
    } });
    const snapshot = async () => ({
      issue: await db.legacyImportIssue.findUniqueOrThrow({ where: { id: issue.id } }),
      batch: await db.legacyImportBatch.findUniqueOrThrow({ where: { id: batch.id } }),
      audits: await db.auditLog.findMany({
        where: { entity: "legacy_import_issue", entity_id: issue.id }, orderBy: { id: "asc" },
      }),
    });
    const decide = (actor: typeof owner, extra: Record<string, unknown> = {}) => requestJson(h.baseUrl, `/api/v1/legacy-import/issues/${issue.id}/resolve`, {
      method: "POST", headers: actor.headers, body: { state: "resolved", resolution_note: "Conferência sintética.", ...extra },
    });

    const before = await snapshot();
    const foreign = await decide(other);
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.error?.reason, "issue_not_found");
    assert.deepEqual(await snapshot(), before);

    // T-11: a organização vem da sessão. O corpo apontando a dona da pendência recebe a mesma resposta.
    const forged = await decide(other, { tenant_id: owner.tenantId, tenantId: owner.tenantId, canReconcilePayouts: true });
    assert.equal(forged.status, 404);
    assert.equal(forged.body.error?.reason, "issue_not_found");
    assert.deepEqual(await snapshot(), before);

    const denied = await decide(manager);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error?.reason, "payouts_reconcile_required");
    assert.deepEqual(await snapshot(), before);

    const accepted = await decide(owner);
    assert.equal(accepted.status, 200);
    const after = await snapshot();
    assert.equal(after.issue.state, "resolved");
    assert.equal(after.issue.resolved_by, owner.userId);
    assert.equal(after.audits.length, 1);
    assert.equal(after.audits[0]?.action, "legacy_import.issue.decided");
  } finally {
    await desmontarSessaoReal(h);
  }
});
