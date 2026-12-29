import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-10 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Json = Record<string, any>;

test("T-10/M8: a trava do processo preserva o predicado tenant_id alem da RLS", () => {
  const source = readFileSync(new URL("../src/modules/impound/impound.custody-chain-tx.ts", import.meta.url), "utf8");
  const repository = readFileSync(new URL("../src/modules/impound/impound-prisma.repository.ts", import.meta.url), "utf8");
  // A trava mora num lugar só (o repositório e a carga do sistema antigo usam a mesma função).
  assert.match(repository, /private lockProcess\([^)]*\)[^{]*\{\s*return lockCustodyProcessTx\(this\.client, tenantId, processId\);/);
  assert.match(
    source,
    /FROM impound_processes\s+WHERE tenant_id = \$\{tenantId\}::uuid AND id = \$\{processId\}::uuid\s+FOR UPDATE/,
    "a busca travada precisa combinar tenant_id e id; a RLS e uma segunda barreira, nao substitui o predicado",
  );
});

test("T-10: rota real isola tres organizacoes, ignora tenant do body/header e respeita escopo de patio", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;

  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);

    const contexts: Array<{
      tenant: ReturnType<typeof core.createTenant>;
      user: ReturnType<typeof core.createUser>;
      profileId: string;
      yardIds: string[];
    }> = [];
    for (const tag of ["A", "B", "C"]) {
      const tenant = { id: randomUUID(), name: `T10 ${tag} ${randomUUID().slice(0, 6)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
      const user = {
        id: randomUUID(),
        tenantId: tenant.id,
        name: `Operador ${tag}`,
        email: `t10-${tag.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`,
        roles: ["manager"] as const,
        branchIds: [] as const,
        teams: [] as const,
        status: "active" as const,
        createdAt: new Date(),
      };
      store.saveTenant(tenant);
      store.saveUser(user);
      await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t10-${tag.toLowerCase()}-${tenant.id.slice(0, 8)}` } });
      await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
      const profile = await admin.jurisdictionProfile.create({
        data: { tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" },
      });
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
      const yardCount = tag === "A" ? 2 : 1;
      const yardIds: string[] = [];
      for (let index = 0; index < yardCount; index += 1) {
        const yard = await admin.yard.create({
          data: { tenant_id: tenant.id, branch_id: branchId, name: `Patio ${tag}-${index}`, address: `Endereco ${tag}-${index}` },
        });
        yardIds.push(yard.id);
      }
      await admin.userAccessScope.create({
        data: tag === "A"
          ? { tenant_id: tenant.id, user_id: user.id, scope_type: "YARD", yard_id: yardIds[0], created_by: user.id, updated_by: user.id }
          : { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      });
      contexts.push({ tenant, user, profileId: profile.id, yardIds });
    }

    const seedProcess = async (context: (typeof contexts)[number], yardId: string, tag: string) => {
      const profile = await admin.jurisdictionProfile.findUniqueOrThrow({ where: { id: context.profileId } });
      return admin.impoundProcess.create({
        data: {
          tenant_id: context.tenant.id,
          yard_id: yardId,
          profile_id: profile.id,
          regime_scope: profile.scope,
          regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap,
          regime_release_requirements: profile.release_requirements,
          status: "ACTIVE_CUSTODY",
          entered_at: new Date(Date.now() - 60_000),
          origin_authority: `Autoridade ${tag}`,
          vehicle_unidentified: true,
          unidentified_reason: `Sonda tenant ${tag}`,
        },
      });
    };
    const processA = await seedProcess(contexts[0]!, contexts[0]!.yardIds[0]!, "A permitido");
    const processAOutOfScope = await seedProcess(contexts[0]!, contexts[0]!.yardIds[1]!, "A fora do escopo");
    const processB = await seedProcess(contexts[1]!, contexts[1]!.yardIds[0]!, "B");

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headersFor = (context: (typeof contexts)[number], tenantOverride?: string) => ({
      "content-type": "application/json",
      "x-tenant-id": tenantOverride ?? context.tenant.id,
      "x-user-id": context.user.id,
      "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:approve",
    });
    const body = (tenantId: string) => ({
      tenant_id: tenantId,
      destination_type: "OTHER",
      exit_at: new Date().toISOString(),
      reason: "T-10 tenant forjado",
    });

    const own = await fetch(`${baseUrl}/api/v1/impound-processes/${processA.id}/exits`, {
      method: "POST",
      headers: headersFor(contexts[0]!),
      body: JSON.stringify({ ...body(contexts[1]!.tenant.id), ...(await authorizedExit({ tenantId: contexts[0]!.tenant.id }, processA.id, admin)) }),
    });
    const ownBody = (await own.json()) as Json;
    assert.equal(own.status, 201, JSON.stringify(ownBody));
    const stored = await admin.processExit.findFirstOrThrow({ where: { process_id: processA.id } });
    assert.equal(stored.tenant_id, contexts[0]!.tenant.id, "tenant_id do body foi ignorado; vale o ator");

    const crossPost = await fetch(`${baseUrl}/api/v1/impound-processes/${processB.id}/exits`, {
      method: "POST",
      headers: headersFor(contexts[0]!),
      body: JSON.stringify(body(contexts[0]!.tenant.id)),
    });
    assert.equal(crossPost.status, 404, await crossPost.text());

    const crossGet = await fetch(`${baseUrl}/api/v1/impound-processes/${processB.id}`, {
      headers: headersFor(contexts[0]!),
    });
    assert.equal(crossGet.status, 404, await crossGet.text());

    const scoped = await fetch(`${baseUrl}/api/v1/impound-processes/${processAOutOfScope.id}/exits`, {
      method: "POST",
      headers: headersFor(contexts[0]!),
      body: JSON.stringify(body(contexts[0]!.tenant.id)),
    });
    assert.equal(scoped.status, 404, await scoped.text());

    const forgedHeader = await fetch(`${baseUrl}/api/v1/impound-processes/${processB.id}/exits`, {
      method: "POST",
      headers: headersFor(contexts[0]!, contexts[1]!.tenant.id),
      body: JSON.stringify(body(contexts[1]!.tenant.id)),
    });
    assert.ok(forgedHeader.status === 403 || forgedHeader.status === 404, `header forjado deve falhar fechado, status=${forgedHeader.status}`);

    for (const context of [contexts[1]!, contexts[2]!]) {
      const list = await fetch(`${baseUrl}/api/v1/impound-processes?limit=100`, { headers: headersFor(context) });
      const text = await list.text();
      assert.equal(list.status, 200, text);
      assert.equal(text.includes(processA.id), false, "lista nunca devolve processo de outra organizacao");
      assert.equal(text.includes(processAOutOfScope.id), false, "lista nunca devolve processo fora do tenant");
    }

    // B-LEG-M01-01b (T-10) — a saída judicial dedicada isola da mesma forma: cross-tenant e fora do escopo → 404,
    // o tenant do corpo é ignorado, e a fila O nunca devolve processo de outra organização.
    const judicialHeadersFor = (context: (typeof contexts)[number], tenantOverride?: string) => ({
      "content-type": "application/json",
      "x-tenant-id": tenantOverride ?? context.tenant.id,
      "x-user-id": context.user.id,
      "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:process,impound:read_judicial_removals",
    });
    const judicialBody = (tenantId: string) => ({
      tenant_id: tenantId,
      court_case_number: "0001234-56.2026.8.26.0100",
      court_name: "1a Vara Civel",
      officer_name: "Oficial de Justica",
      officer_functional_id: "FUNC-123",
      order_reference: "Oficio 123/2026",
      exit_at: new Date().toISOString(),
    });
    const judicialCross = await fetch(`${baseUrl}/api/v1/impound-processes/${processB.id}/judicial-exit`, {
      method: "POST",
      headers: judicialHeadersFor(contexts[0]!),
      body: JSON.stringify(judicialBody(contexts[0]!.tenant.id)),
    });
    assert.equal(judicialCross.status, 404, await judicialCross.text());

    const judicialScoped = await fetch(`${baseUrl}/api/v1/impound-processes/${processAOutOfScope.id}/judicial-exit`, {
      method: "POST",
      headers: judicialHeadersFor(contexts[0]!),
      body: JSON.stringify(judicialBody(contexts[0]!.tenant.id)),
    });
    assert.equal(judicialScoped.status, 404, await judicialScoped.text());

    const judicialOwn = await fetch(`${baseUrl}/api/v1/impound-processes/${processA.id}/judicial-exit`, {
      method: "POST",
      headers: judicialHeadersFor(contexts[0]!),
      body: JSON.stringify(judicialBody(contexts[1]!.tenant.id)),
    });
    assert.notEqual(judicialOwn.status, 404, "processo do proprio tenant (no escopo) resolve; nao pode ser 404");

    const judicialForged = await fetch(`${baseUrl}/api/v1/impound-processes/${processB.id}/judicial-exit`, {
      method: "POST",
      headers: judicialHeadersFor(contexts[0]!, contexts[1]!.tenant.id),
      body: JSON.stringify(judicialBody(contexts[1]!.tenant.id)),
    });
    assert.ok(judicialForged.status === 403 || judicialForged.status === 404, `header forjado deve falhar fechado, status=${judicialForged.status}`);

    for (const context of [contexts[1]!, contexts[2]!]) {
      const list = await fetch(`${baseUrl}/api/v1/impound-processes?queue=judicial&limit=100`, { headers: judicialHeadersFor(context) });
      const text = await list.text();
      assert.equal(list.status, 200, text);
      assert.equal(text.includes(processA.id), false, "fila O nunca devolve processo de outra organizacao");
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
