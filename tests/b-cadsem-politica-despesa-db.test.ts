import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

let h: SessaoRealHarness;
let tenantId: string;
let userId: string;
let headers: Record<string, string>;

before(async () => {
  assert.ok(process.env.DATABASE_URL);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= randomUUID();
  h = await montarSessaoReal(process.env.DATABASE_URL);
  ({ tenantId } = await novaOrganizacao(h, "politica-despesa"));
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  const user = await novoUsuario(h, tenantId, "politica-despesa", "manager");
  userId = user.userId;
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  for (const key of ["expense_policy:read","expense_report:approve_finance"]) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
      create: { role_id: role.id, permission_id: permission.id },
      update: {},
    });
  }
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
});

after(async () => { if (h) await desmontarSessaoReal(h); });

function request(path: string, method = "GET", body?: unknown) {
  return fetch(`${h.baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

test("T-75: política valida os critérios e grava uma nova versão sem alterar a default", async () => {
  const path = "/expense-policies";
  assert.equal((await request(path)).status, 200);
  const defaultWhere = { tenant_id_version: { tenant_id: tenantId, version: "default" } };
  const originalDefault = await h.admin.expensePolicy.findUniqueOrThrow({ where: defaultWhere });
  for (const body of [{ name: "Local" }, { limits: { fuel: 20 } }, { name: "Local", limits: { fuel: -1 } }]) {
    const response = await request(path, "POST", body);
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.reason, "expense_policy_incomplete");
  }
  assert.equal(await h.admin.expensePolicy.count({ where: { tenant_id: tenantId } }), 1);
  const created = await request(path, "POST", { name: "Local", limits: { fuel: 200 } });
  assert.equal(created.status, 201);
  const first = (await created.json()).data;
  const next = await request(`${path}/${first.id}`, "PATCH", { name: "Local revista", no_limits: true });
  assert.equal(next.status, 201);
  const second = (await next.json()).data;
  assert.notEqual(second.version, first.version);
  assert.deepEqual(second.limits, { noLimits: true });
  const previous = await h.admin.expensePolicy.findUniqueOrThrow({ where: { id: first.id } });
  assert.deepEqual(previous.limits, { fuel: 200 });
  assert.equal(previous.effective_to?.toISOString(), second.effectiveFrom);
  assert.deepEqual(await h.admin.expensePolicy.findUniqueOrThrow({ where: defaultWhere }), originalDefault);
});
