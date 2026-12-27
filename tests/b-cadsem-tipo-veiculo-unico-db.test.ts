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
  const { tenantId } = await novaOrganizacao(h, "tipo-veiculo");
  await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenantId);
  const user = await novoUsuario(h, tenantId, "gestor", "manager");
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  const permission = await ensurePermission(h.admin, "vehicle_types:manage");
  await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, create: { role_id: role.id, permission_id: permission.id }, update: {} });
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
});
after(async () => { if (h) await desmontarSessaoReal(h); });

test("T-85: tipo ativo duplicado responde 409 e desativado libera o nome", async () => {
  const create = () => fetch(`${h.baseUrl}/api/v1/vehicle-types`, { method: "POST", headers, body: JSON.stringify({ name: "Passeio", category: "CAR" }) });
  const first = await create();
  assert.equal(first.status, 201);
  const { data } = await first.json() as any;
  const duplicate = await create();
  assert.equal(duplicate.status, 409);
  assert.equal(((await duplicate.json()) as any).error.reason, "vehicle_type_name_exists");
  const deactivate = await fetch(`${h.baseUrl}/api/v1/vehicle-types/${data.id}`, { method: "PATCH", headers, body: JSON.stringify({ is_active: false }) });
  assert.equal(deactivate.status, 200);
  assert.equal((await create()).status, 201);
});
