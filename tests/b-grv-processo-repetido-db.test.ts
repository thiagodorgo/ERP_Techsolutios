import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — desfazer o processo aberto em dobro. PostgreSQL 16, app inteiro no modo prisma, papel
// efêmero NOSUPERUSER NOBYPASSRLS, duas organizações e dois pátios. Perfis, complementos e recortes são os gravados no banco.
// Todo ato passa pela rota de verdade. Dados sintéticos; preços fictícios.

const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 180_000;
const DAY = 24 * 60 * 60 * 1000;
const GLOBAL_ROLES = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_complement_void_impound"] as const;

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json; readonly text: string };
type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Org = { readonly id: string; readonly yards: readonly string[]; readonly spots: readonly string[]; readonly profileId: string; readonly freeProfileId: string; readonly tariffId: string; readonly catalogId: string; readonly typeId: string };
type Pair = { readonly original: string; readonly repeated: string };

if (!connectionString) {
  test("B-GRV-PROCESSO-ENTRADA-REENVIO F2 no PostgreSQL requer DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  const applicationName = buildApplicationName("processo-repetido");
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let catalog: Record<string, readonly string[]> = {};
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let orgA: Org;
  let orgB: Org;
  let opener: Actor;
  let manager: Actor;
  const tenants: string[] = [];
  const createdRoles: string[] = [];

  after(async () => {
    if (server) await closeServer(server);
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, createdRoles);
      }, { timeout: 60_000 });
    }
    // Em modo réplica nada apaga em cascata: concessão de papel removido ficaria órfã e derrubaria outra suíte.
    const orphans = admin ? await admin.rolePermission.count({ where: { role_id: { in: createdRoles } } }) : 0;
    await role?.drop();
    await admin?.$disconnect();
    assert.equal(orphans, 0, "a limpeza não deixa concessão dos papéis criados aqui");
  });

  async function call(actor: Actor, method: string, path: string, body?: Json): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}`, "x-screen-path": "/patios/processos" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as Json, text };
  }
  const voidIt = (actor: Actor, id: string, duplicateOf?: string, extra: Json = {}) => call(actor, "POST", `/impound-processes/${id}/void`, {
    reason: "Aberto em dobro", client_action_id: randomUUID(), ...(duplicateOf ? { duplicate_of_process_id: duplicateOf } : {}), ...extra,
  });
  const reason = (reply: Reply) => [reply.status, reply.body.error?.reason ?? null];

  /** Preparo de estado sem passar pelas máquinas de estado (só no teste). */
  async function setup<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      return work(tx);
    }, { timeout: 30_000 });
  }
  const setProcess = (id: string, data: Json) => setup((tx) => tx.impoundProcess.update({ where: { id }, data }));

  async function seedOrg(label: string): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Repetido ${label} ${tag}`, slug: `repetido-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    tenants.push(tenant_id);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant_id);
    const yards: string[] = [];
    const spots: string[] = [];
    for (const n of [1, 2]) {
      const yard = await admin.yard.create({ data: { tenant_id, branch_id: branchId, name: `Pátio ${label}${n}`, address: "Rua Exemplo, 1" } });
      yards.push(yard.id);
      const area = await admin.yardArea.create({ data: { tenant_id, yard_id: yard.id, kind: "BLOCK", name: "Quadra" } });
      if (n === 1) for (let s = 0; s < 40; s += 1) spots.push((await admin.yardSpot.create({ data: { tenant_id, area_id: area.id, code: `V${s}` } })).id);
    }
    const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Remoção" } });
    const daily = await admin.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id, name: `Tabela ${tag}`, currency: "BRL", status: "published", is_active: true } });
    const price = (service_catalog_id: string, unit_price: string, billing: Json = {}) => admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id, name: null, unit_price, currency: "BRL", origin: "test", status: "active", is_active: true, ...billing } });
    const tariff = await price(service.id, "180.00", { billing_mode: "AMOUNT" });
    await price(daily.id, "50.00", { billing_mode: "DAILY" });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Perfil ${label}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id } });
    const type = await admin.vehicleType.create({ data: { tenant_id, name: `Automóvel ${label}`, category: "CAR" } });
    const free = await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Perfil ${label} sem remoção`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } });
    await admin.serviceCatalog.update({ where: { id: service.id }, data: { custody_profile_id: profile.id } });
    return { id: tenant_id, yards, spots, profileId: profile.id, freeProfileId: free.id, tariffId: tariff.id, catalogId: service.id, typeId: type.id };
  }

  async function actorOf(org: Org, roleKeys: readonly string[], yardId?: string): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: roleKeys[0]!, email: `${roleKeys[0]}-${randomUUID().slice(0, 8)}@repetido.test`, status: "active" } });
    for (const key of roleKeys) {
      let roleId = (await admin.role.findFirst({ where: { tenant_id: key.startsWith("legacy_") ? null : tenant_id, key } }))?.id;
      if (!roleId) {
        roleId = (await admin.role.create({ data: { tenant_id, key, name: key, scope: "tenant" } })).id;
        createdRoles.push(roleId);
        await grantCatalog(roleId, key, (permission) => !permission.startsWith("screen:"));
      }
      await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    }
    await admin.userAccessScope.create({ data: { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id, ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }) } });
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 60 * 60 * 1000) } });
    const token = await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: [...roleKeys] as never, session_id: session.id });
    return { tenantId: tenant_id, userId: user.id, token };
  }
  async function grantCatalog(role_id: string, roleKey: string, wanted: (key: string) => boolean = () => true): Promise<void> {
    const ids: string[] = [];
    for (const key of (catalog[roleKey] ?? []).filter(wanted)) ids.push((await ensurePermission(admin as never, key)).id);
    await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id, permission_id })), skipDuplicates: true });
  }

  const plate = () => `P${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`;
  async function open(org: Org, overrides: Json = {}, charge = true, actor = opener): Promise<string> {
    const reply = await call(actor, "POST", "/impound-processes", {
      profile_id: charge ? org.profileId : org.freeProfileId, yard_id: org.yards[0], origin_authority: "Autoridade Municipal", vehicle_plate: plate(), vehicle_type_id: org.typeId,
      owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: `REM-${randomUUID().slice(0, 8)}`,
      charge_items: charge ? [{ kind: "REMOVAL", tariff_id: org.tariffId, service_catalog_id: org.catalogId, quantity: "1" }] : [], ...overrides,
    });
    assert.equal(reply.status, 201, reply.text);
    return reply.body.data.id as string;
  }
  /** Duas aberturas do mesmo veículo, com um minuto entre elas; as duas em recepção. */
  const routeBody = ({ nameless: _nameless, ...body }: Json = {}): Json => body;
  const withoutPlate = async (id: string, extra: Json = {}): Promise<void> => {
    if (extra.nameless) await setProcess(id, { vehicle_plate: null, vehicle_unidentified: true, unidentified_reason: "Placa ilegível" });
  };
  async function pair(options: { readonly charge?: boolean; readonly gapMs?: number; readonly first?: Json; readonly second?: Json } = {}): Promise<Pair> {
    const vehicle_plate = plate();
    const charge = options.charge ?? true;
    const original = await open(orgA, { vehicle_plate, ...routeBody(options.first) }, charge);
    const repeated = await open(orgA, { vehicle_plate, ...routeBody(options.second) }, charge);
    await withoutPlate(original, options.first);
    await withoutPlate(repeated, options.second);
    const now = Date.now();
    await setProcess(original, { status: "RECEPTION", entered_at: new Date(now - 60_000), created_at: new Date(now - (options.gapMs ?? 60_000)) });
    await setProcess(repeated, { status: "RECEPTION", entered_at: new Date(now - 60_000), created_at: new Date(now) });
    return { original, repeated };
  }

  /** Tudo o que o ato pode mudar num processo. */
  async function picture(id: string): Promise<Json> {
    const row = await admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    const charges = await admin.processCharge.findMany({ where: { process_id: id }, orderBy: [{ created_at: "asc" }, { id: "asc" }] });
    const spots = await admin.yardSpot.findMany({ where: { current_process_id: id }, select: { id: true } });
    return {
      status: row.status, voided: row.voided_at !== null, frozen: row.frozen_at !== null,
      charges: charges.map((line) => `${line.id} ${line.kind} ${line.total_amount} ${line.settled_at?.toISOString() ?? ""} ${line.updated_at.toISOString()}`),
      due: charges.reduce((sum, line) => sum + Number(line.total_amount), 0).toFixed(2),
      events: (await admin.custodyEvent.findMany({ where: { process_id: id }, orderBy: { seq: "asc" } })).map((event) => event.type),
      spots: spots.map((spot) => spot.id), acts: await admin.impoundVoidAction.count({ where: { process_id: id } }),
    };
  }
  async function chainIsWhole(id: string): Promise<void> {
    const reply = await call(manager, "GET", `/impound-processes/${id}/verify`);
    assert.equal(reply.body.valid, true, reply.text);
  }
  const repository = async () => {
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    return new RlsPrismaImpoundRepository(role!.client);
  };
  const park = async (processId: string, spotId: string) =>
    (await repository()).assignSpotAtomic({ tenantId: orgA.id, processId, spotId, actorId: manager.userId, occurredAt: new Date() });
  const nextSpot = (() => { let index = 0; return () => orgA.spots[index++]!; })();

  test("preparo: papel sem superusuário e sem bypass, app no modo prisma, duas organizações", { timeout: TIMEOUT }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, withApplicationName(connectionString, applicationName));
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, permissions] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
    ]);
    ({ signAccessToken } = await import("../src/modules/auth/services/jwt.service.js"));
    impound.resetImpoundRuntimeForTests();
    catalog = permissions.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    orgA = await seedOrg("A");
    orgB = await seedOrg("B");
    for (const key of GLOBAL_ROLES) await grantCatalog((await admin.role.findFirstOrThrow({ where: { tenant_id: null, key } })).id, key);
    opener = await actorOf(orgA, ["manager"]);
    manager = await actorOf(orgA, ["legacy_unit_manager"], orgA.yards[0]);
  });

  test("T-06 repetido com cobrança é anulado e a dívida não volta no dia seguinte", { timeout: TIMEOUT }, async () => {
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const charges = await createDefaultChargeService();
    const { original, repeated } = await pair();
    // Entrada declarada de ontem: já venceu uma diária quando se percebe a repetição.
    await setProcess(repeated, { entered_at: new Date(Date.now() - 25 * 60 * 60 * 1000) });
    await charges.accrueProcess(orgA.id, repeated, new Date());
    const before = await picture(repeated);
    assert.equal(before.due, "230.00", "reboque de 180,00 e uma diária de 50,00");
    const kept = await picture(original);

    const body = { client_action_id: randomUUID() };
    const reply = await voidIt(manager, repeated, original, body);
    const after = await picture(repeated);
    assert.deepEqual([reply.status, after.due], [201, "0.00"], reply.text);
    assert.deepEqual([after.status, after.voided, after.frozen, after.acts], ["CANCELLED", true, true, 1]);
    assert.deepEqual(after.charges.slice(0, before.charges.length), before.charges, "nenhuma linha antiga mudou");
    const adjustments = await admin.processCharge.findMany({ where: { process_id: repeated, kind: "ADJUSTMENT" } });
    assert.deepEqual(adjustments.map((line) => `${line.total_amount} ${line.description}`).sort(), ["-180 Anulação de processo repetido", "-50 Anulação de processo repetido"]);
    assert.equal(new Set(adjustments.map((line) => line.adjustment_of_charge_id)).size, 2, "um ajuste por cobrança, apontando a cobrança");
    assert.deepEqual(await picture(original), kept, "o que fica não muda: a dívida dele continua");

    const act = await admin.impoundVoidAction.findFirstOrThrow({ where: { process_id: repeated } });
    assert.deepEqual([act.duplicate_of_process_id, act.actor_id, act.reason, act.client_action_id], [original, manager.userId, "Aberto em dobro", body.client_action_id]);
    const last = await admin.custodyEvent.findFirstOrThrow({ where: { process_id: repeated }, orderBy: { seq: "desc" } });
    assert.deepEqual(last.payload, { from: "RECEPTION", to: "CANCELLED", voidActionId: act.id, duplicateOfProcessId: original });
    await chainIsWhole(repeated);

    const again = await voidIt(manager, repeated, original, body);
    assert.deepEqual([again.status, again.body.data?.id], [201, reply.body.data.id], again.text);
    assert.deepEqual(await picture(repeated), after, "a repetição do ato não grava nada");
    assert.deepEqual(reason(await voidIt(manager, repeated, undefined, body)), [409, "void_effect_exists"], "a mesma chave sem o que fica não vale como repetição");

    for (const day of [1, 2, 3]) await charges.accrueTenantScan(orgA.id, new Date(Date.now() + day * DAY));
    assert.deepEqual(await picture(repeated), after, "três varreduras depois: nenhuma linha nova");
    assert.ok((await picture(original)).charges.length > kept.charges.length, "controle: a varredura rodou no processo que ficou");
  });

  test("T-06b ajuste anterior entra na conta: zera só o que falta, e desconto maior que a cobrança é recusado", { timeout: TIMEOUT }, async () => {
    const { original, repeated } = await pair();
    const line = await admin.processCharge.findFirstOrThrow({ where: { process_id: repeated, kind: "REMOVAL" } });
    const discount = (total: string) => setup((tx) => tx.processCharge.create({ data: { tenant_id: orgA.id, process_id: repeated, kind: "ADJUSTMENT", quantity: "1.00", unit_amount: total, total_amount: `-${total}`, currency: "BRL", adjustment_of_charge_id: line.id } }));
    await discount("30.00");
    assert.equal((await voidIt(manager, repeated, original)).status, 201);
    const adjustments = await admin.processCharge.findMany({ where: { process_id: repeated, kind: "ADJUSTMENT" }, orderBy: { created_at: "asc" } });
    assert.deepEqual(adjustments.map((item) => String(item.total_amount)), ["-30", "-150"]);

    const other = await pair();
    const target = await admin.processCharge.findFirstOrThrow({ where: { process_id: other.repeated, kind: "REMOVAL" } });
    await setup((tx) => tx.processCharge.create({ data: { tenant_id: orgA.id, process_id: other.repeated, kind: "ADJUSTMENT", quantity: "1.00", unit_amount: "200.00", total_amount: "-200.00", currency: "BRL", adjustment_of_charge_id: target.id } }));
    const refused = await voidIt(manager, other.repeated, other.original);
    assert.deepEqual([...reason(refused), refused.body.error.code], [409, "void_effect_exists", "VOID_EFFECT_ADJUSTMENT"], refused.text);
  });

  test("T-07 efeito externo, prova ou Renajud impedem, e nunca somem os dois", { timeout: TIMEOUT }, async () => {
    const id = () => randomUUID();
    const now = new Date();
    const at = (process_id: string) => ({ tenant_id: orgA.id, process_id });
    const connectionId = await seedPaymentProviderConnection(admin, orgA.id, "asaas");
    const intent = (process_id: string, status: string) => ({ ...at(process_id), status, amount: "10.00", methods: ["pix"], payer_name: "Pessoa Sintética", payer_document: "00000000000", provider: "asaas", payment_connection_id: connectionId, expires_at: new Date(Date.now() + DAY), settled_charge_ids: [] });
    const restriction = (process_id: string, type: string, valid_to: Date | null = null) => ({ ...at(process_id), type, reason: "Teste", origin: "MANUAL", valid_from: new Date(Date.now() - DAY), valid_to, closure_reason: valid_to ? "Baixa registrada" : null });
    const inspected = (tx: any, process_id: string, data: Json = {}) => tx.intakeInspection.create({ data: { ...at(process_id), inspected_at: now, ...data } });
    const cases: Array<readonly [string, string, (tx: any, processId: string) => Promise<unknown>]> = [
      ["cobrança paga", "VOID_EFFECT_PAYMENT", (tx, p) => tx.processCharge.updateMany({ where: { process_id: p }, data: { settled_at: now } })],
      ["cobrança on-line em aberto", "VOID_EFFECT_PAYMENT", (tx, p) => tx.impoundPaymentIntent.create({ data: intent(p, "pending") })],
      ["cobrança on-line vencida", "VOID_EFFECT_PAYMENT", (tx, p) => tx.impoundPaymentIntent.create({ data: intent(p, "expired") })],
      ["nota fiscal viva", "VOID_EFFECT_FISCAL_DOCUMENT", (tx, p) => tx.fiscalDocument.create({ data: { ...at(p), charge_id: id(), yard_id: orgA.yards[0], total_amount: "10.00", recipient_role: "OWNER", recipient_snapshot: {}, classification_id: id(), tax_rule_id: id(), issuer_setting_id: id(), service_snapshot: {}, actor_id: id(), client_action_id: id(), payload_digest: "a".repeat(64), created_by: id(), updated_by: id() } })],
      ["notificação emitida", "VOID_EFFECT_NOTIFICATION", (tx, p) => tx.processNotification.create({ data: { ...at(p), kind: "OWNER_INITIAL", status: "ISSUED", due_at: now, issued_at: now, channel: "POSTAL" } })],
      ["saída", "VOID_EFFECT_EXIT", (tx, p) => tx.processExit.create({ data: { ...at(p), kind: "OTHER_DESTINATION", destination_type: "OTHER", destination_label: "Outro", exit_at: now, recorded_at: now } })],
      ["liberação iniciada", "VOID_EFFECT_RELEASE", (tx, p) => tx.impoundRelease.create({ data: at(p) })],
      ["liberação pedida pelo proprietário", "VOID_EFFECT_RELEASE", (tx, p) => tx.portalReleaseRequest.create({ data: at(p) })],
      ["bloqueio ativo", "VOID_EFFECT_HOLD", (tx, p) => tx.impoundHold.create({ data: { ...at(p), origin_status: "RECEPTION", foundation: "Ordem", created_by: id() } })],
      ["lote de leilão", "VOID_EFFECT_AUCTION", (tx, p) => tx.auctionLot.create({ data: { ...at(p), event_id: id(), created_by: id(), updated_by: id() } })],
      ["vistoria concluída", "VOID_EFFECT_EVIDENCE", (tx, p) => inspected(tx, p, { completed_at: now, completed_by: id() })],
      ["pertence", "VOID_EFFECT_EVIDENCE", (tx, p) => inspected(tx, p, { internal_objects: "Cadeira infantil" })],
      ["foto", "VOID_EFFECT_EVIDENCE", async (tx, p) => tx.attachment.create({ data: { tenant_id: orgA.id, entity_type: "impound_intake_inspection", entity_id: (await inspected(tx, p)).id, file_url: "teste", metadata: {} } })],
      ["vistoria do guincho", "VOID_EFFECT_EVIDENCE", (tx, p) => tx.impoundProcessChecklistLink.create({ data: { ...at(p), checklist_run_id: id() } })],
      ["ofício recebido", "VOID_EFFECT_EVIDENCE", (tx, p) => tx.impoundReceivedDocument.create({ data: { ...at(p), received_on: now, description: "Ofício" } })],
      ["outra restrição ativa", "VOID_EFFECT_RESTRICTION", (tx, p) => tx.processLegalRestriction.create({ data: restriction(p, "JUDICIAL_CASE") })],
      ["já em custódia", "VOID_EFFECT_STAGE", (tx, p) => tx.impoundProcess.update({ where: { id: p }, data: { status: "ACTIVE_CUSTODY" } })],
    ];
    for (const [label, code, seed] of cases) {
      const { original, repeated } = await pair();
      await setup((tx) => seed(tx, repeated));
      const before = [await picture(repeated), await picture(original)];
      const reply = await voidIt(manager, repeated, original);
      assert.deepEqual([...reason(reply), reply.body.error?.code], [409, "void_effect_exists", code], `${label}: ${reply.text}`);
      assert.deepEqual([await picture(repeated), await picture(original)], before, `${label}: nada gravado`);
    }
    const locked = await pair();
    await setup((tx) => tx.processLegalRestriction.create({ data: restriction(locked.repeated, "RENAJUD") }));
    assert.deepEqual(reason(await voidIt(manager, locked.repeated, locked.original)), [409, "void_blocked_by_renajud"]);
    assert.equal((await picture(locked.repeated)).due, "180.00", "Renajud: nada zerado");

    // Controles: o que já não vale mais não impede.
    const free = await pair();
    await setup(async (tx) => {
      await tx.impoundPaymentIntent.create({ data: intent(free.repeated, "cancelled") });
      await tx.processLegalRestriction.create({ data: restriction(free.repeated, "RENAJUD", new Date(Date.now() - 60_000)) });
      await tx.portalReleaseRequest.create({ data: { ...at(free.repeated), status: "DISMISSED" } });
      await inspected(tx, free.repeated);
    });
    const passed = await voidIt(manager, free.repeated, free.original);
    assert.equal(passed.status, 201, passed.text);
  });

  test("T-07b duas pessoas ao mesmo tempo: A de B e B de A, e a cadeia de três, sempre sobra um", { timeout: TIMEOUT }, async () => {
    const colleague = await actorOf(orgA, ["legacy_unit_manager"], orgA.yards[0]);
    for (let round = 0; round < 6; round += 1) {
      const { original, repeated } = await pair();
      const replies = await Promise.all([voidIt(manager, repeated, original), voidIt(colleague, original, repeated)]);
      assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409], replies.map((reply) => reply.text).join("\n"));
      assert.deepEqual([(await picture(original)).status, (await picture(original)).due], ["RECEPTION", "180.00"], "sobra o mais antigo, com a dívida dele");
    }
    for (let round = 0; round < 6; round += 1) {
      const { original, repeated } = await pair();
      const third = await open(orgA, { vehicle_plate: (await admin.impoundProcess.findUniqueOrThrow({ where: { id: original } })).vehicle_plate });
      await setProcess(third, { status: "RECEPTION", created_at: new Date(Date.now() + 1000) });
      const replies = await Promise.all([voidIt(manager, repeated, original), voidIt(colleague, third, repeated), voidIt(colleague, repeated, original)]);
      assert.ok(replies.every((reply) => [201, 409].includes(reply.status)), replies.map((reply) => reply.text).join("\n"));
      assert.equal((await picture(original)).status, "RECEPTION");
      assert.equal(await admin.impoundVoidAction.count({ where: { process_id: repeated } }), 1, "um ato só por processo");
      assert.equal((await picture(repeated)).due, "0.00", "zerado uma vez só");
    }
  });

  test("T-07c desocupar a vaga enquanto se anula: sem impasse, e a vaga termina livre", { timeout: TIMEOUT }, async () => {
    for (let round = 0; round < 4; round += 1) {
      const { original, repeated } = await pair();
      const spotId = nextSpot();
      await park(repeated, spotId);
      let release!: () => void;
      const released = new Promise<void>((resolve) => { release = resolve; });
      let ready!: (pid: number) => void;
      const held = new Promise<number>((resolve) => { ready = resolve; });
      const holder = admin.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid FROM yard_spots WHERE id = ${spotId}::uuid FOR UPDATE`;
        ready(row!.pid);
        await released;
      }, { timeout: 60_000 });
      const pid = await held;
      const vacating = (await repository()).vacateSpotAtomic({ tenantId: orgA.id, processId: repeated, spotId, actorId: manager.userId, occurredAt: new Date() }).then(() => "desocupou", (error: { reason?: string }) => error.reason ?? "erro");
      await waitForOwnBlockedOrSettled(admin, { applicationName, blockedBy: pid, loser: vacating, label: "desocupar esperando a vaga" });
      const voiding = voidIt(manager, repeated, original);
      await waitForOwnBlockedOrSettled(admin, { applicationName, minBlocked: 2, loser: voiding, label: "anular esperando a vaga" });
      release();
      await holder;
      const [vacated, reply] = await Promise.all([vacating, voiding]);
      assert.equal(vacated, "desocupou");
      assert.equal(reply.status, 201, reply.text);
      assert.deepEqual([(await picture(repeated)).spots, (await picture(original)).spots], [[], []]);
      await chainIsWhole(repeated);
    }
  });

  test("T-08 vaga: passa ao que fica, ou é liberada; anulação comum também libera", { timeout: TIMEOUT }, async () => {
    const lone = await pair();
    const spot = nextSpot();
    await park(lone.repeated, spot);
    assert.equal((await voidIt(manager, lone.repeated, lone.original)).status, 201);
    const [gone, stays] = [await picture(lone.repeated), await picture(lone.original)];
    assert.deepEqual([gone.spots, stays.spots], [[], [spot]], "a vaga passou para o que fica");
    assert.deepEqual([gone.events.slice(-3), stays.events.at(-1)], [["ADJUSTMENT", "SPOT_MOVED", "STATUS_CHANGE"], "SPOT_ASSIGNED"]);
    await chainIsWhole(lone.repeated);
    await chainIsWhole(lone.original);

    const both = await pair();
    const [kept, freed] = [nextSpot(), nextSpot()];
    await park(both.original, kept);
    await park(both.repeated, freed);
    assert.equal((await voidIt(manager, both.repeated, both.original)).status, 201);
    assert.deepEqual([(await picture(both.repeated)).spots, (await picture(both.original)).spots], [[], [kept]]);
    assert.deepEqual(await admin.yardSpot.findUnique({ where: { id: freed }, select: { status: true, current_process_id: true } }), { status: "FREE", current_process_id: null });

    const common = await open(orgA, {}, false);
    await setProcess(common, { status: "RECEPTION" });
    const commonSpot = nextSpot();
    await park(common, commonSpot);
    assert.equal((await voidIt(manager, common)).status, 201);
    assert.equal((await admin.yardSpot.findUniqueOrThrow({ where: { id: commonSpot } })).status, "FREE", "a anulação comum libera a vaga");
    await chainIsWhole(common);
    await assert.rejects(park(common, commonSpot), (error: { reason?: string }) => error.reason === "process_voided", "anulado não volta a ocupar vaga");

    // Ainda a caminho, sem chegada: anular não pode esbarrar na regra "congelar só depois da entrada".
    const arriving = await pair();
    for (const id of [arriving.original, arriving.repeated]) await setProcess(id, { status: "IN_REMOVAL", entered_at: null });
    const onTheWay = await voidIt(manager, arriving.repeated, arriving.original);
    assert.equal(onTheWay.status, 201, onTheWay.text);
    assert.deepEqual([(await picture(arriving.repeated)).due, (await picture(arriving.repeated)).frozen], ["0.00", false]);
    const plainOnTheWay = await voidIt(manager, await open(orgA, {}, false));
    assert.equal(plainOnTheWay.status, 201, `anulação comum em remoção: ${plainOnTheWay.text}`);

    const charged = await pair();
    assert.deepEqual(reason(await voidIt(manager, charged.repeated)), [409, "void_effect_exists"], "sem o campo, cobrança recusa como hoje");
    assert.equal((await picture(charged.repeated)).due, "180.00");
  });

  test("T-08b alcance: administrador 403; repetido ou o que fica fora do pátio ou da organização, 404 igual ao inexistente", { timeout: TIMEOUT }, async () => {
    const { original, repeated } = await pair();
    for (const roleKey of ["tenant_admin", "platform_admin", "super_admin"]) {
      const reply = await voidIt(await actorOf(orgA, [roleKey]), repeated, original);
      assert.equal(reply.status, 403, `${roleKey}: ${reply.text}`);
    }
    const neighbor = await actorOf(orgA, ["legacy_unit_manager"], orgA.yards[1]);
    const foreigner = await actorOf(orgB, ["legacy_unit_manager"], orgB.yards[0]);
    const elsewhere = await open(orgA, { yard_id: orgA.yards[1] });
    const foreign = await open(orgB, {}, true, await actorOf(orgB, ["manager"]));
    const missing = await voidIt(manager, repeated, randomUUID());
    const replies = [
      await voidIt(neighbor, repeated, original), await voidIt(foreigner, repeated, original), await voidIt(neighbor, elsewhere, original),
      await voidIt(manager, repeated, elsewhere), await voidIt(manager, repeated, foreign), await voidIt(foreigner, foreign, original),
    ];
    assert.equal(missing.status, 404, missing.text);
    for (const reply of replies) assert.deepEqual([reply.status, reply.body], [404, missing.body], reply.text);
    assert.deepEqual([(await picture(repeated)).acts, (await picture(repeated)).due], [0, "180.00"]);
  });

  test("T-13 zerar dívida exige as duas chaves", { timeout: TIMEOUT }, async () => {
    const extra = "legacy_complement_void_impound";
    const yard = orgA.yards[0];
    for (const roles of [["legacy_yard_operator", extra], ["legacy_release_operator", extra]]) {
      const actor = await actorOf(orgA, roles, yard);
      const { original, repeated } = await pair();
      const before = await picture(repeated);
      const refused = await voidIt(actor, repeated, original);
      assert.deepEqual(reason(refused), [403, "void_charge_permission_required"], `${roles[0]}: ${refused.text}`);
      assert.doesNotMatch(refused.text, /180/, "nenhum valor na resposta");
      assert.deepEqual(await picture(repeated), before, `${roles[0]}: nada gravado`);
      const free = await pair({ charge: false });
      const allowed = await voidIt(actor, free.repeated, free.original);
      assert.equal(allowed.status, 201, `${roles[0]} sem cobrança: ${allowed.text}`);
    }
    const complementOnly = await pair();
    assert.equal((await voidIt(await actorOf(orgA, [extra], yard), complementOnly.repeated, complementOnly.original)).status, 403, "complemento sozinho");
    const withoutVoid = await pair();
    assert.equal((await voidIt(await actorOf(orgA, ["legacy_yard_supervisor"], yard), withoutVoid.repeated, withoutVoid.original)).status, 403, "só a chave de cobrança");
    for (const roles of [["legacy_unit_manager"], ["legacy_yard_supervisor", extra]]) {
      const { original, repeated } = await pair();
      const reply = await voidIt(await actorOf(orgA, roles, yard), repeated, original);
      assert.deepEqual([reply.status, (await picture(repeated)).due], [201, "0.00"], `${roles[0]}: ${reply.text}`);
    }
  });

  test("T-14 o que fica é o mesmo fato", { timeout: TIMEOUT }, async () => {
    const refused = async (label: string, target: Pair) => {
      const before = [await picture(target.repeated), await picture(target.original)];
      const reply = await voidIt(manager, target.repeated, target.original);
      assert.deepEqual(reason(reply), [409, "duplicate_not_same_fact"], `${label}: ${reply.text}`);
      assert.deepEqual([await picture(target.repeated), await picture(target.original)], before, `${label}: nada gravado`);
    };
    const accepted = async (label: string, target: Pair) => {
      const reply = await voidIt(manager, target.repeated, target.original);
      assert.equal(reply.status, 201, `${label}: ${reply.text}`);
    };
    const changed = async (label: string, side: keyof Pair, data: Json) => {
      const target = await pair();
      await setProcess(target[side], data);
      await refused(label, target);
    };
    await changed("liberado", "original", { status: "RELEASED" });
    await changed("anulado", "original", { status: "CANCELLED", voided_at: new Date() });
    // O que fica sem chegada não gera diária: anular o que chegou apagaria a estada sem aviso.
    const unarrived = await pair();
    await setProcess(unarrived.original, { status: "IN_REMOVAL", entered_at: null });
    const before = [await picture(unarrived.repeated), await picture(unarrived.original)];
    assert.deepEqual(reason(await voidIt(manager, unarrived.repeated, unarrived.original)), [409, "survivor_not_arrived"]);
    assert.deepEqual([await picture(unarrived.repeated), await picture(unarrived.original)], before, "sem chegada no que fica: nada gravado");
    await changed("placa diferente", "original", { vehicle_plate: plate() });
    const inverted = await pair();
    await refused("mais novo", { original: inverted.repeated, repeated: inverted.original });
    await refused("ele mesmo", { original: inverted.repeated, repeated: inverted.repeated });
    await refused("24 h e 1 s", await pair({ gapMs: DAY + 1000 }));
    await accepted("24 h exatas", await pair({ gapMs: DAY }));

    const chassis = (last: string) => `9BWZZZ377VT00425${last}`;
    await refused("chassi diferente", await pair({ first: { vehicle_chassis: chassis("1") }, second: { vehicle_chassis: chassis("2") } }));
    await refused("RENAVAM diferente", await pair({ first: { vehicle_renavam: "00123456780" }, second: { vehicle_renavam: "00123456799" } }));
    await accepted("chassi só num dos dois", await pair({ first: { vehicle_chassis: chassis("3") } }));
    // A porta não abre processo sem placa; o que existe sem placa veio de carga antiga e nasce aqui direto no banco.
    const nameless = { nameless: true };
    await accepted("sem placa e sem chassi, mesmo documento", await pair({ first: { ...nameless, removal_document_number: "REM-1" }, second: { ...nameless, removal_document_number: "REM-1" } }));
    await refused("sem placa e sem chassi, documentos diferentes", await pair({ first: { ...nameless, removal_document_number: "REM-1" }, second: { ...nameless, removal_document_number: "REM-2" } }));

    // A placa corrigida depois da abertura, pela rota de verdade, nos dois lados; e a volta ao valor de antes não apaga o fato.
    for (const side of ["original", "repeated"] as const) {
      const target = await pair();
      const { vehicle_plate } = await admin.impoundProcess.findUniqueOrThrow({ where: { id: target[side] } });
      for (const value of [plate(), vehicle_plate]) {
        const patch = await call(opener, "PATCH", `/impound-processes/${target[side]}`, { vehicle_plate: value });
        assert.equal(patch.status, 200, patch.text);
      }
      await refused(`placa corrigida em ${side}`, target);
    }
    const harmless = await pair();
    assert.equal((await call(opener, "PATCH", `/impound-processes/${harmless.repeated}`, { vehicle_color: "Azul" })).status, 200);
    await accepted("cor corrigida não conta", harmless);
  });
}
