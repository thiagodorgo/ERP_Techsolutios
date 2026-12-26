import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

let h: SessaoRealHarness;
let headers: Record<string, string>;
let body: Record<string, string>;
before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o teste de banco");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  h = await montarSessaoReal(process.env.DATABASE_URL);
  const { tenantId } = await novaOrganizacao(h, "selo-papel");
  await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenantId);
  const user = await novoUsuario(h, tenantId, "gestor", "manager");
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  const permission = await ensurePermission(h.admin, "impound:update");
  await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, create: { role_id: role.id, permission_id: permission.id }, update: {} });
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
  const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: randomUUID().slice(0, 8) } });
  const unit = await h.admin.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: "Órgão" } });
  body = { branch_id: branch.id, authority_unit_id: unit.id, authorized_from: "2026-01-01" };
});
after(async () => { if (h) await desmontarSessaoReal(h); });

test("T-74: selo exige papel e impede duplicidade de papel ativo", async () => {
  const create = (value: Record<string, string>) => fetch(`${h.baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers, body: JSON.stringify(value) });
  const missing = await create(body);
  assert.equal(missing.status, 422);
  assert.equal(((await missing.json()) as any).error.reason, "seal_role_required");
  assert.equal((await create({ ...body, role_title: "Direção" })).status, 201);
  const duplicate = await create({ ...body, role_title: "Direção" });
  assert.equal(duplicate.status, 409);
  assert.equal((await create({ ...body, role_title: "Secretaria" })).status, 201);
});
