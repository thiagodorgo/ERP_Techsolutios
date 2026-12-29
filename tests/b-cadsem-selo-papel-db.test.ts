import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

let h: SessaoRealHarness;
let headers: Record<string, string>;
let restrictedHeaders: Record<string, string>;
let body: Record<string, string>;
before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para o teste de banco");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  h = await montarSessaoReal(process.env.DATABASE_URL);
  const { tenantId } = await novaOrganizacao(h, "selo-papel");
  await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenantId);
  const user = await novoUsuario(h, tenantId, "gestor", "manager");
  await h.admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
  const permission = await ensurePermission(h.admin, "impound:update");
  await h.admin.rolePermission.upsert({ where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } }, create: { role_id: role.id, permission_id: permission.id }, update: {} });
  headers = { ...portador((await entrar(h, { tenantId, email: user.email, password: user.password })).accessToken), "content-type": "application/json" };
  const restricted = await novoUsuario(h, tenantId, "restrito", "manager");
  restrictedHeaders = { ...portador((await entrar(h, { tenantId, email: restricted.email, password: restricted.password })).accessToken), "content-type": "application/json" };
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


test("T-74: criação sem escrita na filial é 403 e não grava selo", async () => {
  const response = await fetch(`${h.baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers: restrictedHeaders, body: JSON.stringify({ ...body, role_title: "Papel restrito" }) });
  assert.equal(response.status, 403);
  assert.equal(((await response.json()) as any).error.reason, "branch_write_forbidden");
  const rows = await h.admin.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM official_authority_seals WHERE branch_id = ${body.branch_id}::uuid AND role_title = ${"Papel restrito"}`;
  assert.equal(Number(rows[0].total), 0);
});

test("T-74: referência de filial inexistente responde 404 sem gravar", async () => {
  const absent = randomUUID();
  const response = await fetch(`${h.baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers, body: JSON.stringify({ ...body, branch_id: absent, role_title: "Sem filial" }) });
  assert.equal(response.status, 404);
  assert.equal(((await response.json()) as any).error.reason, "not_found");
  const rows = await h.admin.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM official_authority_seals WHERE branch_id = ${absent}::uuid`;
  assert.equal(Number(rows[0].total), 0);
});

test("T-74: filial de outra organização recebe o mesmo 404 sem gravação", async () => {
  const other = await novaOrganizacao(h, "outra-organizacao");
  const foreignBranch = await h.admin.branch.create({ data: { tenant_id: other.tenantId, name: "Filial", code: randomUUID().slice(0, 8) } });
  const response = await fetch(`${h.baseUrl}/api/v1/letter-cadastros/authority-seals`, { method: "POST", headers, body: JSON.stringify({ ...body, branch_id: foreignBranch.id, role_title: "Outro órgão" }) });
  assert.equal(response.status, 404);
  assert.equal(((await response.json()) as any).error.reason, "not_found");
  const rows = await h.admin.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM official_authority_seals WHERE branch_id = ${foreignBranch.id}::uuid`;
  assert.equal(Number(rows[0].total), 0);
});
