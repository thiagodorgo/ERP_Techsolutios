import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, novaPessoa } from "./helpers/work-order-yard.js";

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
    const payload = { title: "Chamado", yard_id: yardId, tenantId: outra, customerName: "Proprietário", requestSource: "outro", requestSourceDescription: "Rádio", service_details: { plate: "ABC1234", vehicle: "Modelo", color: "Azul" } };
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
  } finally { await desmontarSessaoReal(h); }
});
