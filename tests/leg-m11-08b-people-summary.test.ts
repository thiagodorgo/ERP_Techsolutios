// B-LEG-M11-08b-0 — acervo de pessoas: situação no sistema velho, resumo do recorte e filtros de pessoas (memória).
// A prova do SQL (resumo = lista percorrida, isolamento entre organizações, nomes do perfil e da lotação) é a do -db.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { isLegacyMarked, legacyUserSituation, type LegacyUserSituation } from "../src/modules/legacy-archive/legacy-archive-people.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FINANCIAL_LEGACY_SOURCES, SCREEN_SOURCES } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";
import {
  FakeLegacyArchivePeopleRepository,
  FakeLegacyArchiveRepository,
  historicalRecord,
  memoryApprovalService,
} from "./legacy-archive-test-support.js";

const MARKS: readonly unknown[] = ["S", "s", "Sim", " sim ", "1", 1, true, "true", "TRUE", "N", "n", "0", 0, false, "", null, undefined, "não"];

function expectedSituation(apagado: unknown, status: unknown, oculto: unknown): LegacyUserSituation {
  const marked = (value: unknown) => value === true || value === 1 ||
    (typeof value === "string" && ["s", "sim", "1", "true"].includes(value.trim().toLowerCase()));
  if (marked(apagado)) return "apagado";
  if (!marked(status)) return "inativo";
  if (marked(oculto)) return "oculto";
  return "ativo";
}

test("T-S1 situação no sistema velho: apagado > inativo > oculto > ativo", () => {
  assert.equal(legacyUserSituation({ us_apagado: "S", us_status: "N", us_oculto: "S" }), "apagado", "apagado vence inativo e oculto");
  assert.equal(legacyUserSituation({ us_apagado: "N", us_status: "N", us_oculto: "S" }), "inativo", "inativo vence oculto");
  assert.equal(legacyUserSituation({ us_apagado: null, us_status: "S", us_oculto: "Sim" }), "oculto");
  assert.equal(legacyUserSituation({ us_status: "S" }), "ativo");
  assert.equal(legacyUserSituation({}), "inativo", "sem situação marcada = inativo");
  for (const apagado of MARKS) for (const status of MARKS) for (const oculto of [MARKS[0], MARKS[9], null]) {
    assert.equal(legacyUserSituation({ us_apagado: apagado, us_status: status, us_oculto: oculto }), expectedSituation(apagado, status, oculto),
      JSON.stringify({ apagado, status, oculto }));
  }
  for (const mark of ["S", "s", "Sim", "1", 1, true, "true"]) assert.equal(isLegacyMarked(mark), true, String(mark));
  for (const mark of ["N", "", null, undefined, 0, false, "2", "simsim"]) assert.equal(isLegacyMarked(mark), false, String(mark));
});

function legacyRow(apagado: unknown, status: unknown): LegacyUserRow {
  const fields = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null]));
  return {
    ...fields,
    us_id: "LEG-SIT",
    us_nome: "Pessoa sintética",
    us_email: "pessoa-sintetica@example.invalid",
    us_status: status,
    us_apagado: apagado,
    us_empresa: "EMP-A",
    us_empresa_acesso: "EMP-A",
    us_nivel: "1",
  } as LegacyUserRow;
}

test("T-S2 situação espelha a reconciliação", () => {
  const map = syntheticLegacyProfileMap([{ legacyProfileKey: "1", categories: "CONS" }]);
  const eligible = {
    cutoverAt: new Date("2026-12-01T15:00:00.000Z"), businessTimeZone: "America/Sao_Paulo",
    activityEvidence: { occurredAt: new Date("2026-12-01T14:00:00.000Z"), sourceRef: "evento-sintetico", unambiguous: true },
    organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    operationalScopeResolved: true,
  } as const;
  const checked = MARKS.filter((mark) => mark !== undefined);
  for (const apagado of checked) for (const status of checked) {
    const row = legacyRow(apagado, status);
    const decision = reconcileLegacyUser(row, { ...eligible, permissionMapping: resolveLegacyPermissionMapping(row, map) });
    const situation = legacyUserSituation({ us_apagado: apagado, us_status: status });
    const label = JSON.stringify({ apagado, status });
    assert.equal(decision.reason === "legacy_deleted", situation === "apagado", `apagado ⇔ legacy_deleted ${label}`);
    assert.equal(decision.reason === "legacy_inactive", situation === "inativo", `inativo ⇔ legacy_inactive ${label}`);
  }
});

type Fixture = Awaited<ReturnType<typeof serverFixture>>;

async function serverFixture() {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic-people@example.invalid", roles: ["tenant_admin"] });
  const otherTenant = core.createTenant({ name: "Outra organização sintética", modules: [] });
  const repository = new FakeLegacyArchiveRepository();
  const people = (n: number, tenantId: string, payload: Record<string, unknown>, recordClass = "historical") => historicalRecord({
    id: `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`, tenant_id: tenantId, source_table: "usuarios",
    payload_schema_version: "usuarios@1", record_class: recordClass, payload: { us_id: n, us_nome: `Pessoa sintética ${n}`, ...payload },
  });
  repository.records = [
    people(101, tenant.id, { us_status: "S", us_empresa: "1", us_nivel: "2" }),
    people(102, tenant.id, { us_status: "S", us_empresa: "1", us_nivel: "2" }),
    people(103, tenant.id, { us_status: "N" }),
    people(104, tenant.id, { us_status: "S", us_apagado: "Sim" }, "test"),
    people(105, tenant.id, { us_status: "S", us_oculto: "1" }),
    people(199, otherTenant.id, { us_status: "S" }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000201", tenant_id: tenant.id, source_table: "perfil", payload_schema_version: "perfil@1", payload: { pe_id: 2, pe_empresa: 1, pe_descricao: "Perfil sintético" } }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000301", tenant_id: tenant.id, source_table: "config", payload_schema_version: "config@1", payload: {} }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000302", tenant_id: tenant.id, source_table: "unid_fed", payload_schema_version: "unid_fed@1", payload: {} }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000303", tenant_id: otherTenant.id, source_table: "config", payload_schema_version: "config@1", payload: {} }),
  ];
  const peopleRepository = new FakeLegacyArchivePeopleRepository(repository);
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService(), undefined, peopleRepository, {
    // O recorte com fonte financeira exige o leitor de alcance (B-LEG-M03-11a): aqui, a organização inteira.
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const server = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = (permissions: string, role = "tenant_admin") => ({ "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, "x-permissions": permissions });
  const get = async (path: string, permissions: string) => {
    const response = await fetch(`${base}/api/v1/legacy-archive/${path}`, { headers: headers(permissions) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return {
    base, headers, get, repository, service, tenant, user, otherTenant,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function withFixture(fn: (fixture: Fixture) => Promise<void>) {
  const fixture = await serverFixture();
  try { await fn(fixture); } finally { await fixture.close(); }
}

const PEOPLE = "legacy_archive:read,legacy_archive:read_people";

test("T-S5 resumo exige read e a chave da tela", async () => withFixture(async (fixture) => {
  assert.equal((await fixture.get("summary?screen=people", "legacy_archive:read_people")).status, 403, "sem read");
  assert.equal((await fixture.get("summary?screen=people", "legacy_archive:read,legacy_archive:read_yard")).status, 403, "read sem read_people");
  const invalid = await fixture.get("summary?screen=pessoas", PEOPLE);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.reason, "screen_invalid");
  assert.equal((await fixture.get("summary", PEOPLE)).status, 400, "sem tela");
  const yard = await fixture.get("summary?screen=yard", "legacy_archive:read,legacy_archive:read_yard");
  assert.equal(yard.status, 200);
  assert.equal(yard.body.data.screen, "yard");
  assert.equal(yard.body.data.people, undefined, "fora de pessoas não há bloco de pessoas");
  const people = await fixture.get("summary?screen=people", PEOPLE);
  assert.equal(people.status, 200);
  assert.equal(people.body.data.people.users.total, 5, "só os da organização do ator");
  await assert.rejects(
    fixture.service.summary({ tenantId: fixture.tenant.id, userId: fixture.user.id, roles: ["platform_admin"], permissions: [PEOPLE] as never }, { screen: "people" }),
    (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 403 && error.reason === "platform_identity_forbidden",
  );
}));

test("T-S7 filtros de pessoas validados", async () => withFixture(async (fixture) => {
  const cases: Array<[string, string]> = [
    ["situation=talvez", "situation_invalid"],
    ["profile_company=1", "profile_invalid"],
    ["profile_level=2", "profile_invalid"],
    ["profile_company=1&profile_level=a%20b", "profile_invalid"],
    ["q=a", "q_invalid"],
    [`q=${"a".repeat(81)}`, "q_invalid"],
    ["q=%20%20", "q_invalid"],
    ["destination=quem_sabe", "destination_invalid"],
    ["access_month=2026-13", "access_month_invalid"],
  ];
  for (const [query, reason] of cases) {
    const response = await fixture.get(`records?screen=people&source_table=usuarios&${query}`, PEOPLE);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.error.reason, reason, query);
  }
  const unsupported: Array<[string, string]> = [
    ["screen=people&source_table=perfil&situation=ativo", PEOPLE],
    ["screen=people&source_table=perfil&profile_company=1&profile_level=2", PEOPLE],
    ["screen=yard&source_table=config&situation=ativo", "legacy_archive:read,legacy_archive:read_yard"],
  ];
  for (const [query, permissions] of unsupported) {
    const response = await fixture.get(`records?${query}`, permissions);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.error.reason, "people_filter_not_supported_for_source", query);
  }
  const ok = await fixture.get("records?screen=people&source_table=perfil&q=sint", PEOPLE);
  assert.equal(ok.status, 200, "busca em perfil é aceita");
  assert.equal(ok.body.meta.total, 1);
  const archive = await fixture.get("records?screen=yard&source_table=config&q=abc", "legacy_archive:read,legacy_archive:read_yard");
  assert.equal(archive.status, 200, "a busca de texto fora de Pessoas chega à lista do Acervo");
  assert.equal(fixture.repository.lastListInput?.q, "abc");
  assert.equal(fixture.repository.lastListInput?.peopleFilter, undefined);
}));

test("T-S8 contagem por fonte respeita read_financial", async () => withFixture(async (fixture) => {
  // Números derivados das listas reais do validators: a fonte financeira pode morar em outro recorte (ex.: `pessoas`),
  // então o que some do pátio é a interseção financeira ∩ pátio, nunca o tamanho da lista financeira inteira.
  const yardSources = SCREEN_SOURCES.yard;
  const financialInYard = yardSources.filter((source) => FINANCIAL_LEGACY_SOURCES.includes(source));
  assert.ok(financialInYard.length > 0, "o recorte de pátio tem fonte financeira; sem ela o caso não prova o corte");
  const without = await fixture.get("summary?screen=yard", "legacy_archive:read,legacy_archive:read_yard");
  const keysWithout = (without.body.data.sources as Array<{ key: string }>).map((source) => source.key);
  for (const financial of FINANCIAL_LEGACY_SOURCES) assert.equal(keysWithout.includes(financial), false, financial);
  assert.deepEqual([...keysWithout].sort(), yardSources.filter((source) => !financialInYard.includes(source)).sort(),
    "sem read_financial: o pátio inteiro menos as fontes financeiras dele, nada de outro recorte");
  const withFinancial = await fixture.get("summary?screen=yard", "legacy_archive:read,legacy_archive:read_yard,legacy_archive:read_financial");
  const sources = withFinancial.body.data.sources as Array<{ key: string; total: number }>;
  assert.equal(sources.length, yardSources.length);
  assert.deepEqual(sources.map((source) => source.key).sort(), [...yardSources].sort(),
    "com read_financial: exatamente as fontes do pátio, sem fonte de outro recorte (ex.: pessoas)");
  assert.deepEqual(sources.slice(0, 2), [{ key: "config", total: 1 }, { key: "unid_fed", total: 1 }], "total desc, nome asc; só da organização");
  assert.equal(sources.find((source) => source.key === "bloqueios")?.total, 0, "fonte de total 0 aparece");
}));

test("T-S9 resumo e contexto sem segredo nem formato", async () => withFixture(async (fixture) => {
  const permissions = `${PEOPLE},legacy_archive:read_access_log,users.read`;
  const summary = await fixture.get("summary?screen=people", permissions);
  const list = await fixture.get("records?screen=people&source_table=usuarios", permissions);
  assert.equal(summary.status, 200);
  assert.equal(list.status, 200);
  const contexts = JSON.stringify((list.body.data as Array<{ legacyContext?: unknown }>).map((record) => record.legacyContext));
  assert.ok((list.body.data as Array<{ legacyContext?: unknown }>).every((record) => record.legacyContext), "contexto em toda linha de usuarios");
  for (const raw of [JSON.stringify(summary.body), contexts]) {
    for (const forbidden of ["@1", "us_senha", "us_key", "us_recuperar_senha", "storage", "base64", "payload", fixture.tenant.id, fixture.otherTenant.id, "tenant_id"]) {
      assert.equal(raw.includes(forbidden), false, forbidden);
    }
  }
}));

test("T-S10 lista devolve meta.total do filtro", async () => withFixture(async (fixture) => {
  const all = await fixture.get("records?screen=people&source_table=usuarios&limit=2", PEOPLE);
  assert.equal(all.status, 200);
  assert.equal(all.body.data.length, 2);
  assert.equal(all.body.meta.total, 5, "total do recorte da organização, não da página");
  const profiles = await fixture.get("records?screen=people&source_table=perfil", PEOPLE);
  assert.equal(profiles.body.meta.total, 1);
  const config = await fixture.get("records?screen=yard&source_table=config", "legacy_archive:read,legacy_archive:read_yard");
  assert.equal(config.body.meta.total, 1);
  const situation = await fixture.get("records?screen=people&source_table=usuarios&situation=inativo_ou_apagado", PEOPLE);
  assert.equal(situation.body.meta.total, 2);
  assert.deepEqual((situation.body.data as Array<{ id: string }>).map((record) => record.id).sort(),
    ["30000000-0000-4000-8000-000000000103", "30000000-0000-4000-8000-000000000104"]);
  const none = await fixture.get("records?screen=people&source_table=usuarios&q=ninguem-assim", PEOPLE);
  assert.deepEqual([none.body.data.length, none.body.meta.total, none.body.meta.next_cursor], [0, 0, null]);
  const forged = await fixture.get(`records?screen=people&source_table=usuarios&tenant_id=${fixture.otherTenant.id}`, PEOPLE);
  assert.equal(forged.body.meta.total, 5, "query não escolhe organização");
}));

test("T-S11 destino só com users.read e read_people; T-S12 acesso só com read_access_log (memória)", async () => withFixture(async (fixture) => {
  const plain = await fixture.get("summary?screen=people", PEOPLE);
  assert.equal("destination" in plain.body.data.people, false, "sem users.read a chave nem aparece");
  assert.equal("accessByMonth" in plain.body.data.people, false, "sem read_access_log a chave nem aparece");
  const plainList = await fixture.get("records?screen=people&source_table=usuarios", PEOPLE);
  for (const record of plainList.body.data as Array<{ legacyContext: Record<string, unknown> }>) {
    assert.equal("migration" in record.legacyContext, false);
    assert.equal("lastAccessOn" in record.legacyContext, false);
  }
  const destinationDenied = await fixture.get("records?screen=people&source_table=usuarios&destination=awaiting_invitation", PEOPLE);
  assert.equal(destinationDenied.status, 403);
  assert.equal(destinationDenied.body.error.reason, "destination_permission_required");
  const accessDenied = await fixture.get("records?screen=people&source_table=usuarios&access_month=2026-11", PEOPLE);
  assert.equal(accessDenied.status, 403);
  assert.equal(accessDenied.body.error.reason, "access_log_permission_required");
  const full = await fixture.get("summary?screen=people", `${PEOPLE},users.read,legacy_archive:read_access_log`);
  assert.equal(Object.values(full.body.data.people.destination as Record<string, number>).reduce((a, b) => a + b, 0), 5);
  assert.deepEqual(full.body.data.people.accessByMonth, []);
}));

// Q-08B-1 = A, com a explicitação do dono: "o gestor da organização e quem ele der o privilégio de ver, vai poder ver".
// Um usuário de um papel SEM as três chaves recebe a concessão individual delas e passa a ver o destino; sem ela, não vê.
test("T-S11b concessão individual das três chaves abre o destino; sem ela, não", async () => withFixture(async (fixture) => {
  const role = "operator" as const;
  const base = ROLE_PERMISSIONS[role] as readonly string[];
  for (const key of ["users.read", "legacy_archive:read_people"]) assert.equal(base.includes(key), false, `${role} não tem ${key} pelo papel`);
  const grant = (key: string) => ({
    permission: { key }, effect: "allow" as const, revoked_at: null,
    starts_at: new Date("2026-01-01T00:00:00.000Z"), expires_at: new Date("2099-01-01T00:00:00.000Z"),
  });
  const resolve = (grants: ReturnType<typeof grant>[]) => new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "r-op", key: role } }] } as never,
    { listPermissionsByRoleId: async () => base.map((key) => ({ permission: { key } })) } as never,
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants } as never,
  ).resolveForActor({ tenantId: fixture.tenant.id, userId: fixture.user.id });

  const without = await resolve([]);
  const withGrants = await resolve(["legacy_archive:read", "legacy_archive:read_people", "users.read"].map(grant));
  assert.equal(withGrants.permissions.includes("users.read"), true);

  // O portão da rota (`requirePermission`) e o do serviço leem o MESMO conjunto efetivo do ator, que o resolvedor
  // persistente monta com papel + concessões individuais. Em memória, os cabeçalhos legados só intersectam com o
  // papel; por isso a prova roda no serviço com o ator que o resolvedor real entrega.
  const actorOf = (permissions: readonly string[]) => ({ tenantId: fixture.tenant.id, userId: fixture.user.id, roles: [role], permissions } as never);
  const routeOpens = (permissions: readonly string[]) => permissions.includes("legacy_archive:read") && permissions.includes("legacy_archive:read_people");
  const call = async (permissions: readonly string[]) => ({
    summary: await fixture.service.summary(actorOf(permissions), { screen: "people" }),
    list: await fixture.service.list(actorOf(permissions), { screen: "people", sourceTable: "usuarios", limit: 50 }),
  });

  assert.equal(routeOpens(without.permissions), false, "sem a concessão, o portão do recorte de pessoas fecha (403)");
  assert.equal(without.permissions.includes("users.read"), false);
  const withoutCall = await call(without.permissions);
  assert.equal("destination" in (withoutCall.summary.people ?? {}), false, "sem as chaves, nem o serviço entrega o destino");
  assert.ok(withoutCall.list.records.every((record) => !("legacyContext" in record) || !("migration" in (record as { legacyContext: object }).legacyContext)));

  assert.equal(routeOpens(withGrants.permissions), true, "com a concessão, o portão abre");
  const granted = await call(withGrants.permissions);
  assert.equal(Object.values(granted.summary.people?.destination ?? {}).reduce((a, b) => a + b, 0), 5);
  assert.ok(granted.list.records.length > 0);
  assert.ok(granted.list.records.every((record) => "migration" in (record as { legacyContext: object }).legacyContext));

  // Concessão parcial (pessoas sem `users.read`): abre o recorte, mas o destino não aparece.
  const partial = await resolve(["legacy_archive:read", "legacy_archive:read_people"].map(grant));
  assert.equal(routeOpens(partial.permissions), true);
  const partialCall = await call(partial.permissions);
  assert.equal("destination" in (partialCall.summary.people ?? {}), false);
  assert.ok(partialCall.list.records.every((record) => !("migration" in (record as { legacyContext: object }).legacyContext)));
}));
