import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { FakeLegacyArchiveRepository, historicalRecord, memoryApprovalService } from "./legacy-archive-test-support.js";

test("B-LEG-M14-03 R1: lista usa cursor 50/200 e rejeita bordas inválidas", () => {
  assert.equal(parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos" }).limit, 50);
  assert.equal(parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", limit: "200" }).limit, 200);
  assert.throws(() => parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", limit: "201" }));
  assert.throws(() => parseLegacyArchiveListInput({ screen: "people", source_table: "status_veiculos" }));
  assert.throws(() => parseLegacyArchiveListInput({ screen: "yard", source_table: "status_veiculos", business_date_from: "2026-02-01", business_date_to: "2026-01-01" }));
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
    const list = await fetch(`${baseUrl}/api/v1/legacy-archive/records?screen=yard&source_table=status_veiculos`, { headers });
    const body = await list.json() as { data: unknown[]; meta: { next_cursor: string | null } };
    assert.equal(list.status, 200);
    assert.equal(body.data.length, 1);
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
  }
});

async function baseUrlOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
