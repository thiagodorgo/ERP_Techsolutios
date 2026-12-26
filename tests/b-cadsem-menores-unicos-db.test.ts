import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

let h: SessaoRealHarness;
let headers: Record<string, string>;
before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o teste de banco");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  h = await montarSessaoReal(process.env.DATABASE_URL);
  const { tenantId } = await novaOrganizacao(h, "menores");
  await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenantId);
  const user = await novoUsuario(h, tenantId, "gestor", "manager");
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  for (const key of ["faq:manage", "holidays:manage"]) {
    const permission = await ensurePermission(h.admin, key);
    await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, create: { role_id: role.id, permission_id: permission.id }, update: {} });
  }
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
});
after(async () => { if (h) await desmontarSessaoReal(h); });
async function post(path: string, body: unknown) {
  return fetch(`${h.baseUrl}/api/v1${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}
async function deactivate(path: string, id: string) {
  return fetch(`${h.baseUrl}/api/v1${path}/${id}`, { method: "PATCH", headers, body: JSON.stringify({ is_active: false }) });
}
test("T-76: FAQ exige tópico único entre ativos e grava autor", async () => {
  const data = { topic: "Prazo", subject: "S", answer: "A" };
  const first = await post("/faq", data);
  assert.equal(first.status, 201);
  const item = (await first.json() as any).data;
  const stored = await h.admin.faqItem.findUniqueOrThrow({ where: { id: item.id } });
  assert.ok(stored.created_by);
  const duplicate = await post("/faq", data);
  assert.equal(duplicate.status, 409);
  assert.equal(((await duplicate.json()) as any).error.reason, "faq_topic_exists");
  assert.equal((await deactivate("/faq", item.id)).status, 200);
  assert.equal((await post("/faq", data)).status, 201);
});
test("T-76: feriado repetido é 409 e a data é liberada ao desativar", async () => {
  const data = { month: 5, day: 1, name: "Feriado" };
  const first = await post("/holidays", data);
  assert.equal(first.status, 201);
  const item = (await first.json() as any).data;
  const duplicate = await post("/holidays", data);
  assert.equal(duplicate.status, 409);
  assert.equal(((await duplicate.json()) as any).error.reason, "holiday_exists");
  assert.equal((await deactivate("/holidays", item.id)).status, 200);
  assert.equal((await post("/holidays", data)).status, 201);
});
