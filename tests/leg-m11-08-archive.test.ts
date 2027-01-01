import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";
import { FakeLegacyArchiveRepository, historicalRecord, memoryApprovalService } from "./legacy-archive-test-support.js";

const PROFILE_MAP = syntheticLegacyProfileMap(Array.from({ length: 13 }, (_, index) => ({
  legacyProfileKey: "S" + String(index + 1).padStart(2, "0"),
  categories: "CONS",
})));

async function serverFixture(role: "manager" | "tenant_admin" = "manager") {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic-archive@example.invalid", roles: [role] });
  const otherTenant = core.createTenant({ name: "Outra organização sintética", modules: [] });
  const thirdTenant = core.createTenant({ name: "Terceira organização sintética", modules: [] });
  const repository = new FakeLegacyArchiveRepository();
  repository.records = [
    historicalRecord({ id: "30000000-0000-4000-8000-000000000011", tenant_id: tenant.id, source_table: "usuarios", payload_schema_version: "usuarios@1", payload: { us_id: 1, us_nome: "Pessoa sintética" } }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000012", tenant_id: tenant.id, source_table: "perfil", payload_schema_version: "perfil@1", payload: { pe_id: 2, pe_descricao: "Perfil sintético", pe_nota: "S" } }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000013", tenant_id: tenant.id, source_table: "token", payload_schema_version: "token@1", payload: { id: 3, nome: "Integração sintética", ativo: false } }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000014", tenant_id: tenant.id, source_table: "documentos_fiscais", payload_schema_version: "documentos_fiscais@1", payload: {} }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000015", tenant_id: otherTenant.id, source_table: "usuarios", payload_schema_version: "usuarios@1", payload: { us_id: 5, us_nome: "Outra pessoa sintética" } }),
    historicalRecord({ id: "30000000-0000-4000-8000-000000000016", tenant_id: thirdTenant.id, source_table: "usuarios", payload_schema_version: "usuarios@1", payload: { us_id: 6, us_nome: "Terceira pessoa sintética" } }),
  ];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const server = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = (permissions: string) => ({ "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, "x-permissions": permissions });
  return { base, headers, repository, otherTenant, close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test("P-M11-08A-TESTE-FONTE-TROCADA: detalhe preserva a fonte pedida", async () => {
  const fixture = await serverFixture("tenant_admin");
  try {
    const id = "30000000-0000-4000-8000-000000000011";
    const headers = fixture.headers("legacy_archive:read,legacy_archive:read_people");
    const get = (source: string) => fetch(`${fixture.base}/api/v1/legacy-archive/records/${id}?screen=people&source_table=${source}`, { headers });
    const response = await get("usuarios");
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { sourceTable: string } };
    assert.equal(body.data.sourceTable, "usuarios");
    assert.equal((await get("perfil")).status, 404, "o detalhe não troca a fonte selecionada");
  } finally { await fixture.close(); }
});

test("T-02 people/usuarios e people/perfil entregam projeção e preservam original", async () => {
  const fixture = await serverFixture("tenant_admin");
  try {
    for (const source of ["usuarios", "perfil"]) {
      const response = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=people&source_table=${source}`, { headers: fixture.headers("legacy_archive:read,legacy_archive:read_people") });
      assert.equal(response.status, 200, source);
      const body = await response.json() as { data: Array<{ sourceTable: string; payload: Record<string, unknown> }> };
      assert.equal(body.data.length, 1);
      assert.equal(body.data[0]?.sourceTable, source);
      assert.equal(JSON.stringify(body).includes("tenant_id"), false);
    }
    assert.equal(fixture.repository.records[0]?.payload && (fixture.repository.records[0].payload as Record<string, unknown>).us_nome, "Pessoa sintética");
  } finally { await fixture.close(); }
});

test("T-03 people exige read e read_people", async () => {
  const fixture = await serverFixture();
  try {
    for (const source of ["usuarios", "perfil"]) {
      for (const permissions of ["legacy_archive:read", "legacy_archive:read_people"]) {
        const response = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=people&source_table=${source}`, { headers: fixture.headers(permissions) });
        assert.equal(response.status, 403, `${source}: ${permissions}`);
      }
    }
    const wrongScreen = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=yard&source_table=usuarios`, {
      headers: fixture.headers("legacy_archive:read,legacy_archive:read_yard"),
    });
    assert.equal(wrongScreen.status, 400, "usuarios não pode contornar read_people via tela yard");
  } finally { await fixture.close(); }
});

test("T-04 fonte financeira exige read_financial e token só mostra metadados", async () => {
  const fixture = await serverFixture();
  try {
    const url = `${fixture.base}/api/v1/legacy-archive/records?screen=yard&source_table=documentos_fiscais`;
    const denied = await fetch(url, { headers: fixture.headers("legacy_archive:read,legacy_archive:read_yard") });
    assert.equal(denied.status, 403);
    const allowed = await fetch(url, { headers: fixture.headers("legacy_archive:read,legacy_archive:read_yard,legacy_archive:read_financial") });
    assert.equal(allowed.status, 200);
    const token = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=yard&source_table=token`, { headers: fixture.headers("legacy_archive:read,legacy_archive:read_yard,legacy_archive:read_financial") });
    assert.equal(token.status, 200);
    const body = await token.json() as { data: Array<{ payload: Record<string, unknown> }> };
    assert.equal(body.data[0]?.payload.token, "credencial removida");
    assert.equal(JSON.stringify(body).includes("LEGACY_SECRET_SENTINEL"), false);
    assert.equal(JSON.stringify(body).includes("local_only"), false);
  } finally { await fixture.close(); }
});

test("T-09 DTO e erro não expõem credencial nem tenant alheio", async () => {
  const fixture = await serverFixture("tenant_admin");
  try {
    const headers = fixture.headers("legacy_archive:read,legacy_archive:read_yard,legacy_archive:read_financial");
    const response = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=yard&source_table=token`, { headers });
    assert.equal(response.status, 200);
    const raw = await response.text();
    assert.equal(raw.includes("LEGACY_SECRET_SENTINEL"), false);
    assert.equal(raw.includes(fixture.otherTenant.id), false);
    assert.equal(raw.includes("bucket"), false);
    assert.equal(raw.includes("base64"), false);
    (fixture.repository.records[2]!.payload as Record<string, unknown>).token = "LEGACY_SECRET_SENTINEL";
    const unsafe = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=yard&source_table=token`, { headers });
    assert.equal(unsafe.status, 400, "payload inseguro é recusado");
    assert.equal((await unsafe.text()).includes("LEGACY_SECRET_SENTINEL"), false);
    const denied = await fetch(`${fixture.base}/api/v1/legacy-archive/records/30000000-0000-4000-8000-000000000015?screen=people&source_table=usuarios`, { headers });
    assert.equal(denied.status, 403);
    assert.equal((await denied.text()).includes(fixture.otherTenant.id), false);
    assert.equal((fixture.repository.records[2]?.payload as Record<string, unknown>).token, "LEGACY_SECRET_SENTINEL", "original histórico intacto");
  } finally { await fixture.close(); }
});

test("T-05 GET alheio dá 404 e lista de três tenants ignora query forjada", async () => {
  const fixture = await serverFixture("tenant_admin");
  try {
    const headers = fixture.headers("legacy_archive:read,legacy_archive:read_people");
    const foreign = await fetch(`${fixture.base}/api/v1/legacy-archive/records/30000000-0000-4000-8000-000000000015?screen=people&source_table=usuarios`, { headers });
    assert.equal(foreign.status, 404);
    const list = await fetch(`${fixture.base}/api/v1/legacy-archive/records?screen=people&source_table=usuarios&tenant_id=${fixture.otherTenant.id}`, { headers });
    assert.equal(list.status, 200);
    const body = await list.json() as { data: Array<{ id: string }> };
    assert.deepEqual(body.data.map((record) => record.id), ["30000000-0000-4000-8000-000000000011"]);
  } finally { await fixture.close(); }
});

test("T-08 nota.php e token.php não são rotas do ERP e não alteram acervo", async () => {
  const fixture = await serverFixture();
  try {
    const before = JSON.stringify(fixture.repository.records);
    for (const url of ["nota.php", "token.php"]) {
      const response = await fetch(`${fixture.base}/${url}`, { method: "POST", headers: fixture.headers("legacy_archive:read,legacy_archive:read_people") });
      assert.equal(response.status, 404, url);
    }
    assert.equal(JSON.stringify(fixture.repository.records), before);
  } finally { await fixture.close(); }
});

function legacyLetterDecision(letter: string) {
  const fields = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null]));
  const row = {
    ...fields,
    us_id: `LEG-${letter}`,
    us_nome: `Pessoa sintética ${letter}`,
    us_email: `leg-${letter.toLowerCase()}@example.invalid`,
    us_status: "S",
    us_empresa: "EMP-A",
    us_empresa_acesso: "EMP-A",
    us_nivel: letter,
  } as LegacyUserRow;
  return reconcileLegacyUser(row, {
    cutoverAt: new Date("2026-12-01T15:00:00.000Z"), businessTimeZone: "America/Sao_Paulo",
    activityEvidence: { occurredAt: new Date("2026-12-01T14:00:00.000Z"), sourceRef: "evento-sintetico", unambiguous: true },
    organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, PROFILE_MAP), operationalScopeResolved: true,
  });
}

test("T-07 memória: S01–S13 preservam perfil e decisão sem capacidade", () => {
  const keys = ["activitySourceRef", "cutoffAt", "historicalPayload", "isAuthority", "lastActivityAt", "legacyProfileKey",
    "mappedPermissionKeys", "mappedRoleKeys", "name", "nextAction", "normalizedEmail", "organizationMappingVersion",
    "permissionMappingIssue", "permissionMappingVersion", "reason", "sourceKey", "status", "withheldCapabilities"];
  for (let n = 1; n <= 13; n++) {
    const letter = `S${String(n).padStart(2, "0")}`;
    const decision = legacyLetterDecision(letter);
    assert.equal(decision.status, "awaiting_invitation", letter);
    assert.equal(decision.historicalPayload.us_nivel, letter);
    assert.equal(decision.isAuthority, false, letter);
    assert.deepEqual(Object.keys(decision).sort(), keys, letter);
  }
});
