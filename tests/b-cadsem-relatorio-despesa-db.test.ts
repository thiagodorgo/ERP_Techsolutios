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
  ({ tenantId } = await novaOrganizacao(h, "relatorio-despesa"));
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
  const user = await novoUsuario(h, tenantId, "relatorio-despesa", "manager");
  userId = user.userId;
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  for (const key of ["expense_report:read","expense_report:create","expense_report:submit"]) {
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

test("T-86: relatório novo exige centro de custo ou declaração e relatório antigo continua operável", async () => {
  const path = "/expense-reports";
  const data = { period_start: "2026-06-01", period_end: "2026-06-30", origin: "campo" };
  const refused = await request(path, "POST", data);
  assert.equal(refused.status, 422);
  const invalid = (await refused.json()).error;
  assert.equal(invalid.reason, "expense_report_incomplete");
  assert.equal(invalid.field, "cost_center");
  assert.equal(await h.admin.expenseReport.count({ where: { tenant_id: tenantId } }), 0);
  for (const [fields, expected] of [[{ cost_center: "Operação" }, "Operação"], [{ cost_center_not_applicable: true }, "Não se aplica"]] as const) {
    const response = await request(path, "POST", { ...data, ...fields });
    assert.equal(response.status, 201);
    const { data: created } = await response.json();
    const stored = await h.admin.expenseReport.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(stored.cost_center, expected);
    assert.equal(stored.employee_user_id, userId);
  }

  const old = await h.admin.expenseReport.create({ data: {
    tenant_id: tenantId, employee_user_id: userId, period_start: new Date("2026-06-01"),
    period_end: new Date("2026-06-30"), origin: "legado", created_by: userId,
  } });
  const response = await request(`${path}?missing_cost_center=true`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).items.map(({ id }: { id: string }) => id), [old.id]);
  await h.admin.expenseItem.create({ data: {
    tenant_id: tenantId, report_id: old.id, category_key: "other", spent_at: new Date("2026-06-03"), amount: 20,
  } });
  const submitted = await request(`${path}/${old.id}/submit`, "POST");
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).data.status, "submitted");
});
