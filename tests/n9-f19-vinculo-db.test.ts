import "./helpers/forcar-prisma.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
} from "./helpers/users-seg-desativado-sessao.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const url = historicalYardFixture
  ? process.env.DATABASE_URL
  : process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");
process.env.LOG_LEVEL ||= "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-1 PostgreSQL: vínculos e publicação pelo app respeitam escopo, tarifa, evidência e auditoria", async () => {
  const h = await montarSessaoReal(url);
  try {
    await assertYardFixturePhase(h.admin);
    const { tenantId, userId, email, password } = await novaOrganizacao(h, "f19", { roleKey: "manager" });
    const permission = await ensurePermission(h.admin, "fiscal_config:manage");
    const branchId = await insertFilialSql(h.admin, tenantId, { name: "Filial A" });
    const otherBranchId = await insertFilialSql(h.admin, tenantId, { name: "Filial B" });
    const yard = (name: string, branch: string, city: string) => h.admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branch, name, address: "Rua Sintética, 1", city_ibge_code: city },
    });
    const foreignOrg = await novaOrganizacao(h, "f19-externo");
    const foreignYard = await h.admin.yard.create({
      data: { tenant_id: foreignOrg.tenantId, branch_id: await insertFilialSql(h.admin, foreignOrg.tenantId), name: "Pátio externo", address: "Rua Sintética, 2", city_ibge_code: "3550308" },
    });
    const a = await yard("Pátio A", branchId, "3550308");
    const b = await yard("Pátio B", otherBranchId, "3304557");
    const generalYard = await yard(historicalYardFixture ? "Pátio sem filial" : "Pátio de outra filial", otherBranchId, "3550308");
    if (historicalYardFixture) {
      const [updated] = await h.admin.$queryRaw<Array<{ branch_id: string | null }>>`
        UPDATE yards SET branch_id = NULL
        WHERE tenant_id = ${tenantId}::uuid AND id = ${generalYard.id}::uuid
        RETURNING branch_id
      `;
      assert.deepEqual(updated, { branch_id: null });
    }
    const personal = await novoUsuario(h, tenantId, "pessoal", "manager");
    const branch = await novoUsuario(h, tenantId, "filial", "manager");
    const denied = await novoUsuario(h, tenantId, "negado", "manager");
    const grant = (id: string, effect: "allow" | "deny") => h.admin.userPermissionGrant.create({
      data: {
        tenant_id: tenantId, user_id: id, effect, permission_id: permission.id, reason: "Acesso sintético",
        expires_at: new Date(Date.now() + 86_400_000), created_by: userId, updated_by: userId,
      },
    });
    for (const id of [userId, personal.userId, branch.userId]) await grant(id, "allow");
    await grant(denied.userId, "deny");
    const scopeData = { tenant_id: tenantId, created_by: userId, updated_by: userId };
    await h.admin.userAccessScope.createMany({ data: [
      { ...scopeData, user_id: userId, scope_type: "ORGANIZATION" },
      { ...scopeData, user_id: personal.userId, scope_type: "YARD", yard_id: a.id },
      { ...scopeData, user_id: branch.userId, scope_type: "BRANCH", branch_id: branchId },
      { ...scopeData, user_id: denied.userId, scope_type: "YARD", yard_id: a.id },
    ] });
    const session = async (person: { email: string; password: string }) => portador((await entrar(h, {
      email: person.email, password: person.password, tenantId,
    })).accessToken);
    const owner = await session({ email, password });
    const yardEditor = await session(personal);
    const branchEditor = await session(branch);
    const noPermission = await session(denied);

    const { withTenantRls } = await import("../src/database/rls.js");
    const catalogItem = (name: string, active = true) => h.admin.serviceCatalog.create({
      data: { tenant_id: tenantId, name, is_active: active },
    });
    const daily = await catalogItem("Diária");
    const unavailable = await catalogItem("Sem tarifa");
    const archived = await catalogItem("Item histórico", false);
    const profile = await h.admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_service_catalog_id: daily.id,
    } });
    await h.admin.vehicleType.create({ data: { tenant_id: tenantId, name: "Automóvel", category: "CAR" } });
    const table = await h.admin.priceTable.create({ data: {
      tenant_id: tenantId, name: "Tabela de teste", branch_id: branchId, scope: "PUBLIC_AGREEMENT",
      vehicle_category: "CAR", status: "published", valid_from: new Date("2020-01-01Z"),
    } });
    await h.admin.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: daily.id, unit_price: 10,
      origin: "manual", billing_mode: "DAILY",
    } });
    const oldTable = await h.admin.priceTable.create({ data: {
      tenant_id: tenantId, name: "Tabela histórica", branch_id: branchId, scope: "PUBLIC_AGREEMENT",
      status: "published", valid_from: new Date("2018-01-01Z"), valid_to: new Date("2020-01-01Z"),
    } });
    const oldTariff = await h.admin.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: oldTable.id, service_catalog_id: archived.id, unit_price: 10,
      origin: "manual", billing_mode: "UNIT", is_active: false, valid_to: new Date("2020-01-01Z"),
    } });
    const released = await h.admin.impoundProcess.create({ data: {
      tenant_id: tenantId, profile_id: profile.id, yard_id: a.id, origin_authority: "Autoridade sintética", status: "RELEASED",
      vehicle_plate: "FIS1A19", vehicle_model: "Veículo sintético", vehicle_color: "Prata", vehicle_category: "CAR",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
      regime_release_requirements: [], entered_at: new Date("2019-01-01Z"),
    } });
    await h.admin.processCharge.create({ data: {
      tenant_id: tenantId, process_id: released.id, kind: "ADDITIONAL", unit_amount: 10, total_amount: 10,
      tariff_id: oldTariff.id, service_catalog_id: archived.id, billing_mode: "UNIT", settled_at: new Date("2019-01-04Z"),
    } });
    const seed = (serviceCode: string, branchIdForService: string | null, extra = {}) => withTenantRls(h.admin, tenantId, (tx) =>
      tx.fiscalServiceClassification.create({ data: {
        tenant_id: tenantId, created_by: userId, updated_by: userId, service_code: serviceCode, description: serviceCode,
        effective_from: new Date("2020-01-01Z"), branch_id: branchIdForService, all_branches: branchIdForService === null, ...extra,
      } }));
    const local = await seed("LOCAL-A", branchId);
    const generalB = await seed("GERAL-B", null);
    const legacy = await seed("LEGADO", null, {
      status: "ACTIVE", municipal_service_code: "14.01", approved_by: userId, approved_at: new Date("2020-01-01Z"),
    });
    const call = (headers: Record<string, string>, method: string, path: string, body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, "/api/v1/fiscal" + path, { method, headers, ...(body ? { body } : {}) });
    const yardPath = (id: string) => "/yards/" + id + "/charge-service-links";
    const evidencePath = (id: string) => "/service-classifications/" + id + "/municipal-evidence";
    const activatePath = (id: string) => "/service-classifications/" + id + "/activate";
    const evidence = (ibge = "3550308", code = "14.01") => ({
      serviceMunicipalityCode: ibge, municipalServiceCode: code,
      municipalSourceRef: "https://municipio.example/diario/2026-01/lei-1#14.01",
    });
    const key = (classificationId: string | null, serviceCatalogId: string | null = null, kind = "ADDITIONAL") =>
      ({ kind, classificationId, serviceCatalogId });
    const auditRows = () => withTenantRls(h.client, tenantId, (tx) => tx.auditLog.findMany({
      where: { tenant_id: tenantId, action: { in: ["fiscal.charge_service_link.saved", "fiscal.service_classification.activated", "fiscal.service_classification.municipal_evidence_recorded"] } },
    }));
    const responseStatus = (reply: Awaited<ReturnType<typeof call>>, expected: number) => assert.equal(reply.status, expected, JSON.stringify(reply.body));

    const missing = await call(yardEditor, "GET", yardPath(randomUUID()));
    responseStatus(missing, 404);
    assert.deepEqual((await call(yardEditor, "GET", yardPath(b.id))).body, missing.body);
    assert.deepEqual((await call(owner, "GET", yardPath(foreignYard.id))).body, missing.body);
    responseStatus(await call(noPermission, "GET", yardPath(a.id)), 403);
    responseStatus(await call(yardEditor, "PUT", evidencePath(local.id), evidence()), 404);
    responseStatus(await call(branchEditor, "POST", activatePath(generalB.id)), 404);
    // O resolvedor canônico materializa os pátios da filial concedida no alcance pessoal.
    responseStatus(await call(branchEditor, "GET", yardPath(a.id)), 200);
    assert.deepEqual((await call(branchEditor, "GET", yardPath(b.id))).body, missing.body);
    assert.equal((await auditRows()).length, 0, "as recusas não gravam auditoria de mudança");

    responseStatus(await call(branchEditor, "POST", activatePath(local.id)), 422);
    responseStatus(await call(branchEditor, "PUT", evidencePath(local.id), evidence()), 200);
    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(local.id)), 422);
    responseStatus(await call(branchEditor, "POST", activatePath(local.id)), 200);
    responseStatus(await call(owner, "PUT", evidencePath(generalB.id), evidence("3304557")), 200);
    responseStatus(await call(owner, "POST", activatePath(generalB.id)), 200);
    await assert.rejects(seed("LOCAL-A", null), { code: "P2002" });
    responseStatus(await call(owner, "PUT", evidencePath(legacy.id), evidence("3550308", "14.02")), 422);
    responseStatus(await call(owner, "PUT", evidencePath(legacy.id), evidence()), 200);

    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(local.id)), 200);
    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(local.id, daily.id, "DAILY")), 200);
    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(local.id, archived.id)), 200);
    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(local.id, unavailable.id)), 422);
    responseStatus(await call(owner, "PUT", yardPath(b.id), key(generalB.id, daily.id, "DAILY")), 422);
    responseStatus(await call(owner, "PUT", yardPath(b.id), key(generalB.id)), 200);
    responseStatus(await call(owner, "PUT", yardPath(generalYard.id), key(local.id)), 404);
    responseStatus(await call(owner, "PUT", yardPath(generalYard.id), key(legacy.id)), 200);

    const catalog = await call(branchEditor, "GET", "/configuration");
    responseStatus(catalog, 200);
    const { municipalConfiguration: municipal } = catalog.body.data as {
      municipalConfiguration: { configurableYards: Array<{ id: string }>; classifications: Array<{ id: string }> };
    };
    assert.deepEqual(municipal.configurableYards.map((row) => row.id), [a.id]);
    assert.deepEqual(municipal.classifications.map((row) => row.id), [local.id]);
    const saved = await withTenantRls(h.client, tenantId, (tx) => tx.fiscalServiceClassification.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: tenantId, id: local.id } },
    }));
    assert.equal(saved.approved_by, branch.userId);
    assert.ok(saved.approved_at);
    const completedLegacy = await withTenantRls(h.client, tenantId, (tx) => tx.fiscalServiceClassification.findUniqueOrThrow({
      where: { tenant_id_id: { tenant_id: tenantId, id: legacy.id } },
    }));
    assert.equal(completedLegacy.approved_at?.toISOString(), "2020-01-01T00:00:00.000Z");
    assert.equal(completedLegacy.approved_by, userId);
    assert.equal(completedLegacy.municipal_service_code, "14.01");

    await h.admin.yard.update({ where: { tenant_id_id: { tenant_id: tenantId, id: a.id } }, data: { city_ibge_code: "3304557" } });
    const listed = await call(yardEditor, "GET", yardPath(a.id));
    responseStatus(listed, 200);
    const { entries } = listed.body.data as {
      entries: Array<{ kind: string; serviceCatalogId: string | null; status: string; reason: string | null; classificationId: string | null }>;
    };
    const current = entries.find((entry) => entry.kind === "ADDITIONAL" && entry.serviceCatalogId === null);
    assert.ok(current);
    assert.equal(current.status, "invalidated");
    assert.equal(current.reason, "classification_municipality_mismatch");
    assert.equal(current.classificationId, local.id);
    responseStatus(await call(yardEditor, "PUT", yardPath(a.id), key(null)), 200);
    const links = await withTenantRls(h.client, tenantId, (tx) => tx.fiscalChargeServiceLink.findMany({
      where: { tenant_id: tenantId, yard_id: a.id }, select: { service_catalog_id: true },
    }));
    assert.deepEqual(links.map((row) => row.service_catalog_id).sort(), [daily.id, archived.id].sort());
    const audit = await auditRows();
    assert.equal(audit.filter((row) => row.action === "fiscal.service_classification.activated").length, 2);
    assert.equal(audit.filter((row) => row.action === "fiscal.service_classification.municipal_evidence_recorded").length, 3);
    assert.equal(audit.filter((row) => row.action === "fiscal.charge_service_link.saved").length, 6);
  } finally {
    await desmontarSessaoReal(h);
  }
});

if (!historicalYardFixture) {
  test("T-1 PostgreSQL: vínculos fiscais de pátio sem filial no prefixo histórico", { timeout: 900_000 }, async (t) => {
    t.diagnostic(await runHistoricalYardFixture(url, import.meta.url));
  });
}
