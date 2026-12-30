import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { createMemoryTenantSettingService, resetTenantSettingRuntimeForTests } from "../src/modules/tenant-settings/tenant-setting.service.js";
import { FakeLegacyArchiveRepository, historicalAttachment, historicalRecord, memoryApprovalService, TENANT_A, USER_ADMIN } from "./legacy-archive-test-support.js";

test("B-LEG-M14-03 R1: lista usa cursor 50/200 e rejeita bordas inválidas", () => {
  assert.equal(parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos" }).limit, 50);
  assert.equal(parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", limit: "200" }).limit, 200);
  assert.throws(() => parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", limit: "201" }));
  assert.throws(() => parseLegacyArchiveListInput({ screen: "people", source_table: "status_veiculos" }));
  assert.throws(() => parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", business_date_from: "2026-02-01", business_date_to: "2026-01-01" }));
  const manausDay = parseLegacyArchiveListInput({
    screen: "yard",
    source_table: "status_veiculos",
    business_date_from: "2026-01-01",
    business_date_to: "2026-01-01",
  }, "America/Manaus");
  assert.equal(manausDay.businessDateFrom?.toISOString(), "2026-01-01T04:00:00.000Z");
  assert.equal(manausDay.businessDateTo?.toISOString(), "2026-01-02T04:00:00.000Z");
});

test("Acervo fora de Pessoas: o termo aceito pela rota chega somente ao filtro da lista", () => {
  for (const [screen, source_table] of [["yard", "status_veiculos"], ["access_log", "log"], ["media", "fotos"]]) {
    const filters = parseLegacyArchiveListInput({ screen, source_table, q: "  segunda página  " });
    assert.equal(filters.q, "segunda página");
    assert.equal(filters.peopleFilter, undefined);
    assert.throws(() => parseLegacyArchiveListInput({ screen, source_table, q: "x" }), { reason: "q_invalid" });
    assert.throws(() => parseLegacyArchiveListInput({ screen, source_table, q: "x".repeat(81) }), { reason: "q_invalid" });
  }
  const people = parseLegacyArchiveListInput({ screen: "people", source_table: "usuarios", q: "segunda página" });
  assert.equal(people.peopleFilter?.q, "segunda página");
  assert.equal(people.q, undefined);
});

test("B-LEG-M14-03 R1b: stored sem as duas verificações segue indisponível", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const record = historicalRecord({ tenant_id: TENANT_A, source_table: "fotos", payload_schema_version: "fotos@1", payload: {} });
  repository.records = [record];
  repository.attachments = [historicalAttachment({
    tenant_id: TENANT_A,
    historical_record_id: record.id,
    status: "stored",
    storage_provider: "s3",
    storage_key: `${TENANT_A}/legacy/file.pdf`,
    checksum_sha256: "a".repeat(64),
    size_bytes: 10n,
  })];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: ["tenant_admin"], permissions: [] } as const;
  const filters = { screen: "media", sourceTable: "fotos" } as const;

  assert.equal((await service.listAttachments(actor, record.id, filters))[0]?.availability, "indisponivel");
  repository.attachments[0] = historicalAttachment({
    ...repository.attachments[0],
    status: "stored",
    integrity_verified_at: new Date("2026-01-02T12:00:00.000Z"),
    content_check_approved_at: new Date("2026-01-02T12:05:00.000Z"),
  });
  assert.equal((await service.listAttachments(actor, record.id, filters))[0]?.availability, "disponivel");
});

test("B-LEG-M14-03 R1c: download pendente usa o mesmo 404 de ausente ou alheio", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const record = historicalRecord({ tenant_id: TENANT_A, source_table: "fotos", payload_schema_version: "fotos@1", payload: {} });
  repository.records = [record];
  repository.attachments = [historicalAttachment({ tenant_id: TENANT_A, historical_record_id: record.id, status: "pending" })];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: ["tenant_admin"], permissions: [] } as const;
  await assert.rejects(
    service.downloadAttachment(actor, record.id, repository.attachments[0]!.id, { screen: "media", sourceTable: "fotos" }),
    (error: unknown) => error instanceof Error && "statusCode" in error && error.statusCode === 404,
  );
});

test("B-LEG-M05-05 T-14: rota M05 exige tela e chave financeira, sem consulta ao negar", async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["tenant_admin"] });
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService(), undefined, undefined, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service });
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  const endpoint = (screen: string, source: string) => `${baseUrl}/api/v1/legacy-archive/records?screen=${screen}&source_table=${source}`;
  const headers = { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin" };
  try {
    for (const source of ["patios", "patio_split", "itens_planilha_setor_split"]) {
      const response = await fetch(endpoint("yard", source), { headers: { ...headers, "x-permissions": "legacy_archive:read,legacy_archive:read_yard" } });
      assert.equal(response.status, 403, source);
    }
    const noPeople = await fetch(endpoint("people", "pessoas"), { headers: { ...headers, "x-permissions": "legacy_archive:read,legacy_archive:read_financial" } });
    assert.equal(noPeople.status, 403);
    const noFinancial = await fetch(endpoint("people", "pessoas"), { headers: { ...headers, "x-permissions": "legacy_archive:read,legacy_archive:read_people" } });
    assert.equal(noFinancial.status, 403);
    assert.deepEqual(repository.calls, []);
    for (const [screen, source] of [["yard", "patios"], ["yard", "patio_split"], ["yard", "itens_planilha_setor_split"], ["people", "pessoas"]] as const) {
      const response = await fetch(endpoint(screen, source), { headers: { ...headers, "x-permissions": `legacy_archive:read,legacy_archive:read_${screen},legacy_archive:read_financial` } });
      assert.equal(response.status, 200, `${screen}/${source}`);
    }
    await t.test("T-07A-02 · Arquivo financeiro exige ação e tela na lista e no resumo", async () => {
      const actions = "legacy_archive:read,legacy_archive:read_yard,legacy_archive:read_financial";
      for (const url of [endpoint("finance", "conta_corrente"), `${baseUrl}/api/v1/legacy-archive/summary?screen=finance`]) {
        const read = (permissions: string, method = "GET") => fetch(url, {
          method,
          headers: { ...headers, "x-permissions": permissions },
        });
        const noScreen = await read(actions);
        assert.equal(noScreen.status, 403, `sem tela: HTTP ${noScreen.status}`);
        const result = await noScreen.json();
        assert.equal(result.error.reason, "screen_permission_required");
        assert.equal((await read("legacy_archive:read,legacy_archive:read_yard,screen:finance.archive")).status, 403);
        assert.equal((await read(`${actions},screen:finance.archive`)).status, 200);
        assert.equal((await read(actions, "HEAD")).status, 403);
        assert.equal((await read(`${actions},screen:finance.archive`, "HEAD")).status, 200);
      }
    });
  } finally {
    await close(server);
  }
});

test("B-LEG-M14-03 R2: HTTP lista/detalhe só retornam projeção pública", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, approvalModule] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/work-orders/approval.service.js"),
  ]);
  approvalModule.resetApprovalRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["manager"] });
  const repository = new FakeLegacyArchiveRepository();
  repository.records = [historicalRecord({ tenant_id: tenant.id })];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  resetTenantSettingRuntimeForTests();
  await createMemoryTenantSettingService().upsert(
    { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: [] },
    "organization.timezone",
    { value: "America/Manaus", category: "general" },
  );
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service });
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    const headers = {
      "x-tenant-id": tenant.id,
      "x-user-id": user.id,
      "x-role": "manager",
      "x-permissions": "legacy_archive:read,legacy_archive:read_yard",
    };
    const list = await fetch(`${baseUrl}/api/v1/legacy-archive/records?screen=yard&source_table=status_veiculos&business_date_from=2026-01-01&business_date_to=2026-01-01`, { headers });
    const body = await list.json() as { data: unknown[]; meta: { next_cursor: string | null } };
    assert.equal(list.status, 200);
    assert.equal(body.data.length, 1);
    assert.equal(repository.lastListInput?.businessDateFrom?.toISOString(), "2026-01-01T04:00:00.000Z");
    assert.equal(repository.lastListInput?.businessDateTo?.toISOString(), "2026-01-02T04:00:00.000Z");
    const serialized = JSON.stringify(body);
    for (const forbidden of ["tenant_id", "source_key", "content_ref", "storage_key", "base64"]) assert.equal(serialized.includes(forbidden), false);

    const moduleOnly = await fetch(`${baseUrl}/api/v1/legacy-archive/records?screen=yard&source_table=status_veiculos`, {
      headers: { ...headers, "x-permissions": "legacy_archive:read" },
    });
    const screenOnly = await fetch(`${baseUrl}/api/v1/legacy-archive/records?screen=yard&source_table=status_veiculos`, {
      headers: { ...headers, "x-permissions": "legacy_archive:read_yard" },
    });
    assert.equal(moduleOnly.status, 403, "a chave geral sozinha não abre a tela");
    assert.equal(screenOnly.status, 403, "a chave de tela sozinha não abre o módulo");

    const approvalRequest = await fetch(`${baseUrl}/api/v1/approvals/legacy-archive-exports`, {
      method: "POST",
      headers: { ...headers, "x-role": "tenant_admin", "x-permissions": "legacy_archive:read,legacy_archive:read_yard,legacy_archive:export", "content-type": "application/json" },
      body: JSON.stringify({ screen: "yard", source_table: "status_veiculos", purpose: "Conferência sintética" }),
    });
    assert.equal(approvalRequest.status, 201, "pedido do arquivo é núcleo mesmo sem módulo comercial de aprovações");
  } finally {
    await close(server);
    approvalModule.resetApprovalRuntimeForTests();
    resetTenantSettingRuntimeForTests();
  }
});

async function baseUrlOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
