import { ensurePermission } from "./db-permissions.js";
import { entrar, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./users-seg-desativado-sessao.js";

const modules = ["dashboard", "patios", "impound", "field_operations", "work_orders", "finance", "master_data"];

export async function diaryTestOrg(h: SessaoRealHarness, tag: string, roleKey: "manager" | "tenant_admin" = "manager") {
  const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog.js");
  const org = await novaOrganizacao(h, tag, { roleKey });
  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules } });
  for (const key of ROLE_PERMISSIONS[roleKey]) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: org.roleId, permission_id: permission.id } },
      create: { role_id: org.roleId, permission_id: permission.id },
      update: {},
    });
  }
  await grantOrganization(h, org.tenantId, org.userId);
  return org;
}

export async function diaryApprover(h: SessaoRealHarness, tenantId: string) {
  const user = await novoUsuario(h, tenantId, "diaria-aprovador", "tenant_admin");
  await grantOrganization(h, tenantId, user.userId);
  return user;
}

async function grantOrganization(h: SessaoRealHarness, tenantId: string, userId: string) {
  await h.admin.userAccessScope.create({
    data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
  });
}

export async function diaryApi(h: SessaoRealHarness, account: Parameters<typeof entrar>[1]) {
  const session = await entrar(h, account);
  return async (method: string, path: string, body?: object | FormData) => {
    const multipart = body instanceof FormData;
    const reply = await fetch(`${h.baseUrl}/api/v1${path}`, {
      method,
      headers: { ...portador(session.accessToken), ...(multipart ? {} : { "content-type": "application/json" }) },
      body: multipart ? body : body ? JSON.stringify(body) : undefined,
    });
    const json = await reply.json();
    return { status: reply.status, json };
  };
}
