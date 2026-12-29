import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "portas-leilao-fixture-local";

test("T-P01: fábrica de produção preserva total e páginas sem uma consulta por veículo", async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória");
  const { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, entrar, portador } =
    await import("./helpers/users-seg-desativado-sessao.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { env } = await import("../src/config/env.js");
  const { localDateStr } = await import("../src/utils/local-calendar.js");
  const previous = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
  env.AUCTION_TERM_FROM_ENTRY_ENABLED = true;
  t.after(() => { env.AUCTION_TERM_FROM_ENTRY_ENABLED = previous; });

  let counting = false;
  let queries = 0;
  let checkingEventLock = false;
  let eventLocks = 0;
  const h = await montarSessaoReal(connectionString, {
    criarCliente(url) {
      const client = new PrismaClient({ adapter: createPgAdapter(url), log: [{ emit: "event", level: "query" }] });
      client.$on("query", ({ query }) => {
        if (counting) queries += 1;
        if (checkingEventLock && /SELECT status, branch_id, auction_on FROM auction_events.*FOR UPDATE/s.test(query)) {
          eventLocks += 1;
        }
      });
      return client;
    },
  });
  t.after(() => desmontarSessaoReal(h));

  const org = await novaOrganizacao(h, "portas-m06-02", { roleKey: "manager" });
  const { tenantId, userId, roleId } = org;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  const permissions = await Promise.all(
    (["impound:read", "auction:manage", "charging:project"] as const).map((key) => ensurePermission(h.admin, key)),
  );
  const timezone = "America/Sao_Paulo";
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now });
  const auctionOn = localDateStr(new Date(now.getTime() + 2 * 86_400_000), timezone);
  const { yardId, branchId, profileId, eventId } = await withTenantRls(h.admin, tenantId, async (tx) => {
    await tx.rolePermission.createMany({ data: permissions.map(({ id }) => ({ role_id: roleId, permission_id: id })) });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId,
    } });
    const branchId = await insertFilialSql(tx, tenantId);
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio", address: "Rua A", timezone } });
    const daily = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const prices = await tx.priceTable.create({ data: {
      tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true,
    } });
    await tx.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: prices.id, service_catalog_id: daily.id, name: "Diária",
      billing_mode: "DAILY", origin: "test", status: "active", is_active: true, unit_price: "40.00", currency: "BRL",
    } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", required_photo_sets: ["FRONT"],
      auction_eligible_day: 60, owner_notif_days: 10, notice_edict_day: 30, daily_service_catalog_id: daily.id,
    } });
    const event = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, branch_id: branchId, name: "Evento", classification: "CONSERVED",
      auction_on: new Date(auctionOn), edict_on: new Date(auctionOn), client_action_id: randomUUID(),
      created_by: userId, updated_by: userId,
    } });
    return { yardId: yard.id, branchId, profileId: profile.id, eventId: event.id };
  });

  const ids = Array.from({ length: 120 }, () => randomUUID());
  // As duplas compartilham entered_at. O desempate por id aparece em todas as fronteiras de páginas.
  const enteredAt = (index: number) => new Date(now.getTime() - 100 * 86_400_000 + Math.floor(index / 2) * 60_000);
  async function seed(start: number, end: number) {
    const rows = ids.slice(start, end).map((id, index) => ({
      tenant_id: tenantId, process_id: id, enteredAt: enteredAt(start + index), inspectionId: randomUUID(),
    }));
    await withTenantRls(h.admin, tenantId, async (tx) => {
      await tx.impoundProcess.createMany({ data: rows.map((row) => ({
        id: row.process_id, tenant_id: row.tenant_id, yard_id: yardId, branch_id: branchId, profile_id: profileId,
        status: "ACTIVE_CUSTODY", origin_authority: "Autoridade", vehicle_unidentified: true,
        unidentified_reason: "Sem identificação", entered_at: row.enteredAt,
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      })) });
      await tx.intakeInspection.createMany({ data: rows.map((row) => ({
        id: row.inspectionId, tenant_id: row.tenant_id, process_id: row.process_id,
        inspected_at: row.enteredAt, completed_at: row.enteredAt, completed_by: userId,
        bodywork_state: "Sem avarias", paint_state: "Original", tires_state: "Bom",
        internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
      })) });
      await tx.attachment.createMany({ data: rows.map((row) => ({
        tenant_id: row.tenant_id, entity_type: "impound_intake_inspection", entity_id: row.inspectionId,
        file_url: "https://arquivos.invalid/frente.jpg", metadata: { set: "FRONT" },
      })) });
      await tx.processNotification.createMany({ data: rows.flatMap((row) =>
        ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"].map((kind) => ({
          tenant_id: row.tenant_id, process_id: row.process_id, kind, status: "ISSUED", channel: "EDICT",
          due_at: row.enteredAt, issued_at: row.enteredAt,
        }))) });
      await tx.processCharge.createMany({ data: rows.map((row) => ({
        tenant_id: row.tenant_id, process_id: row.process_id, kind: "REMOVAL", unit_amount: "150.00", total_amount: "150.00",
      })) });
    });
  }

  const session = await entrar(h, org);
  const base = `${h.baseUrl}/api/v1/auction-events/${eventId}`;
  async function page(offset: number) {
    queries = 0;
    counting = true;
    try {
      const response = await fetch(`${base}/eligible?limit=17&offset=${offset}`, { headers: portador(session.accessToken) });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return { body, queries };
    } finally {
      counting = false;
    }
  }

  await seed(0, 4);
  const small = await page(0);
  assert.equal(small.body.total, 4, JSON.stringify(small.body));
  assert.ok(small.queries > 0 && small.queries < 120, `4 candidatos: ${small.queries} consultas`);
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charge = await createDefaultChargeService();
  const [first] = small.body.items;
  const singleProjection = await charge.getStatement({
    tenantId, userId, roles: ["manager"], permissions: ["charging:project"],
  }, first.process_id, now, auctionOn);
  assert.ok(singleProjection.projection);
  assert.equal(first.balance, singleProjection.projection.balance);
  assert.equal(first.balance_as_of, singleProjection.asOf);

  await seed(4, 120);
  const expected = ids.map((id, index) => ({ id, time: enteredAt(index).getTime() }))
    .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id)).map(({ id }) => id);
  for (const offset of [0, 17, 119, 120]) {
    const large = await page(offset);
    assert.equal(large.body.total, 120);
    assert.deepEqual(large.body.items.map((item: { process_id: string }) => item.process_id), expected.slice(offset, offset + 17));
    assert.ok(large.queries <= small.queries + 2, `offset ${offset}: 4 candidatos = ${small.queries}, 120 = ${large.queries}`);
  }

  await t.test("T-34: avulso e massas com classificação nascem completos com numeração única", async () => {
    async function post(body: Record<string, unknown>) {
      const response = await fetch(`${base}/lots`, {
        method: "POST", headers: { ...portador(session.accessToken), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }
    const count = () => withTenantRls(h.admin, tenantId, (tx) =>
      tx.auctionLot.count({ where: { tenant_id: tenantId, event_id: eventId } }));
    const missing = await post({ process_ids: ids.slice(0, 2) });
    assert.equal(missing.status, 422, JSON.stringify(missing.body));
    assert.deepEqual(missing.body.error.items, ids.slice(0, 2).map((process_id) =>
      ({ process_id, reasons: ["classification_required"] })));
    assert.equal(await count(), 0);

    const { createPrismaAuctionEventRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
    const repository = await createPrismaAuctionEventRepository();
    await assert.rejects(repository.addLot(tenantId, eventId, ids[0], userId, null, null), {
      statusCode: 422, items: [{ process_id: ids[0], reasons: ["classification_required"] }],
    });
    await assert.rejects(repository.addLots(tenantId, eventId, ids.slice(0, 2), userId, new Map()), {
      statusCode: 422, items: ids.slice(0, 2).map((process_id) => ({ process_id, reasons: ["classification_required"] })),
    });
    assert.equal(await count(), 0);

    const single = await post({ process_id: ids[0], classification: "SCRAP" });
    assert.equal(single.status, 201, JSON.stringify(single.body));
    assert.equal(single.body.lot_number, "001");
    assert.equal(single.body.classification, "SCRAP");

    checkingEventLock = true;
    const batches = await Promise.all([
      post({ process_ids: ids.slice(1, 3), classification: "CONSERVED" }),
      post({ process_ids: ids.slice(2, 4), classification: "CONSERVED" }),
    ]).finally(() => { checkingEventLock = false; });
    assert.equal(eventLocks, 2, "cada inclusão trava o evento mesmo quando os processos também serializam");
    for (const batch of batches) assert.equal(batch.status, 201, JSON.stringify(batch.body));
    assert.equal(batches.reduce((total, batch) => total + batch.body.created_count, 0), 3);

    const rows = await withTenantRls(h.admin, tenantId, (tx) => tx.auctionLot.findMany({
      where: { tenant_id: tenantId, event_id: eventId }, orderBy: { lot_number: "asc" },
      select: { lot_number: true, classification: true },
    }));
    assert.deepEqual(rows, [
      { lot_number: "001", classification: "SCRAP" },
      ...["002", "003", "004"].map((lot_number) => ({ lot_number, classification: "CONSERVED" })),
    ]);
    const replay = await post({ process_ids: ids.slice(0, 4) });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.skipped_count, 4);
    assert.equal(await count(), 4);
  });
});
