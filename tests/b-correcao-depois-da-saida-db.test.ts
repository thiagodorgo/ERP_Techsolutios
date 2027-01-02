import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";
import pg from "pg";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-CORRECAO-DEPOIS-DA-SAIDA no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS. A correção, as saídas e a volta passam pelas
// ROTAS, com sessão viva e permissões gravadas no banco. Tudo é semeado aqui: roda em banco só migrado. Remoção R$ 290,00 e
// diária R$ 50,00; entrada 14/06/2026 15:00 e saída 22/06 10:00 de São Paulo: 7 voltas (14 a 20), 290 + 7 × 50 = 640.
const connectionString = process.env.DATABASE_URL;
const TIMEOUT = 600_000;
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const ENTRY = at("2026-06-14T15:00");
const EXIT = at("2026-06-22T10:00");
const EARLIER = "2026-06-13T15:00"; // antes do conserto: mais uma diária, 690,00
const LATER = "2026-06-17T15:00"; // antes do conserto: três diárias estornadas, 490,00

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };
type Org = { readonly id: string; readonly yards: readonly string[]; readonly accountId: string; readonly profileId: string };
type Actor = { readonly token: string; readonly userId: string; readonly tenantId: string };

if (!connectionString) {
  test("B-CORRECAO-DEPOIS-DA-SAIDA no PostgreSQL requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const applicationName = buildApplicationName("correcao-saida");
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let permissions: readonly string[] = [];
  let own: Org;
  let other: Org;
  let boss: Actor;
  let who: ChargeActorContext & { userId: string };
  let charge: import("../src/modules/charging/charge.service.js").ChargeService;
  let settlement: import("../src/modules/auction/auction.settlement.service.js").AuctionSettlementService;
  let impoundRepo: import("../src/modules/impound/impound-prisma.repository.js").RlsPrismaImpoundRepository;
  let ImpoundRepo: typeof import("../src/modules/impound/impound-prisma.repository.js").RlsPrismaImpoundRepository;
  const tenants: string[] = [];

  async function request(actor: Actor, method: string, path: string, body?: Json): Promise<Reply> {
    const versioned = method === "POST" && /^([^/]+)\/release\/(?:recipient|transport|consume)$/.exec(path);
    if (versioned) {
      const current = await request(actor, "GET", `${versioned[1]}/release`);
      const version = current.body.data?.version;
      if (current.status !== 200 || typeof version !== "string") throw new Error(`Falha lendo versão: ${current.status}`);
      body = { ...body, expected_version: version };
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
    return body;
  };
  const correct = (id: string, date: string, actor: Actor = boss) =>
    request(actor, "PATCH", id, { entered_at: at(date).toISOString(), entry_date_reason: "Correção documental" });

  async function seedOrg(): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Correção ${tag}`, slug: `correcao-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    tenants.push(tenant_id);
    const account = await admin.financialAccount.create({ data: { tenant_id, name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
    const yards: string[] = [];
    for (const n of [1, 2]) yards.push((await admin.yard.create({ data: { tenant_id, branch_id: await insertFilialSql(admin, tenant_id), name: `Pátio ${n}`, address: "Rua Exemplo, 1", city_ibge_code: "3550308", financial_account_id: account.id } })).id);
    const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "50.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id, release_requirements: [] } });
    return { id: tenant_id, yards, accountId: account.id, profileId: profile.id };
  }

  async function actorOf(org: Org, yardId?: string): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: "Operação", email: `op-${randomUUID().slice(0, 8)}@correcao.test`, status: "active" } });
    let roleId = (await admin.role.findFirst({ where: { tenant_id, key: "tenant_admin" } }))?.id;
    if (!roleId) {
      roleId = (await admin.role.create({ data: { tenant_id, key: "tenant_admin", name: "Administrador", scope: "tenant" } })).id;
      const ids: string[] = [];
      for (const key of permissions) ids.push((await ensurePermission(admin as never, key)).id);
      await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: roleId!, permission_id })), skipDuplicates: true });
    }
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    await admin.userAccessScope.create({ data: { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id, ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }) } });
    // A autorização diária é dada por outra pessoa (a regra de quem pode dar não é deste teste).
    const approver = await admin.user.create({ data: { tenant_id, name: "Autoriza", email: `au-${randomUUID().slice(0, 8)}@correcao.test`, status: "active" } });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    for (const offset of [0, 1]) await admin.impoundLateEntryGrant.create({ data: { tenant_id, requester_user_id: user.id, approver_user_id: approver.id, scope: "impound_entry", reason: "Documento recebido depois", valid_on: new Date(new Date(`${today}T00:00:00.000Z`).getTime() + offset * 86_400_000) } });
    const session = await admin.authSession.create({ data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
    return { tenantId: tenant_id, userId: user.id, token: await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: ["tenant_admin"], session_id: session.id }) };
  }

  before(async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, withApplicationName(connectionString, applicationName));
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, charging, auction, impound, catalog, jwt] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/auction/auction.settlement.service.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    signAccessToken = jwt.signAccessToken;
    // Só chaves de operação: as de tela entrariam na contagem global de outra suíte.
    permissions = (catalog.ROLE_PERMISSIONS.tenant_admin as readonly string[]).filter((key) => !key.startsWith("screen:"));
    charge = await charging.createDefaultChargeService();
    settlement = await auction.createDefaultAuctionSettlementService();
    ImpoundRepo = impound.RlsPrismaImpoundRepository;
    impoundRepo = new ImpoundRepo(role.client);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    own = await seedOrg();
    other = await seedOrg();
    boss = await actorOf(own);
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
        await sweepTenant(tx as never, tenantId, []);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  // ── Preparo ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Veículo no pátio desde 14/06 15:00, com remoção e as diárias até 22/06 10:00: 640,00 em aberto. */
  async function inYard(): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id: own.id, profile_id: own.profileId, yard_id: own.yards[0]!, origin_authority: "Autoridade", vehicle_plate: `C${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`,
      status: "ACTIVE_CUSTODY", entered_at: ENTRY, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await admin.processCharge.create({ data: { tenant_id: own.id, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: "290.00", total_amount: "290.00", currency: "BRL" } });
    await charge.accrueProcess(own.id, process.id, EXIT);
    assert.equal(await due(process.id), 64_000, "290 + 7 × 50");
    return process.id;
  }
  const pay = (id: string, amount: string) => charge.settle(who, id, { client_action_id: randomUUID(), amount, account_id: own.accountId, payment_method: "pix" });
  /** Liberação aberta e aprovada, congelada em 22/06 10:00. */
  async function openRelease(): Promise<string> {
    const id = await inYard();
    await admin.impoundProcess.update({ where: { id }, data: { frozen_at: EXIT } });
    await ok(request(boss, "POST", `${id}/release/start`, { ...recipientForStart, recipient_name: "Quem retira" }));
    await ok(request(boss, "POST", `${id}/release/recipient`, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" }));
    await ok(request(boss, "POST", `${id}/release/approve`, { authority_reference: "AUT", ...(await attachReleaseDocument({ tenantId: own.id }, id, admin)) }));
    return id;
  }
  const consume = (id: string) => request(boss, "POST", `${id}/release/consume`, {});
  async function released(): Promise<string> {
    const id = await openRelease();
    await pay(id, "640.00");
    await ok(consume(id));
    return id;
  }
  async function judicial(): Promise<string> {
    const id = await inYard();
    // T35/EF-2: a saída judicial congela na hora do registro (agora). Como os demais perfis desta suíte, congelamos
    // em EXIT para isolar a propriedade "depois da saída o valor não muda (640 continua 640)" do relógio real.
    await admin.impoundProcess.update({ where: { id }, data: { frozen_at: EXIT } });
    await ok(request(boss, "POST", `${id}/judicial-exit`, { court_case_number: "0001", court_name: "Vara Única", officer_name: "Oficial", officer_functional_id: "F-1", order_reference: "Ordem 1", ...(await attachReleaseDocument({ tenantId: own.id }, id, admin, "mandado")), exit_at: EXIT.toISOString() }));
    return id;
  }
  async function transferred(): Promise<{ readonly id: string; readonly next: string }> {
    const id = await inYard();
    const area = await admin.yardArea.create({ data: { tenant_id: own.id, yard_id: own.yards[1]!, kind: "BLOCK", name: `Q-${id.slice(0, 8)}` } });
    const spot = await admin.yardSpot.create({ data: { tenant_id: own.id, area_id: area.id, code: `V-${id.slice(0, 8)}` } });
    // A rota não abre mais passagem em outro pátio; as que já existem continuam. Aqui se monta uma, com os campos que ela gravava.
    const source = await admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    await admin.processExit.create({ data: {
      tenant_id: own.id, process_id: id, kind: "OTHER_DESTINATION", destination_type: "SAME_TENANT_YARD", destination_label: "Pátio da mesma organização",
      destination_yard_id: own.yards[1]!, exit_at: EXIT, recorded_at: new Date(), reason: "Falta de vaga", created_by: boss.userId,
    } });
    await admin.impoundProcess.update({ where: { id }, data: { status: "TRANSFERRED_OUT", frozen_at: EXIT } });
    await event(id, "STATUS_CHANGE", { from: "ACTIVE_CUSTODY", to: "TRANSFERRED_OUT", reason: "Falta de vaga" });
    const next = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id: own.id, vehicle_plate: source.vehicle_plate, yard_id: own.yards[1]!, profile_id: source.profile_id, status: "IN_REMOVAL",
      origin_authority: source.origin_authority, origin_process_id: id, created_by: boss.userId, updated_by: boss.userId,
      regime_scope: source.regime_scope, regime_owner_notif_days: source.regime_owner_notif_days, regime_notice_edict_day: source.regime_notice_edict_day,
      regime_auction_eligible_day: source.regime_auction_eligible_day, regime_auction_edict_business_days: source.regime_auction_edict_business_days,
      regime_daily_model: source.regime_daily_model, regime_daily_cap: source.regime_daily_cap, regime_release_requirements: source.regime_release_requirements as never,
      regime_daily_service_catalog_id: source.regime_daily_service_catalog_id,
    } });
    await event(next.id, "STATUS_CHANGE", { from: null, to: "IN_REMOVAL", reason: null });
    await admin.yardSpot.update({ where: { id: spot.id }, data: { status: "OCCUPIED", current_process_id: next.id, updated_by: boss.userId } });
    return { id, next: next.id };
  }
  const event = (processId: string, type: string, payload: Json) =>
    impoundRepo.appendEvent({ tenantId: own.id, processId, event: { type: type as never, payload: payload as never, occurredAt: new Date(), actorId: boss.userId } });
  /** Vendido e pago em leilão, ainda no pátio: a situação entra por UPDATE, com o evento que o leilão grava. */
  async function auctionClosed(): Promise<string> {
    const id = await openRelease();
    await admin.auctionAttempt.create({ data: { tenant_id: own.id, process_id: id, round_number: 1, outcome: "SOLD", sold_amount: "5000.00", sale_note_reference: "N1" } });
    await admin.impoundProcess.update({ where: { id }, data: { status: "AUCTION_CLOSED" } });
    await event(id, "AUCTION_CLOSED", { event: "auction_closed", round: 1, outcome: "SOLD" });
    return id;
  }
  /** Passagem importada: encerrada, sem data de entrada, sem cobrança e sem evento na trilha. */
  async function imported(): Promise<string> {
    const [process] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
      VALUES (${own.id}::uuid, ${own.profileId}::uuid, ${own.yards[0]!}::uuid, true, 'Histórico do sistema antigo', 'CLOSED', 'Autoridade') RETURNING id`;
    return process!.id;
  }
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
  const due = async (id: string) => (await charge.getSettleableDueCents(own.id, id))!.dueCents;
  const reasonOr = (run: Promise<unknown>) => run.catch((error: { reason?: string }) => { if (!error.reason) throw error; return error.reason; });
  const row = (id: string) => admin.impoundProcess.findUniqueOrThrow({ where: { id }, select: { status: true, entered_at: true, billing_entry_locked_at: true, billing_entered_at: true } });
  /** O que é dinheiro, sem os identificadores, para comparar gêmeos: livro, devido, prévia, extrato à frente e portal. */
  async function money(id: string): Promise<Json> {
    const lines = await admin.processCharge.findMany({ where: { process_id: id }, orderBy: [{ kind: "asc" }, { ref_date: "asc" }, { total_amount: "asc" }] });
    const statement = await charge.getStatement(who, id, EXIT, "2026-07-30");
    const preview = await reasonOr(charge.getSettlementPreview(who, id));
    return {
      lines: lines.map((line) => [line.kind, line.ref_date?.toISOString().slice(0, 10) ?? null, line.total_amount.toFixed(2), line.settled_at !== null]),
      due: await due(id), portal: await charge.getPublicSummary(own.id, id), subtotals: statement.subtotals,
      preview: typeof preview === "string" ? preview : (preview as { amount: string }).amount,
    };
  }
  /** Dinheiro lançado: linhas inteiras do livro, títulos, lançamentos e recibos do processo. */
  async function ledger(id: string): Promise<string> {
    const settlements = await admin.impoundManualSettlement.findMany({ where: { process_id: id }, orderBy: { id: "asc" } });
    return JSON.stringify([
      await admin.processCharge.findMany({ where: { process_id: id }, orderBy: { id: "asc" } }), settlements,
      await admin.financialTitle.findMany({ where: { id: { in: settlements.map((item) => item.title_id) } }, orderBy: { id: "asc" } }),
      await admin.financialEntry.findMany({ where: { id: { in: settlements.map((item) => item.entry_id) } }, orderBy: { id: "asc" } }),
    ]);
  }
  const lastCorrection = async (id: string) => (await admin.custodyEvent.findMany({ where: { process_id: id, type: "ADJUSTMENT" }, orderBy: { seq: "desc" } }))
    .map((item) => item.payload as Json).find((payload) => payload.reason === "entry_date_corrected")!;

  async function assertRecordOnly(id: string, date: string, label: string): Promise<void> {
    const events = () => admin.custodyEvent.count({ where: { process_id: id } });
    const before = { ledger: await ledger(id), money: await money(id), events: await events() };
    const reply = await correct(id, date);
    assert.equal(reply.status, 200, `${label} ${JSON.stringify(reply.body)}`);
    assert.deepEqual([reply.body.data.enteredAt, reply.body.data.entryRecordOnly, reply.body.data.billingEnteredAt], [at(date).toISOString(), true, ENTRY.toISOString()], label);
    assert.deepEqual({ ledger: await ledger(id), money: await money(id), events: await events() }, { ...before, events: before.events + 1 }, label);
    assert.equal((await lastCorrection(id)).chargingEffect, "none", label);
  }

  test("depois da saida no banco: saida real, correcao pela rota, 640 continua 640", { timeout: TIMEOUT }, async (t) => {
    const exits: ReadonlyArray<readonly [string, () => Promise<string>, string]> = [
      ["saída comum, pago", released, "RELEASED"], ["saída judicial, com dívida", judicial, "RELEASED_BY_COURT"],
      ["outro destino, com dívida", async () => (await transferred()).id, "TRANSFERRED_OUT"], ["leilão encerrado", auctionClosed, "AUCTION_CLOSED"],
    ];
    for (const [label, leave, status] of exits) for (const date of [EARLIER, LATER]) {
      await t.test(`${label}: ${date}`, async () => {
        const id = await leave();
        assert.equal((await row(id)).status, status);
        await assertRecordOnly(id, date, label);
        assert.equal(await due(id), status === "RELEASED" ? 0 : 64_000);
      });
    }

    await t.test("nota fiscal viva não impede a correção para mais tarde", async () => {
      const id = await judicial();
      await liveInvoice(id);
      await assertRecordOnly(id, LATER, "nota viva");
    });

    await t.test("importado, encerrado sem data de entrada: informar a data não cria diária", async () => {
      const id = await imported();
      await ok(correct(id, "2026-06-01T10:00"));
      await charge.accrueTenantScan(own.id, new Date());
      assert.equal(await admin.processCharge.count({ where: { process_id: id } }), 0);
      const process = await row(id);
      assert.deepEqual([process.billing_entry_locked_at instanceof Date, process.billing_entered_at], [true, null], "presa sem data");
    });

    await t.test("outra organização e outro pátio recebem 404 e nada muda", async () => {
      const id = await judicial();
      const before = [await row(id), await ledger(id)];
      for (const actor of [await actorOf(other), await actorOf(own, own.yards[1])]) assert.equal((await correct(id, EARLIER, actor)).status, 404);
      assert.deepEqual([await row(id), await ledger(id)], before);
      assert.equal((await correct(id, EARLIER, await actorOf(own, own.yards[0]))).status, 200, "quem tem o pátio do processo corrige");
    });
  });

  test("depois da saida nenhuma outra porta recria nem estorna", { timeout: TIMEOUT }, async (t) => {
    for (const [label, leave] of [["judicial", judicial], ["leilão", auctionClosed]] as const) for (const date of [EARLIER, LATER]) {
      await t.test(`${label}, ${date}: varredura, lançamento direto, extrato, prévia, portal e o acerto final iguais ao gêmeo`, async () => {
        const [id, twin] = [await leave(), await leave()];
        await ok(correct(id, date));
        await charge.accrueTenantScan(own.id, new Date());
        for (const one of [id, twin]) assert.equal((await charge.accrueProcess(own.id, one, new Date())).accrued, 0);
        assert.deepEqual(await money(id), await money(twin));
        assert.equal(await due(id), 64_000);
        if (label === "leilão") {
          const distribute = async (one: string) => {
            const { settlement: view } = (await settlement.distribute(who, one, {})) as { settlement: Json };
            return [view.removalStorageClaim, view.ownerBalanceAmount];
          };
          const mine = await distribute(id);
          assert.deepEqual(mine, await distribute(twin));
          assert.equal(Number(mine[0]), 640, "o antigo dono não perde nem ganha com a correção");
        } else {
          await pay(id, "640.00");
          assert.deepEqual([await due(id), await admin.processCharge.count({ where: { process_id: id, kind: "ADJUSTMENT" } })], [0, 0], "a dívida é a da saída e nada é estornado");
        }
      });
    }

    await t.test("conferência do sistema antigo aceita o período da data presa", async () => {
      // A conferência só grava com o veículo no pátio: o caso é o da passagem reaberta antes de a data ser solta.
      const id = await auctionClosed();
      await ok(correct(id, "2026-06-16T15:00"));
      await admin.impoundRelease.updateMany({ where: { process_id: id }, data: { status: "REVOKED" } });
      await admin.impoundProcess.update({ where: { id }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
      const batch = await admin.legacyImportBatch.create({ data: { tenant_id: own.id, source_snapshot: "correcao", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive" } });
      const key = randomUUID();
      await admin.legacyRecordMap.create({ data: { tenant_id: own.id, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key, target_model: "ImpoundProcess", target_id: id, relation_type: "1:1", import_batch_id: batch.id } });
      await ok(request(boss, "POST", `${id}/release/legacy-billed-period`, { status: "confirmed", legacy_billed_through: "2026-06-14", other_charges: { answer: "none" }, expected_check_id: null }));
    });
  });

  // ── Corrida ──────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Segura a trava do processo, enfileira os atos na ordem dada (cada um espera de verdade) e solta. */
  async function queued<T>(processId: string, acts: ReadonlyArray<() => Promise<T>>, exitAs?: string): Promise<T[]> {
    const [holder, monitor] = [new pg.Client({ connectionString }), new pg.Client({ connectionString })];
    await Promise.all([holder.connect(), monitor.connect()]);
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", [processId]);
      const running: Array<Promise<T>> = [];
      for (const act of acts) {
        running.push(act());
        const deadline = Date.now() + 20_000;
        for (let blocked = 0; blocked < running.length;) {
          assert.ok(Date.now() < deadline, `só ${blocked} de ${running.length} atos chegaram à trava`);
          const { rows } = await monitor.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0", [applicationName]);
          blocked = rows[0].n;
          await new Promise(setImmediate);
        }
      }
      if (exitAs) await holder.query("UPDATE impound_processes SET status = $2 WHERE id = $1::uuid", [processId, exitAs]);
      await holder.query("COMMIT");
      return await Promise.all(running);
    } finally {
      await Promise.all([holder.end(), monitor.end()]);
    }
  }

  test("depois da saida: disputa entre correcoes e com a saida", { timeout: TIMEOUT }, async (t) => {
    await t.test("duas correções ao mesmo tempo: a data presa é a da saída", async () => {
      for (let round = 0; round < 4; round += 1) {
        const id = await released();
        const before = await ledger(id);
        const replies = await queued(id, [() => correct(id, EARLIER), () => correct(id, LATER)]);
        assert.deepEqual(replies.map((reply) => reply.status), [200, 200], JSON.stringify(replies.map((reply) => reply.body.error)));
        const process = await row(id);
        assert.deepEqual([process.billing_entered_at, process.entered_at], [ENTRY, at(LATER)]);
        assert.deepEqual([await ledger(id), await due(id)], [before, 0]);
      }
    });

    await t.test("saída na frente: a correção, que leu a passagem aberta, só mexe no registro", async () => {
      for (let round = 0; round < 4; round += 1) {
        const id = await openRelease();
        await pay(id, "640.00");
        const before = await ledger(id);
        // A correção já leu a liberação aberta e espera a trava; a saída é gravada por quem segura a trava.
        const [corrected] = await queued(id, [() => correct(id, EARLIER)], "RELEASED");
        assert.equal(corrected!.status, 200, JSON.stringify(corrected!.body.error));
        const process = await row(id);
        assert.deepEqual([process.status, process.billing_entered_at, await due(id), await ledger(id)], ["RELEASED", ENTRY, 0, before]);
      }
    });

    await t.test("a saída de verdade termina entre a leitura da correção e a trava: só o registro muda", async () => {
      const original = ImpoundRepo.prototype.runEntryCorrection;
      try {
        for (let round = 0; round < 4; round += 1) {
          const id = await openRelease();
          await pay(id, "640.00");
          const before = await ledger(id);
          let left: Reply | undefined;
          // A correção já leu a passagem aberta quando chega aqui; a saída inteira acontece antes de ela pedir a trava.
          ImpoundRepo.prototype.runEntryCorrection = async function (this: unknown, ...args: never[]) {
            left = await consume(id);
            return (original as (...all: never[]) => Promise<never>).apply(this, args);
          } as never;
          const corrected = await correct(id, EARLIER);
          assert.deepEqual([left?.status, corrected.status], [200, 200], JSON.stringify([left?.body.error, corrected.body.error]));
          const process = await row(id);
          assert.deepEqual([process.status, process.billing_entered_at, await due(id), await ledger(id)], ["RELEASED", ENTRY, 0, before]);
        }
      } finally {
        ImpoundRepo.prototype.runEntryCorrection = original;
      }
    });

    await t.test("saída de verdade ao mesmo tempo: ou só o registro, ou a saída recusa; nunca sai devendo", async () => {
      const seen: Record<string, number> = {};
      for (let round = 0; round < 4; round += 1) {
        const id = await openRelease();
        await pay(id, "640.00");
        const fix = round % 2 ? undefined : correct(id, EARLIER);
        const [left, corrected] = await Promise.all([consume(id), fix ?? correct(id, EARLIER)]);
        const process = await row(id);
        const outcome = JSON.stringify([left.status, corrected.status, process.status, process.billing_entered_at !== null, await due(id)]);
        assert.ok([JSON.stringify([200, 200, "RELEASED", true, 0]), JSON.stringify([409, 200, "RELEASE_IN_PROGRESS", false, 5_000])].includes(outcome), outcome);
        seen[outcome] = (seen[outcome] ?? 0) + 1;
      }
      t.diagnostic(JSON.stringify(seen));
    });

    await t.test("correção na frente: lança o dia que faltava e a saída recusa por dívida", async () => {
      for (let round = 0; round < 4; round += 1) {
        const id = await openRelease();
        await pay(id, "640.00");
        const [corrected, left] = await queued(id, [() => correct(id, EARLIER), () => consume(id)]);
        assert.deepEqual([corrected!.status, left!.status], [200, 409], JSON.stringify([corrected!.body.error, left!.body.error]));
        const process = await row(id);
        assert.deepEqual([process.status, process.billing_entry_locked_at, await due(id)], ["RELEASE_IN_PROGRESS", null, 5_000]);
      }
    });
  });

  test("saiu e voltou: cada passagem com a sua data", { timeout: TIMEOUT }, async (t) => {
    const passage = async (id: string) => JSON.stringify([await row(id), await money(id)]);
    await t.test("troca de pátio", async () => {
      for (const date of [EARLIER, LATER]) {
        const { id, next } = await transferred();
        const [old, fresh] = [await money(id), await passage(next)];
        await ok(correct(id, date));
        assert.deepEqual([await money(id), await passage(next)], [old, fresh], "a antiga guarda a dívida e a nova não muda");
      }
      // A passagem nova segue a regra do pátio: um dia antes, uma diária a mais, e só nela.
      const { id, next } = await transferred();
      await admin.impoundProcess.update({ where: { id: next }, data: { status: "ACTIVE_CUSTODY", entered_at: EXIT, frozen_at: new Date(EXIT.getTime() + 3 * 86_400_000 - 1) } });
      await charge.accrueProcess(own.id, next, new Date());
      const [old, before] = [await passage(id), await due(next)];
      assert.ok(before > 0);
      const reply = await correct(next, "2026-06-21T10:00");
      assert.deepEqual([reply.status, reply.body.data?.entryRecordOnly, "billingEnteredAt" in (reply.body.data ?? {})], [200, false, false]);
      assert.deepEqual([await due(next), await passage(id)], [before + 5_000, old]);
    });

    await t.test("volta do veículo depois da saída judicial", async () => {
      const id = await judicial();
      await ok(correct(id, LATER));
      await ok(request(boss, "POST", `${id}/reentry`, { reason: "NEW_REMOVAL", client_action_id: randomUUID() }));
      const next = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: own.id, origin_process_id: id } });
      assert.deepEqual([next.billing_entry_locked_at, next.billing_entered_at], [null, null], "a nova passagem não herda a data presa");
      const fresh = await passage(next.id);
      await ok(correct(id, EARLIER));
      assert.deepEqual([await due(id), await passage(next.id)], [64_000, fresh]);
    });
  });

  test("quitacao reaberta depois da saida volta ao valor original", { timeout: TIMEOUT }, async () => {
    const id = await judicial();
    await pay(id, "640.00");
    await ok(correct(id, LATER));
    // O estorno depois da saída ainda não tem função (fatia 08b): as cobranças do ato são reabertas pelo banco.
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRaw`DELETE FROM impound_manual_settlement_lines WHERE tenant_id = ${own.id}::uuid AND settlement_id IN (SELECT id FROM impound_manual_settlements WHERE process_id = ${id}::uuid)`;
      await tx.$executeRaw`DELETE FROM impound_manual_settlements WHERE process_id = ${id}::uuid`;
      await tx.$executeRaw`UPDATE process_charges SET settled_at = NULL, settlement_note = NULL WHERE process_id = ${id}::uuid`;
    });
    assert.equal(await due(id), 64_000);
    await pay(id, "640.00");
    assert.deepEqual([await due(id), await admin.processCharge.count({ where: { process_id: id, kind: "ADJUSTMENT" } })], [0, 0]);
  });

  test("recibo e termos avisam que a entrada foi corrigida e o valor nao mudou", { timeout: TIMEOUT }, async () => {
    const notice = "Data de entrada corrigida depois da saída; o valor cobrado não mudou.";
    const left = await released();
    const term = async () => (await ok(request(boss, "GET", `${left}/release/term`))).data;
    const beforeCorrection = await term();
    assert.equal(beforeCorrection.vehicle.enteredDate, "14/06/2026");
    assert.ok(!beforeCorrection.charges.observation.includes(notice));
    await ok(correct(left, EARLIER));
    const corrected = await term();
    assert.equal(corrected.vehicle.enteredDate, "13/06/2026");
    assert.deepEqual(corrected.amount, beforeCorrection.amount);
    assert.deepEqual(corrected.charges.items, beforeCorrection.charges.items);
    assert.equal(corrected.charges.total, beforeCorrection.charges.total);
    assert.equal(corrected.charges.observation, [beforeCorrection.charges.observation, notice].filter(Boolean).join(" "));

    const { toManualSettlementReceiptDto } = await import("../src/modules/charging/charge.dto.js");
    const court = await judicial();
    const document = async () => (await ok(request(boss, "POST", `${court}/documents`, { documentType: "JUDICIAL_RELEASE_TERM", title: "Termo" }))).data.payload as Json;
    assert.equal("entryNotice" in (await document()), false);
    await ok(correct(court, EARLIER));
    assert.equal((await document()).entryNotice, notice);
    const paid = (await pay(court, "640.00")) as { receipt: { settlementId: string } };
    const receipt = toManualSettlementReceiptDto(await charge.getSettlementReceipt(who, court, paid.receipt.settlementId)) as Json;
    assert.deepEqual([receipt.entry.date, receipt.billingPeriod.start, receipt.entryNotice], ["2026-06-13", "2026-06-14", notice]);
  });

  // ── A lista das cobranças criadas por engano ─────────────────────────────────────────────────────────────────────────
  /** A correção como era ANTES deste bloco, pelas mesmas funções do produto: grava a data e acerta as diárias, sem prender. */
  async function correctOldWay(processId: string, date: string): Promise<void> {
    const { entered_at } = await row(processId);
    await impoundRepo.updateProcess({
      tenantId: own.id, processId, enteredAt: at(date), updatedBy: boss.userId,
      event: { type: "ADJUSTMENT", payload: { fields: ["enteredAt"], reason: "entry_date_corrected", correctionReason: "Correção documental", lateEntryGrantId: null }, occurredAt: new Date(), actorId: boss.userId },
    });
    await charge.reconcileDailyAccrual(own.id, processId, boss.userId, new Date(), entered_at ?? undefined);
  }

  test("a lista mostra o que a correcao criou por engano e nao grava nada", { timeout: TIMEOUT }, async (t) => {
    const { listEntryCorrectionsAfterExit, groupTotals } = await import("../scripts/patio-listar-correcoes-depois-da-saida.js");
    const [earlier, later] = ["2026-06-12T15:00", "2026-06-16T15:00"]; // dois dias a mais; dois dias a menos
    const [start, cut] = [["2026-06-12", "2026-06-13"], ["2026-06-14", "2026-06-15"]];
    const expected = new Map<string, { status: string; group: string; days: string[]; settledAfter: boolean }>();
    const plant = async (id: string, date: string, status: string, group: string, days: string[], settledAfter = false) => {
      await correctOldWay(id, date);
      expected.set(id, { status, group, days, settledAfter });
      return id;
    };
    await plant(await released(), earlier, "RELEASED", "created_open", start);
    await plant(await released(), later, "RELEASED", "reversed_paid", cut);
    await pay(await plant(await judicial(), earlier, "RELEASED_BY_COURT", "created_paid", start), "740.00");
    await plant(await judicial(), later, "RELEASED_BY_COURT", "reversed_open", cut);
    await settlement.distribute(who, await plant(await auctionClosed(), earlier, "AUCTION_CLOSED", "created_open", start, true), {});
    // Dispensa manual logo depois da correção: não é lançamento da correção, e a diária dispensada não pesa.
    const waived = await released();
    await correctOldWay(waived, earlier);
    const extra = await admin.processCharge.findFirstOrThrow({ where: { process_id: waived, kind: "DAILY", ref_date: new Date("2026-06-13T00:00:00.000Z") } });
    await charge.createManual(who, waived, { kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00", description: "Dispensa autorizada", adjustment_of_charge_id: extra.id });
    const legacy = await imported();
    await correctOldWay(legacy, "2026-01-10T10:00");
    await charge.accrueProcess(own.id, legacy, new Date());

    // Não aparecem: correção no pátio, correção de hoje depois da saída, leilão deserto e outra organização.
    await ok(correct(await openRelease(), earlier));
    await ok(correct(await released(), earlier));
    const deserted = await openRelease();
    await event(deserted, "AUCTION_CLOSED", { event: "auction_closed", round: 1, outcome: "DESERTED" });
    await ok(correct(deserted, earlier));

    const tables = ["process_charges", "custody_events", "impound_processes", "audit_logs", "financial_titles", "financial_entries", "settlements"];
    const counts = async () => {
      const all: unknown[] = [];
      for (const table of tables) all.push(await admin.$queryRawUnsafe(`SELECT count(*)::int AS n, md5(string_agg(t::text, '|' ORDER BY id)) AS sum FROM ${table} t WHERE tenant_id = $1::uuid`, own.id));
      return all;
    };
    const before = await counts();
    const found = await listEntryCorrectionsAfterExit(own.id);
    assert.deepEqual(await counts(), before, "a lista só lê");

    await t.test("quatro grupos, com a situação na época, os dias e o valor", () => {
      for (const [id, want] of expected) {
        const mine = found.filter((item) => item.processId === id);
        assert.equal(mine.length, 1, `${want.status} ${want.group}`);
        const { statusAtCorrection, lines, correctedBy, auctionSettledAfter, plate } = mine[0]!;
        assert.deepEqual(
          { status: statusAtCorrection, group: [...new Set(lines.map((line) => line.group))].join(), days: lines.map((line) => line.refDate).sort(), settledAfter: auctionSettledAfter, cents: lines.reduce((sum, line) => sum + line.amountCents, 0), correctedBy },
          { ...want, cents: 10_000, correctedBy: boss.userId },
        );
        assert.match(plate ?? "", /^C[0-9A-F]{6}$/);
      }
      const dismissed = found.find((item) => item.processId === waived)!;
      assert.deepEqual(dismissed.lines.map((line) => [line.refDate, line.group, line.amountCents]).sort(), [["2026-06-12", "created_open", 5_000], ["2026-06-13", "created_undone", 0]]);
    });
    await t.test("importado sem data de entrada: todas as diárias que a data criou", async () => {
      const item = found.find((one) => one.processId === legacy)!;
      const created = await admin.processCharge.count({ where: { process_id: legacy, kind: "DAILY" } });
      assert.ok(created > 0);
      assert.deepEqual([item.statusAtCorrection, item.lines.length, groupTotals([item]).created_open], ["CLOSED", created, { count: created, cents: created * 5_000 }]);
    });
    await t.test("só o que é erro, e só desta organização", async () => {
      assert.deepEqual(new Set(found.map((item) => item.processId)), new Set([...expected.keys(), waived, legacy]));
      assert.deepEqual(await listEntryCorrectionsAfterExit(other.id), []);
      await assert.rejects(listEntryCorrectionsAfterExit(""), /organização/);
    });
  });
}
