import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaChargeRepository, RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { closeDailiesInReleaseTransaction } from "../src/modules/charging/charge.accrual.service.js";
import { buildChargeEventPayload } from "../src/modules/charging/charge.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { verifyChain } from "../src/modules/impound/impound.hashchain.js";
import type { CanonicalValue } from "../src/modules/impound/impound.types.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { at, checkDailies, entry, stays } from "./helpers/diarias-na-saida.js";
import { exitAuthorization } from "./helpers/exit-authorization.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const url = process.env.DATABASE_URL;
if (!url) {
  test("Diárias na saída requerem banco migrado", { skip: "backend-postgres fornece DATABASE_URL" });
} else {
  const admin = createPrismaClient(url);
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const key = tenantId.slice(0, 8);
  let role: EphemeralRole;
  let profileId: string;
  let yardId: string;
  let areaId: string;
  let tariffId: string;
  let catalogId: string;

  before(async () => {
    await admin.tenant.create({ data: { id: tenantId, name: "Diárias", slug: `diarias-${key}` } });
    await admin.user.create({ data: { tenant_id: tenantId, id: actorId, name: "Operador", email: `diarias-${key}@example.com` } });
    await admin.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: actorId, scope_type: "ORGANIZATION", created_by: actorId, updated_by: actorId,
    } });
    catalogId = (await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } })).id;
    profileId = (await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalogId,
    } })).id;
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    tariffId = (await admin.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: table.id, service_catalog_id: catalogId, name: "Diária", billing_mode: "DAILY",
      unit_price: "45.17", currency: "BRL", origin: "test", status: "active", is_active: true,
    } })).id;
    yardId = (await admin.yard.create({ data: {
      tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio", address: "Rua Um",
    } })).id;
    areaId = (await admin.yardArea.create({ data: { tenant_id: tenantId, yard_id: yardId, kind: "BLOCK", name: "Área" } })).id;
    role = await createEphemeralRole(admin, url, createPrismaClient, { sweepOrphans: false });
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  async function seed(days: number) {
    const enteredAt = entry(days);
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: tenantId, profile_id: profileId, yard_id: yardId, origin_authority: "Autoridade",
      vehicle_plate: randomUUID().slice(0, 7), status: "ACTIVE_CUSTODY", entered_at: enteredAt,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const processId = process.id;
    const spot = await admin.yardSpot.create({ data: {
      tenant_id: tenantId, area_id: areaId, code: randomUUID().slice(0, 8), status: "OCCUPIED", current_process_id: processId,
    } });
    return { processId, enteredAt, spotId: spot.id };
  }

  type Vehicle = Awaited<ReturnType<typeof seed>>;

  function open({ processId, enteredAt }: Vehicle) {
    const repository = new RlsPrismaReleaseRepository(role.client);
    return () => repository.startReleaseAtomic({
      tenantId, processId, actorId, occurredAt: at, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [],
      recipientName: "Quem retira", recipientDocument: "00000000191", recipientPhone: "11999999999", recipientStreet: "Rua Um",
      prepareChargeBasis: async (ops) => {
        assert.ok(ops);
        assert.equal((await ops.closeDailies()).errors, 0);
        const state = await ops.readState();
        assert.ok(state);
        return { expectedDailyCount: state.nAccrueAtFreeze, enteredAt, frozenAt: at };
      },
    });
  }

  async function exit({ processId }: Vehicle, confirmedDebtAmount?: string) {
    const repository = new RlsPrismaImpoundRepository(role.client);
    const authorization = await exitAuthorization({ tenantId }, processId, admin);
    return () => repository.performOtherDestinationExit({
      tenantId, processId, actorId, destinationType: "OTHER", exitAt: at, recordedAt: at, reason: "Saída de teste",
      authorization, confirmedDebtAmount,
    });
  }

  async function snapshot({ processId, spotId }: Vehicle) {
    const where = { tenant_id: tenantId, process_id: processId };
    return {
      process: await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } }),
      spot: await admin.yardSpot.findUniqueOrThrow({ where: { id: spotId } }),
      charges: await new RlsPrismaChargeRepository(role.client).listCharges({ tenantId, processId }),
      events: await admin.custodyEvent.findMany({ where, orderBy: { seq: "asc" } }),
      audits: await admin.auditLog.count({ where: { tenant_id: tenantId } }),
      releases: await admin.impoundRelease.count({ where }),
      exits: await admin.processExit.count({ where }),
    };
  }

  async function check(vehicle: Vehicle, days: number, opening: boolean) {
    const { processId } = vehicle;
    const state = await snapshot(vehicle);
    checkDailies(state.charges, days);
    assert.equal(state.process.status, opening ? "RELEASE_IN_PROGRESS" : "TRANSFERRED_OUT");
    assert.deepEqual(state.process.frozen_at, at);
    assert.equal(state.releases, opening ? 1 : 0);
    assert.equal(state.exits, opening ? 0 : 1);
    assert.equal(state.spot.current_process_id, opening ? processId : null);
    const dailyEvents = state.events.filter(event => event.type === "CHARGE_ACCRUAL");
    assert.equal(dailyEvents.length, state.charges.length);
    const audits = await admin.auditLog.findMany({
      where: { tenant_id: tenantId, entity_id: { in: dailyEvents.map(event => event.id) } },
    });
    assert.equal(audits.length, dailyEvents.length);
    for (const [index, line] of state.charges.entries()) {
      const event = dailyEvents[index];
      assert.equal(line.tariffId, tariffId);
      assert.equal(line.serviceCatalogId, catalogId);
      assert.equal(line.createdBy, actorId);
      assert.equal(event.actor_id, actorId);
      assert.deepEqual(event.payload, buildChargeEventPayload(line));
      const audit = audits.find(row => row.entity_id === event.id);
      assert.equal(audit?.action, "impound.custody_event.appended");
      assert.equal(audit.actor_user_id, actorId);
      assert.deepEqual(audit.metadata, { processId, seq: event.seq, hash: event.hash });
    }
    const chain = verifyChain({
      tenantId, processId,
      head: { seq: state.process.custody_seq_head, hash: state.process.custody_hash_head },
      events: state.events.map(event => ({
        seq: event.seq, type: event.type, payload: event.payload as CanonicalValue, actorId: event.actor_id,
        occurredAt: event.occurred_at, hash: event.hash, prevHash: event.prev_hash,
      })),
    });
    assert.equal(chain.valid, true, JSON.stringify(chain.brokenAt));
  }

  for (const flow of ["abertura", "outro destino"]) {
    const opening = flow === "abertura";
    const request = (vehicle: Vehicle) => opening ? open(vehicle) : exit(vehicle);

    test(`${flow}: lote único e prazo de 60 s, teto e trilha por diária`, async (t) => {
      const batch = t.mock.method(PrismaChargeRepository.prototype, "accrueDailyChargesInTransaction");
      const single = t.mock.method(PrismaChargeRepository.prototype, "accrueDailyCharge");
      // O cliente Prisma expõe $transaction por proxy. Encaminha ao método real e observa as opções.
      const original = role.client.$transaction;
      const tx = t.mock.fn(original.bind(role.client));
      role.client.$transaction = tx;
      t.after(() => { role.client.$transaction = original; });
      for (const days of stays) {
        const vehicle = await seed(days);
        const act = await request(vehicle);
        tx.mock.resetCalls();
        batch.mock.resetCalls();
        await act();
        assert.equal(tx.mock.callCount(), 1);
        assert.deepEqual(tx.mock.calls[0].arguments[1], { maxWait: 5_000, timeout: 60_000 });
        assert.equal(single.mock.callCount(), 0);
        assert.equal(batch.mock.callCount(), 1);
        assert.equal(batch.mock.calls[0].arguments[0].length, Math.min(180, days));
        await check(vehicle, days, opening);
      }
    });

    test(`${flow}: 100 já lançadas, três pedidos juntos e repetição`, async () => {
      const vehicle = await seed(2_500);
      const { processId } = vehicle;
      const initial = await withTenantRls(role.client, tenantId, tx =>
        closeDailiesInReleaseTransaction({ tenantId, processId, actorId, occurredAt: entry(2_400) }, tx, undefined, true),
      );
      assert.equal(initial.accrued, 100);
      const before = await snapshot(vehicle);
      const act = await request(vehicle);
      const results = await Promise.allSettled([act(), act(), act()]);
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
      for (const result of results) {
        if (result.status === "rejected") assert.equal(result.reason.statusCode, 409);
      }
      await check(vehicle, 2_500, opening);
      const after = await snapshot(vehicle);
      assert.deepEqual(after.charges.slice(0, 100), before.charges);
      assert.deepEqual(after.events.slice(0, 100), before.events);
      await assert.rejects(act, { statusCode: 409 });
      assert.deepEqual(await snapshot(vehicle), after);
    });
  }

  test("Abertura: erro depois do fechamento das diárias desfaz lançamentos, eventos e auditoria", async () => {
    const vehicle = await seed(180);
    const before = await snapshot(vehicle);
    const repository = new RlsPrismaReleaseRepository(role.client);
    const act = () => repository.startReleaseAtomic({
      tenantId, processId: vehicle.processId, actorId, occurredAt: at, expectedFrom: "ACTIVE_CUSTODY",
      kind: "STANDARD", requirements: [],
      prepareChargeBasis: async (ops) => {
        assert.ok(ops);
        assert.equal((await ops.closeDailies()).errors, 0);
        const state = await ops.readState();
        assert.equal(state?.persistedDailyCount, 180);
        throw new Error("Falha após o lançamento");
      },
    });
    await assert.rejects(act, { message: "Falha após o lançamento" });
    assert.deepEqual(await snapshot(vehicle), before);
  });

  test("Outro destino: divergência do débito depois do lote desfaz a saída inteira", async () => {
    const vehicle = await seed(180);
    const act = await exit(vehicle, "0.00");
    const before = await snapshot(vehicle);
    await assert.rejects(act, { reason: "exit_debt_changed" });
    assert.deepEqual(await snapshot(vehicle), before);
  });
}
