import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-SAIDA-LISTA-DOCUMENTOS exige DATABASE_URL apontando para o PostgreSQL próprio da tarefa.");

// P-VOTOS-2512-43 (1ª metade) — a lista de documentos da saída (`exitDocuments`) passa a oferecer SÓ o que o servidor
// aceita: a MESMA régua da gravação (storedCustodyDocumentWhere + acceptedCustodyDocuments). Antes, a lista oferecia o
// mandado já usado por uma liberação NÃO revogada, e o servidor respondia "Anexe o mandado" (judicial_order_document_required).
// Aqui, pelo GET da ficha, com papel sem bypass (RLS): livre → oferece; usado por liberação não revogada → não oferece;
// usado por liberação REVOGADA → oferece de novo; de outra passagem (outro pátio/processo) → não oferece; de outra
// organização → não oferece.
test("B-SAIDA-LISTA-DOCUMENTOS · a ficha só oferece o mandado que a gravação aceita (usado/revogado/livre/outro processo/outra org)", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;

  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }, { resetReleaseRuntimeForTests }, { resetAttachmentRuntimeForTests }, { resetChargeRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
        import("../src/modules/release/release.service.js"),
        import("../src/modules/attachments/attachment.service.js"),
        import("../src/modules/charging/charge.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    resetReleaseRuntimeForTests();
    resetAttachmentRuntimeForTests();
    resetChargeRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const tenant = { id: randomUUID(), name: `Lista ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(), tenantId: tenant.id, name: "Operador Lista", email: `lista-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const, branchIds: [] as const, teams: [] as const, status: "active" as const, createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `lista-${tenant.id.slice(0, 8)}` } });
    const outroTenantId = (await admin.tenant.create({ data: { id: randomUUID(), name: "Outra org", slug: `lista-fora-${randomUUID().slice(0, 8)}` } })).id;
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const yardA = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id), name: "Patio A", address: "End A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id), name: "Patio B", address: "End B" } });

    const seed = async (yardId: string, tag: string) => {
      const process = await admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id, yard_id: yardId, profile_id: profile.id,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
          status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 60_000), origin_authority: `Autoridade ${tag}`,
          vehicle_unidentified: false, vehicle_plate: `LST${tag}`,
        },
      });
      return process;
    };
    const mandado = (processId: string, overrides: Record<string, unknown> = {}) =>
      admin.attachment.create({
        data: { tenant_id: tenant.id, entity_type: "custody_document", entity_id: processId, file_url: "local://m", status: "stored", metadata: { documentType: "mandado" }, ...overrides },
        select: { id: true },
      });

    const processo = await seed(yardA.id, "ALVO");

    // Os cinco documentos que a lista precisa distinguir (todos do tipo mandado):
    const livre = (await mandado(processo.id)).id;                                   // oferece
    const usado = (await mandado(processo.id)).id;                                   // preso por liberação AUTHORIZED → não oferece
    const revogado = (await mandado(processo.id)).id;                                // liberação REVOKED não prende → oferece de novo
    const outroProcesso = (await mandado((await seed(yardB.id, "OUTRO")).id)).id;    // outra passagem → não oferece
    const outraOrg = (await mandado(processo.id, { tenant_id: outroTenantId })).id;  // outra organização → não oferece

    await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: processo.id, status: "AUTHORIZED", authority_document_id: usado } });
    await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: processo.id, status: "REVOKED", authority_document_id: revogado } });

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:process,charging:read",
    };

    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processo.id}`, { method: "GET", headers });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const detail = (JSON.parse(text) as { data: { exitDocuments?: Array<{ id: string; documentType: string }> } }).data;
    const offered = (detail.exitDocuments ?? []).map((item) => item.id);

    assert.ok(offered.includes(livre), "o mandado livre é oferecido");
    assert.equal(offered.includes(usado), false, "o mandado usado por liberação não revogada NÃO é oferecido");
    assert.ok(offered.includes(revogado), "o mandado da liberação REVOGADA volta a ser oferecido");
    assert.equal(offered.includes(outroProcesso), false, "mandado de outra passagem (outro pátio) não é oferecido");
    assert.equal(offered.includes(outraOrg), false, "mandado de outra organização não é oferecido");
    assert.equal(offered.length, 2, `esperava exatamente [livre, revogado], veio ${JSON.stringify(offered)}`);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});