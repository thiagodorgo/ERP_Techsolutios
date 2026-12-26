import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createProcessPartyRouter } from "../../src/modules/parties/process-party.routes.js";
import { contatosDoProprietario } from "../helpers/pessoa-completa.js";

// B-LEG-M08-03 — o backend é a autoridade: sem impound:update não registra papel; sem parties:read_personal
// a resposta já sai mascarada do servidor (a tela só esconde).
test("rotas de pessoas do processo: permissão no backend e máscara no servidor", async () => {
  process.env.LOG_LEVEL = "silent"; process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests }, { createMemoryProcessPartyService, getMemoryProcessPartyRoleRepositoryForTests, resetProcessPartyRuntimeForTests }, { resetPartyRuntimeForTests }] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/impound/impound.service.js"),
    import("../../src/modules/parties/process-party.service.js"),
    import("../../src/modules/parties/party.service.js"),
  ]);
  resetImpoundRuntimeForTests(); resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Sintética", modules: ["customers"] });
  const auditor = core.createUser({ tenantId: tenant.id, name: "Auditor Sintético", email: "auditor@example.invalid", roles: ["auditor"] });
  const viewer = core.createUser({ tenantId: tenant.id, name: "Consulta Sintética", email: "viewer@example.invalid", roles: ["viewer"] });
  const admin = core.createUser({ tenantId: tenant.id, name: "Admin Sintético", email: "admin@example.invalid", roles: ["tenant_admin"] });
  const custodyProcess = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId: tenant.id, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade Sintética", unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined,
  });
  const parties = createMemoryProcessPartyService();
  await parties.register(
    { tenantId: tenant.id, userId: admin.id, roles: ["tenant_admin"], permissions: ["impound:read", "impound:update", "parties:read", "parties:create", "parties:read_personal"] } as never,
    custodyProcess.id,
    { contacts: contatosDoProprietario(), role: "OWNER", display_name: "Pessoa Sintética Alfa", document_type: "CPF", document: "52998224725" },
  );
  getMemoryProcessPartyRoleRepositoryForTests().seedUserNameForTests(tenant.id, admin.id, "Admin Sintético");
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/v1/impound-processes/${custodyProcess.id}/parties`;
    const headers = (user: { id: string }, role: string) => ({ "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role });
    // Sem impound:update (auditor) → 403, mesmo com corpo válido.
    const denied = await fetch(base, { method: "POST", headers: headers(auditor, "auditor"), body: JSON.stringify({ role: "BUYER", display_name: "Comprador Sintético", document_type: "NONE" }) });
    assert.equal(denied.status, 403);
    // Leitura comum (viewer, sem parties:read_personal) → mascarado pelo servidor.
    const masked = await fetch(base, { headers: headers(viewer, "viewer") });
    assert.equal(masked.status, 200);
    const maskedBody = await masked.json() as { data: Array<{ snapshot: { displayName: string; document: string }; party: { displayName: string }; recordedByName: string | null }> };
    assert.equal(maskedBody.data[0]!.snapshot.displayName, "P. S. A.");
    assert.equal(maskedBody.data[0]!.snapshot.document, "********725");
    assert.equal(maskedBody.data[0]!.party.displayName, "P. S. A.");
    assert.equal(maskedBody.data[0]!.recordedByName, null);
    // Com permissão (tenant_admin) → completo.
    const full = await fetch(base, { headers: headers(admin, "tenant_admin") });
    assert.equal(full.status, 200);
    const fullBody = await full.json() as { data: Array<{ snapshot: { displayName: string; document: string }; recordedByName: string | null }> };
    assert.equal(fullBody.data[0]!.snapshot.displayName, "Pessoa Sintética Alfa");
    assert.equal(fullBody.data[0]!.snapshot.document, "52998224725");
    assert.equal(fullBody.data[0]!.recordedByName, "Admin Sintético");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetImpoundRuntimeForTests(); resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  }
});

test("GET de pessoas de processo de outra organização responde 404", async () => {
  process.env.LOG_LEVEL = "silent"; process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests }, { resetPartyRuntimeForTests }, { resetProcessPartyRuntimeForTests }] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/impound/impound.service.js"),
    import("../../src/modules/parties/party.service.js"),
    import("../../src/modules/parties/process-party.service.js"),
  ]);
  resetImpoundRuntimeForTests(); resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização A", modules: ["customers"] });
  const tenantB = core.createTenant({ name: "Organização B", modules: ["customers"] });
  const adminA = core.createUser({ tenantId: tenantA.id, name: "Admin A", email: "adm-a@example.invalid", roles: ["tenant_admin"] });
  const processB = await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
    tenantId: tenantB.id, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade Sintética B", unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined,
  });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${processB.id}/parties`, {
      headers: { "x-tenant-id": tenantA.id, "x-user-id": adminA.id, "x-role": "tenant_admin" },
    });
    assert.equal(response.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetImpoundRuntimeForTests(); resetPartyRuntimeForTests(); resetProcessPartyRuntimeForTests();
  }
});

test("roteador de pessoas do processo não resolve RBAC para rota alheia", async () => {
  let authorizationCalls = 0;
  const app = express();
  app.use((request, _response, next) => {
    request.actor = {
      userId: randomUUID(),
      tenantId: randomUUID(),
      email: "actor@example.invalid",
      roles: ["tenant_admin"],
      authType: "jwt",
    };
    next();
  });
  app.use(createProcessPartyRouter(
    (() => {
      throw new Error("serviço não deve ser resolvido para rota alheia");
    }) as never,
    async () => {
      authorizationCalls += 1;
      return { roles: ["tenant_admin"], permissions: ["impound:read"], source: "persistent_rbac" };
    },
  ));
  app.get("/api/v1/users", (_request, response) => response.status(204).end());

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/users`, {
      headers: {
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-role": "tenant_admin",
      },
    });

    assert.equal(response.status, 204);
    assert.equal(authorizationCalls, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
