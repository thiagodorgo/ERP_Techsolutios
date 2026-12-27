import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRlsBudget } from "../src/database/rls.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { registerLegacyCheckInTx, RlsPrismaLegacyCheckRepository } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService } from "../src/modules/release/legacy-billed-period-check.service.js";
import { parseLegacyCheckBody } from "../src/modules/release/legacy-billed-period-check.validators.js";
import { LegacyBilledPeriodCheckController } from "../src/modules/release/release.controller.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("conferência mista no Postgres: recusa atômica, confirmação única e auditoria por cobrança", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "O job postgres fornece DATABASE_URL");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try { await role.drop(); } finally { await admin.$disconnect(); }
  });
  const tenant_id = randomUUID();
  const user_id = randomUUID();
  await admin.tenant.create({ data: { id: tenant_id, name: "Conferência", slug: `n8-${tenant_id.slice(0, 8)}` } });
  await admin.user.create({ data: { id: user_id, tenant_id, name: "Conferente", email: `${user_id}@example.com` } });
  await admin.userAccessScope.create({ data: { tenant_id, user_id, created_by: user_id, updated_by: user_id, scope_type: "ORGANIZATION" } });
  const daily = await admin.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
  const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Higienização" } });
  const profile = await admin.jurisdictionProfile.create({ data: {
    tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: daily.id,
  } });
  const branch = await admin.branch.create({ data: { tenant_id, name: "Filial", code: "entrada" } });
  const yard = await admin.yard.create({ data: { tenant_id, name: "Pátio", address: "Endereço", branch_id: branch.id } });
  const batch = await admin.legacyImportBatch.create({ data: {
    tenant_id, source_snapshot: "registro", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
  } });
  const table = await admin.priceTable.create({ data: {
    tenant_id, name: "Tabela", branch_id: branch.id, status: "published", valid_from: new Date("2026-06-01T00:00:00Z"),
  } });
  await admin.tariff.create({ data: {
    tenant_id, price_table_id: table.id, service_catalog_id: service.id, unit_price: "50.00", billing_mode: "UNIT", origin: "test",
  } });
  const custody = await admin.impoundProcess.create({ data: {
    tenant_id, profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade",
    vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo",
    status: "ACTIVE_CUSTODY", entered_at: new Date("2026-06-10T17:30:00Z"),
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const key = randomUUID();
  await admin.legacyRecordMap.create({ data: {
    tenant_id, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
    target_model: "ImpoundProcess", target_id: custody.id, relation_type: "1:1", import_batch_id: batch.id,
  } });
  const actor: ChargeActorContext = {
    tenantId: tenant_id, userId: user_id, roles: ["manager"], permissions: ["charging:settle", "charging:create", "release:process"],
  };
  const accessScopes = new RlsUserAccessScopeRepository(role.client);
  const impound = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, accessScopes);
  const checks = new LegacyBilledPeriodCheckService({
    repository: new RlsPrismaLegacyCheckRepository(role.client),
    getProcess: (who, id) => impound.get(who, id),
    accessScopes,
    accrueProcess: async () => ({ examined: true, accrued: 0, errors: 0 }),
    resolveTariff: async () => undefined,
    clock: () => new Date("2026-06-20T18:00:00Z"),
  });
  const controller = new LegacyBilledPeriodCheckController(async () => checks);
  const register = (new_items: unknown[], expected_check_id: string | null = null) => controller.register({
    tenantContext: actor, params: { processId: custody.id },
    body: {
      status: "confirmed", nothing_billed: true, expected_check_id, note: expected_check_id ? "Revisão" : null,
      other_charges: { answer: "posted", new_items },
    },
  } as unknown as Request);
  const snapshot = async () => ({
    charges: await admin.processCharge.findMany({ where: { tenant_id, process_id: custody.id }, orderBy: { id: "asc" } }),
    checks: await admin.legacyBilledPeriodCheck.findMany({ where: { tenant_id, impound_process_id: custody.id }, orderBy: { seq: "asc" } }),
    audits: await admin.auditLog.findMany({ where: { tenant_id, entity: "legacy_billed_period_check" }, orderBy: { id: "asc" } }),
  });
  const catalog = { service_catalog_id: service.id, quantity: "1", seen_unit_price_cents: 5000 };
  const manual = { kind: "ADDITIONAL", description: "Lavagem", amount: "19.35" };
  const shown = [{ id: service.id, name: "Higienização" }];
  const confirmed = { ...manual, distinct_from_catalog: true, confirmed_catalog_services: shown };
  const empty = await snapshot();
  await t.test("conferência só bloqueia a edição dos serviços usados", async () => {
    const otherTenant = await admin.tenant.create({ data: { name: "Outra organização", slug: `n8-${randomUUID()}` } });
    const otherService = await admin.serviceCatalog.create({ data: { tenant_id: otherTenant.id, name: "Outro serviço" } });
    const writer = new pg.Client({ connectionString: url, statement_timeout: 20_000, connectionTimeoutMillis: 5_000 });
    await writer.connect();
    const rolledBack = new Error("Encerra a conferência sem alterar a fixture dos demais casos");
    const newName = "Higienização revisada";
    let rename: Promise<pg.QueryResult> | undefined;
    try {
      const { rows: [{ pid: writerPid }] } = await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await assert.rejects(withTenantRlsBudget(role.client, tenant_id, { maxWait: 5_000, timeout: 25_000 }, async (tx) => {
        const [{ pid: checkPid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        await assert.rejects(registerLegacyCheckInTx(tx, {
          ...parseLegacyCheckBody({
            status: "confirmed", nothing_billed: true, expected_check_id: null,
            other_charges: { answer: "posted", new_items: [catalog, manual] },
          }),
          tenantId: tenant_id, processId: custody.id, actor, now: new Date("2026-06-20T18:00:00Z"),
        }), { reason: "legacy_mixed_charge_needs_confirmation" });

        // A recusa acontece depois da leitura dos nomes. A transação segue aberta e mantém as travas.
        await writer.query("SET lock_timeout = '2s'");
        const edit = await writer.query(
          "UPDATE service_catalog SET name = $1 WHERE tenant_id = $2 AND id = $3",
          ["Outro serviço revisado", otherTenant.id, otherService.id],
        );
        assert.equal(edit.rowCount, 1);

        await writer.query("SET lock_timeout = '0'");
        rename = writer.query("UPDATE service_catalog SET name = $1 WHERE tenant_id = $2 AND id = $3", [newName, tenant_id, service.id]);
        let renameFinished = false;
        void rename.then(() => { renameFinished = true; }, () => { renameFinished = true; });
        const deadline = Date.now() + 5_000;
        let blocked = false;
        while (!blocked && !renameFinished && Date.now() < deadline) {
          const [wait] = await admin.$queryRaw<[{ blocked: boolean }]>`SELECT ${checkPid}::int = ANY(pg_blocking_pids(${writerPid}::int)) AS blocked`;
          blocked = wait.blocked;
        }
        assert.ok(blocked, "O PostgreSQL não registrou a conferência como bloqueadora da renomeação");
        throw rolledBack;
      }), (error) => error === rolledBack);
      assert.equal((await rename)?.rowCount, 1);
      assert.equal((await admin.serviceCatalog.findUniqueOrThrow({ where: { id: service.id } })).name, newName);
    } finally {
      try { await rename; } finally { await writer.end(); }
      await admin.serviceCatalog.update({ where: { id: service.id }, data: { name: service.name } });
    }
  });

  for (const items of [[catalog, manual], [confirmed, catalog, { ...manual, description: "Limpeza" }]]) {
    const refusal = await register(items);
    assert.equal(refusal.status, 422);
    assert.ok(refusal.body.error && "catalog_names" in refusal.body.error);
    assert.equal(refusal.body.error.reason, "legacy_mixed_charge_needs_confirmation");
    assert.deepEqual(refusal.body.error.catalog_names, ["Higienização"]);
    assert.deepEqual(refusal.body.error.catalog_services, shown);
    assert.equal(refusal.body.error.typed_items.length, items.length - 1);
    assert.deepEqual(await snapshot(), empty);
  }
  await assert.rejects(register([catalog, { ...confirmed, description: "HIGIENIZACAO" }]),
    { statusCode: 422, reason: "legacy_mixed_charge_repeated" });
  assert.deepEqual(await snapshot(), empty);

  assert.equal((await register([catalog, { ...manual, distinct_from_catalog: true }])).status, 422);
  assert.deepEqual(await snapshot(), empty);
  await admin.serviceCatalog.update({ where: { id: service.id }, data: { name: "Lavagem externa" } });
  const renamed = await register([catalog, confirmed]);
  assert.equal(renamed.status, 422);
  assert.deepEqual(await snapshot(), empty);
  await admin.serviceCatalog.update({ where: { id: service.id }, data: { name: "Higienização" } });
  const extra = await admin.serviceCatalog.create({ data: { tenant_id, name: "Enceramento" } });
  await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id: extra.id, unit_price: "50.00", billing_mode: "UNIT", origin: "test" } });
  const extraCatalog = { service_catalog_id: extra.id, quantity: "1", seen_unit_price_cents: 5000 };
  assert.equal((await register([catalog, extraCatalog, confirmed])).status, 422);
  assert.deepEqual(await snapshot(), empty);
  assert.equal((await register([catalog, confirmed])).status, 201);
  const written = await snapshot();
  assert.deepEqual([written.charges.length, written.checks.length, written.audits.length], [2, 1, 1]);
  const typed = written.charges.find((line) => line.service_catalog_id === null)!;
  assert.equal(typed.total_amount.toFixed(2), "19.35");
  assert.equal(written.charges.find((line) => line.service_catalog_id === service.id)!.total_amount.toFixed(2), "50.00");
  const metadata = written.audits[0]!.metadata as Record<string, unknown>;
  assert.deepEqual(metadata.mixedChargeConfirmations, [{ chargeId: typed.id, code: "distinct_from_catalog", catalogServices: shown }]);
  assert.doesNotMatch(JSON.stringify(metadata), /Lavagem|19\.35/);
  await assert.rejects(register([catalog, confirmed]), { statusCode: 409, reason: "legacy_billed_period_changed" });
  const correction = await register([{ ...manual, description: "Limpeza" }], written.checks[0]!.id);
  assert.equal(correction.status, 422);
  assert.ok(correction.body.error);
  assert.equal(correction.body.error.reason, "legacy_mixed_charge_needs_confirmation");
  assert.deepEqual(await snapshot(), written);
});
