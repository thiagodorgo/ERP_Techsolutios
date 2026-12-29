import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, gravarAlcance, novaPessoa } from "./helpers/work-order-yard.js";

test("[CA-04/09] chamado usa organização da sessão e grant de outra organização não é exposto", { timeout: 120_000 }, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
    const org = (await novaOrganizacao(h, "chamado-1")).tenantId;
    const outra = (await novaOrganizacao(h, "chamado-2")).tenantId;
    await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = ANY($2::uuid[])", [...TODOS_OS_MODULOS], [org, outra]);
    const { yardId } = await garantirPatioDaOs(h.admin, org);
    const admin = await novaPessoa(h, org, "tenant_admin", "empresa");
    const externo = await novaPessoa(h, outra, "tenant_admin", "empresa");
    const payload = { title: "Chamado", yard_id: yardId, tenantId: outra, customerName: "Proprietário", requestSource: "outro", requestSourceDescription: "Rádio", service_details: { is_vehicle: true, plate: "ABC1234", vehicle: "Modelo", color: "Azul" } };
    const created = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: admin.headers, body: payload });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.requestSourceDescription, "Rádio");
    const saved = await h.admin.workOrder.findUniqueOrThrow({ where: { id: created.body.data.id } });
    assert.equal(saved.tenant_id, org);
    assert.equal(saved.request_source, "outro");
    assert.equal(saved.request_source_description, "Rádio");
    const foreign = await requestJson(h.baseUrl, `/api/v1/work-orders/${created.body.data.id}`, { headers: externo.headers });
    assert.equal(foreign.status, 404);
    const grant = await requestJson(h.baseUrl, `/api/v1/users/${externo.userId}/permission-grants`, { headers: admin.headers });
    assert.equal(grant.status, 404);
    const before = await h.admin.workOrder.count({ where: { tenant_id: org } });
    const rejected = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: admin.headers, body: { ...payload, requestSourceDescription: "" } });
    assert.equal(rejected.status, 400);
    assert.equal(await h.admin.workOrder.count({ where: { tenant_id: org } }), before);
    const removal = await h.admin.serviceCatalog.create({ data: { tenant_id: org, name: "Remoção", service_type: "reboque", requires_destination: false } });
    const legacy = { title: "Remoção", yard_id: yardId, service_catalog_id: removal.id, customerName: "Proprietário", service_details: { is_vehicle: true, plate: "ABC1234", vehicle: "Modelo", color: "Azul" } };
    for (const key of ["plate", "vehicle", "color"] as const) {
      const missing = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: admin.headers, body: { ...legacy, service_details: { ...legacy.service_details, [key]: "" } } });
      assert.equal(missing.status, key === "plate" ? 422 : 400, key); // F25: a placa tem recusa própria (plate_required)
      assert.equal(await h.admin.workOrder.count({ where: { tenant_id: org } }), before);
    }
    const noOwner = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: admin.headers, body: { ...legacy, customerName: "" } });
    assert.equal(noOwner.status, 400);
    assert.equal(await h.admin.workOrder.count({ where: { tenant_id: org } }), before);
    const accepted = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: admin.headers, body: legacy });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));

    // O papel já tem a permissão; o deny deve vencer também um allow permanente.
    await novaPessoa(h, org, "operator", "empresa");
    const target = await novoUsuario(h, org, "operador-chamado", "operator");
    await gravarAlcance(h.admin, org, target.userId, "empresa");
    const grantPath = `/api/v1/users/${target.userId}/permission-grants`;
    for (const role of ["manager", "operator"] as const) {
      const viewer = await novaPessoa(h, org, role, "empresa");
      const read = await requestJson(h.baseUrl, grantPath, { headers: viewer.headers });
      assert.equal(read.status, 403, role);
      const write = await requestJson(h.baseUrl, grantPath, { method: "POST", headers: viewer.headers, body: { permission: "work_orders:create", effect: "allow", reason: "operação" } });
      assert.equal(write.status, 403, role);
      const remove = await requestJson(h.baseUrl, `${grantPath}/00000000-0000-4000-8000-000000000001`, { method: "DELETE", headers: viewer.headers, body: { reason: "operação" } });
      assert.equal(remove.status, 403, role);
    }
    const allow = await requestJson(h.baseUrl, grantPath, { method: "POST", headers: admin.headers, body: { permission: "work_orders:create", effect: "allow", reason: "operação" } });
    assert.equal(allow.status, 200, JSON.stringify(allow.body));
    assert.equal(allow.body.data.expiresAt, null);
    const deny = await requestJson(h.baseUrl, grantPath, { method: "POST", headers: admin.headers, body: { permission: "work_orders:create", effect: "deny", reason: "operação" } });
    assert.equal(deny.status, 200, JSON.stringify(deny.body));
    const login = await entrar(h, { tenantId: org, email: target.email, password: target.password });
    const blocked = await requestJson(h.baseUrl, "/api/v1/work-orders", { method: "POST", headers: portador(login.accessToken), body: payload });
    assert.equal(blocked.status, 403);
  } finally { await desmontarSessaoReal(h); }
});
