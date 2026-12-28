import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { ensurePermission } from "./helpers/db-permissions.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "regua-leilao-fixture-local";

let h: SessaoRealHarness;
let sessionFixture: typeof import("./helpers/users-seg-desativado-sessao.js");

before(async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatória");
  sessionFixture = await import("./helpers/users-seg-desativado-sessao.js");
  h = await sessionFixture.montarSessaoReal(connectionString);
});

after(async () => {
  if (h) await sessionFixture.desmontarSessaoReal(h);
});

test("T-P04/pending: sessão do pátio só conta pendências do seu alcance e exige impound:read", async () => {
  const { novaOrganizacao, entrar, portador } = sessionFixture;
  const { withTenantRls } = await import("../src/database/rls.js");

  const org = await novaOrganizacao(h, "regua", { roleKey: "manager" });
  const { tenantId, userId, roleId } = org;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  const permission = await ensurePermission(h.admin, "impound:read");
  const { eventId, visible, hidden } = await withTenantRls(h.admin, tenantId, async (tx) => {
    await tx.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio A", address: "Rua A" } });
    const other = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio B", address: "Rua B" } });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yard.id,
      created_by: userId, updated_by: userId,
    } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT",
    } });
    const seed = (yardId: string) => tx.impoundProcess.create({ data: {
      tenant_id: tenantId, yard_id: yardId, profile_id: profile.id,
      origin_authority: "Autoridade", status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 90 * 86_400_000),
      vehicle_unidentified: true, unidentified_reason: "Identificação pendente",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    const visible = await seed(yard.id);
    const hidden = await seed(other.id);
    const event = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, name: "Leilão", classification: "CONSERVED",
      auction_on: new Date(Date.now() + 10 * 86_400_000),
      client_action_id: randomUUID(), created_by: userId, updated_by: userId,
    } });
    return { eventId: event.id, visible, hidden };
  });

  const session = await entrar(h, org);
  const url = `${h.baseUrl}/api/v1/auction-events/${eventId}/eligible?situation=pending`;
  const request = (suffix = "") => fetch(url + suffix, { headers: portador(session.accessToken) });
  const response = await request();
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.total, 1);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].process_id, visible.id);
  assert.equal(page.items[0].eligible, false);
  assert.ok(page.items[0].reasons.includes("owner_notice_missing"));
  assert.ok(page.items[0].reasons.includes("notification_incomplete"));
  assert.equal(page.items[0].balance_restricted, true);
  assert.equal("balance" in page.items[0], false);
  const outside = await request(`&process_id=${hidden.id}`);
  assert.equal(outside.status, 200);
  assert.deepEqual(await outside.json(), { items: [], total: 0, offset: 0, limit: 50 });

  await withTenantRls(h.admin, tenantId, (tx) => tx.userPermissionGrant.create({ data: {
    tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "deny",
    reason: "Negação de leitura no teste", created_by: userId, updated_by: userId,
  } }));
  const denied = await request();
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.reason, "permission_required");
});

test("T-P15: regua: furto bloqueio e processo judicial param em todo ato", async (t) => {
  const { novaOrganizacao, entrar, portador } = sessionFixture;
  const { env } = await import("../src/config/env.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { localDateStr } = await import("../src/utils/local-calendar.js");
  const previousFromEntry = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
  const previousInternal = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  env.AUCTION_TERM_FROM_ENTRY_ENABLED = true;
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = false;
  t.after(() => {
    env.AUCTION_TERM_FROM_ENTRY_ENABLED = previousFromEntry;
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = previousInternal;
  });

  const org = await novaOrganizacao(h, "regua-restricoes", { roleKey: "manager" });
  const { tenantId, userId, roleId } = org;
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  const permissions = await Promise.all(
    ["impound:read", "impound:transition", "auction:manage", "auction:appraise", "auction:record_result"]
      .map((key) => ensurePermission(h.admin, key)),
  );

  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now });
  const day = 86_400_000;
  const timezone = "America/Sao_Paulo";
  const auctionOn = localDateStr(now, timezone);
  const { yard, profile, event } = await withTenantRls(h.admin, tenantId, async (tx) => {
    await tx.rolePermission.createMany({
      data: permissions.map(({ id }) => ({ role_id: roleId, permission_id: id })),
    });
    await tx.userAccessScope.create({ data: {
      tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION",
      created_by: userId, updated_by: userId,
    } });
    const yard = await tx.yard.create({ data: { tenant_id: tenantId, name: "Pátio da régua", address: "Rua A", timezone } });
    const daily = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária de custódia" } });
    const prices = await tx.priceTable.create({ data: {
      tenant_id: tenantId, name: "Tabela da régua", currency: "BRL", status: "published", is_active: true,
    } });
    await tx.tariff.create({ data: {
      tenant_id: tenantId, price_table_id: prices.id, service_catalog_id: daily.id,
      name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true,
    } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT",
      auction_eligible_day: 60, owner_notif_days: 10, notice_edict_day: 30,
      required_photo_sets: ["FRONT"], daily_service_catalog_id: daily.id,
    } });
    const event = await tx.auctionEvent.create({ data: {
      tenant_id: tenantId, name: "Leilão da régua", classification: "CONSERVED",
      auction_on: new Date(auctionOn), client_action_id: randomUUID(), created_by: userId, updated_by: userId,
    } });
    return { yard, profile, event };
  });

  // Mesma trilha sem AR de leilao-regua-sem-ar-db, com vistoria e cobrança para os atos do dossiê.
  async function seed() {
    return withTenantRls(h.admin, tenantId, async (tx) => {
      const enteredAt = new Date(now.getTime() - 90 * day - 7_200_000);
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, status: "ACTIVE_CUSTODY",
        origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Sem identificação",
        entered_at: enteredAt, regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const scope = { tenant_id: tenantId, process_id: process.id };
      await tx.processNotification.createMany({
        data: ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"].map((kind) => ({
          ...scope, kind, status: "ISSUED", channel: "EDICT", due_at: enteredAt, issued_at: enteredAt,
        })),
      });
      const inspection = await tx.intakeInspection.create({ data: {
        ...scope, inspected_at: enteredAt, completed_at: enteredAt, completed_by: userId,
        bodywork_state: "Sem avarias", paint_state: "Original", tires_state: "Bom",
        internal_objects: "Nenhum", missing_equipment: "Nenhum", signature_status: "ABSENT",
      } });
      await tx.attachment.create({ data: {
        tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspection.id,
        file_url: "https://arquivos.invalid/frente.jpg", metadata: { set: "FRONT" },
      } });
      await tx.processCharge.create({ data: { ...scope, kind: "REMOVAL", unit_amount: "150.00", total_amount: "150.00" } });
      return process.id;
    });
  }

  const session = await entrar(h, org);
  const eventPath = `/auction-events/${event.id}`;
  const dossierPath = (id: string, act: string) => `/impound-processes/${id}/auction/${act}`;
  async function request(path: string, payload?: Record<string, unknown>) {
    const route = `/api/v1${path}`;
    const response = await fetch(h.baseUrl + route, {
      method: payload ? "POST" : "GET",
      headers: { ...portador(session.accessToken), "content-type": "application/json" },
      body: payload && JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json(), route };
  }

  async function list(id: string, reasons: string[], alerts: string[]) {
    const result = await request(`${eventPath}/eligible?process_id=${id}`);
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.body.items.length, 1, JSON.stringify(result));
    const item = result.body.items[0];
    assert.equal(item.process_id, id);
    assert.equal(item.eligible, reasons.length === 0);
    assert.deepEqual(item.reasons, reasons);
    assert.deepEqual(item.restriction_alerts.map((alert: { type: string }) => alert.type).sort(), [...alerts].sort());
    return item.reasons as string[];
  }

  const include = (id: string) => request(`${eventPath}/lots`, { process_ids: [id] });
  const markEligible = (id: string) => internalAct(id, "eligibility", {});
  const round = { round_number: 1 };
  const lot = (id: string) => internalAct(id, "lot", round);
  const sell = (id: string) => internalAct(id, "sale", {
    ...round, winner_ref: "Arrematante sintético", sold_amount: "9000.00",
    sale_note_reference: "NOTA-1", auction_on: auctionOn,
  });

  async function internalAct(id: string, act: string, payload: Record<string, unknown>) {
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
    try {
      return await request(dossierPath(id, act), payload);
    } finally {
      env.AUCTION_INTERNAL_CONDUCT_ENABLED = false;
    }
  }

  async function prepare(id: string) {
    const edict = await internalAct(id, "edicts", {
      ...round, classification: "CONSERVED", edict_reference: "EDITAL-1",
      published_at: new Date(now.getTime() - 30 * day).toISOString(), business_days: 15,
    });
    assert.equal(edict.status, 201, JSON.stringify(edict));
    const appraisal = await internalAct(id, "appraisal", { ...round, appraisal_amount: "5000.00", min_bid_amount: "5000.00" });
    assert.equal(appraisal.status, 200, JSON.stringify(appraisal));
    const prep = await internalAct(id, "prep", round);
    assert.equal(prep.status, 200, JSON.stringify(prep));
  }

  const restrict = (id: string, type: string) => h.admin.processLegalRestriction.create({ data: {
    tenant_id: tenantId, process_id: id, type, reason: "Registro de restrição",
    origin: "OFFICIAL_DOCUMENT", valid_from: new Date(now.getTime() - day),
  } });
  const clear = (id: string) => h.admin.processLegalRestriction.update({ where: { id }, data: {
    valid_to: new Date(), closure_reason: "Ordem de liberação registrada",
  } });

  async function state(id: string) {
    const where = { tenant_id: tenantId, process_id: id };
    const orderBy = { id: "asc" } as const;
    const process = await h.admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    return {
      process,
      lots: await h.admin.auctionLot.findMany({ where, orderBy }),
      edicts: await h.admin.auctionEdict.findMany({ where, orderBy }),
      attempts: await h.admin.auctionAttempt.findMany({ where, orderBy }),
      custody: await h.admin.custodyEvent.findMany({ where, orderBy }),
      charges: await h.admin.processCharge.findMany({ where, orderBy }),
    };
  }

  async function refused(
    id: string,
    operation: () => ReturnType<typeof request>,
    expectedStatus: number,
    reason: string,
    inclusion = false,
  ) {
    const before = Object.entries(await state(id));
    const result = await operation();
    const after = new Map(Object.entries(await state(id)));
    const changed = before.filter(([key, value]) => !isDeepStrictEqual(after.get(key), value)).map(([key]) => key);
    const error = result.body.error;
    assert.deepEqual(
      { status: result.status, reason: error?.reason, items: inclusion ? error?.items : undefined, message: inclusion ? error?.message : undefined, changed },
      {
        status: expectedStatus, reason: inclusion ? "process_not_eligible" : reason,
        items: inclusion ? [{ process_id: id, reasons: [reason] }] : undefined,
        message: inclusion ? "One or more processes are not eligible for lotting." : undefined, changed: [],
      },
      `POST ${result.route} respondeu HTTP ${result.status}: ${JSON.stringify(error ?? result.body.data?.status ?? result.body.status)}`,
    );
  }

  await t.test("T-P04: quitação muda página e total da régua e recusa a massa inteira", async () => {
    const apt = await seed();
    const settled = await seed();
    const settlesAfterListing = await seed();
    const settle = (id: string) => withTenantRls(h.admin, tenantId, (tx) => tx.processCharge.updateMany({
      where: { tenant_id: tenantId, process_id: id, kind: "REMOVAL" },
      data: { settled_at: now, updated_by: userId },
    }));
    assert.equal((await settle(settled)).count, 1);

    async function readPage(query: string, total: number, ids?: string[]) {
      const result = await request(`${eventPath}/eligible?${query}`);
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.body.total, total);
      if (ids) {
        assert.deepEqual(result.body.items.map((item: { process_id: string }) => item.process_id).sort(), [...ids].sort());
      } else {
        assert.equal(result.body.items.length, 1);
      }
      return result.body.items;
    }

    const [first] = await readPage("limit=1", 2);
    const [second] = await readPage("limit=1&offset=1", 2);
    assert.deepEqual(new Set([first.process_id, second.process_id]), new Set([apt, settlesAfterListing]));
    await readPage("limit=1&offset=2", 2, []);
    const [pending] = await readPage("situation=pending&limit=1", 1, [settled]);
    assert.equal(pending.eligible, false);
    assert.deepEqual(pending.reasons, ["debts_settled"]);
    assert.equal(pending.balance_restricted, true);
    assert.equal("balance" in pending, false);
    assert.equal("balance_as_of" in pending, false);
    await readPage("situation=pending&limit=1&offset=1", 1, []);
    const [byProcess] = await readPage(`process_id=${settled}`, 1, [settled]);
    assert.deepEqual(byProcess, pending);

    assert.equal((await settle(settlesAfterListing)).count, 1);
    const rejected = await request(`${eventPath}/lots`, { process_ids: [apt, settlesAfterListing] });
    assert.equal(rejected.status, 422, JSON.stringify(rejected));
    assert.equal(rejected.body.error.code, "AUCTION_INVALID");
    assert.equal(rejected.body.error.reason, "process_not_eligible");
    assert.deepEqual(rejected.body.error.items, [{ process_id: settlesAfterListing, reasons: ["debts_settled"] }]);

    const single = await request(`${eventPath}/lots`, { process_id: settlesAfterListing });
    assert.equal(single.status, 422, JSON.stringify(single));
    assert.equal(single.body.error.code, "AUCTION_INVALID");
    assert.equal(single.body.error.reason, "process_not_eligible");
    assert.equal(single.body.error.message, `Process ${settlesAfterListing} debts are already settled.`);
    assert.equal("items" in single.body.error, false);
    assert.equal(await h.admin.auctionLot.count({ where: { tenant_id: tenantId, event_id: event.id } }), 0);
    await readPage("limit=1", 1, [apt]);
    await readPage("situation=pending", 2, [settled, settlesAfterListing]);
  });

  for (const [type, expectedReason] of [
    ["THEFT", "theft_restriction"],
    ["BLOCK", "block_restriction"],
    ["JUDICIAL_CASE", "judicial_case_restriction"],
  ] as const) {
    await t.test(type, async (t) => {
      const id = await seed();
      await list(id, [], []);
      const restriction = await restrict(id, type);
      const [reason] = await list(id, [expectedReason], [type]);
      await t.test("inclusão recusa sem gravar", () => refused(id, () => include(id), 422, reason, true));
      await t.test("aptidão recusa sem gravar", () => refused(id, () => markEligible(id), 409, reason));

      await clear(restriction.id);
      await list(id, [], []);
      const eligible = await markEligible(id);
      assert.equal(eligible.status, 200, JSON.stringify(eligible));
      await prepare(id);
      await restrict(id, type);
      const [lateReason] = await list(id, [reason], [type]);
      await t.test("lote reavalia a restrição posterior à aptidão", () => refused(id, () => lot(id), 409, lateReason));

      const saleId = await seed();
      await list(saleId, [], []);
      const saleEligible = await markEligible(saleId);
      assert.equal(saleEligible.status, 200, JSON.stringify(saleEligible));
      await prepare(saleId);
      const lotted = await lot(saleId);
      assert.equal(lotted.status, 200, JSON.stringify(lotted));
      assert.equal((await state(saleId)).process.status, "LOTTED");
      const saleRestriction = await restrict(saleId, type);
      await t.test("venda reavalia a restrição posterior ao lote", async () => {
        const activeRestrictions = await h.admin.processLegalRestriction.findMany({
          where: { tenant_id: tenantId, process_id: saleId, valid_from: { lte: new Date() }, valid_to: null },
          select: { id: true, type: true },
        });
        assert.deepEqual(activeRestrictions, [{ id: saleRestriction.id, type }]);
        await refused(saleId, () => sell(saleId), 409, reason);
      });
    });
  }

  await t.test("financiamento e Renajud avisam e deixam seguir", async () => {
    const id = await seed();
    await restrict(id, "FINANCING");
    await restrict(id, "RENAJUD");
    await list(id, [], ["FINANCING", "RENAJUD"]);
    const included = await include(id);
    assert.equal(included.status, 201, JSON.stringify(included));
    assert.equal((await state(id)).lots.length, 1);

    const eligible = await markEligible(id);
    assert.equal(eligible.status, 200, JSON.stringify(eligible));
    await prepare(id);
    const lotted = await lot(id);
    assert.equal(lotted.status, 200, JSON.stringify(lotted));
    const sold = await sell(id);
    assert.equal(sold.status, 201, JSON.stringify(sold));
    const saved = await state(id);
    assert.equal(saved.process.status, "AUCTIONED");
    assert.deepEqual(saved.attempts.map(({ outcome }) => outcome), ["SOLD"]);
  });
});
