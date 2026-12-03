import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M01-03 entry money DB requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL and use the backend-postgres job to execute this test.",
  });
} else {
  test("B-LEG-M01-03 DB: três sweeps após 01/01→04/01 criam quatro diárias uma única vez", async () => {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@prisma/client"),
    ]);
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    type Tariff = import("../src/modules/tariffs/tariff.types.js").Tariff;
    type TariffResolver = import("../src/modules/tariffs/tariff-resolution.js").TariffResolver;

    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    const impound = new ImpoundService(new RlsPrismaImpoundRepository(client));
    const chargeRepository = new RlsPrismaChargeRepository(client);
    const makeTariff = (): Tariff => ({
      id: randomUUID(),
      tenantId: "stub",
      priceTableId: randomUUID(),
      name: "Diária",
      unitPrice: 10,
      currency: "BRL",
      origin: "test",
      status: "active",
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    let barrierEnabled = false;
    let barrierArrivals = 0;
    let releaseBarrier!: () => void;
    const firstConcurrentResolution = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const resolver: TariffResolver = async (): Promise<Tariff> => {
      if (barrierEnabled) {
        barrierArrivals += 1;
        if (barrierArrivals === 3) releaseBarrier();
        await firstConcurrentResolution;
      }
      return makeTariff();
    };
    const charging = new ChargeService(chargeRepository, resolver);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let tenantId: string | undefined;

    try {
      const tenant = await client.tenant.create({
        data: { name: `M01-03 Tenant ${suffix}`, slug: `m01-03-${suffix}` },
      });
      tenantId = tenant.id;
      const user = await client.user.create({
        data: {
          tenant_id: tenant.id,
          name: "Operador M01-03",
          email: `m01-03-${suffix}@example.com`,
        },
      });
      const serviceCatalog = await client.serviceCatalog.create({
        data: { tenant_id: tenant.id, name: `Diária M01-03 ${suffix}` },
      });
      const profile = await client.jurisdictionProfile.create({
        data: {
          tenant_id: tenant.id,
          name: `Perfil M01-03 ${suffix}`,
          scope: "PUBLIC_AGREEMENT",
          daily_model: "ROLLING_24H",
          daily_cap: "SIX_MONTHS",
          daily_service_catalog_id: serviceCatalog.id,
        },
      });
      const actor = {
        tenantId: tenant.id,
        userId: user.id,
        roles: ["manager" as const],
        permissions: ["impound:read", "impound:create", "charging:read", "charging:create"] as const,
      };
      const process = await impound.create(actor, {
        profile_id: profile.id,
        origin_authority: "Autoridade solicitante",
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria de recepção",
      });
      const originalEntry = new Date("2026-01-01T03:00:00.000Z");
      await client.impoundProcess.updateMany({
        where: { tenant_id: tenant.id, id: process.id },
        data: { entered_at: originalEntry, status: "ACTIVE_CUSTODY" },
      });

      const firstAsOf = new Date("2026-01-06T03:00:00.000Z");
      const initial = await charging.accrueProcess(tenant.id, process.id, firstAsOf);
      assert.equal(initial.accrued, 5, "01/01→06/01 acumula cinco diárias iniciais");

      const originalDailies = await client.processCharge.findMany({
        where: { tenant_id: tenant.id, process_id: process.id, kind: "DAILY" },
        orderBy: { period_seq: "asc" },
      });
      assert.equal(originalDailies.length, 5);

      const correctedEntry = new Date("2026-01-04T03:00:00.000Z");
      await client.impoundProcess.updateMany({
        where: { tenant_id: tenant.id, id: process.id },
        data: { entered_at: correctedEntry },
      });
      const overAccrued = originalDailies.filter(
        (line) => line.ref_date !== null && line.ref_date.toISOString().slice(0, 10) < "2026-01-04",
      );
      assert.equal(overAccrued.length, 3, "a correção para 04/01 estorna 01–03/01");
      const reversed = await chargeRepository.reverseDailyCharges({
        tenantId: tenant.id,
        processId: process.id,
        estornos: overAccrued.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
        description: "Estorno de diária sobre-acumulada (correção da data de entrada)",
        actorId: user.id,
        occurredAt: firstAsOf,
      });
      assert.equal(reversed, 3);

      const sweepAsOf = new Date("2026-01-10T03:00:00.000Z");
      barrierEnabled = true;
      const sweeps = await Promise.all([
        charging.accrueProcess(tenant.id, process.id, sweepAsOf),
        charging.accrueProcess(tenant.id, process.id, sweepAsOf),
        charging.accrueProcess(tenant.id, process.id, sweepAsOf),
      ]);
      assert.equal(
        sweeps.reduce((sum, sweep) => sum + sweep.accrued, 0),
        4,
        "três sweeps concorrentes criam somente as quatro coberturas faltantes",
      );
      assert.ok(barrierArrivals >= 3, "os três sweeps atravessaram o pré-filtro antes da primeira escrita");

      const totals = await client.$queryRaw<Array<{ total: string; dailies: number }>>`
        SELECT to_char(COALESCE(sum(total_amount), 0), 'FM999999999999990.00') AS total,
               count(*) FILTER (WHERE kind = 'DAILY')::int AS dailies
        FROM process_charges
        WHERE tenant_id = ${tenant.id}::uuid AND process_id = ${process.id}::uuid
      `;
      assert.equal(totals[0]?.total, "60.00", "total líquido após a correção e os sweeps");
      assert.equal(totals[0]?.dailies, 9, "cinco DAILY históricas e quatro novas, sem duplicata concorrente");

      const replay = await charging.accrueProcess(tenant.id, process.id, sweepAsOf);
      assert.equal(replay.accrued, 0, "replay após a concorrência é idempotente");
    } finally {
      if (tenantId) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM process_charges WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM daily_accrual_runs WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM service_catalog WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
        });
      }
      await client.$disconnect();
    }
  });
}
