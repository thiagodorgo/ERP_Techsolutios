import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

const path = "/api/v1/external-consultation-credentials";
const masked = { partnerName: "Parceiro sintético", partnerCnpj: "01.020.304/0001-83" };
const digits = { ...masked, partnerCnpj: "01020304000183" };
const databaseUrl = process.env.DATABASE_URL;

type CredentialResponse = { id: string; accessKey: string; partnerCnpj: string; status: string; revokeReason: string | null };

if (!databaseUrl) {
  test("T-2/T-3 -db exige PostgreSQL migrado", { skip: "Defina DATABASE_URL para o banco de teste." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= randomBytes(32).toString("hex");
  process.env.LOG_LEVEL = "info";

  let harness: SessaoRealHarness | undefined;
  let setup: ReturnType<typeof build> | undefined;
  const world = () => (setup ??= build());
  after(async () => {
    await setup?.catch(() => undefined);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function build() {
    const h = (harness = await montarSessaoReal(databaseUrl!));
    const [role] = await h.client.$queryRaw<Array<{ superuser: boolean; bypass: boolean }>>`
      SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(role, { superuser: false, bypass: false });

    async function org(tag: string) {
      const { tenantId } = await novaOrganizacao(h, `external-credential-${tag}`);
      await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
      const { yardId } = await garantirPatioDaOs(h.admin, tenantId);
      return { tenantId, yardId, admin: await novaPessoa(h, tenantId, "tenant_admin", "empresa") };
    }

    const a = await org("a");
    const b = await org("b");
    const restricted = await novaPessoa(h, a.tenantId, "tenant_admin", { patios: [a.yardId] });
    const manager = await novaPessoa(h, a.tenantId, "manager", "empresa");
    const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
    const beforeGrant = await createPersistentAuthorizationResolver(h.client)({ tenantId: a.tenantId, userId: manager.userId });
    assert.equal(beforeGrant.permissions.includes("authority_credentials:manage"), false);
    const permission = await ensurePermission(h.admin, "authority_credentials:manage");
    await h.admin.userPermissionGrant.create({
      data: {
        tenant_id: a.tenantId, user_id: manager.userId, permission_id: permission.id, effect: "allow",
        reason: "Concessão individual de teste", starts_at: new Date(0), created_by: a.admin.userId, updated_by: a.admin.userId,
      },
    });

    const call = (actor: Pessoa, method: string, suffix = "", body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, path + suffix, { method, body, headers: actor.headers });
    return { h, a, b, restricted, manager, call };
  }

  test("T-2-db emissões concorrentes do mesmo CNPJ, índice parcial e nova emissão após o cancelamento", async () => {
    const { h, a, call } = await world();
    const responses = await Promise.all([call(a.admin, "POST", "", masked), call(a.admin, "POST", "", digits)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
    assert.equal(responses.find(({ status }) => status === 409)?.body.error?.reason, "external_credential_already_active");
    const issued = responses.find(({ status }) => status === 201)!.body.data as CredentialResponse;
    const [id, secret] = issued.accessKey.split(".");
    assert.equal(id, issued.id);
    const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
    const live = await h.admin.externalConsultationCredential.findMany({ where: { tenant_id: a.tenantId, revoked_at: null } });
    assert.equal(live.length, 1);
    assert.equal(live[0]!.partner_cnpj, digits.partnerCnpj);
    assert.equal(live[0]!.created_by, a.admin.userId);
    assert.equal(live[0]!.secret_hash === secret, false, "o banco gravou o segredo em claro");
    assert.equal(live[0]!.secret_hash === hashOpaqueValue(secret!), true, "o banco não gravou o hash do segredo");

    const [index] = await h.admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND tablename = 'external_consultation_credentials' AND indexname = 'external_consultation_credentials_active_partner_key'`;
    assert.equal(index?.indexdef.replace(/\s+/g, " ").trim(),
      "CREATE UNIQUE INDEX external_consultation_credentials_active_partner_key ON public.external_consultation_credentials USING btree (tenant_id, partner_cnpj) WHERE (revoked_at IS NULL)");

    const cancellations = await Promise.all([
      call(a.admin, "POST", `/${id}/revoke`, { reason: "Fim do contrato" }),
      call(a.admin, "POST", `/${id}/revoke`, { reason: "Outro motivo" }),
    ]);
    assert.deepEqual(cancellations.map(({ status }) => status).sort(), [200, 409]);
    const cancelled = cancellations.find(({ status }) => status === 200)!;
    assert.equal((cancelled.body.data as CredentialResponse).status, "Cancelada");
    assert.equal(cancellations.find(({ status }) => status === 409)?.body.error?.reason, "external_credential_already_revoked");
    const reissued = await call(a.admin, "POST", "", digits);
    assert.equal(reissued.status, 201);
    assert.notEqual((reissued.body.data as CredentialResponse).id, id);
  });

  test("T-3-db JWT no app completo: papel, alcance, isolamento e auditoria", async () => {
    const { h, a, b, manager, restricted, call } = await world();
    const partner = { partnerName: "Outro parceiro sintético", partnerCnpj: "01.020.304/0002-64" };
    const issued = await call(a.admin, "POST", "", partner);
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const credential = issued.body.data as CredentialResponse;
    const secret = credential.accessKey.split(".")[1]!;
    const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");

    const listed = await call(a.admin, "GET");
    assert.equal(listed.status, 200);
    assert.ok((listed.body.data as CredentialResponse[]).some(({ id }) => id === credential.id));
    const listedByB = await call(b.admin, "GET");
    assert.equal(listedByB.status, 200);
    assert.deepEqual(listedByB.body.data, []);
    const suffix = `/${credential.id}/revoke`;
    const revocation = { reason: "Fim do convênio" };
    const foreign = await call(b.admin, "POST", suffix, revocation);
    assert.equal(foreign.status, 404);
    const absent = await call(b.admin, "POST", `/${randomUUID()}/revoke`, revocation);
    assert.deepEqual(foreign, absent);

    const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
    const authorization = await createPersistentAuthorizationResolver(h.client)({ tenantId: a.tenantId, userId: manager.userId });
    assert.ok(authorization.permissions.includes("authority_credentials:manage"));
    assert.deepEqual(authorization.roles, ["manager"]);
    const { resolveActorReach } = await import("../src/modules/core-saas/access-scope/user-target-reach.js");
    assert.equal((await resolveActorReach({ tenantId: a.tenantId, actorUserId: manager.userId })).organizationWide, true);
    const { classifyYardArea } = await import("../src/modules/navigation/yard-areas.js");
    assert.equal(classifyYardArea("POST", "/external-consultation-credentials")?.class, "DA_ORGANIZACAO");
    const { classifyRoute } = await import("../src/modules/navigation/route-modules.js");
    assert.deepEqual(classifyRoute("POST", "/external-consultation-credentials"), { kind: "MODULO", modules: ["patios"] });

    const rows = () => h.admin.externalConsultationCredential.findMany({ where: { tenant_id: a.tenantId }, orderBy: { id: "asc" } });
    const before = await rows();
    const deniedBody = { partnerName: "Emissão recusada", partnerCnpj: "01.020.304/0003-45" };
    for (const [method, endpoint, body] of [["GET", "", undefined], ["POST", "", deniedBody], ["POST", suffix, revocation]] as const) {
      const denied = await call(restricted, method, endpoint, body);
      assert.deepEqual([denied.status, denied.body.error?.reason], [403, "org_wide_required"], method + endpoint);
      const deniedManager = await call(manager, method, endpoint, body);
      assert.deepEqual([deniedManager.status, deniedManager.body.error?.reason], [403, "role_required"], method + endpoint);
    }
    assert.deepEqual(await rows(), before);

    const cancelled = await call(a.admin, "POST", suffix, revocation);
    assert.equal(cancelled.status, 200);
    const row = await h.admin.externalConsultationCredential.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: a.tenantId, id: credential.id } },
    });
    assert.equal(row.revoked_by, a.admin.userId);
    assert.ok(row.revoked_at instanceof Date);
    assert.equal(row.revoke_reason, revocation.reason);
    const logs = await h.admin.auditLog.findMany({
      where: { tenant_id: a.tenantId, entity_id: credential.id, action: { startsWith: "external_consultation_credential." } },
      orderBy: { action: "asc" },
    });
    assert.deepEqual(logs.map(({ action }) => action), [
      "external_consultation_credential.issued", "external_consultation_credential.revoked",
    ]);
    for (const log of logs) {
      assert.equal(log.entity_id, credential.id);
      const metadata = log.metadata as { partnerName: string; reason?: string };
      assert.equal(metadata.partnerName, partner.partnerName);
      assert.equal(metadata.reason, log.action.endsWith(".revoked") ? revocation.reason : undefined);
    }
    const surfaces = JSON.stringify([listed.body, cancelled.body, logs]);
    for (const sensitive of [secret, hashOpaqueValue(secret)]) assert.equal(surfaces.includes(sensitive), false);
  });
}
