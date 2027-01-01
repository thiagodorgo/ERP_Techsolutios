import { checkEntryCap, entryCapCases, entryCapDates } from "./helpers/entry-daily-cap.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { dailyNetCents } from "../src/modules/charging/charge.repository.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

const connectionString = process.env.DATABASE_URL;

function businessDates() {
  // Uma âncora por caso: preparação e expectativas usam o mesmo dia de negócio.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string): string => parts.find((item) => item.type === type)!.value;
  const today = `${part("year")}-${part("month")}-${part("day")}`;
  function businessDateOffset(offsetDays: number): string {
    const date = new Date(`${today}T12:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + offsetDays);
    return date.toISOString().slice(0, 10);
  }

  function businessMidnightOffset(offsetDays: number): Date {
    return new Date(`${businessDateOffset(offsetDays)}T03:00:00.000Z`);
  }
  return { businessDateOffset, businessMidnightOffset };
}

test("B-P-TESTE-DATAS: a fixture mantém as datas ao atravessar a meia-noite de negócio", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T02:59:59.999Z") });
  const dates = businessDates();
  assert.equal(dates.businessDateOffset(0), "2026-12-31");
  t.mock.timers.setTime(new Date("2027-01-01T03:00:00.001Z").getTime());
  assert.equal(dates.businessDateOffset(0), "2026-12-31");
  assert.equal(dates.businessDateOffset(-7), "2026-12-24");
  assert.equal(dates.businessMidnightOffset(-7).toISOString(), "2026-12-24T03:00:00.000Z");
});

if (!connectionString) {
  test("B-LEG-M01-03 entry money DB requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL and use the backend-postgres job to execute this test.",
  });
} else {
  test("B-LEG-M01-03 DB: três sweeps após correção retroativa criam quatro diárias uma única vez", async (t) => {
    // A autorização diária e todas as operações usam o mesmo dia, mesmo na virada de São Paulo.
    t.mock.timers.enable({ apis: ["Date"], now: new Date() });
    const { businessDateOffset, businessMidnightOffset } = businessDates();
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    type Tariff = import("../src/modules/tariffs/tariff.types.js").Tariff;
    type TariffResolver = import("../src/modules/tariffs/tariff-resolution.js").TariffResolver;

    const client = createPrismaClient(connectionString);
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
      await seedVehicleType(client, tenant.id);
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
      // B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor: pátio sintético da organização.
      const yard = await client.yard.create({
        data: { tenant_id: tenant.id, branch_id: await insertFilialSql(client, tenant.id), name: `Pátio M01-03 ${suffix}`, address: "Rua Sintética, 1" },
      });
      const minimumEntry = {
        vehicle_brand: "Fiat",
        owner_name: "Proprietario de teste",
        vehicle_model: "Uno",
        vehicle_color: "Prata",
        removal_document_number: "REM-2026-0001",
        yard_id: yard.id,
      };
      const actor = {
        tenantId: tenant.id,
        userId: user.id,
        roles: ["manager" as const],
        permissions: ["impound:read", "impound:create", "charging:read", "charging:create"] as const,
      };
      const process = await impound.create(actor, withSeededVehicleType(actor, {
        ...minimumEntry,
        vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
        profile_id: profile.id,
        origin_authority: "Autoridade solicitante",
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria de recepção",
      }));
      const originalEntry = businessMidnightOffset(-10);
      await client.impoundProcess.updateMany({
        where: { tenant_id: tenant.id, id: process.id },
        data: { entered_at: originalEntry, status: "ACTIVE_CUSTODY" },
      });

      const firstAsOf = businessMidnightOffset(-5);
      const initial = await charging.accrueProcess(tenant.id, process.id, firstAsOf);
      assert.equal(initial.accrued, 5, "01/01→06/01 acumula cinco diárias iniciais");

      const originalDailies = await client.processCharge.findMany({
        where: { tenant_id: tenant.id, process_id: process.id, kind: "DAILY" },
        orderBy: { period_seq: "asc" },
      });
      assert.equal(originalDailies.length, 5);

      const correctedEntry = businessMidnightOffset(-7);
      await client.impoundProcess.updateMany({
        where: { tenant_id: tenant.id, id: process.id },
        data: { entered_at: correctedEntry },
      });
      const overAccrued = originalDailies.filter(
        (line) => line.ref_date !== null && line.ref_date.toISOString().slice(0, 10) < businessDateOffset(-7),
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

      const sweepAsOf = businessMidnightOffset(-1);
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

      const reconciledLines = await chargeRepository.listCharges({ tenantId: tenant.id, processId: process.id });
      assert.deepEqual(
        reconciledLines
          .filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, reconciledLines) > 0)
          .map((line) => line.refDate)
          .sort(),
          [businessDateOffset(-7), businessDateOffset(-6), businessDateOffset(-5), businessDateOffset(-4), businessDateOffset(-3), businessDateOffset(-2)],
        "o multiconjunto ativo contém as quatro datas faltantes e as duas coberturas preservadas",
      );
      assert.deepEqual(
        reconciledLines
          .filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, reconciledLines) === 0)
          .map((line) => line.refDate)
          .sort(),
        [businessDateOffset(-10), businessDateOffset(-9), businessDateOffset(-8)],
        "os três estornos deixam líquido zero sem apagar o histórico",
      );

      const replay = await charging.accrueProcess(tenant.id, process.id, sweepAsOf);
      assert.equal(replay.accrued, 0, "replay após a concorrência é idempotente");

      const fallbackProcess = await impound.create(actor, withSeededVehicleType(actor, {
        ...minimumEntry,
        vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
        profile_id: profile.id,
        origin_authority: "Autoridade solicitante",
        vehicle_unidentified: true,
        unidentified_reason: "Fallback ordinal misto",
      }));
      const fallbackEntry = businessMidnightOffset(-12);
      const fallbackAsOf = businessMidnightOffset(-8);
      await client.impoundProcess.updateMany({
        where: { tenant_id: tenant.id, id: fallbackProcess.id },
        data: { entered_at: fallbackEntry, status: "ACTIVE_CUSTODY" },
      });
      for (const [index, refDate] of [businessDateOffset(-12), businessDateOffset(-10), businessDateOffset(-600)].entries()) {
        const seeded = await chargeRepository.accrueDailyCharge({
          tenantId: tenant.id,
          processId: fallbackProcess.id,
          periodSeq: index + 1,
          refDate,
          unitAmount: "10.00",
          currency: "BRL",
          occurredAt: fallbackAsOf,
        });
        assert.equal(seeded.created, true, `semeadura do fallback direto ${index + 1}`);
      }
      const coveredByFallback = await chargeRepository.accrueDailyCharge({
        tenantId: tenant.id,
        processId: fallbackProcess.id,
        duePeriodSeq: 2,
        refDateOccurrence: 1,
        refDate: businessDateOffset(-11),
        unitAmount: "10.00",
        currency: "BRL",
        occurredAt: fallbackAsOf,
      });
      assert.equal(coveredByFallback.created, false, "o repositório sob lock aplica a órfã à primeira lacuna de U, não ao prefixo absoluto");
    } finally {
      if (tenantId) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM process_charges WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM daily_accrual_runs WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM vehicle_types WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM service_catalog WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
        });
      }
      await client.$disconnect();
    }
  });
  // AT-01 (VOLTA conf-pr676-seg-7-559 · dinheiro) — a correção da data de entrada pelo serviço REAL do produto
  // (ImpoundService sobre RlsPrismaImpoundRepository) é UMA transação: processo, evento de correção, estornos,
  // diárias retroativas, eventos financeiros, head/hash e âncoras em audit_logs mudam juntos ou nada muda. O
  // retrato é lido pelo client FORA da transação abortada; comparar só o total não basta.
  test("B-LEG-M01-03 DB (AT1–AT4): correção da entrada é atômica com a reconciliação das diárias", async (t) => {
    // O grant não pode vencer entre os subtestes; setTimeout continua no relógio real.
    t.mock.timers.enable({ apis: ["Date"], now: new Date() });
    const { businessDateOffset, businessMidnightOffset } = businessDates();
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { closeDailiesInReleaseTransaction } = await import("../src/modules/charging/charge.accrual.service.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { PrismaChargeRepository, RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    type Tariff = import("../src/modules/tariffs/tariff.types.js").Tariff;

    const marker = "injected-entry-correction-failure";
    const client = createPrismaClient(connectionString);
    const impound = new ImpoundService(new RlsPrismaImpoundRepository(client));
    const chargeRepository = new RlsPrismaChargeRepository(client);
    const stubTariff = async (): Promise<Tariff> => ({
      id: randomUUID(), tenantId: "stub", priceTableId: randomUUID(), name: "Diária", unitPrice: 10, currency: "BRL",
      origin: "test", status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date(),
    });
    const charging = new ChargeService(chargeRepository, stubTariff);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let tenantId: string | undefined;

    async function patched<T extends object, K extends keyof T>(target: T, key: K, replacement: T[K], run: () => Promise<void>): Promise<void> {
      const original = target[key];
      target[key] = replacement;
      try {
        await run();
      } finally {
        target[key] = original;
      }
    }

    try {
      const tenant = await client.tenant.create({ data: { name: `M01-03 AT Tenant ${suffix}`, slug: `m01-03-at-${suffix}` } });
      await seedVehicleType(client, tenant.id);
      tenantId = tenant.id;
      const requesterUser = await client.user.create({ data: { tenant_id: tenant.id, name: "Operador AT", email: `m01-03-at-req-${suffix}@example.com` } });
      const approverUser = await client.user.create({ data: { tenant_id: tenant.id, name: "Aprovador AT", email: `m01-03-at-apr-${suffix}@example.com` } });
      await client.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: approverUser.id, scope_type: "ORGANIZATION", created_by: approverUser.id, updated_by: approverUser.id } });
      const serviceCatalog = await client.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Diária AT ${suffix}` } });
      const profile = await client.jurisdictionProfile.create({
        data: { tenant_id: tenant.id, name: `Perfil AT ${suffix}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: serviceCatalog.id },
      });
      const yard = await client.yard.create({ data: { tenant_id: tenant.id, branch_id: await insertFilialSql(client, tenant.id), name: `Pátio AT ${suffix}`, address: "Rua Sintética, 2" } });
      // Tarifa publicada genérica (sem filial, escopo ou categoria): a que a reconciliação retroativa resolve DENTRO da tx.
      const priceTable = await client.priceTable.create({ data: { tenant_id: tenant.id, name: `Tabela AT ${suffix}`, status: "published" } });
      const tariff = await client.tariff.create({ data: { tenant_id: tenant.id, price_table_id: priceTable.id, service_catalog_id: serviceCatalog.id, name: "Diária", billing_mode: "DAILY", unit_price: "10.00", origin: "test" } });
      const creator = { tenantId: tenant.id, userId: requesterUser.id, roles: ["manager"], permissions: ["impound:read", "impound:create"] };
      const requester = { tenantId: tenant.id, userId: requesterUser.id, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
      const approver = { tenantId: tenant.id, userId: approverUser.id, roles: ["manager"], permissions: ["late_entry:grant"] };
      await impound.grantLateEntry(approver as never, { requester_user_id: requesterUser.id, reason: "Documento recebido após conferência" });

      async function createProcessAt(entry: Date, asOf?: Date): Promise<string> {
        const process = await impound.create(creator as never, withSeededVehicleType(creator, {
          owner_name: "Proprietario de teste", vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, vehicle_brand: "Fiat", vehicle_model: "Uno", vehicle_color: "Prata", removal_document_number: `REM-AT-${randomUUID().slice(0, 8)}`,
          yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade solicitante", vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria de recepção",
        }));
        await client.impoundProcess.updateMany({ where: { tenant_id: tenant.id, id: process.id }, data: { entered_at: entry, status: "ACTIVE_CUSTODY" } });
        if (asOf) await charging.accrueProcess(tenant.id, process.id, asOf);
        return process.id;
      }

      async function snapshot(processId: string): Promise<unknown> {
        const processRow = await client.impoundProcess.findFirst({ where: { tenant_id: tenant.id, id: processId } });
        const events = await client.custodyEvent.findMany({ where: { tenant_id: tenant.id, process_id: processId }, orderBy: { seq: "asc" } });
        const anchors = await client.$queryRaw<Array<{ id: string; seq: number; hash: string }>>`
          SELECT id::text AS id, (metadata->>'seq')::int AS seq, metadata->>'hash' AS hash FROM audit_logs
          WHERE tenant_id = ${tenant.id}::uuid AND action = 'impound.custody_event.appended' AND metadata->>'processId' = ${processId}
          ORDER BY (metadata->>'seq')::int ASC
        `;
        const charges = await client.processCharge.findMany({ where: { tenant_id: tenant.id, process_id: processId }, orderBy: [{ created_at: "asc" }, { id: "asc" }] });
        return {
          process: processRow
            ? { enteredAt: processRow.entered_at?.toISOString(), seq: processRow.custody_seq_head, hash: processRow.custody_hash_head, updatedAt: processRow.updated_at.toISOString(), updatedBy: processRow.updated_by }
            : null,
          events: events.map((event) => [event.id, event.seq, event.type, event.hash, JSON.stringify(event.payload)]),
          anchors: anchors.map((anchor) => [anchor.id, Number(anchor.seq), anchor.hash]),
          charges: charges.map((charge) => [charge.id, charge.kind, charge.total_amount.toFixed(2), charge.adjustment_of_charge_id]),
        };
      }

      async function totalOf(processId: string): Promise<string | undefined> {
        const rows = await client.$queryRaw<Array<{ total: string }>>`
          SELECT to_char(COALESCE(sum(total_amount), 0), 'FM999999999999990.00') AS total FROM process_charges
          WHERE tenant_id = ${tenant.id}::uuid AND process_id = ${processId}::uuid
        `;
        return rows[0]?.total;
      }

      const originalDay = businessDateOffset(-8);
      const correctedDay = businessDateOffset(-5);
      const asOf = businessMidnightOffset(-3);
      const correctLater = { entered_at: correctedDay, entry_date_reason: "Correção documental" };

      // AT1: falha antes da primeira escrita financeira, no ponto real da reconciliação da unidade.
      const at1 = await createProcessAt(businessMidnightOffset(-8), asOf);
      assert.equal(await totalOf(at1), "50.00");
      const at1Before = await snapshot(at1);
      let at1Calls = 0;
      await patched(ChargeService.prototype, "reconcileDailyAccrual", async function () {
        at1Calls += 1;
        throw new Error(marker);
      }, async () => {
        await assert.rejects(impound.update(requester as never, at1, correctLater), new RegExp(marker));
      });
      assert.equal(at1Calls, 1, "AT1: a injeção foi alcançada");
      assert.deepEqual(await snapshot(at1), at1Before, "AT1: entrada, evento, cadeia e âncoras ficam como antes");
      assert.equal(await totalOf(at1), "50.00");

      // AT2: o estorno REAL escreve e só então falha; nada pode ser publicado.
      const at2 = await createProcessAt(businessMidnightOffset(-8), asOf);
      const at2Before = await snapshot(at2);
      const originalReverse = PrismaChargeRepository.prototype.reverseDailyCharges;
      let at2Reversed = 0;
      await patched(PrismaChargeRepository.prototype, "reverseDailyCharges", async function (this: InstanceType<typeof PrismaChargeRepository>, input) {
        at2Reversed = await originalReverse.call(this, input);
        throw new Error(marker);
      }, async () => {
        await assert.rejects(impound.update(requester as never, at2, correctLater), new RegExp(marker));
      });
      assert.equal(at2Reversed, 3, "AT2: o estorno real escreveu três compensações antes da falha");
      assert.deepEqual(await snapshot(at2), at2Before, "AT2: estornos, eventos financeiros e entrada voltam ao estado anterior");

      // AT3: 04/01→01/01; a primeira diária retroativa é gravada, a segunda falha, e a primeira não sobrevive.
      const at3 = await createProcessAt(businessMidnightOffset(-5), asOf);
      assert.equal(await totalOf(at3), "20.00");
      const at3Before = await snapshot(at3);
      const originalAccrue = PrismaChargeRepository.prototype.accrueDailyCharge;
      let at3Calls = 0;
      await patched(PrismaChargeRepository.prototype, "accrueDailyCharge", async function (this: InstanceType<typeof PrismaChargeRepository>, input) {
        at3Calls += 1;
        if (at3Calls === 2) throw new Error(marker);
        return originalAccrue.call(this, input);
      }, async () => {
        await assert.rejects(impound.update(requester as never, at3, { entered_at: originalDay, entry_date_reason: "Correção documental" }), new RegExp(marker));
      });
      assert.equal(at3Calls, 2, "AT3: a primeira diária retroativa executou e a segunda falhou");
      assert.deepEqual(await snapshot(at3), at3Before, "AT3: a primeira diária retroativa é desfeita com a entrada");
      assert.equal(await totalOf(at3), "20.00");

      // AT3 (sucesso): sem falha, a mesma correção resolve a tarifa publicada dentro da tx e cobra R$ 50,00.
      const at3Ok = await impound.update(requester as never, at3, { entered_at: originalDay, entry_date_reason: "Correção documental" });
      assert.equal(at3Ok.enteredAt?.toISOString(), businessMidnightOffset(-8).toISOString());
      assert.equal(await totalOf(at3), "50.00", "AT3: a correção para mais cedo acumula as três diárias faltantes");

      // AT4: o retry depois da falha do AT1 aplica a correção completa uma vez; repetir não cria nada.
      const returned = await impound.update(requester as never, at1, correctLater);
      assert.equal(returned.enteredAt?.toISOString(), businessMidnightOffset(-5).toISOString());
      assert.equal(await totalOf(at1), "20.00", "AT4: o retry aplica a reconciliação completa");
      const stored = await client.impoundProcess.findFirst({ where: { tenant_id: tenant.id, id: at1 } });
      assert.equal(returned.custodySeqHead, stored?.custody_seq_head, "AT4: o processo devolvido traz o head depois dos eventos financeiros");
      assert.equal(returned.custodyHashHead, stored?.custody_hash_head);
      const adjustments = await client.processCharge.count({ where: { tenant_id: tenant.id, process_id: at1, kind: "ADJUSTMENT" } });
      assert.equal(adjustments, 3, "AT4: três compensações");
      const afterRetry = await snapshot(at1);
      await impound.update(requester as never, at1, correctLater);
      assert.deepEqual(await snapshot(at1), afterRetry, "AT4: repetir a mesma correção não cria linha nem evento");

      for (const scenario of entryCapCases) {
        await t.test(`T-CAP-LEG: ${scenario.name}`, async () => {
          const dates = entryCapDates(scenario);
          const processId = await createProcessAt(dates.entry);
          if (scenario.legacy) {
            const batch = await client.legacyImportBatch.create({ data: {
              tenant_id: tenant.id, source_snapshot: processId, extractor_version: "1",
              transformer_version: "1", dictionary_version: "1", scope: "archive",
            } });
            const source = {
              tenant_id: tenant.id, source_system: "patio_legacy", source_table: "veiculos",
              source_key: processId, import_batch_id: batch.id,
            };
            await client.legacyRecordMap.create({ data: {
              ...source, source_key_normalized: processId, target_model: "ImpoundProcess",
              target_id: processId, relation_type: "1:1",
            } });
            await client.legacyBilledPeriodCheck.create({ data: {
              tenant_id: tenant.id, impound_process_id: processId, status: "confirmed", checked_by: requesterUser.id,
              legacy_billed_through: dates.through, other_charges: "none", other_charge_ids: [],
            } });
            if (scenario.paid) {
              await client.historicalRecord.create({ data: {
                ...source, record_class: "historical", period_state: "closed", payload_schema_version: "veiculos@1",
                payload: { ve_data_pagto: dates.through.toISOString().slice(0, 10) },
              } });
            }
          }
          const book = await checkEntryCap(scenario, dates, {
            tenantId: tenant.id, processId, actorId: requesterUser.id, chargeRepo: chargeRepository, chargeService: charging,
            accrue: () => withTenantRls(client, tenant.id, (tx) => closeDailiesInReleaseTransaction({
              tenantId: tenant.id, processId, occurredAt: dates.cutoff,
            }, tx, undefined, true), { timeout: 60_000 }),
            lowerTariff: () => client.tariff.update({ where: { id: tariff.id }, data: { unit_price: "5.00" } }),
            correct: async (date) => (await impound.update(requester as never, processId, {
              entered_at: date.toISOString(), entry_date_reason: "Correção documental",
            })).enteredAt,
            verify: async () => (await impound.verify(requester as never, processId)).valid,
            total: () => totalOf(processId),
          });
          if (scenario.cheaper) await client.tariff.update({ where: { id: tariff.id }, data: { unit_price: "10.00" } });
          if (process.env.ENTRY_CAP_BOOKS) console.log("CAP_BOOK", scenario.name, JSON.stringify(book));
        });
      }

      await t.test("T-CAP-DB: antecipar entrada com 180 diárias e desconto mantém 180", async () => {
        const cutoff = new Date();
        cutoff.setUTCHours(3, 0, 0, 0);
        cutoff.setUTCDate(cutoff.getUTCDate() - 1);
        const entry = new Date(cutoff);
        entry.setUTCDate(entry.getUTCDate() - 180);
        const processId = await createProcessAt(entry);
        const accrueBatch = () => withTenantRls(
          client,
          tenant.id,
          (tx) => closeDailiesInReleaseTransaction({ tenantId: tenant.id, processId, occurredAt: cutoff }, tx, undefined, true),
          { timeout: 60_000 },
        );
        assert.deepEqual(await accrueBatch(), { examined: true, accrued: 180, errors: 0 });

        const list = () => chargeRepository.listCharges({ tenantId: tenant.id, processId });
        const last = (await list()).find((line) => line.periodSeq === 180)!;
        const discount = await chargeRepository.createManualCharge({
          tenantId: tenant.id, processId, kind: "ADJUSTMENT", description: "Desconto autorizado",
          quantity: "1.00", unitAmount: "1.00", totalAmount: "-1.00", currency: "BRL",
          adjustmentOfChargeId: last.id, occurredAt: cutoff, actorId: requesterUser.id,
        });
        const before = (await snapshot(processId)).charges;
        entry.setUTCDate(entry.getUTCDate() - 1);
        const corrected = await impound.update(requester as never, processId, {
          entered_at: entry.toISOString(), entry_date_reason: "Correção documental",
        });

        assert.equal(corrected.enteredAt?.toISOString(), entry.toISOString());
        const ledger = await list();
        assert.equal(ledger.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, ledger) > 0).length, 180);
        assert.equal(dailyNetCents(last.id, ledger), 0, "o último dia saiu do período, com o desconto dele");
        assert.equal(ledger.find((line) => line.id === discount.id)?.totalAmount, "-1.00");
        assert.equal(await totalOf(processId), "1800.00"); // 180 × 10
        const after = (await snapshot(processId)).charges as unknown[][];
        assert.equal(after.length, before.length + 2, "a diária nova e um estorno");
        for (const row of before as unknown[][]) assert.deepEqual(after.find(([id]) => id === row[0]), row, "nenhuma linha gravada muda");
        assert.deepEqual(await accrueBatch(), { examined: true, accrued: 0, errors: 0 });
        assert.deepEqual((await snapshot(processId)).charges, after);
      });
    } finally {
      if (tenantId) {
        await client.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const table of ["legacy_billed_period_checks", "legacy_record_maps", "historical_records", "legacy_import_batches", "custody_events", "process_charges", "daily_accrual_runs", "impound_late_entry_grants", "impound_processes", "vehicle_types", "tariffs", "price_tables", "yards", "audit_logs", "jurisdiction_profiles", "service_catalog", "user_access_scopes", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = '${tenantId}'::uuid`);
          }
          await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
          await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
        });
      }
      await client.$disconnect();
    }
  });
}
