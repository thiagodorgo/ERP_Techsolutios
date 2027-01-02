import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { nextYardCivilDayStart } from "../src/modules/impound/impound-prisma.repository.js";
import type { DailyModel } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-LEG-M09-05 (05b) no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS e pela ROTA real: revogar a autorização depois que o
// veículo saiu. Tudo é semeado aqui: roda em banco só migrado. Remoção R$ 290,00 e diária R$ 50,00; entrada 14/06/2026 15:00 e
// liberação parada em 22/06 10:00 de São Paulo.
const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 600_000;
const DAY = 86_400_000;
const ZONE = "America/Sao_Paulo";
const ENTRY = new Date("2026-06-14T15:00:00-03:00");
const FREEZE = new Date("2026-06-22T10:00:00-03:00");
const MODELS = ["CALENDAR", "ROLLING_24H", "DATE_BASED"] as const satisfies readonly DailyModel[];

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };
type Org = {
  readonly id: string; readonly yards: readonly string[]; readonly branchId: string; readonly accountId: string;
  readonly profiles: Readonly<Record<string, string>>; readonly credentialId: string;
};
type Actor = { readonly token: string; readonly userId: string };
type Scope = { readonly scope_type: "ORGANIZATION" | "YARD" | "BRANCH" | "AUTHORITY"; readonly yard_id?: string; readonly branch_id?: string; readonly jurisdiction_profile_id?: string };

if (!connectionString) {
  test("B-LEG-M09-05 05b no PostgreSQL requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let permissions: readonly string[] = [];
  let own: Org;
  let other: Org;
  let boss: Actor; // aprova a liberação e opera o pátio
  let revoker: Actor; // revoga
  let who: ChargeActorContext & { userId: string };
  let charge: import("../src/modules/charging/charge.service.js").ChargeService;
  const tenants: string[] = [];
  const roles: string[] = [];

  async function request(actor: Actor, method: string, path: string, body?: Json): Promise<Reply> {
    const versioned = method === "POST" && /^([^/]+)\/release\/(?:recipient|transport|consume)$/.exec(path);
    if (versioned) {
      const current = await request(actor, "GET", `${versioned[1]}/release`);
      body = { ...body, expected_version: current.body.data?.version };
    }
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${path}`, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Json };
  }
  const ok = async (reply: Promise<Reply>): Promise<Json> => {
    const { status, body } = await reply;
    assert.ok(status === 200 || status === 201, `${status} ${JSON.stringify(body.error ?? body)}`);
    // `returnProcessId` vem ao lado de `data`, e só na revogação depois da saída.
    return "returnProcessId" in body ? { ...body.data, returnProcessId: body.returnProcessId } : body.data;
  };
  const payload = (over: Json = {}): Json => ({ reason: "Documento falso", reference: "OF-1", client_action_id: randomUUID(), ...over });
  const revert = (id: string, body = payload(), actor = revoker) => request(actor, "POST", `${id}/release/revert`, body);
  const refused = (reply: Reply, status: number, reason: string) => assert.deepEqual([reply.status, reply.body.error?.reason], [status, reason], JSON.stringify(reply.body));

  async function seedOrg(): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Revogação ${tag}`, slug: `revogacao-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    tenants.push(tenant_id);
    const account = await admin.financialAccount.create({ data: { tenant_id, name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
    const branch = await admin.branch.create({ data: { tenant_id, name: `Filial ${tag}`, code: tag } });
    const yards: string[] = [];
    for (const n of [1, 2]) yards.push((await admin.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(admin, tenant_id), name: `Pátio ${n}`, address: "Rua Exemplo, 1", city_ibge_code: "3550308", timezone: ZONE, financial_account_id: account.id } })).id);
    const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "50.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profiles: Record<string, string> = {};
    for (const daily_model of MODELS) profiles[daily_model] = (await admin.jurisdictionProfile.create({ data: { tenant_id, name: `Perfil ${daily_model}`, scope: "PUBLIC_AGREEMENT", daily_model, daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id, release_requirements: [] } })).id;
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const unit = await admin.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: `Unidade ${tag}` } });
    const credential = await admin.authorityCredential.create({ data: { tenant_id, authority_name: "Autoridade", username: `aut-${tag}`, password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authority_unit_id: unit.id } });
    return { id: tenant_id, yards, branchId: branch.id, accountId: account.id, profiles, credentialId: credential.id };
  }

  /** Pessoa com sessão viva. `without` tira permissões do papel; `key` escolhe um papel próprio para esse recorte. */
  async function actorOf(org: Org, scope: Scope = { scope_type: "ORGANIZATION" }, key = "manager", without: readonly string[] = []): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: "Operação", email: `op-${randomUUID().slice(0, 8)}@revogacao.test`, status: "active" } });
    let roleId = (await admin.role.findFirst({ where: { tenant_id, key } }))?.id;
    if (!roleId) {
      roleId = (await admin.role.create({ data: { tenant_id, key, name: key, scope: "tenant" } })).id;
      roles.push(roleId);
      const ids: string[] = [];
      for (const permission of permissions.filter((item) => !without.includes(item))) ids.push((await ensurePermission(admin as never, permission)).id);
      await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: roleId!, permission_id })), skipDuplicates: true });
    }
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    await admin.userAccessScope.create({ data: { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id, ...scope } });
    // Revogar é concessão da pessoa, e o papel de administrador nunca a tem: por isso todos aqui são gerentes.
    if (!without.includes("release:revert")) {
      const { id: permission_id } = await ensurePermission(admin as never, "release:revert");
      await admin.userPermissionGrant.create({ data: { tenant_id, user_id: user.id, permission_id, effect: "allow", starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + DAY), reason: "Concessão de teste", created_by: user.id, updated_by: user.id } });
    }
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
    return { userId: user.id, token: await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: [key] as never, session_id: session.id }) };
  }

  before(async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, charging, catalog, jwt] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    signAccessToken = jwt.signAccessToken;
    // Só chaves de operação: as de tela entrariam na contagem global de outra suíte.
    permissions = (catalog.ROLE_PERMISSIONS.tenant_admin as readonly string[]).filter((key) => !key.startsWith("screen:"));
    const { env } = await import("../src/config/env.js");
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    charge = await charging.createDefaultChargeService();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    own = await seedOrg();
    other = await seedOrg();
    boss = await actorOf(own);
    revoker = await actorOf(own);
    who = { tenantId: own.id, userId: boss.userId, roles: ["tenant_admin"], permissions: permissions as never };
  });

  after(async () => {
    if (server) await closeServer(server);
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    await role?.drop();
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        // A trilha de custódia é só-inserção (gatilho): a limpeza roda em modo réplica, só nesta transação.
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, roles);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  // ── Preparo ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  async function inYard(model: DailyModel = "ROLLING_24H"): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id: own.id, profile_id: own.profiles[model]!, yard_id: own.yards[0]!, origin_authority: "Autoridade", vehicle_plate: `R${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`,
      status: "ACTIVE_CUSTODY", entered_at: ENTRY, frozen_at: FREEZE, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: model, regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await admin.processCharge.create({ data: { tenant_id: own.id, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: "290.00", total_amount: "290.00", currency: "BRL" } });
    await charge.accrueProcess(own.id, process.id, FREEZE);
    return process.id;
  }
  const due = async (id: string) => (await charge.getSettleableDueCents(own.id, id))!.dueCents;
  const pay = async (id: string) => charge.settle(who, id, { client_action_id: randomUUID(), amount: ((await due(id)) / 100).toFixed(2), account_id: own.accountId, payment_method: "pix" });
  /** Abre e aprova pela rota; a decisão APPROVED é a linha que o portal da autoridade grava e que a revogação aponta. */
  async function openRelease(id: string): Promise<string> {
    await ok(request(boss, "POST", `${id}/release/start`, { ...recipientForStart }));
    await ok(request(boss, "POST", `${id}/release/approve`, { authority_reference: "AUT", ...(await attachReleaseDocument({ tenantId: own.id }, id, admin)) }));
    const release = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: id, status: "AUTHORIZED" } });
    await admin.releaseAuthorityDecision.create({ data: { tenant_id: own.id, release_id: release.id, credential_id: own.credentialId, decision: "APPROVED", decided_at: new Date() } });
    return release.id;
  }
  const consume = (id: string) => request(boss, "POST", `${id}/release/consume`, {});
  /** Pago e fora do pátio. `daysAgo` recua a hora da saída: o ato grava sempre a hora do servidor. */
  async function released(daysAgo = 0, model: DailyModel = "ROLLING_24H"): Promise<string> {
    const id = await inYard(model);
    await openRelease(id);
    await pay(id);
    await ok(consume(id));
    if (daysAgo) await admin.impoundRelease.updateMany({ where: { process_id: id }, data: { released_at: new Date(Date.now() - daysAgo * DAY) } });
    return id;
  }
  const commonReentry = (id: string) => ok(request(boss, "POST", `${id}/reentry`, { reason: "NEW_REMOVAL", client_action_id: randomUUID() }));
  /** Nota fiscal viva sobre a primeira diária do processo. */
  async function liveInvoice(processId: string): Promise<void> {
    const line = await admin.processCharge.findFirstOrThrow({ where: { process_id: processId, kind: "DAILY" }, orderBy: { ref_date: "asc" } });
    const [tenant, user, yard] = [own.id, boss.userId, own.yards[0]!];
    const [classification] = await admin.$queryRaw<Array<{ id: string }>>`INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
      VALUES (${tenant}::uuid, '06.04', 'Estadia', false, false, 'ACTIVE', ${user}::uuid, now(), ${user}::uuid, ${user}::uuid) RETURNING id`;
    const [rule] = await admin.$queryRaw<Array<{ id: string }>>`INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
      VALUES (${tenant}::uuid, ${yard}::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', ${user}::uuid, now(), ${user}::uuid) RETURNING id`;
    const [issuer] = await admin.$queryRaw<Array<{ id: string }>>`INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
      VALUES (${tenant}::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/teste', 'ACTIVE', ${user}::uuid, now(), ${user}::uuid) RETURNING id`;
    const recipient = JSON.stringify({ role: "OWNER", partyId: randomUUID(), displayName: "Tomador", documentType: "CPF", documentKey: "39053344705", street: "Rua Um", number: "1", neighborhood: "Centro", city: "Sao Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308" });
    await admin.$executeRaw`INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot, classification_id, tax_rule_id, issuer_setting_id,
        service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
      VALUES (${tenant}::uuid, ${processId}::uuid, ${line.id}::uuid, ${yard}::uuid, 'NFSE', 'CONFIRMED', 50.00, 'BRL', 'OWNER', ${recipient}::jsonb, ${classification!.id}::uuid, ${rule!.id}::uuid, ${issuer!.id}::uuid,
        '{"serviceCode":"06.04"}'::jsonb, ${user}::uuid, ${randomUUID()}, repeat('d', 64), 'PENDING', ${user}::uuid, ${user}::uuid)`;
  }

  // ── Leituras ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const MONEY = ["impound_releases", "process_charges", "impound_manual_settlements", "financial_titles", "financial_entries", "fiscal_documents", "process_exits", "release_authority_decisions"];
  const ACT = [...MONEY, "impound_processes", "custody_events", "impound_reentries", "release_authority_reversals", "impound_daily_suspensions"];
  /** Linhas inteiras das tabelas na organização, em ordem estável. */
  async function rows(tables: readonly string[]): Promise<Json> {
    const picture: Json = {};
    for (const table of tables) picture[table] = (await admin.$queryRawUnsafe<Array<{ line: string }>>(`SELECT to_jsonb(t)::text AS line FROM "${table}" t WHERE tenant_id = $1::uuid ORDER BY 1`, own.id)).map((item) => item.line);
    return picture;
  }
  const passage = (id: string) => admin.impoundProcess.findUniqueOrThrow({ where: { id } });
  const children = (id: string) => admin.impoundProcess.count({ where: { origin_process_id: id } });
  const reversals = () => admin.releaseAuthorityReversal.count({ where: { tenant_id: own.id } });
  const dailies = (id: string) => admin.processCharge.count({ where: { process_id: id, kind: "DAILY" } });
  async function refusedUntouched(id: string, status: number, reason: string, run: () => Promise<Reply>): Promise<void> {
    const before = await rows(ACT);
    refused(await run(), status, reason);
    assert.deepEqual(await rows(ACT), before, `${reason}: nada muda em ${id}`);
  }

  test("T-19 revoga pela rota depois da saída: nasce o retorno, o dinheiro e a saída ficam como estão", { timeout: TIMEOUT }, async () => {
    const id = await released();
    await liveInvoice(id);
    const [before, origin] = [await rows(MONEY), await passage(id)];
    const body = payload({ reason: "Motivo que não vai à trilha" });

    const data = await ok(revert(id, body));

    assert.deepEqual([data.status, typeof data.returnProcessId], ["COMPLETED", "string"]);
    assert.deepEqual(await rows(MONEY), before, "liberação, cobranças, títulos, lançamentos, notas e saída iguais byte a byte");
    const after = await passage(id);
    assert.deepEqual([after.status, after.entered_at, after.frozen_at], ["RELEASED", origin.entered_at, origin.frozen_at]);
    const next = await passage(data.returnProcessId);
    assert.deepEqual([next.origin_process_id, next.status, next.yard_id, next.vehicle_plate, next.entered_at, next.declared_entered_at], [id, "IN_REMOVAL", origin.yard_id, origin.vehicle_plate, null, null]);
    assert.equal(await admin.processCharge.count({ where: { process_id: next.id } }), 0, "nenhuma cobrança no processo novo");
    const act = await admin.releaseAuthorityReversal.findFirstOrThrow({ where: { tenant_id: own.id, client_action_id: body.client_action_id } });
    assert.deepEqual([act.decision, act.reason, act.actor_user_id], ["REVOKED", body.reason, revoker.userId]);
    const audit = (await admin.auditLog.findMany({ where: { tenant_id: own.id, action: "release.authority_revoked" } })).map((item) => JSON.stringify(item.metadata));
    assert.equal(audit.length, 1);
    assert.ok(audit[0]!.includes(data.returnProcessId), "a trilha aponta o processo de retorno");
    assert.ok(!audit[0]!.includes(body.reason) && !audit[0]!.includes(body.reference), "motivo e referência ficam fora da trilha");
  });

  test("T-20 os dois atos nascem juntos ou nenhum nasce; repetição e disputa", { timeout: TIMEOUT }, async (t) => {
    await t.test("origem que já tem passagem recusa e não deixa reversão", async () => {
      const id = await released();
      await commonReentry(id);
      await refusedUntouched(id, 409, "reentry_origin_already_reentered", () => revert(id));
    });
    await t.test("repetição devolve o mesmo retorno e não grava de novo", async () => {
      const id = await released();
      const body = payload();
      const first = await ok(revert(id, body));
      assert.equal((await passage(first.returnProcessId)).origin_process_id, id);
      const before = await rows(ACT);
      assert.deepEqual(await ok(revert(id, body)), first);
      assert.deepEqual(await rows(ACT), before);
      await refusedUntouched(id, 409, "revert_client_action_payload_mismatch", () => revert(id, { ...body, reason: "Outro" }));
      await refusedUntouched(id, 409, "release_already_revoked", () => revert(id));
    });
    await t.test("duas pessoas ao mesmo tempo: uma reversão e um retorno", async () => {
      const second = await actorOf(own);
      for (let round = 0; round < 4; round += 1) {
        const id = await released();
        const before = await reversals();
        const replies = await Promise.all([revert(id), revert(id, payload(), second)]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409], JSON.stringify(replies.map((reply) => reply.body.error)));
        assert.deepEqual([await reversals() - before, await children(id)], [1, 1]);
      }
    });
    await t.test("a mesma chave duas vezes ao mesmo tempo: as duas respostas trazem o mesmo retorno", async () => {
      const id = await released();
      const body = payload();
      const [left, right] = await Promise.all([ok(revert(id, body)), ok(revert(id, body))]);
      assert.ok(left.returnProcessId);
      assert.equal(left.returnProcessId, right.returnProcessId);
      assert.equal(await children(id), 1);
    });
  });

  test("T-05B-PERM permissões e pessoa: recusa sem escrita", { timeout: TIMEOUT }, async () => {
    const id = await released();
    const noCreate = await actorOf(own, undefined, "operator", ["impound:create"]);
    const noRevert = await actorOf(own, undefined, "finance", ["release:revert"]);
    await refusedUntouched(id, 403, "return_process_forbidden", () => revert(id, payload(), noCreate));
    const before = await rows(ACT);
    assert.equal((await revert(id, payload(), noRevert)).status, 403);
    assert.deepEqual(await rows(ACT), before);
    await refusedUntouched(id, 409, "release_authority_self_revert", () => revert(id, payload(), boss));
    await ok(revert(id));
  });

  test("T-05B-ISO organização e pátio: 404 igual ao do processo que não existe", { timeout: TIMEOUT }, async () => {
    const id = await released();
    const missing = await revert(randomUUID());
    assert.equal(missing.status, 404);
    const before = await rows(ACT);
    const outsiders: ReadonlyArray<readonly [string, Actor]> = [
      ["outra organização", await actorOf(other)],
      ["outro pátio", await actorOf(own, { scope_type: "YARD", yard_id: own.yards[1]! })],
      ["só a autoridade", await actorOf(own, { scope_type: "AUTHORITY", jurisdiction_profile_id: own.profiles.ROLLING_24H! })],
      ["só a filial", await actorOf(own, { scope_type: "BRANCH", branch_id: own.branchId })],
    ];
    for (const [label, actor] of outsiders) {
      const reply = await revert(id, payload(), actor);
      assert.deepEqual([reply.status, reply.body.error], [404, missing.body.error], label);
    }
    assert.deepEqual(await rows(ACT), before);
    await ok(revert(id, payload(), await actorOf(own, { scope_type: "YARD", yard_id: own.yards[0]! })));
  });

  test("T-05B-DIAS a diária conta da chegada; os dias fora nunca são cobrados", { timeout: TIMEOUT }, async (t) => {
    for (const [model, expected] of [["CALENDAR", 1], ["ROLLING_24H", 0], ["DATE_BASED", 1]] as const) {
      await t.test(`${model}: saiu há 10 dias, voltou hoje, ${expected} diária`, async () => {
        const id = await released(10, model);
        const { returnProcessId } = await ok(revert(id));
        const start = Date.now();
        await ok(request(boss, "POST", `${returnProcessId}/transitions`, { to: "RECEPTION" }));
        const entered = (await passage(returnProcessId)).entered_at!.getTime();
        assert.ok(entered >= start && entered <= Date.now(), "a entrada é a hora da recepção");
        await charge.accrueTenantScan(own.id, new Date());
        assert.equal((await charge.accrueProcess(own.id, returnProcessId, new Date())).errors, 0);
        assert.equal(await dailies(returnProcessId), expected);
      });
      await t.test(`${model}: volta no mesmo dia começa no dia seguinte à saída, 0 diária`, async () => {
        const id = await released(0, model);
        const { returnProcessId } = await ok(revert(id));
        await ok(request(boss, "POST", `${returnProcessId}/transitions`, { to: "RECEPTION" }));
        const { released_at } = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: id } });
        assert.equal((await passage(returnProcessId)).entered_at?.toISOString(), nextYardCivilDayStart(released_at!, ZONE).toISOString());
        await charge.accrueProcess(own.id, returnProcessId, new Date());
        assert.equal(await dailies(returnProcessId), 0);
      });
    }
    await t.test("controle: a reentrada comum continua entrando no dia seguinte à saída", async () => {
      const id = await released(10);
      await commonReentry(id);
      const next = await admin.impoundProcess.findFirstOrThrow({ where: { origin_process_id: id } });
      const { released_at } = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: id } });
      const nextDay = nextYardCivilDayStart(released_at!, ZONE).toISOString();
      assert.equal(next.declared_entered_at?.toISOString(), nextDay);
      await ok(request(boss, "POST", `${next.id}/transitions`, { to: "RECEPTION" }));
      assert.equal((await passage(next.id)).entered_at?.toISOString(), nextDay);
    });
  });

  test("T-05B-REPLAY a chave usada antes da saída devolve a visão antiga e não cria processo", { timeout: TIMEOUT }, async () => {
    const id = await inYard();
    const first = await openRelease(id);
    const body = payload();
    assert.equal((await ok(revert(id, body))).status, "REVOKED");
    await openRelease(id);
    await pay(id);
    await ok(consume(id));

    const before = await rows(ACT);
    const replay = await ok(revert(id, body));
    assert.deepEqual([replay.id, replay.status, "returnProcessId" in replay], [first, "REVOKED", false]);
    refused(await revert(id, { ...body, reason: "Outro" }), 409, "revert_client_action_payload_mismatch");
    assert.deepEqual(await rows(ACT), before);
    assert.equal(await children(id), 0);
  });

  test("T-21 pago em dia anterior, sem saldo: sai e o pagamento não muda", { timeout: TIMEOUT }, async () => {
    const id = await inYard();
    await openRelease(id);
    await pay(id);
    await admin.processCharge.updateMany({ where: { process_id: id }, data: { settled_at: new Date(Date.now() - DAY) } });
    const money = MONEY.filter((table) => table !== "impound_releases");
    const before = await rows(money);
    await ok(consume(id));
    assert.deepEqual(await rows(money), before);
    assert.equal((await passage(id)).status, "RELEASED");
  });

  test("T-23 depois da saída a ficha e o comprovante seguem legíveis; revogada, não; escrita e outro alcance recusam", { timeout: TIMEOUT }, async () => {
    const id = await released();
    const release = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: id } });
    const exit = release.released_at!.toISOString();
    const [view, printed] = [await ok(request(boss, "GET", `${id}/release`)), await ok(request(boss, "GET", `${id}/release/term`))];
    assert.deepEqual([view.id, view.status, view.releasedAt], [release.id, "COMPLETED", exit]);
    assert.deepEqual([printed.amount.releasedAt, printed.recipient.name], [exit, recipientForStart.recipient_name]);

    const foreigner = await actorOf(other);
    const elsewhere = await actorOf(own, { scope_type: "YARD", yard_id: own.yards[1]! });
    for (const actor of [foreigner, elsewhere]) {
      for (const path of ["release", "release/term"]) refused(await request(actor, "GET", `${id}/${path}`), 404, "process_not_found");
    }

    const before = await rows(ACT);
    refused(await consume(id), 404, "release_not_found");
    refused(await request(boss, "POST", `${id}/release/recipient`, { ...recipientForStart }), 404, "release_not_found");
    refused(await request(boss, "POST", `${id}/release/transport`, { transport_mode: "CONVENIADO" }), 409, "release_completed");
    refused(await request(boss, "POST", `${id}/release/approve`, { authority_reference: "OF-2", document_id: randomUUID() }), 404, "release_not_found");
    refused(await request(boss, "POST", `${id}/release/checks`, { code: "OWNER_ID", satisfied: true }), 404, "release_not_found");
    assert.deepEqual(await rows(ACT), before, "nenhuma escrita aceita a liberação concluída");

    await ok(revert(id));
    for (const path of ["release", "release/term"]) refused(await request(boss, "GET", `${id}/${path}`), 404, "release_not_found");
  });

  test("T-22 diária nova em aberto barra a saída sem escrever; quitada, sai", { timeout: TIMEOUT }, async () => {
    const id = await inYard();
    await openRelease(id);
    await pay(id);
    // Mais um dia devido depois do pagamento: a parada da conta sai e a data de corte anda um dia.
    await admin.impoundProcess.update({ where: { id }, data: { frozen_at: new Date(FREEZE.getTime() + DAY), daily_paid_stop_at: null, daily_paid_stop_recorded_at: null } });
    await charge.accrueProcess(own.id, id, new Date());
    assert.equal(await due(id), 5_000);
    await refusedUntouched(id, 409, "release_debts_unsettled", () => consume(id));
    await pay(id);
    await ok(consume(id));
  });
}
