import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
/**
 * B-PAGINA-DO-CAIXA — Fatia F1 (servidor) contra Postgres real (T-01, T-02, T-03, T-04, T-05, T-13 estado do quadro).
 *
 * Prova, com papel efêmero NOSUPERUSER NOBYPASSRLS e token de sessão real:
 * - T-01: o movimento do dia traz as cinco formas de pagamento e o total não depende da página/filtro;
 * - T-02: cada pessoa vê só os pátios dela, e o veículo que mudou de pátio não vaza (nem na busca por placa);
 * - T-03: outra saída em dinheiro sai só com hora e valor — sem nome, sem texto, sem Pix do Financeiro;
 * - T-04: trocar a conta do pátio não some com o caixa aberto na conta antiga nem com o histórico;
 * - T-05: lançamento excluído e pátio vizinho da mesma conta ficam fora do quadro, movimento e histórico;
 * - T-13: pátio desativado traz o estado `yard_disabled` no quadro.
 *
 * As rotas /api/v1/yard-cash-sessions/movements e /history nascem na F1 com o COUNTER_GATE (charging:settle +
 * screen:impound_settlement), o mesmo portão das quatro rotas do caixa do balcão (B-FECHA-BALCAO-CAIXA C1a).
 */
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, test } from "node:test";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { completarSegundoFator } from "./helpers/users-seg-desativado-sessao.js";
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";
import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL?.trim() ?? "";
const APP = buildApplicationName("pagina-do-caixa");

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";
process.env.CORE_SAAS_PERSISTENCE = "prisma";

function opcoes(timeout: number) {
  return connectionString
    ? { timeout }
    : { skip: "Defina DATABASE_URL para executar este teste" };
}

type Db = ReturnType<typeof createPrismaClient>;

type Harness = {
  baseUrl: string;
  admin: Db;
  server: Server;
  role: EphemeralRole;
  tenantIds: string[];
  abrirPorta: () => Server;
  seeds: number;
};

let cached: Harness | null = null;

async function buildHarness(): Promise<Harness> {
  const admin: Db = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString, (url) =>
    createPrismaClient(withApplicationName(url, APP)),
  );
  const postura = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
    role.roleName,
  );
  assert.equal(postura[0]?.rolsuper, false, "o papel efêmero não pode ser superusuário");
  assert.equal(postura[0]?.rolbypassrls, false, "o papel efêmero não pode ignorar RLS");
  (globalThis as { prisma?: unknown }).prisma = role.client;

  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
  ]);
  const service = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      admin,
      new repos.TenantRepository(admin),
      new repos.UserRepository(admin),
      new repos.RoleRepository(admin),
      new repos.UserRoleRepository(admin),
      new repos.AuditLogRepository(admin),
    ),
    admin,
  );
  const abrirPorta = () => createApp(service).listen(0);
  const server = abrirPorta();
  const baseUrl = await getBaseUrl(server);
  return { baseUrl, admin, server, role, tenantIds: [], abrirPorta, seeds: 0 };
}

async function harness(): Promise<Harness> {
  if (!cached) cached = await buildHarness();
  return cached;
}

async function concederCatalogo(admin: Db, roleId: string, roleKey: string): Promise<void> {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const keys = (ROLE_PERMISSIONS as Record<string, readonly string[]>)[roleKey];
  assert.ok(keys, `papel ${roleKey} fora do catálogo`);
  const ids: string[] = [];
  for (const key of keys) ids.push((await ensurePermission(admin, key)).id);
  await admin.rolePermission.createMany({
    data: ids.map((permission_id) => ({ role_id: roleId, permission_id })),
    skipDuplicates: true,
  });
}

async function loginAs(
  h: Harness,
  org: { tenantId: string; email: string; password: string },
): Promise<Record<string, string>> {
  let reply: { status: number; body: any } = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: { tenantId: org.tenantId, email: org.email, password: org.password },
  });
  if (reply.status === 401) reply = await completarSegundoFator(h.baseUrl, org.email, reply.body.error);
  assert.equal(reply.status, 200, `login falhou: ${JSON.stringify(reply.body)}`);
  const token = (reply.body.data as { access_token?: string } | undefined)?.access_token;
  assert.ok(token, "token de sessão ausente");
  return { authorization: `Bearer ${token}` };
}

function reasonOf(reply: { body: unknown }): string {
  const body = reply.body as { error?: { reason?: string } } | null;
  return body?.error?.reason ?? "";
}

const month = new Date().toISOString().slice(0, 7);
const curto = () => randomUUID().replace(/-/g, "").slice(0, 12);
const hoje = () => new Date();

type Counter = {
  tenantId: string;
  userId: string;
  yardId: string;
  accountId: string;
  headers: Record<string, string>;
};

/**
 * O freio de login por origem conta por instância do app, e aqui todo login sai do mesmo endereço.
 * A cada 4 cenários o app é remontado: a sessão vive no banco, então os tokens já emitidos continuam valendo.
 */
async function renovarPorta(h: Harness): Promise<void> {
  h.seeds += 1;
  if (h.seeds % 4 !== 0) return;
  await closeServer(h.server);
  h.server = h.abrirPorta();
  h.baseUrl = await getBaseUrl(h.server);
}

async function seedCounter(
  h: Harness,
  opts: { modules?: string[]; roleKey?: string } = {},
): Promise<Counter> {
  await renovarPorta(h);
  const slug = `pcaixa-${curto()}`;
  const org = await createOrgWithUser(h.admin, {
    name: "Atendente Página",
    slug,
    email: `${slug}@exemplo.test`,
    password: "SenhaForte#123",
    roleKey: opts.roleKey ?? "legacy_release_operator",
  });
  h.tenantIds.push(org.tenantId);
  await concederCatalogo(h.admin, org.roleId, opts.roleKey ?? "legacy_release_operator");
  await h.admin.tenant.update({
    where: { id: org.tenantId },
    data: { modules: opts.modules ?? ["patios"] },
  });
  const yard = await h.admin.yard.create({
    data: { tenant_id: org.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, org.tenantId), name: "Pátio Página", address: "Endereço 1" },
  });
  const account = await h.admin.financialAccount.create({
    data: { tenant_id: org.tenantId, name: "Caixa Página", is_active: true },
  });
  await h.admin.yard.update({
    where: { id: yard.id },
    data: { financial_account_id: account.id },
  });
  if (opts.roleKey !== "tenant_admin") {
    await h.admin.userAccessScope.create({
      data: {
        tenant_id: org.tenantId,
        user_id: org.userId,
        scope_type: "YARD",
        yard_id: yard.id,
        created_by: org.userId,
        updated_by: org.userId,
      },
    });
  }
  const headers = await loginAs(h, org);
  return { tenantId: org.tenantId, userId: org.userId, yardId: yard.id, accountId: account.id, headers };
}

/** Usuário extra SEM credencial — recebedor nunca faz login; só empresta o nome. */
async function seedExtraUser(h: Harness, tenantId: string, name: string): Promise<string> {
  const user = await h.admin.user.create({
    data: { tenant_id: tenantId, name, email: `rec-${curto()}@exemplo.test`, status: "active" },
  });
  return user.id;
}

async function openCash(h: Harness, c: Counter, openingAmount: string): Promise<string> {
  const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: c.headers,
    body: { yard_id: c.yardId, opening_amount: openingAmount },
  });
  assert.equal(reply.status, 201, `abertura falhou: ${JSON.stringify(reply.body)}`);
  const id = (reply.body.data as { id?: string } | undefined)?.id;
  assert.ok(id, "id da sessão ausente");
  return id;
}

/** Processo de apreensão com placa/modelo, no pátio `yardId`. */
async function seedProcess(h: Harness, tenantId: string, yardId: string, plate: string, model: string): Promise<string> {
  const [profile] = await h.admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
    VALUES (${tenantId}::uuid, ${`Perfil da página ${plate}`}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`;
  const [process] = await h.admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (
      tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, vehicle_model,
      vehicle_unidentified, status, entered_at, custody_seq_head, custody_hash_head
    ) VALUES (
      ${tenantId}::uuid, ${profile!.id}::uuid, ${yardId}::uuid, 'Autoridade', ${plate}, ${model},
      false, 'ACTIVE_CUSTODY', ${new Date(Date.now() - 3_600_000)}, 1, ${"a".repeat(64)}
    ) RETURNING id`;
  return process!.id;
}

/** Um lançamento do dia com forma e valores livres. */
async function seedEntry(
  h: Harness,
  opts: {
    tenantId: string;
    accountId: string;
    yardId: string;
    cashSessionId?: string;
    direction: "in" | "out";
    amountCents: number;
    method: string;
    createdBy: string;
    createdAt?: Date;
    occurredAt?: Date;
    titleId?: string;
    reversalOf?: string;
    deletedAt?: Date;
  },
): Promise<string> {
  const entry = await h.admin.financialEntry.create({
    data: {
      tenant_id: opts.tenantId,
      account_id: opts.accountId,
      yard_id: opts.yardId,
      cash_session_id: opts.cashSessionId ?? null,
      title_id: opts.titleId ?? null,
      reversal_of: opts.reversalOf ?? null,
      direction: opts.direction,
      amount: opts.amountCents / 100,
      currency: "BRL",
      payment_method: opts.method,
      occurred_at: opts.occurredAt ?? new Date(),
      competencia: month,
      created_by: opts.createdBy,
      created_at: opts.createdAt ?? new Date(),
      deleted_at: opts.deletedAt ?? null,
    },
  });
  return entry.id;
}

/** Quitação de balcão completa: título + lançamento + `impound_manual_settlements` + recibo. */
async function seedSettlement(
  h: Harness,
  opts: {
    tenantId: string;
    accountId: string;
    yardId: string;
    processId: string;
    method: string;
    amountCents: number;
    createdBy: string;
    openedBy: string;
    cashSessionId?: string;
    paidAt?: Date;
    createdAt?: Date;
  },
): Promise<{ entryId: string; settlementId: string; titleId: string }> {
  const title = await h.admin.financialTitle.create({
    data: {
      tenant_id: opts.tenantId,
      yard_id: opts.yardId,
      direction: "receivable",
      party_type: "customer",
      party_name: "Cliente",
      amount: opts.amountCents / 100,
      currency: "BRL",
      issue_date: new Date(),
      due_date: new Date(),
      paid_amount: opts.amountCents / 100,
      status: "paid",
      competencia: month,
      source_type: "impound_process",
    },
  });
  const entry = await h.admin.financialEntry.create({
    data: {
      tenant_id: opts.tenantId,
      account_id: opts.accountId,
      yard_id: opts.yardId,
      cash_session_id: opts.cashSessionId ?? null,
      title_id: title.id,
      direction: "in",
      amount: opts.amountCents / 100,
      currency: "BRL",
      payment_method: opts.method,
      occurred_at: opts.paidAt ?? new Date(),
      competencia: month,
      created_by: opts.createdBy,
      created_at: opts.createdAt ?? new Date(),
    },
  });
  const settlement = await h.admin.impoundManualSettlement.create({
    data: {
      tenant_id: opts.tenantId,
      process_id: opts.processId,
      actor_user_id: opts.createdBy,
      client_action_id: randomUUID().replace(/-/g, "").slice(0, 30),
      request_fingerprint: "a".repeat(64),
      title_id: title.id,
      entry_id: entry.id,
      account_id: opts.accountId,
      payment_method: opts.method,
      amount: opts.amountCents / 100,
      paid_at: opts.paidAt ?? new Date(),
      receipt_snapshot: {},
      created_by: opts.createdBy,
    },
  });
  return { entryId: entry.id, settlementId: settlement.id, titleId: title.id };
}

/** Estorno de quitação: contra-lançamento + `impound_settlement_reversals`. */
async function seedReversal(
  h: Harness,
  opts: {
    tenantId: string;
    accountId: string;
    yardId: string;
    processId: string;
    settlementId: string;
    titleId: string;
    originalEntryId: string;
    amountCents: number;
    method: string;
    createdBy: string;
    createdAt?: Date;
  },
): Promise<string> {
  const counter = await h.admin.financialEntry.create({
    data: {
      tenant_id: opts.tenantId,
      account_id: opts.accountId,
      yard_id: opts.yardId,
      direction: "out",
      amount: opts.amountCents / 100,
      currency: "BRL",
      payment_method: opts.method,
      occurred_at: new Date(),
      competencia: month,
      created_by: opts.createdBy,
      created_at: opts.createdAt ?? new Date(),
    },
  });
  await h.admin.impoundSettlementReversal.create({
    data: {
      tenant_id: opts.tenantId,
      process_id: opts.processId,
      settlement_id: opts.settlementId,
      title_id: opts.titleId,
      original_entry_id: opts.originalEntryId,
      counter_entry_id: counter.id,
      actor_user_id: opts.createdBy,
      client_action_id: randomUUID().replace(/-/g, "").slice(0, 30),
      request_fingerprint: "a".repeat(64),
      reason: "estorno de teste",
      reopened_charge_count: 1,
      occurred_at: new Date(),
      created_at: opts.createdAt ?? new Date(),
    },
  });
  return counter.id;
}

type Movement = {
  yardId: string;
  id: string;
  kind: string;
  method: string;
  amount: string;
  receivedBy: string | null;
  inDrawer: boolean;
  paidOn: string | null;
  processId: string | null;
  receiptId: string | null;
  vehicle: { plate: string; model: string | null } | null;
};

type MovementsBody = {
  day: string;
  // B-PAGINA-DO-CAIXA f2 — `drawer`: total que deve haver nas gavetas dos caixas ABERTOS do recorte,
  // somado no servidor; null para quem não pode ver valores (canReadNonDebtMoney).
  totals: { received: string; byMethod: Record<string, string>; drawer: string | null; byPerson: { userId: string; name: string; received: string; byMethod: Record<string, string> }[] };
  total: number;
  items: Movement[];
};

function movementsOf(reply: { body: unknown }): MovementsBody {
  const data = (reply.body as { data?: MovementsBody }).data;
  assert.ok(data, `movimento ausente na resposta: ${JSON.stringify(reply.body)}`);
  return data;
}

type HistoryBody = {
  people: Array<{ id: string; name: string }>;
  total: number;
  toReview: { count: number; short: string; over: string };
  items: Array<{ id: string; yardId: string; counted: string | null; previousCounted: string | null }>;
};

function historyOf(reply: { body: unknown }): HistoryBody {
  const data = (reply.body as { data?: HistoryBody }).data;
  assert.ok(data, `histórico ausente na resposta: ${JSON.stringify(reply.body)}`);
  return data;
}

type BoardLine = {
  yardId: string;
  yardName?: string;
  accountName?: string | null;
  problem?: string | null;
  current?: { id?: string; received?: string; expected?: string } | null;
  previous?: { counted?: string } | null;
  others?: readonly { id?: string; accountName?: string | null }[];
};

function boardOf(reply: { body: unknown }): BoardLine[] {
  return ((reply.body as { data?: BoardLine[] }).data ?? []);
}

for (const roleKey of ["operator", "finance", "legacy_finance"] as const) {
  test(`D01-T-DB-02 ${roleKey}: caixa compartilhado, pessoas e pátios autorizados`, opcoes(120_000), async () => {
    const h = await harness();
    const c = await seedCounter(h, { roleKey });
    const otherPerson = await seedExtraUser(h, c.tenantId, "Outra pessoa do caixa");
    const sessionId = await openCash(h, c, "0.00");
    const processId = await seedProcess(h, c.tenantId, c.yardId, "ABC1D23", "Modelo");
    const first = await seedSettlement(h, { ...c, processId, method: "pix", amountCents: 125, createdBy: c.userId, openedBy: c.userId });
    await seedSettlement(h, { ...c, processId, cashSessionId: sessionId, method: "cash", amountCents: 275, createdBy: otherPerson, openedBy: c.userId });
    const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements?limit=1", { headers: c.headers });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const body = movementsOf(reply);
    assert.equal(body.total, 2);
    assert.equal(body.items.length, 1);
    assert.equal(body.totals.received, "4.00");
    assert.deepEqual(body.totals.byPerson.map((person) => [person.userId, person.received]).sort(), [[c.userId, "1.25"], [otherPerson, "2.75"]].sort());
    const detail = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${sessionId}`, { headers: c.headers });
    assert.equal(detail.status, 200);
    const reversal = await requestJson(h.baseUrl, `/api/v1/impound-processes/${processId}/settlement-receipt/${first.settlementId}/reverse`, { method: "POST", headers: c.headers, body: { reason: "Conferência" } });
    assert.equal(reversal.status, 403, "o novo recebimento não concede estorno");
    const neighbor = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId), name: "Pátio fora do alcance", address: "Endereço" } });
    const outside = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/movements?yard_id=${neighbor.id}`, { headers: c.headers });
    assert.equal(outside.status, 404);
    const another = await seedCounter(h);
    const anotherSession = await openCash(h, another, "0.00");
    const anotherDetail = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${anotherSession}`, { headers: c.headers });
    assert.equal(anotherDetail.status, 404);
  });
}

test("D01-T-DB-03 operador de pátio não abre caixa", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h, { roleKey: "legacy_yard_operator" });
  const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", { method: "POST", headers: c.headers, body: { yard_id: c.yardId, opening_amount: "0.00" } });
  assert.equal(reply.status, 403);
  assert.equal(await h.admin.financialCashSession.count({ where: { tenant_id: c.tenantId, yard_id: c.yardId } }), 0);
});

test("T-01: o dia traz todas as formas e o total nao depende da pagina", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const rec = await seedExtraUser(h, c.tenantId, "Recebedor Página");
  const processId = await seedProcess(h, c.tenantId, c.yardId, "ABC1D23", "Corsa");

  // Cinco formas de quitação, uma de cada método + uma quitação extra em dinheiro.
  const formas = ["cash", "pix", "card", "transfer", "boleto"] as const;
  const valores: Record<string, number> = { cash: 10000, pix: 20000, card: 30000, transfer: 40000, boleto: 50000 };
  for (const method of formas) {
    await seedSettlement(h, {
      tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId,
      method, amountCents: valores[method] as number, createdBy: rec, openedBy: c.userId,
    });
  }
  // Pix registrada hoje, com data de pagamento no passado: aparece pelo registro (DAY_IS_REGISTRATION), com `paidOn` no passado.
  const paidAt = new Date(Date.now() - 2 * 86_400_000);
  const pixPassado = await seedSettlement(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId,
    method: "pix", amountCents: 5000, createdBy: rec, openedBy: c.userId,
    paidAt,
  });
  // Estorno de uma quitação no mesmo dia.
  await seedReversal(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId,
    settlementId: pixPassado.settlementId, titleId: pixPassado.titleId, originalEntryId: pixPassado.entryId,
    amountCents: 5000, method: "pix", createdBy: rec,
  });

  const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const m = movementsOf(reply);

  // O total do dia é a soma das quitações menos o estorno, por forma — independente de filtro/página.
  assert.equal(m.totals.received, "1500.00");
  assert.deepEqual(m.totals.byMethod, {
    cash: "100.00",
    pix: "200.00",
    card: "300.00",
    transfer: "400.00",
    boleto: "500.00",
    counter_received: "0.00",
  });
  // Cinco quitações (uma por forma) + a Pix de data passada + o estorno = 7 linhas no dia.
  assert.equal(m.total, 7);
  assert.equal(m.items.length, 7);
  const pixPassadoItem = m.items.find((item) => item.kind === "settlement" && item.amount === "50.00");
  assert.ok(pixPassadoItem, "a Pix de data passada aparece pelo registro de hoje");
  assert.equal(pixPassadoItem.paidOn, paidAt.toISOString());
  const estorno = m.items.find((item) => item.kind === "reversal");
  assert.ok(estorno, "estorno ausente do movimento");
  assert.equal(estorno.amount, "-50.00");
  // O veículo sai na quitação.
  const quitacao = m.items.find((item) => item.kind === "settlement" && item.method === "cash");
  assert.equal(quitacao?.vehicle?.plate, "ABC1D23");
  assert.ok(quitacao?.receiptId, "recibo ausente da quitação");

  // O filtro por forma não altera o total do dia: a soma continua a do dia inteiro.
  const filtrado = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements?method=cash", { headers: c.headers }));
  assert.equal(filtrado.totals.received, "1500.00");
  assert.deepEqual(filtrado.totals.byMethod, {
    cash: "100.00", pix: "200.00", card: "300.00", transfer: "400.00", boleto: "500.00", counter_received: "0.00",
  });
  assert.equal(filtrado.total, 1);
  assert.equal(filtrado.items.length, 1);
});

test("T-01b: estorno em dinheiro sem caixa aberto fica fora da gaveta", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const processId = await seedProcess(h, c.tenantId, c.yardId, "FOR1A23", "Gol");
  const cashSessionId = await openCash(h, c, "100.00");
  const paid = await seedSettlement(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId,
    method: "cash", amountCents: 7000, createdBy: c.userId, openedBy: c.userId, cashSessionId,
  });
  await seedReversal(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId,
    settlementId: paid.settlementId, titleId: paid.titleId, originalEntryId: paid.entryId,
    amountCents: 7000, method: "cash", createdBy: c.userId,
  });
  const m = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers }));
  assert.equal(m.items.find((item) => item.kind === "reversal")?.inDrawer, false);
  assert.equal(m.items.find((item) => item.kind === "settlement")?.inDrawer, true);
});

test("T-02: cada um so os patios dele, e o veiculo que mudou nao vaza", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const jose = await seedExtraUser(h, c.tenantId, "Recebedor José");
  const processA = await seedProcess(h, c.tenantId, c.yardId, "PLA1001", "Prisma");
  await seedSettlement(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, processId: processA,
    method: "cash", amountCents: 9000, createdBy: jose, openedBy: c.userId,
  });

  // O processo muda para OUTRO pátio da mesma organização, fora do escopo do atendente.
  const outroYard = await h.admin.yard.create({
    data: { tenant_id: c.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId), name: "Pátio vizinho", address: "Endereço 2" },
  });
  await h.admin.impoundProcess.update({
    where: { id: processA },
    data: { yard_id: outroYard.id },
  });

  // O recorte de pátio do MOVIMENTO olha o pátio do LANÇAMENTO: a quitação continua na lista do atendente,
  // mas o veículo (que mudou para fora do alcance) vem sem placa/processo/recibo.
  const resposta = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers }));
  assert.equal(resposta.total, 1);
  const linha = resposta.items[0] as Movement;
  assert.equal(linha.amount, "90.00");
  assert.equal(linha.receivedBy, "Recebedor José");
  assert.equal(linha.vehicle, null);
  assert.equal(linha.processId, null);
  assert.equal(linha.receiptId, null);

  // A busca por placa do processo mudado devolve a linha, ainda sem os três campos (Emenda 1, B-05).
  const porPlaca = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements?search=PLA1001", { headers: c.headers }));
  assert.equal(porPlaca.total, 1);
  assert.equal((porPlaca.items[0] as Movement).vehicle, null);
  assert.equal((porPlaca.items[0] as Movement).processId, null);

  // Pátio de outra organização → 404 único, sem revelar existência.
  const other = await seedCounter(h);
  const alto = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements?yard_id=" + other.yardId, { headers: c.headers });
  assert.equal(alto.status, 404);
  assert.equal(reasonOf(alto), "cash_session_not_found");
});

test("T-03: outra saida so com hora e valor", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const s = await openCash(h, c, "100.00");
  const jose = await seedExtraUser(h, c.tenantId, "Recebedor José");

  // Despesa do caixa (other_out): o nome marcado não deve aparecer em nenhuma leitura.
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: s,
    direction: "out", amountCents: 2000, method: "cash", createdBy: jose,
  });
  // Pix avulso do Financeiro SEM caixa aberto: não saiu da gaveta, não aparece na página.
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId,
    direction: "out", amountCents: 99900, method: "pix", createdBy: jose,
  });

  const m = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers }));
  const saida = m.items.find((item) => item.kind === "other_out");
  assert.ok(saida, "outra saída ausente do movimento");
  assert.equal(saida.amount, "-20.00");
  assert.equal(saida.receivedBy, null);
  assert.equal(m.items.find((item) => item.amount === "-999.00"), undefined, "Pix do Financeiro sem caixa não aparece");

  // A outra saída no detalhe também vem anônima (a prova do detalhe é do B-FECHA-BALCAO-CAIXA).
  const detalhe = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers });
  assert.equal(detalhe.status, 200);
  const receipts = ((detalhe.body as { data?: { receipts?: Array<{ origin: string; receivedBy: string | null }> } }).data?.receipts ?? []);
  const saidaDetalhe = receipts.find((r) => r.origin === "other_out");
  assert.ok(saidaDetalhe, "outra saída ausente do detalhe");
  assert.equal(saidaDetalhe.receivedBy, null);
});

test("T-04: trocar a conta do patio nao some com caixa nenhum", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const s = await openCash(h, c, "150.00");
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: s,
    direction: "in", amountCents: 5000, method: "cash", createdBy: c.userId,
  });

  // Fecha o caixa na conta atual e anota o retrato.
  const fecha = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST", headers: c.headers, body: { counted_amount: "200.00" },
  });
  assert.equal(fecha.status, 200, JSON.stringify(fecha.body));
  const antes = historyOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/history", { headers: c.headers }));

  // Troca a conta do pátio (o recorte passa a ser o pátio, não a conta — CA-04).
  const novaConta = await h.admin.financialAccount.create({
    data: { tenant_id: c.tenantId, name: "Nova conta do pátio", is_active: true },
  });
  await h.admin.yard.update({ where: { id: c.yardId }, data: { financial_account_id: novaConta.id } });
  c.accountId = novaConta.id;

  // O histórico continua idêntico depois da troca.
  const depois = historyOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/history", { headers: c.headers }));
  assert.equal(depois.total, antes.total, "a troca de conta não pode somir com o histórico");
  assert.deepEqual(depois.items.map((i) => i.id), antes.items.map((i) => i.id));

  // Abre um caixa NOVO na conta nova, com o caixa antigo já fechado.
  const s2 = await openCash(h, c, "10.00");
  const quadro = boardOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers }));
  assert.equal(quadro[0]?.current?.id, s2);
  assert.equal(quadro[0]?.previous?.counted, "200.00");
});

test("C-04: o contado anterior sobrevive ao corte do histórico e à troca de conta", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const novaConta = await h.admin.financialAccount.create({
    data: { tenant_id: c.tenantId, name: "Nova conta do histórico", is_active: true },
  });
  const vizinho = await h.admin.yard.create({
    data: {
      tenant_id: c.tenantId, branch_id: await insertFilialSql(h.admin, c.tenantId), name: "Pátio vizinho", address: "Endereço 2",
      financial_account_id: novaConta.id,
    },
  });
  await h.admin.userAccessScope.create({
    data: {
      tenant_id: c.tenantId, user_id: c.userId, scope_type: "YARD", yard_id: vizinho.id,
      created_by: c.userId, updated_by: c.userId,
    },
  });

  async function fecharEm(counter: Counter, contado: string, horario: string): Promise<string> {
    const id = await openCash(h, counter, contado);
    const reply = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${id}/close`, {
      method: "POST", headers: counter.headers, body: { counted_amount: contado },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const data = reply.body.data as { accountId: string; countedAmount: string };
    assert.equal(data.accountId, counter.accountId);
    assert.equal(data.countedAmount, contado);

    // Fixa a ordem e o dia civil sem depender da hora de execução do teste.
    const closedAt = new Date(horario);
    await h.admin.financialCashSession.update({
      where: { id },
      data: { opened_at: new Date(closedAt.getTime() - 3_600_000), closed_at: closedAt },
    });
    return id;
  }

  const primeiro = await fecharEm(c, "11.01", "2025-01-10T15:00:00Z");
  await fecharEm(c, "22.02", "2025-01-11T15:00:00Z");
  await h.admin.yard.update({ where: { id: c.yardId }, data: { financial_account_id: novaConta.id } });
  await fecharEm({ ...c, yardId: vizinho.id, accountId: novaConta.id }, "33.03", "2025-01-12T15:00:00Z");
  const ultimo = await fecharEm({ ...c, accountId: novaConta.id }, "44.04", "2025-01-12T17:00:00Z");

  const pagina = await requestJson(
    h.baseUrl, "/api/v1/yard-cash-sessions/history?from=2025-01-12&to=2025-01-12&limit=1",
    { headers: c.headers },
  );
  assert.equal(pagina.status, 200, JSON.stringify(pagina.body));
  const historico = historyOf(pagina);
  assert.equal(historico.total, 2, "o período inclui os dois fechamentos de 12/01");
  assert.equal(historico.items.length, 1);
  assert.equal(historico.items[0]?.id, ultimo);
  assert.equal(historico.items[0]?.counted, "44.04");
  assert.equal(historico.items[0]?.previousCounted, "22.02", "o anterior é do mesmo pátio e está fora do período");

  const inicio = await requestJson(
    h.baseUrl, "/api/v1/yard-cash-sessions/history?from=2025-01-10&to=2025-01-10&limit=1",
    { headers: c.headers },
  );
  assert.equal(inicio.status, 200, JSON.stringify(inicio.body));
  const historicoInicial = historyOf(inicio);
  assert.equal(historicoInicial.total, 1);
  assert.equal(historicoInicial.items.length, 1);
  assert.equal(historicoInicial.items[0]?.id, primeiro);
  assert.equal(historicoInicial.items[0]?.counted, "11.01");
  assert.equal(historicoInicial.items[0]?.previousCounted, null);
});

test("T-05: excluido e patio vizinho da mesma conta ficam fora", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const s = await openCash(h, c, "50.00");

  // Entrada excluída (soft delete): fica fora do fechamento e do movimento.
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: s,
    direction: "in", amountCents: 77700, method: "cash", createdBy: c.userId,
    deletedAt: new Date(),
  });
  // Entrada viva entra no esperado.
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: s,
    direction: "in", amountCents: 10000, method: "cash", createdBy: c.userId,
  });

  // Pátio vizinho da MESMA conta, com o próprio caixa aberto e movimento: fora do alcance do ator.
  const vizinho = await h.admin.yard.create({
    data: { tenant_id: c.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId), name: "Vizinho mesma conta", address: "Endereço 3" },
  });
  await h.admin.yard.update({ where: { id: vizinho.id }, data: { financial_account_id: c.accountId } });
  const sViz = await h.admin.financialCashSession.create({
    data: { tenant_id: c.tenantId, yard_id: vizinho.id, account_id: c.accountId, status: "open", opening_amount: 10, opened_by: c.userId },
  });
  await seedEntry(h, {
    tenantId: c.tenantId, accountId: c.accountId, yardId: vizinho.id, cashSessionId: sViz.id,
    direction: "in", amountCents: 33300, method: "cash", createdBy: c.userId,
  });
  // Caixa JÁ FECHADO do vizinho da mesma conta: fora do histórico do ator (CA-05, mata a M-17).
  await h.admin.financialCashSession.create({
    data: {
      tenant_id: c.tenantId, yard_id: vizinho.id, account_id: c.accountId, status: "closed",
      opening_amount: 20, expected_amount: 20, counted_amount: 20, difference_amount: 0,
      opened_by: c.userId, opened_at: new Date(Date.now() - 3_600_000),
      closed_by: c.userId, closed_at: new Date(Date.now() - 1_800_000),
    },
  });

  // Movimento do dia: excluído e vizinho ficam fora; a entrada viva do pátio fica dentro.
  const m = movementsOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers }));
  assert.equal(m.items.find((i) => i.amount === "777.00"), undefined, "excluído vazou para o movimento");
  assert.equal(m.items.find((i) => i.amount === "333.00"), undefined, "vizinho da mesma conta vazou para o movimento");
  assert.ok(m.items.find((i) => i.amount === "100.00"), "a entrada viva do pátio deve estar no movimento");

  // Quadro: só o pátio do ator, sem o vizinho da mesma conta.
  const b = boardOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers }));
  assert.equal(b.length, 1);
  assert.equal(b[0]?.yardId, c.yardId);
  assert.equal(b[0]?.current?.id, s, "o quadro mostra o caixa do pátio do ator, não o do vizinho da mesma conta");
  assert.equal(b[0]?.current?.expected, "150.00", "o lançamento excluído não entra no esperado do quadro");

  // Fechamento: o excluído não entra no esperado (50 + 100 = 150).
  const fechamento = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST", headers: c.headers, body: { counted_amount: "150.00" },
  });
  assert.equal(fechamento.status, 200, JSON.stringify(fechamento.body));

  // Histórico: só o caixa do pátio do ator fecha/conta.
  const hist = historyOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/history", { headers: c.headers }));
  assert.equal(hist.total, 1);
  assert.equal(hist.items[0]?.yardId, c.yardId);
  assert.equal(hist.items[0]?.counted, "150.00");
});

test("T-F2-01: patio escolhido recorta movimento, total e recebido antes da pagina", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const yardB = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId), name: "Pátio B", address: "Endereço B", financial_account_id: c.accountId } });
  await h.admin.userAccessScope.create({ data: { tenant_id: c.tenantId, user_id: c.userId, scope_type: "YARD", yard_id: yardB.id, created_by: c.userId, updated_by: c.userId } });
  for (const [yardId, plate, amountCents] of [[c.yardId, "AAA1A11", 10000], [yardB.id, "BBB2B22", 55500]] as const) {
    const processId = await seedProcess(h, c.tenantId, yardId, plate, "Modelo");
    await seedSettlement(h, { tenantId: c.tenantId, accountId: c.accountId, yardId, processId, method: "pix", amountCents, createdBy: c.userId, openedBy: c.userId });
  }
  const allReply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers });
  assert.equal(allReply.status, 200, JSON.stringify(allReply.body));
  const all = movementsOf(allReply);
  assert.equal(all.total, 2);
  assert.equal(all.items.length, 2);
  assert.equal(all.totals.received, "655.00");
  assert.equal(all.totals.byMethod.pix, "655.00");
  const reply = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/movements?yard_id=${c.yardId}&limit=1`, { headers: c.headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const selected = movementsOf(reply);
  assert.equal(selected.total, 1);
  assert.equal(selected.items.length, 1);
  assert.equal(selected.items[0]?.yardId, c.yardId);
  assert.equal(selected.items[0]?.amount, "100.00");
  assert.equal(selected.totals.received, "100.00");
  assert.equal(selected.totals.byMethod.pix, "100.00");
});

test("T-F2-02: people e toReview do historico respeitam o alcance por patio", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const outsider = await seedExtraUser(h, c.tenantId, "Pessoa do pátio vizinho");
  const yardB = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId), name: "Pátio fora do alcance", address: "Endereço B", financial_account_id: c.accountId } });
  for (const [yardId, userId, counted, difference] of [[c.yardId, c.userId, 90, -10], [yardB.id, outsider, 155, 55]] as const) {
    await h.admin.financialCashSession.create({ data: { tenant_id: c.tenantId, yard_id: yardId, account_id: c.accountId, status: "closed", opening_amount: 100, expected_amount: 100, counted_amount: counted, difference_amount: difference, difference_justification: "Conferência", opened_by: userId, closed_by: userId, opened_at: new Date(Date.now() - 3_600_000), closed_at: new Date() } });
  }
  const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/history", { headers: c.headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const hist = historyOf(reply);
  assert.equal(hist.total, 1);
  assert.deepEqual(hist.people.map((p) => p.id), [c.userId]);
  assert.deepEqual(hist.toReview, { count: 1, short: "10.00", over: "0.00" });

  // Quem alcança os dois pátios e escolhe um vê a soma e as pessoas só dele.
  await h.admin.userAccessScope.create({ data: { tenant_id: c.tenantId, user_id: c.userId, scope_type: "YARD", yard_id: yardB.id, created_by: c.userId, updated_by: c.userId } });
  const both = historyOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/history", { headers: c.headers }));
  assert.deepEqual(both.toReview, { count: 2, short: "10.00", over: "55.00" });
  const chosen = historyOf(await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/history?yard_id=${yardB.id}`, { headers: c.headers }));
  assert.equal(chosen.total, 1);
  assert.deepEqual(chosen.people.map((p) => p.id), [outsider]);
  assert.deepEqual(chosen.toReview, { count: 1, short: "0.00", over: "55.00" });
});

test("T-13: patio desativado diz o estado do quadro", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  // O pátio desativado só aparece no quadro enquanto houver caixa a fechar.
  const s = await openCash(h, c, "30.00");
  await h.admin.yard.update({ where: { id: c.yardId }, data: { active: false } });
  const quadro = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers });
  assert.equal(quadro.status, 200);
  assert.equal(boardOf(quadro)[0]?.problem, "yard_disabled");
  assert.equal(boardOf(quadro)[0]?.current?.id, s);
  // Valor e permissão não mudam: quem quita continua chegando às rotas (200/404 da regra, não 403).
  const movements = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers });
  assert.equal(movements.status, 200, JSON.stringify(movements.body));
});

// B-PAGINA-DO-CAIXA f2 (P-CAIXA-GAVETAS-TOTAL) — o total que deve haver nas gavetas do recorte do ator,
// somado no servidor em decimal, só dos caixas abertos, com a mesma regra da leitura de um pátio
// (abertura + entradas − saídas em dinheiro) e nulo para quem não pode ver valores (canReadNonDebtMoney,
// money-visibility.ts — charging:read E uma chave de cuidar de dinheiro).
test("T-F2-GAV-01: totals.drawer soma as gavetas abertas do recorte, na regra de um patio", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  // Pátio B entra no recorte do ator; pátio C fica FORA (a gaveta dele não pode somar).
  const yardB = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: await insertFilialSql(h.admin, c.tenantId), name: "Pátio B Gaveta", address: "Endereço B", financial_account_id: c.accountId } });
  const yardC = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: await insertFilialSql(h.admin, c.tenantId), name: "Pátio C Fora", address: "Endereço C", financial_account_id: c.accountId } });
  await h.admin.userAccessScope.create({ data: { tenant_id: c.tenantId, user_id: c.userId, scope_type: "YARD", yard_id: yardB.id, created_by: c.userId, updated_by: c.userId } });

  // Pátio A: caixa aberto com 100,00 + entrada em dinheiro 50,00 − saída em dinheiro 20,00 = 130,00.
  const sessionA = await openCash(h, c, "100.00");
  await seedEntry(h, { tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: sessionA, direction: "in", amountCents: 5000, method: "cash", createdBy: c.userId });
  await seedEntry(h, { tenantId: c.tenantId, accountId: c.accountId, yardId: c.yardId, cashSessionId: sessionA, direction: "out", amountCents: 2000, method: "cash", createdBy: c.userId });

  // Pátio B (recorte): caixa aberto com 10,50 e sem movimento.
  const abrirB = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST", headers: c.headers, body: { yard_id: yardB.id, opening_amount: "10.50" },
  });
  assert.equal(abrirB.status, 201, `abertura do pátio B: ${JSON.stringify(abrirB.body)}`);

  // Pátio C (FORA do recorte): caixa aberto com 999,00 e caixa fechado com 500,00 — nenhum dos dois entra.
  await h.admin.financialCashSession.create({ data: { tenant_id: c.tenantId, yard_id: yardC.id, account_id: c.accountId, status: "open", opening_amount: 999, opened_by: c.userId, opened_at: new Date() } });
  await h.admin.financialCashSession.create({ data: { tenant_id: c.tenantId, yard_id: yardB.id, account_id: c.accountId, status: "closed", opening_amount: 500, expected_amount: 500, counted_amount: 500, difference_amount: 0, opened_by: c.userId, closed_by: c.userId, opened_at: new Date(Date.now() - 86_400_000), closed_at: new Date(Date.now() - 82_800_000) } });

  const allReply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers: c.headers });
  assert.equal(allReply.status, 200, JSON.stringify(allReply.body));
  const all = movementsOf(allReply);
  assert.equal(all.totals.drawer, "140.50", "130,00 (A) + 10,50 (B); C fora do recorte e caixa fechado de fora");

  // Recorte estreito por yard_id: a MESMA regra da leitura de um pátio (o cartão "Na gaveta" do quadro).
  const umReply = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/movements?yard_id=${c.yardId}`, { headers: c.headers });
  assert.equal(umReply.status, 200, JSON.stringify(umReply.body));
  assert.equal(movementsOf(umReply).totals.drawer, "130.00");

  // O cartão do quadro para o mesmo pátio mostra exatamente o mesmo valor (fonte única openDrawerCents).
  const quadro = boardOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers }));
  const linhaA = quadro.find((line) => line.yardId === c.yardId);
  assert.equal(linhaA?.current?.expected, "130.00", "o total consolidado bate com a leitura de um pátio");
});

test("T-F2-GAV-02: totals.drawer e nulo para quem nao pode ver valores", opcoes(120_000), async () => {
  const h = await harness();
  await renovarPorta(h);
  const slug = `pcaixa-${curto()}`;
  const org = await createOrgWithUser(h.admin, {
    name: "Atendente Sem Valor",
    slug,
    email: `${slug}@exemplo.test`,
    password: "SenhaForte#123",
    roleKey: "legacy_release_operator",
  });
  h.tenantIds.push(org.tenantId);
  // Só as três chaves do portão da página, SEM charging:read: passa no portão, mas não vê dinheiro de
  // gaveta (canReadNonDebtMoney exige charging:read — "quem só vê débito não vê isto", money-visibility.ts:3).
  for (const key of ["charging:settle", "screen:impound_settlement", "screen:patios.cash"] as const) {
    await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: (await ensurePermission(h.admin, key)).id } });
  }
  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
  const yard = await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(h.admin, org.tenantId), name: "Pátio Sem Valor", address: "Endereço 1" } });
  const account = await h.admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Conta Sem Valor", is_active: true } });
  await h.admin.yard.update({ where: { id: yard.id }, data: { financial_account_id: account.id } });
  await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId } });
  const headers = await loginAs(h, org);

  const abrir = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST", headers, body: { yard_id: yard.id, opening_amount: "70.00" },
  });
  assert.equal(abrir.status, 201, `abertura: ${JSON.stringify(abrir.body)}`);

  const reply = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/movements", { headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const body = movementsOf(reply);
  assert.equal(body.totals.drawer, null, "sem charging:read o total consolidado é nulo");
  assert.equal(typeof body.totals.received, "string", "o resto da leitura não muda");
});

after(async () => {
  if (!cached) return;
  const h = cached;
  await closeServer(h.server);
  try {
    const tables = await h.admin.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT DISTINCT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid' AND table_name <> 'roles'`,
    );
    for (const tenantId of h.tenantIds) {
      await h.admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const { table_name } of tables) {
          await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
        }
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'origin'`);
      }, { maxWait: 30_000, timeout: 200_000 });
    }
    await cleanupIdentityFixture(h.admin, h.tenantIds);
  } finally {
    await h.role.drop();
    await h.admin.$disconnect();
    cached = null;
  }
}, { timeout: 240_000 });