// B-LEG-M02-15b-fix (PR-2) — memória (job backend): portões da 13ª rota de contadores por origem.
// T-R5-P4: ator com `read` mas sem `read_yard`, papéis sem chave de acervo (support/inventory/field_technician)
// e identidades de plataforma (platform_admin/super_admin) → 403; origem incompleta → 400. Sem banco; sem
// consulta ao repositório nas recusas (o serviço nunca resolve na negação).

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FakeLegacyArchiveRepository, memoryApprovalService } from "./legacy-archive-test-support.js";

async function baseUrlOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("B-LEG-M02-15b-fix T-R5-P4: counters route refuses missing keys and platform identities", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["tenant_admin"] });
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service });
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  const endpoint = `${baseUrl}/api/v1/legacy-archive/media-counters?sourceSystem=legacy&sourceTable=veiculos&sourceKey=1`;
  const base = { "x-tenant-id": tenant.id, "x-user-id": user.id };
  try {
    // read sem read_yard: a rota exige as DUAS chaves, a da tela não conta (query de origem).
    const readOnly = await fetch(endpoint, { headers: { ...base, "x-role": "operator", "x-permissions": "legacy_archive:read" } });
    assert.equal(readOnly.status, 403, "read sem read_yard");

    // Papéis sem chave de acervo não passam nem do primeiro portão.
    for (const role of ["support", "inventory", "field_technician"]) {
      const response = await fetch(endpoint, { headers: { ...base, "x-role": role } });
      assert.equal(response.status, 403, `papel ${role}`);
    }

    // Identidade de plataforma é recusada pelo serviço antes de qualquer leitura, mesmo com o catálogo inteiro.
    for (const role of ["platform_admin", "super_admin"]) {
      const response = await fetch(endpoint, { headers: { ...base, "x-role": role } });
      assert.equal(response.status, 403, `identidade ${role}`);
      const body = await response.json() as { error?: { reason?: string } };
      assert.equal(body.error?.reason, "platform_identity_forbidden", `${role} → platform_identity_forbidden`);
    }

    // Origem incompleta → 400 (parametrização obrigatória), com as duas chaves presentes.
    const missingKey = await fetch(`${baseUrl}/api/v1/legacy-archive/media-counters?sourceSystem=legacy&sourceTable=veiculos`, {
      headers: { ...base, "x-role": "finance" },
    });
    assert.equal(missingKey.status, 400, "sourceKey ausente");

    // Nenhuma recusa consultou o repositório.
    assert.deepEqual(repository.calls, []);
  } finally {
    await close(server);
  }
});