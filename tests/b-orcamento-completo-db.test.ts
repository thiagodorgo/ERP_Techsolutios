import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { grantRuntimeSequenceAccess, withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { garantirPatioDaOs, gravarAlcance, novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";

const databaseUrl = process.env.DATABASE_URL;
const appName = buildApplicationName("orcamento-completo");
const quotePath = "/service-quotes";
const decision = { expected_version: 1 };

type QuoteRouteResponse = {
  readonly status: number;
  readonly body: {
    readonly data: {
      readonly id: string;
      readonly version: number;
      readonly yardId: string;
      readonly missingFields: readonly string[];
      readonly shareToken?: string;
      readonly vehiclePlate: string;
      readonly ownerName: string;
      readonly workOrderId?: string;
    };
    readonly items: readonly { id: string }[];
    readonly pagination: { total: number };
    readonly error?: { reason: string };
  };
};

if (databaseUrl) {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const connection = withApplicationName(databaseUrl, appName);
  process.env.DATABASE_URL = connection;
  let h: SessaoRealHarness;
  let organization: string;
  let otherOrganization: string;
  let yardA: string;
  let yardB: string;
  let inactiveYard: string;
  let foreignYard: string;
  let serviceId: string;
  let onlyA: Pessoa;
  let onlyB: Pessoa;
  let both: Pessoa;
  let wide: Pessoa;
  let outsider: Pessoa;

  before(async () => {
    h = await montarSessaoReal(connection);
    ({ tenantId: organization } = await novaOrganizacao(h, "orcamento-completo"));
    ({ tenantId: otherOrganization } = await novaOrganizacao(h, "orcamento-outra"));
    await h.admin.$executeRaw`UPDATE tenants SET modules = ${[...TODOS_OS_MODULOS]}::text[] WHERE id IN (${organization}::uuid, ${otherOrganization}::uuid)`;
    ({ yardId: yardA } = await garantirPatioDaOs(h.admin, organization));
    ({ yardId: yardB } = await garantirPatioDaOs(h.admin, organization));
    ({ yardId: inactiveYard } = await garantirPatioDaOs(h.admin, organization));
    ({ yardId: foreignYard } = await garantirPatioDaOs(h.admin, otherOrganization));
    await h.admin.yard.update({ where: { id: inactiveYard }, data: { active: false } });
    await h.admin.yard.update({ where: { id: yardA }, data: { name: "Pátio A" } });
    await h.admin.yard.update({ where: { id: yardB }, data: { name: "Pátio B" } });
    ({ id: serviceId } = await h.admin.serviceCatalog.create({ data: { tenant_id: organization, name: "Serviço de teste", is_vehicle_service: true } }));
    onlyA = await novaPessoa(h, organization, "manager", { patios: [yardA] });
    onlyB = await novaPessoa(h, organization, "manager", { patios: [yardB] });
    both = await novaPessoa(h, organization, "manager", { patios: [yardA, yardB] });
    wide = await novaPessoa(h, organization, "manager", "empresa");
    outsider = await novaPessoa(h, otherOrganization, "manager", "empresa");
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  async function call(actor: Pessoa, method: string, path: string, body?: Record<string, unknown>): Promise<QuoteRouteResponse> {
    const response = await fetch(h.baseUrl + "/api/v1" + path, {
      method,
      headers: { ...actor.headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as QuoteRouteResponse["body"] : {} as QuoteRouteResponse["body"] };
  }

  function createBody(yard = yardA) {
    return { ...completeQuoteFields(yard), service_catalog_id: serviceId, price_source: "manual", unit_price: 45, currency: "BRL" };
  }

  function newOrder(yardId: string | null, unitId: string | null = null, tenantId = organization) {
    return h.admin.workOrder.create({ data: {
      tenant_id: tenantId, yard_id: yardId, authority_unit_id: unitId,
      code: "Q-" + randomUUID().slice(0, 10), title: "Ordem sintética",
    } });
  }

  async function insertQuote(data: {
    yard_id?: string | null; work_order_id?: string; created_by?: string; notes?: string;
    vehicle_plate?: string; owner_name?: string;
  } = {}) {
    return h.admin.serviceQuote.create({ data: {
      tenant_id: organization, service_catalog_id: serviceId, frozen_unit_price: 45, frozen_total: 45,
      created_by: onlyA.userId, ...data,
    } });
  }

  async function createQuote(actor = wide, payload: Record<string, unknown> = createBody()) {
    const result = await call(actor, "POST", quotePath, payload);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data;
  }

  const option = (id: string) => quotePath + "/options/work-order-yard?work_order_id=" + id;
  const reject = (actor: Pessoa, path: string) => call(actor, "POST", path + "/reject", { ...decision, reason: "Serviço dispensado" });
  const approve = (actor: Pessoa, path: string, version = 1) => call(actor, "POST", path + "/approve", { expected_version: version });
  const snapshot = (id: string) => h.admin.serviceQuote.findUniqueOrThrow({ where: { id } });
  const responseReason = (res: { status: number; body: any }) => [res.status, res.body.error?.reason];

  test("[T-F25-DB] orçamento não veicular persiste sem placa, modelo e cor e aprova com a mesma declaração", async () => {
    const service = await h.admin.serviceCatalog.create({ data: {
      tenant_id: organization, name: "Serviço não veicular F25", is_vehicle_service: false,
    } });
    const body = { ...createBody(), service_catalog_id: service.id, vehicle_plate: "", vehicle_model: "", vehicle_color: "" };
    const quote = await createQuote(wide, body);
    const path = `${quotePath}/${quote.id}`;
    assert.deepEqual(quote.missingFields, []);
    const initial = await snapshot(quote.id);
    assert.deepEqual([initial.vehicle_plate, initial.vehicle_model, initial.vehicle_color], [null, null, null]);
    const conflict = await call(wide, "PATCH", path, { is_vehicle: true, notes: "Não deve gravar" });
    assert.deepEqual(responseReason(conflict), [422, "is_vehicle_conflict"]);
    assert.deepEqual(await snapshot(quote.id), initial);
    const updated = await call(wide, "PATCH", path, { notes: "Serviço confirmado" });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal((await snapshot(quote.id)).notes, "Serviço confirmado");
    const approved = await approve(wide, path, updated.body.data.version);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.ok(approved.body.data.workOrderId);
    const order = await h.admin.workOrder.findUniqueOrThrow({ where: { id: approved.body.data.workOrderId } });
    assert.equal((order.service_details as { is_vehicle?: boolean } | null)?.is_vehicle, false);
  });

  test("[CA-03] pátio indisponível não permite criar nem completar, inclusive após revogação durante a gravação", async () => {
    const quote = await insertQuote({ yard_id: yardA });
    const path = quotePath + "/" + quote.id;
    const count = await h.admin.serviceQuote.count({ where: { tenant_id: organization } });
    for (const yard of [yardB, inactiveYard, foreignYard, randomUUID()]) {
      assert.deepEqual(responseReason(await call(onlyA, "POST", quotePath, createBody(yard))), [422, "yard_not_available"]);
      assert.deepEqual(responseReason(await call(onlyA, "PATCH", path, createBody(yard))), [422, "yard_not_available"]);
    }
    for (const operation of [
      () => call(onlyA, "POST", quotePath, createBody()),
      () => call(onlyA, "PATCH", path, createBody()),
    ]) {
      await gravarAlcance(h.admin, organization, onlyA.userId, { patios: [yardA] });
      let pending!: ReturnType<typeof operation>;
      await h.admin.$transaction(async (tx) => {
        const [lock] = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid() AS pid FROM users WHERE tenant_id = ${organization}::uuid
            AND id = ${onlyA.userId}::uuid FOR NO KEY UPDATE`;
        await tx.userAccessScope.deleteMany({ where: { tenant_id: organization, user_id: onlyA.userId } });
        pending = operation();
        await waitForOwnBlockedOrSettled(h.admin, { applicationName: appName, blockedBy: lock!.pid, loser: pending, label: "Confirmação do pátio no orçamento" });
      }, { timeout: 15_000 });
      assert.deepEqual(responseReason(await pending), [422, "yard_not_available"]);
    }
    await gravarAlcance(h.admin, organization, onlyA.userId, { patios: [yardA] });
    assert.equal(await h.admin.serviceQuote.count({ where: { tenant_id: organization } }), count);
    assert.deepEqual(await snapshot(quote.id), quote);
  });

  test("[CA-04] rascunho sem OS segue o pátio e rascunho antigo sem pátio segue o autor", async () => {
    const quote = await createQuote(onlyA, { ...createBody(), notes: "recorte-sem-os" });
    const legacy = await insertQuote({ notes: "recorte-sem-os" });
    const colleague = await novaPessoa(h, organization, "manager", { patios: [yardA] });
    const visibility: ReadonlyArray<readonly [Pessoa, readonly string[]]> = [
      [colleague, [quote.id]], [onlyB, []], [onlyA, [quote.id, legacy.id]],
    ];
    for (const [actor, ids] of visibility) {
      const list = await call(actor, "GET", quotePath + "?search=recorte-sem-os");
      assert.equal(list.status, 200);
      assert.equal(list.body.pagination.total, ids.length);
      assert.deepEqual(list.body.items.map((item: { id: string }) => item.id).sort(), [...ids].sort());
      for (const id of [quote.id, legacy.id]) {
        assert.equal((await call(actor, "GET", quotePath + "/" + id)).status, ids.includes(id) ? 200 : 404);
      }
    }
    assert.equal((await call(colleague, "PATCH", quotePath + "/" + quote.id, { quantity: 2 })).status, 200);
  });

  test("[CA-05] só salva complemento que deixa o rascunho completo e incrementa a versão", async () => {
    const quote = await insertQuote();
    const path = quotePath + "/" + quote.id;
    const partial = await call(wide, "PATCH", path, { vehicle_plate: "ABC1D23" });
    assert.deepEqual(responseReason(partial), [422, "quote_incomplete"]);
    assert.deepEqual(await snapshot(quote.id), quote);
    const complete = await call(wide, "PATCH", path, { ...createBody(), expected_version: 1 });
    assert.equal(complete.status, 200, JSON.stringify(complete.body));
    assert.deepEqual([complete.body.data.version, complete.body.data.missingFields], [2, []]);
    assert.deepEqual(responseReason(await call(wide, "PATCH", path, { owner_name: "" })), [422, "quote_incomplete"]);
    assert.deepEqual(responseReason(await call(wide, "PATCH", path, { quantity: 2, expected_version: 1 })), [409, "quote_changed"]);
    for (const status of ["approved", "rejected", "void"]) {
      await h.admin.serviceQuote.update({ where: { id: quote.id }, data: { status } });
      assert.deepEqual(responseReason(await call(wide, "PATCH", path, { quantity: 2 })), [422, "quote_not_editable"]);
    }
  });

  test("[CA-07] decisões e edições concorrentes preservam uma versão e no máximo uma OS", async () => {
    for (const competitor of ["approve", "reject", "edit", "void"] as const) {
      for (const approvalFirst of [true, false]) {
        const quote = await createQuote();
        const path = quotePath + "/" + quote.id;
        const before = await h.admin.workOrder.count({ where: { tenant_id: organization } });
        const approveCall = () => approve(wide, path);
        const compete = competitor === "approve" ? approveCall
          : competitor === "reject" ? () => reject(wide, path)
          : competitor === "edit" ? () => call(wide, "PATCH", path, { ...decision, quantity: 2 })
          : () => call(wide, "PATCH", path + "/status", { status: "void" });
        const first = approvalFirst ? approveCall : compete;
        const second = approvalFirst ? compete : approveCall;
        let firstPending!: ReturnType<typeof first>;
        let secondPending!: ReturnType<typeof second>;
        await h.admin.$transaction(async (tx) => {
          const [lock] = await tx.$queryRaw<Array<{ pid: number }>>`
            SELECT pg_backend_pid() AS pid FROM service_quotes WHERE tenant_id = ${organization}::uuid
              AND id = ${quote.id}::uuid FOR NO KEY UPDATE`;
          firstPending = first();
          const firstStage = await waitForOwnBlockedOrSettled(h.admin, {
            applicationName: appName, blockedBy: lock!.pid, loser: firstPending, label: "Primeira decisão espera a linha",
          });
          assert.match(firstStage, /^bloqueado:/);
          secondPending = second();
          const secondStage = await waitForOwnBlockedOrSettled(h.admin, {
            applicationName: appName, minBlocked: 2, loser: secondPending, label: "Segunda decisão já leu a mesma versão",
          });
          assert.match(secondStage, /^bloqueado:/);
        }, { timeout: 15_000 });
        const [a, b] = await Promise.all([firstPending, secondPending]);
        assert.equal(a.status, 200, JSON.stringify(a.body));
        const saved = await snapshot(quote.id);
        const orders = (await h.admin.workOrder.count({ where: { tenant_id: organization } })) - before;
        assert.ok(orders === 0 || orders === 1);
        assert.equal(orders, saved.created_work_order_id ? 1 : 0);
        if (competitor === "reject" || competitor === "approve") {
          assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [200, 409]);
          assert.equal(saved.status, orders ? "approved" : "rejected");
        }
        if (competitor === "edit") {
          assert.equal(saved.quantity.toNumber(), approvalFirst ? 1 : 2);
          assert.deepEqual(responseReason(b), approvalFirst ? [422, "quote_not_editable"] : [409, "quote_changed"]);
        }
        if (competitor === "void") {
          assert.deepEqual(responseReason(b), approvalFirst ? [409, "quote_changed"] : [409, "quote_not_approvable"]);
          assert.equal(saved.status, approvalFirst ? "approved" : "void");
        }
      }
    }
    const edited = await createQuote();
    const path = quotePath + "/" + edited.id;
    assert.equal((await call(wide, "PATCH", path, { ...decision, quantity: 2 })).status, 200);
    assert.deepEqual(responseReason(await approve(wide, path)), [409, "quote_changed"]);
    assert.equal((await snapshot(edited.id)).created_work_order_id, null);
  });

  test("[CA-07] erro na persistência da OS devolve erro pela rota e desfaz a reserva", async () => {
    const quote = await createQuote();
    const marker = "orcamento_falha_" + randomUUID().replaceAll("-", "").slice(0, 16);
    const saved = await snapshot(quote.id);
    const count = await h.admin.workOrder.count({ where: { tenant_id: organization } });
    // A sequência registra a passagem pelo gatilho mesmo depois do rollback.
    await withRoleCatalogLock(h.admin, async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SEQUENCE ${marker}`);
      await grantRuntimeSequenceAccess(tx, h.role.roleName, marker);
      await tx.$executeRawUnsafe(`
        CREATE FUNCTION ${marker}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.tenant_id = '${organization}'::uuid AND NEW.event_type = 'work_order_created' THEN
            PERFORM nextval('${marker}') FROM work_orders WHERE tenant_id = NEW.tenant_id AND id = NEW.work_order_id;
            RAISE EXCEPTION 'falha de persistência sintética';
          END IF;
          RETURN NEW;
        END $$
      `);
      await tx.$executeRawUnsafe(`
        CREATE TRIGGER ${marker} BEFORE INSERT ON work_order_events
        FOR EACH ROW EXECUTE FUNCTION ${marker}()
      `);
    });
    try {
      const response = await approve(wide, quotePath + "/" + quote.id);
      assert.deepEqual(responseReason(response), [400, "invalid_request"], JSON.stringify(response.body));
      const [trigger] = await h.admin.$queryRawUnsafe<Array<{ is_called: boolean }>>(`SELECT is_called FROM ${marker}`);
      assert.equal(trigger?.is_called, true, "A persistência chegou ao evento de criação depois de inserir a OS");
      assert.deepEqual(await snapshot(quote.id), saved);
      assert.equal(await h.admin.workOrder.count({ where: { tenant_id: organization } }), count);
    } finally {
      await withRoleCatalogLock(h.admin, async (tx) => {
        await tx.$executeRawUnsafe(`DROP TRIGGER ${marker} ON work_order_events`);
        await tx.$executeRawUnsafe(`DROP FUNCTION ${marker}()`);
        await tx.$executeRawUnsafe(`DROP SEQUENCE ${marker}`);
      });
    }
  });

  test("[CA-08] a auditoria da recusa guarda a situação", async () => {
    const quote = await createQuote();
    const path = quotePath + "/" + quote.id;
    const denied = await call(wide, "POST", path + "/reject", { ...decision, reason: " " });
    assert.deepEqual(responseReason(denied), [400, "rejection_reason_required"]);
    const decided = await reject(wide, path);
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    const audit = await h.admin.auditLog.findFirstOrThrow({
      where: { tenant_id: organization, entity_id: quote.id, action: "service_quote.rejected" },
    });
    assert.equal((audit.metadata as { status?: string } | null)?.status, "rejected");
    const metadata = JSON.stringify(audit.metadata);
    for (const privateValue of ["Serviço dispensado", quote.vehiclePlate, quote.ownerName]) {
      assert.equal(metadata.includes(privateValue), false);
    }
  });

  test("[CA-09] reenvio em série e simultâneo usa um orçamento por autor, organização e ação", async () => {
    const body = { ...createBody(), client_action_id: randomUUID() };
    let pending!: Array<ReturnType<typeof call>>;
    await h.admin.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid() AS pid FROM yards WHERE tenant_id = ${organization}::uuid
          AND id = ${yardA}::uuid FOR NO KEY UPDATE`;
      pending = [call(wide, "POST", quotePath, body), call(wide, "POST", quotePath, body)];
      const stage = await waitForOwnBlockedOrSettled(h.admin, {
        applicationName: appName, blockedBy: lock!.pid, minBlocked: 2,
        loser: Promise.race(pending), label: "Os dois envios já consultaram o recibo",
      });
      assert.match(stage, /^bloqueado:/);
    }, { timeout: 15_000 });
    const res = await Promise.all(pending);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 201], JSON.stringify(res.map((r) => r.body)));
    const id = res[0]!.body.data.id;
    for (const r of [...res, await call(wide, "POST", quotePath, body)]) {
      assert.equal(r.body.data.id, id);
      assert.equal(Object.hasOwn(r.body.data, "clientActionId"), false);
      assert.equal(Object.hasOwn(r.body.data, "clientActionHash"), false);
    }
    assert.deepEqual(responseReason(await call(wide, "POST", quotePath, { ...body, unit_price: 46 })), [409, "client_action_reused"]);
    assert.equal(await h.admin.serviceQuote.count({ where: { tenant_id: organization, created_by: wide.userId, client_action_id: body.client_action_id } }), 1);
  });

  test("[CA-11] concessão de update não recusa e concessão de create acessa as opções", async () => {
    const updater = await novaPessoa(h, organization, "operator", "empresa");
    const creator = await novaPessoa(h, organization, "finance", "empresa");
    for (const [role, keep] of [["operator", "service_quotes:update"], ["finance", "service_quotes:create"]] as const) {
      const storedRole = await h.admin.role.findFirstOrThrow({ where: { tenant_id: organization, key: role } });
      await h.admin.rolePermission.deleteMany({ where: { role_id: storedRole.id } });
      const permission = await ensurePermission(h.admin, keep);
      const { userId } = role === "operator" ? updater : creator;
      await h.admin.userPermissionGrant.create({ data: {
        tenant_id: organization, user_id: userId, permission_id: permission.id, effect: "allow",
        expires_at: new Date(Date.now() + 86_400_000), reason: "Concessão de teste", created_by: wide.userId, updated_by: wide.userId,
      } });
    }
    const quote = await createQuote();
    assert.equal((await reject(updater, quotePath + "/" + quote.id)).status, 403);
    assert.equal((await call(creator, "GET", "/work-orders/options/yards")).status, 200);
    assert.deepEqual(responseReason(await call(creator, "GET", "/geo/cep/123")), [400, "invalid_cep"]);
    const order = await newOrder(yardA);
    assert.equal((await call(creator, "GET", option(order.id))).status, 200);
    assert.equal((await call(creator, "POST", quotePath, createBody())).status, 201);
  });

  test("[CA-18] pátio direto, da unidade e da custódia, sempre com o mesmo 404 para OS indisponível", async () => {
    const unit = await h.admin.authorityUnit.create({ data: { tenant_id: organization, kind: "UOP", name: "Unidade de teste", default_yard_id: yardA } });
    const profile = await h.admin.jurisdictionProfile.create({ data: { tenant_id: organization, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT" } });
    const direct = await newOrder(yardB);
    const byUnit = await newOrder(null, unit.id);
    const custody = await newOrder(yardA);
    const noYard = await newOrder(null);
    const foreign = await newOrder(foreignYard, null, otherOrganization);
    await h.admin.impoundProcess.create({ data: {
      tenant_id: organization, service_order_id: custody.id, profile_id: profile.id, yard_id: yardB,
      origin_authority: "Autoridade sintética", vehicle_plate: "ABC1D23", status: "ACTIVE_CUSTODY",
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
      regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [], custody_seq_head: 1, custody_hash_head: "a".repeat(64),
    } });
    for (const [order, yardId, yardName] of [[direct, yardB, "Pátio B"], [byUnit, yardA, "Pátio A"], [custody, yardB, "Pátio B"]] as const) {
      const result = await call(both, "GET", option(order.id));
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(result.body.data, { yardId, yardName });
      assert.deepEqual(responseReason(await call(both, "POST", quotePath, { ...createBody(yardId === yardA ? yardB : yardA), work_order_id: order.id })), [422, "quote_yard_mismatch"]);
      const created = await call(both, "POST", quotePath, { ...createBody(yardId), work_order_id: order.id, yard_id: order === direct ? yardId : undefined });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.data.yardId, yardId);
    }
    const absent = await call(onlyA, "GET", option(randomUUID()));
    assert.deepEqual(responseReason(absent), [404, "work_order_not_found"]);
    for (const order of [direct, custody, foreign, noYard]) {
      const result = await call(onlyA, "GET", option(order.id));
      assert.equal(result.status, 404);
      assert.deepEqual(result.body, absent.body);
    }
    assert.deepEqual(responseReason(await call(wide, "GET", option(noYard.id))), [422, "work_order_yard_missing"]);
    assert.deepEqual(responseReason(await call(wide, "POST", quotePath, { ...createBody(), work_order_id: noYard.id })), [422, "work_order_yard_missing"]);
  });

  test("[CA-19] cada porta exige os dois pátios e a lista usa o mesmo recorte", async () => {
    const order = await newOrder(yardA);
    const plate = "XYZ9X87";
    const owner = "Proprietário reservado";
    const quote = await insertQuote({ yard_id: yardB, work_order_id: order.id, vehicle_plate: plate, owner_name: owner });
    const path = quotePath + "/" + quote.id;
    const missing = quotePath + "/" + randomUUID();
    const itemId = randomUUID();
    const ports = [
      ["GET", "", undefined], ["PATCH", "", createBody(yardA)],
      ["POST", "/approve", decision], ["POST", "/reject", { ...decision, reason: "Dispensado" }],
      ["PATCH", "/status", { status: "void" }], ["POST", "/share", {}],
      ["GET", "/items", undefined], ["POST", "/items", {}],
      ["PATCH", "/items/" + itemId, {}], ["DELETE", "/items/" + itemId, undefined],
    ] as const;
    for (const actor of [onlyA, onlyB, outsider]) {
      const list = await call(actor, "GET", quotePath + "?work_order_id=" + order.id);
      assert.equal(list.status, 200);
      assert.deepEqual([list.body.items, list.body.pagination.total], [[], 0]);
      for (const [method, suffix, payload] of ports) {
        const [hidden, absent] = await Promise.all([call(actor, method, path + suffix, payload), call(actor, method, missing + suffix, payload)]);
        assert.equal(hidden.status, 404, method + " " + suffix + " " + JSON.stringify(hidden.body));
        assert.deepEqual(hidden.body, absent.body, method + " " + suffix);
        assert.equal(JSON.stringify(hidden.body).includes(plate), false);
        assert.equal(JSON.stringify(hidden.body).includes(owner), false);
      }
    }
    for (const actor of [both, wide]) {
      const detail = await call(actor, "GET", path);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.data.yardId, yardB);
      const list = await call(actor, "GET", quotePath + "?work_order_id=" + order.id);
      assert.equal(list.status, 200);
      assert.equal(list.body.items[0]?.id, quote.id);
      assert.equal(list.body.pagination.total, 1);
      const emptyPage = await call(actor, "GET", quotePath + "?work_order_id=" + order.id + "&offset=20");
      assert.deepEqual([emptyPage.body.items, emptyPage.body.pagination.total], [[], 1]);
    }
  });

  test("[F25-CI-02-POST] pátio divergente precede conflito veicular", async () => {
    const order = await newOrder(yardA);
    const result = await call(both, "POST", quotePath, { ...createBody(yardB), work_order_id: order.id, is_vehicle: false });
    assert.deepEqual(responseReason(result), [422, "quote_yard_mismatch"]);
  });

  test("[F25-CI-02-PATCH] pátio divergente precede conflito veicular", async () => {
    const order = await newOrder(yardA);
    const quote = await createQuote(both, { ...createBody(), work_order_id: order.id });
    const path = quotePath + "/" + quote.id;
    const before = await snapshot(quote.id);
    const result = await call(both, "PATCH", path, { ...decision, yard_id: yardB, is_vehicle: false });
    assert.deepEqual(responseReason(result), [422, "quote_yard_mismatch"]);
    assert.deepEqual(await snapshot(quote.id), before);
  });

  test("[CA-20] OS transferida exige completar o orçamento antes de aprovar", async () => {
    const order = await newOrder(yardA);
    const created = await call(both, "POST", quotePath, { ...createBody(), work_order_id: order.id });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const path = quotePath + "/" + created.body.data.id;
    const change = await call(both, "PATCH", "/work-orders/" + order.id + "/yard", {
      expected_yard_id: yardA, yard_id: yardB, reason: "Transferência de teste",
    });
    assert.equal(change.status, 200, JSON.stringify(change.body));
    const before = await snapshot(created.body.data.id);
    const conflict = await call(both, "POST", path + "/approve", { ...decision, is_vehicle: false });
    assert.deepEqual(responseReason(conflict), [409, "quote_yard_outdated"]);
    assert.deepEqual(responseReason(await approve(both, path)), [409, "quote_yard_outdated"]);
    assert.deepEqual(await snapshot(before.id), before);
    const saved = await call(both, "PATCH", path, decision);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.body.data.yardId, saved.body.data.version], [yardB, 2]);
    const approved = await approve(both, path, 2);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const { status, created_work_order_id: derivedId } = await snapshot(before.id);
    assert.equal(status, "approved");
    assert.ok(derivedId);
    assert.equal(approved.body.data.workOrderId, derivedId);
    const derived = await h.admin.workOrder.findUniqueOrThrow({ where: { id: derivedId } });
    assert.equal(derived.yard_id, yardB);
  });

  test("[CA-21] compartilhar e editar itens não alteram o total congelado ou a versão", async () => {
    const quote = await createQuote();
    const path = quotePath + "/" + quote.id;
    const itemBody = { source: "manual", unit_amount: 10, description: "Item de teste" };
    const item = await call(wide, "POST", path + "/items", itemBody);
    assert.equal(item.status, 201, JSON.stringify(item.body));
    const itemPath = path + "/items/" + item.body.data.id;
    assert.equal((await call(wide, "GET", path + "/items")).status, 200);
    assert.equal((await call(wide, "PATCH", itemPath, { quantity: 2 })).status, 200);
    assert.equal((await call(wide, "DELETE", itemPath)).status, 204);
    const saved = await snapshot(quote.id);
    assert.deepEqual([saved.frozen_total.toNumber(), saved.version], [45, 1]);
    for (const state of ["draft", "approved"]) {
      if (state === "approved") {
        assert.equal((await approve(wide, path)).status, 200);
        assert.deepEqual(responseReason(await call(wide, "POST", path + "/items", itemBody)), [422, "quote_not_editable"]);
        // A segunda rodada cobre o primeiro compartilhamento de um orçamento já aprovado.
        await h.admin.serviceQuote.update({ where: { id: quote.id }, data: { share_token: null } });
      }
      const before = await snapshot(quote.id);
      let requests!: [ReturnType<typeof call>, ReturnType<typeof call>];
      await h.admin.$transaction(async (tx) => {
        const [lock] = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid() AS pid FROM service_quotes WHERE tenant_id = ${organization}::uuid
            AND id = ${quote.id}::uuid FOR NO KEY UPDATE`;
        const shareUpdate = { applicationName: appName, queryFragment: 'SET "share_token"' };
        const first = call(wide, "POST", path + "/share", {});
        const firstStage = await waitForOwnBlockedOrSettled(h.admin, {
          ...shareUpdate, blockedBy: lock!.pid, loser: first, label: "Primeiro compartilhamento espera a linha",
        });
        assert.match(firstStage, /^bloqueado:/);

        const second = call(wide, "POST", path + "/share", {});
        requests = [first, second];
        // A segunda gravação pode esperar a primeira da fila do PostgreSQL.
        const secondStage = await waitForOwnBlockedOrSettled(h.admin, {
          ...shareUpdate, minBlocked: 2, loser: second, label: "Os dois compartilhamentos esperam para gravar o token",
        });
        assert.match(secondStage, /^bloqueado:/);
      }, { timeout: 15_000 });
      const [a, b] = await Promise.all(requests);
      assert.deepEqual([a.status, b.status], [200, 200]);
      assert.ok(a.body.data.shareToken);
      assert.deepEqual(a.body.data, b.body.data);
      const after = await snapshot(quote.id);
      assert.equal(after.share_token, a.body.data.shareToken);
      assert.deepEqual([after.version, after.frozen_total.toNumber(), after.created_work_order_id],
        [before.version, before.frozen_total.toNumber(), before.created_work_order_id]);
    }
  });
} else {
  test("[B-ORÇAMENTO-COMPLETO] exige PostgreSQL migrado", { skip: "backend-postgres" });
}
