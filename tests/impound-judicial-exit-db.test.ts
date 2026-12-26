import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-07/T-23/T-24 exigem DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Json = Record<string, any>;

// B-LEG-M01-01b (T-07/T-23/T-24) — saída judicial no PG16 pela rota real: o snapshot fotografia o débito apurado
// (settledTotal>0, debtsSettled:false), NÃO quita nem congela (linhas de encargo antes/depois iguais, sem
// settled_at novo), debt_open_amount = soma apurada, auditoria allowlistada; diária não calculada → 409.
test("T-07/T-23/T-24: snapshot judicial gravado sem quitar; auditoria allowlist; diaria nao calculada -> 409", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;

  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }, { resetChargeRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
        import("../src/modules/charging/charge.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const tenant = { id: randomUUID(), name: `T07 ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(), tenantId: tenant.id, name: "Operador T-07", email: `t07-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const, branchIds: [] as const, teams: [] as const, status: "active" as const, createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t07-${tenant.id.slice(0, 8)}` } });
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil T-07", scope: "PUBLIC_AGREEMENT" } });
    const branchId = await insertFilialSql(admin, tenant.id);
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio T-07", address: "Endereco" } });

    const seed = async (tag: string, enteredAt: Date) => {
      const process = await admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id, yard_id: yard.id, profile_id: profile.id,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
          status: "ACTIVE_CUSTODY", entered_at: enteredAt, origin_authority: `Autoridade ${tag}`,
          vehicle_unidentified: false, vehicle_plate: `T07${tag}`,
        },
      });
      await admin.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "150.00", total_amount: "150.00" } });
      return process;
    };
    const settled = await seed("OK", new Date(Date.now() - 60_000));
    const shortfall = await seed("SHORT", new Date(Date.now() - 10 * 86_400_000));

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "manager",
      // AJUSTE-PEQUENO-SEM-EMENDA (B-GRV-VALOR-SEM-PERMISSAO): charging:read entra no cabecalho porque
      // este teste afirma os VALORES do debito na resposta (debtOpenAmount/settledTotal "150.00"), e o
      // servidor agora so devolve valor a quem tem charging:read. O ator e legacy_headers: o cabecalho
      // INTERSECTA a expansao do papel manager (que ja contem charging:read), so remove — nunca acrescenta.
      "x-permissions": "impound:read,impound:transition,release:process,charging:read",
    };
    const judicialBody = (documentId?: string) => ({
      court_case_number: "0001234-56.2026.8.26.0100", court_name: "1a Vara Civel", officer_name: "Oficial de Justica",
      officer_functional_id: "FUNC-123", order_reference: "Oficio 123/2026",
      ...(documentId ? { document_id: documentId } : {}),
      exit_at: new Date().toISOString(),
    });
    const mandado = async (processId: string) => {
      const row = await admin.attachment.create({
        data: { tenant_id: tenant.id, entity_type: "custody_document", entity_id: processId, file_url: "local://mandado", status: "stored", metadata: { documentType: "mandado" } },
        select: { id: true },
      });
      return row.id;
    };
    const post = (processId: string, documentId?: string) => fetch(`${baseUrl}/api/v1/impound-processes/${processId}/judicial-exit`, { method: "POST", headers, body: JSON.stringify(judicialBody(documentId)) });
    const chargeLines = (processId: string) => admin.processCharge.findMany({ where: { tenant_id: tenant.id, process_id: processId }, orderBy: { created_at: "asc" } });

    const before = await chargeLines(settled.id);
    const settledDoc = await mandado(settled.id);
    const response = await post(settled.id, settledDoc);
    const text = await response.text();
    assert.equal(response.status, 201, text);
    const body = JSON.parse(text) as { data: Json };
    assert.equal(body.data.kind, "JUDICIAL");
    assert.equal(body.data.orderDocumentId, settledDoc, "o mandado anexado volta no ato (a tela relê a mesma coisa)");
    assert.equal(body.data.debtOpenAmount, "150.00", "saldo aberto = soma apurada (centavo exato)");
    assert.equal(body.data.debtSnapshot.settledTotal, "150.00", "T-23: settledTotal > 0.00");
    assert.equal(body.data.debtSnapshot.debtsSettled, false, "T-23: débito calculado, NÃO quitado");
    assert.equal("overAccruedDailyIds" in body.data.debtSnapshot, false, "snapshot SEM IDs internos");

    const after = await chargeLines(settled.id);
    assert.deepEqual(after.map((c) => ({ id: c.id, kind: c.kind, total: c.total_amount.toString(), settled: c.settled_at?.toISOString() ?? null })),
      before.map((c) => ({ id: c.id, kind: c.kind, total: c.total_amount.toString(), settled: c.settled_at?.toISOString() ?? null })),
      "T-07: linhas de encargo antes/depois iguais — judicial NÃO quita");
    assert.ok(after.every((c) => c.settled_at === null), "T-07: nenhum settled_at novo");

    const exitRow = await admin.processExit.findFirstOrThrow({ where: { tenant_id: tenant.id, process_id: settled.id } });
    assert.equal(exitRow.debt_open_amount?.toFixed(2), "150.00");
    assert.equal(exitRow.order_document_id, settledDoc, "o mandado fica gravado no ato");
    const snapshot = exitRow.debt_snapshot as Json;
    assert.equal(snapshot.settledTotal, "150.00");
    assert.equal(snapshot.debtsSettled, false);
    assert.equal("overAccruedDailyIds" in snapshot, false);

    const audit = await admin.auditLog.findFirstOrThrow({ where: { tenant_id: tenant.id, action: "impound.exit_by_court_order" } });
    const metadata = audit.metadata as Json;
    for (const key of ["processId", "exitId", "kind", "destinationType", "actorId", "occurredAt"]) {
      assert.ok(key in metadata, `auditoria preserva ${key}`);
    }
    for (const forbidden of ["court_case_number", "courtCaseNumber", "court_name", "officer_name", "order_reference", "debt_open_amount", "debtSnapshot"]) {
      assert.equal(forbidden in metadata, false, `auditoria NÃO carrega ${forbidden} (M11 morre aqui)`);
    }

    // B-SAIDA-JUDICIAL-MANDADO — sem o mandado, 422 e o veículo não sai (M-mandado morre aqui).
    const shortBefore = await admin.impoundProcess.findUniqueOrThrow({ where: { id: shortfall.id } });
    const shortExitsBefore = await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: shortfall.id } });
    const noMandadoResponse = await post(shortfall.id);
    const noMandadoText = await noMandadoResponse.text();
    assert.equal(noMandadoResponse.status, 422, noMandadoText);
    assert.equal((JSON.parse(noMandadoText) as { error: { reason: string } }).error.reason, "judicial_order_document_required");
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: shortfall.id } }), shortExitsBefore, "sem mandado nada é gravado");

    // T-24 — diária não calculada (dailyShortfall>0): com mandado, 409 charges_missing, zero mutação.
    const shortDoc = await mandado(shortfall.id);
    const shortResponse = await post(shortfall.id, shortDoc);
    const shortText = await shortResponse.text();
    assert.equal(shortResponse.status, 409, shortText);
    assert.equal((JSON.parse(shortText) as { error: { reason: string } }).error.reason, "charges_missing");
    const shortAfter = await admin.impoundProcess.findUniqueOrThrow({ where: { id: shortfall.id } });
    assert.equal(shortAfter.status, shortBefore.status);
    assert.equal(shortAfter.frozen_at?.toISOString() ?? null, shortBefore.frozen_at?.toISOString() ?? null);
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: shortfall.id } }), shortExitsBefore);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
