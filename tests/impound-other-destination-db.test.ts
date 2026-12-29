import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-05 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Json = Record<string, any>;

test("T-05: rota real recusa a troca de patio sem gravar e destino externo nao reabre custodia", async () => {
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
    const tenant = { id: randomUUID(), name: `T05 ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(),
      tenantId: tenant.id,
      name: "Operador T-05",
      email: `t05-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const,
      branchIds: [] as const,
      teams: [] as const,
      status: "active" as const,
      createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t05-${tenant.id.slice(0, 8)}` } });
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({
      data: {
        tenant_id: tenant.id,
        user_id: user.id,
        scope_type: "ORGANIZATION",
        created_by: user.id,
        updated_by: user.id,
      },
    });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: "Perfil T-05", scope: "PUBLIC_AGREEMENT" },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
    const sourceYard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio origem T-05", address: "Endereco origem" },
    });
    const destinationYard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio destino T-05", address: "Endereco destino" },
    });
    const otherYard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Outro patio T-28", address: "Endereco outro" },
    });
    const sourceArea = await admin.yardArea.create({
      data: { tenant_id: tenant.id, yard_id: sourceYard.id, kind: "BLOCK", name: "Origem" },
    });
    const destinationArea = await admin.yardArea.create({
      data: { tenant_id: tenant.id, yard_id: destinationYard.id, kind: "BLOCK", name: "Destino" },
    });
    const otherArea = await admin.yardArea.create({
      data: { tenant_id: tenant.id, yard_id: otherYard.id, kind: "BLOCK", name: "Outro" },
    });

    const seedProcess = async (tag: string) => {
      const process = await admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id,
          yard_id: sourceYard.id,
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
          vehicle_plate: `T05${tag}00`,
          vehicle_unidentified: false,
          vehicle_brand: "Marca T-05",
          vehicle_model: "Modelo T-05",
          vehicle_color: "Cinza",
          removal_document_number: `REM-${tag}`,
        },
      });
      const spot = await admin.yardSpot.create({
        data: {
          tenant_id: tenant.id,
          area_id: sourceArea.id,
          code: `OR-${tag}`,
          status: "OCCUPIED",
          current_process_id: process.id,
        },
      });
      return { process, spot };
    };

    const local = await seedProcess("A");
    const external = await seedProcess("B");
    const mismatch = await seedProcess("C");
    const destinationSpot = await admin.yardSpot.create({
      data: { tenant_id: tenant.id, area_id: destinationArea.id, code: "DEST-1", status: "FREE" },
    });
    const wrongYardSpot = await admin.yardSpot.create({
      data: { tenant_id: tenant.id, area_id: otherArea.id, code: "WRONG-1", status: "FREE" },
    });

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json",
      "x-tenant-id": tenant.id,
      "x-user-id": user.id,
      "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:approve",
    };

    const localResponse = await fetch(`${baseUrl}/api/v1/impound-processes/${local.process.id}/exits`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        destination_type: "SAME_TENANT_YARD",
        destination_yard_id: destinationYard.id,
        destination_spot_id: destinationSpot.id,
        exit_at: new Date().toISOString(),
        reason: "Transferencia entre patios",
        document_kind: "RELEASE_DOCUMENT",
        authority_reference: "OF-27",
      }),
    });
    const localBody = (await localResponse.json()) as Json;
    assert.deepEqual([localResponse.status, localBody.error?.reason], [422, "release_document_required"], JSON.stringify(localBody));

    const [sourceAfter, destinationAfter, linked, exits, audits] = await Promise.all([
      admin.yardSpot.findUnique({ where: { id: local.spot.id } }),
      admin.yardSpot.findUnique({ where: { id: destinationSpot.id } }),
      admin.impoundProcess.findMany({ where: { tenant_id: tenant.id, origin_process_id: local.process.id } }),
      admin.processExit.findMany({ where: { tenant_id: tenant.id, process_id: local.process.id } }),
      admin.$queryRawUnsafe<Array<{ metadata: Record<string, unknown> }>>(
        `SELECT metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'impound.exit_to_other_destination' ORDER BY created_at`,
        tenant.id,
      ),
    ]);
    assert.deepEqual([sourceAfter?.status, sourceAfter?.current_process_id], ["OCCUPIED", local.process.id], "o veiculo continua na vaga dele");
    assert.equal(destinationAfter?.status, "FREE");
    assert.deepEqual([linked.length, exits.length, audits.length], [0, 0, 0], "nem passagem nova, nem ato, nem auditoria");

    const beforeMismatch = await admin.impoundProcess.findUniqueOrThrow({ where: { id: mismatch.process.id } });
    const mismatchResponse = await fetch(`${baseUrl}/api/v1/impound-processes/${mismatch.process.id}/exits`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        destination_type: "SAME_TENANT_YARD",
        destination_yard_id: destinationYard.id,
        destination_spot_id: wrongYardSpot.id,
        exit_at: new Date().toISOString(),
        reason: "T-28 vaga de outro patio",
        document_id: randomUUID(),
        document_kind: "RELEASE_DOCUMENT",
        authority_reference: "OF-28",
      }),
    });
    const mismatchBody = (await mismatchResponse.json()) as Json;
    assert.equal(mismatchResponse.status, 400, JSON.stringify(mismatchBody));
    assert.equal(mismatchBody.error?.reason, "destination_spot_yard_mismatch");

    const observer = createPrismaClient(connectionString);
    try {
      const [processAfter, sourceAfterMismatch, wrongAfter, exitCount, linkedCount] = await Promise.all([
        observer.impoundProcess.findUniqueOrThrow({ where: { id: mismatch.process.id } }),
        observer.yardSpot.findUniqueOrThrow({ where: { id: mismatch.spot.id } }),
        observer.yardSpot.findUniqueOrThrow({ where: { id: wrongYardSpot.id } }),
        observer.processExit.count({ where: { tenant_id: tenant.id, process_id: mismatch.process.id } }),
        observer.impoundProcess.count({ where: { tenant_id: tenant.id, origin_process_id: mismatch.process.id } }),
      ]);
      assert.equal(processAfter.status, beforeMismatch.status);
      assert.equal(processAfter.frozen_at?.getTime(), beforeMismatch.frozen_at?.getTime());
      assert.equal(sourceAfterMismatch.status, "OCCUPIED");
      assert.equal(sourceAfterMismatch.current_process_id, mismatch.process.id);
      assert.equal(wrongAfter.status, "FREE");
      assert.equal(wrongAfter.current_process_id, null);
      assert.equal(exitCount, 0);
      assert.equal(linkedCount, 0);
    } finally {
      await observer.$disconnect();
    }

    const externalResponse = await fetch(`${baseUrl}/api/v1/impound-processes/${external.process.id}/exits`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        destination_type: "AUTHORITY",
        destination_ref: "REF-EXTERNA-T05",
        exit_at: new Date().toISOString(),
        reason: "Entrega a orgao externo",
        ...(await authorizedExit({ tenantId: tenant.id }, external.process.id, admin)),
      }),
    });
    assert.equal(externalResponse.status, 201, await externalResponse.text());
    assert.equal(
      await admin.impoundProcess.count({ where: { tenant_id: tenant.id, origin_process_id: external.process.id } }),
      0,
      "destino externo nao abre passagem local",
    );
    const [externalAudit, ...moreAudits] = await admin.$queryRawUnsafe<Array<{ metadata: Record<string, unknown> }>>(
      `SELECT metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'impound.exit_to_other_destination'`,
      tenant.id,
    );
    assert.ok(externalAudit && moreAudits.length === 0, "a rota grava uma auditoria para o ato final");
    for (const key of ["court_case_number", "courtCaseNumber", "destinationRef", "reason", "tenantId", "tenant_id", "reference", "issuerName", "issuerBody"]) {
      assert.equal(key in externalAudit.metadata, false, `a auditoria nao pode carregar ${key}`);
    }
    const externalSpot = await admin.yardSpot.findUnique({ where: { id: external.spot.id } });
    assert.equal(externalSpot?.status, "FREE");
    assert.equal(externalSpot?.current_process_id, null);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
