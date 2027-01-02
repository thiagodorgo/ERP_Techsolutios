import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
/**
 * B-FECHA-BALCAO-CAIXA — Fatia C1a contra Postgres real (T-24, T-24b, T-25+E3, T-26, T-27, E2).
 *
 * Prova, com papel efêmero NOSUPERUSER NOBYPASSRLS e token de sessão real:
 * - T-24:  escopo de pátio e conta de quem atende — 404 único para tudo que não é do ator;
 * - T-24b: conta inativa ou ausente do pátio recusa a abertura (422);
 * - T-25+E3: nome de quem recebeu em cada recebimento + totais congelados no fechamento;
 * - T-26:  duas aberturas concorrentes → 201/409 pelo índice único; diferença exige justificativa;
 * - T-27:  receber enquanto fecha não deixa dinheiro fora do caixa (barreira FOR UPDATE);
 * - E2:    a virada do dia NÃO fecha o caixa (aberto há 2 dias continua aberto e visível).
 *
 * CA-18/CA-19/CA-20 + erratas E2/E3 de plano-B-FECHA-BALCAO-QUITACAO-TELA.md.
 * As rotas /api/v1/yard-cash-sessions delegam abertura/fechamento ao serviço do #1081 (E4).
 */
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { after, test } from "node:test";

import { Client as PgClient } from "pg";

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
const APP = buildApplicationName("fecha-balcao-caixa");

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
  const server = createApp(service).listen(0);
  const baseUrl = await getBaseUrl(server);
  return { baseUrl, admin, server, role, tenantIds: [] };
}

async function harness(): Promise<Harness> {
  if (!cached) cached = await buildHarness();
  return cached;
}

/** O papel da fixture nasce só com a chave: aqui ele recebe no banco as permissões do catálogo. */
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
  // Quem quita mexe com dinheiro e entra com o segundo fator: o teste atravessa o desafio pela API.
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

type Counter = {
  tenantId: string;
  userId: string;
  yardId: string;
  accountId: string;
  headers: Record<string, string>;
};

/** Organização com UM atendente, UM pátio no escopo dele e a conta caixa do pátio. */
async function seedCounter(
  h: Harness,
  opts: { modules?: string[]; accountInactive?: boolean; withAccount?: boolean; roleKey?: string } = {},
): Promise<Counter> {
  const slug = `balcao-${curto()}`;
  const org = await createOrgWithUser(h.admin, {
    name: "Atendente Um",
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
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, org.tenantId);
  const yard = await h.admin.yard.create({
    data: { tenant_id: org.tenantId, branch_id: branchId, name: "Pátio Balcão", address: "Endereço 1" },
  });
  let accountId = "";
  if (opts.withAccount !== false) {
    const account = await h.admin.financialAccount.create({
      data: {
        tenant_id: org.tenantId,
        name: "Caixa Balcão",
        is_active: opts.accountInactive !== true,
      },
    });
    accountId = account.id;
    await h.admin.yard.update({
      where: { id: yard.id },
      data: { financial_account_id: account.id },
    });
  }
  // O administrador fica sem alcance gravado: vale como a empresa inteira, e só assim entra no Financeiro.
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
  return { tenantId: org.tenantId, userId: org.userId, yardId: yard.id, accountId, headers };
}

/** Usuário extra SEM credencial — recebedor nunca faz login; só empresta o nome. */
async function seedExtraUser(h: Harness, tenantId: string, name: string): Promise<string> {
  const user = await h.admin.user.create({
    data: {
      tenant_id: tenantId,
      name,
      email: `rec-${curto()}@exemplo.test`,
      status: "active",
    },
  });
  return user.id;
}

async function seedEntry(
  h: Harness,
  opts: {
    tenantId: string;
    accountId: string;
    cashSessionId?: string;
    direction: "in" | "out";
    amount: number;
    createdBy?: string;
    titleId?: string;
    reversalOf?: string;
    occurredAt?: Date;
  },
): Promise<string> {
  const entry = await h.admin.financialEntry.create({
    data: {
      tenant_id: opts.tenantId,
      account_id: opts.accountId,
      cash_session_id: opts.cashSessionId ?? null,
      title_id: opts.titleId ?? null,
      reversal_of: opts.reversalOf ?? null,
      direction: opts.direction,
      amount: opts.amount,
      currency: "BRL",
      payment_method: "cash",
      occurred_at: opts.occurredAt ?? new Date(),
      competencia: month,
      created_by: opts.createdBy ?? null,
    },
  });
  return entry.id;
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

type Receipt = {
  amount: string;
  occurredAt: string;
  receivedBy: string | null;
  origin: string;
  postClosure: boolean;
};

type Detail = {
  opening: string;
  expected: string;
  counted: string | null;
  difference: string | null;
  differenceJustification: string | null;
  openedBy: string;
  openedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  received: string;
  receipts: Receipt[];
  receiptTotal: number;
  otherInflow: string;
  otherOutflow: string;
};

function detailOf(reply: { body: unknown }): Detail {
  const data = (reply.body as { data?: Detail }).data;
  assert.ok(data, "detalhe ausente na resposta");
  return data;
}

type BoardLine = {
  yardId: string;
  yardName?: string;
  accountName?: string | null;
  problem?: string | null;
  current?: { id?: string; received?: string; expected?: string } | null;
};

function boardOf(reply: { body: unknown }): BoardLine[] {
  return ((reply.body as { data?: BoardLine[] }).data ?? []);
}

test("caixa: so o patio e a conta de quem atende", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const other = await seedCounter(h);

  // O quadro lista só o pátio alcançável do ator.
  const quadro = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers });
  assert.equal(quadro.status, 200);
  const linhas = boardOf(quadro);
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0]?.yardId, c.yardId);

  const s1 = await openCash(h, c, "100.00");
  const detalhe = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s1}`, { headers: c.headers });
  assert.equal(detalhe.status, 200);

  // A conta é SEMPRE a do pátio de quem atende: account_id no corpo → 400.
  const comConta = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: c.headers,
    body: { yard_id: c.yardId, account_id: randomUUID(), opening_amount: "10.00" },
  });
  assert.equal(comConta.status, 400, `account_id no corpo: ${JSON.stringify(comConta.body)}`);

  // Pátio de outra organização → 404 único (não revela existência).
  const patioAlheio = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: c.headers,
    body: { yard_id: other.yardId, opening_amount: "10.00" },
  });
  assert.equal(patioAlheio.status, 404);
  assert.equal(reasonOf(patioAlheio), "cash_session_not_found");

  // Segundo pátio da mesma organização, FORA do escopo do ator → 404 único.
  const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId);
  const yardB = await h.admin.yard.create({
    data: { tenant_id: c.tenantId, branch_id: branchB, name: "Pátio B", address: "Endereço 2" },
  });
  const foraDoEscopo = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: c.headers,
    body: { yard_id: yardB.id, opening_amount: "10.00" },
  });
  assert.equal(foraDoEscopo.status, 404);
  assert.equal(reasonOf(foraDoEscopo), "cash_session_not_found");

  // Caixa ABERTO de OUTRA conta do mesmo pátio (o do Financeiro) agora é visível e fechável: o recorte do caixa
  // passou a ser o pátio, não a conta (B-PAGINA-DO-CAIXA F1, CA-04 — reverte a prova do #1150).
  const accountB = await h.admin.financialAccount.create({
    data: { tenant_id: c.tenantId, name: "Caixa B" },
  });
  const sB = await h.admin.financialCashSession.create({
    data: {
      tenant_id: c.tenantId,
      yard_id: c.yardId,
      account_id: accountB.id,
      status: "open",
      opening_amount: 10,
      opened_by: c.userId,
    },
  });
  const detalheB = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${sB.id}`, { headers: c.headers });
  assert.equal(detalheB.status, 200, `detalhe de conta anterior: ${JSON.stringify(detalheB.body)}`);
  const closeB = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${sB.id}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "10.00" },
  });
  assert.equal(closeB.status, 200, `fechamento de conta anterior: ${JSON.stringify(closeB.body)}`);
  assert.equal((await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: sB.id } })).status, "closed");
  // Aberto DEPOIS do caixa do balcão, e mesmo assim o quadro mostra o da conta do pátio.
  const quadroComDois = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers });
  assert.equal(boardOf(quadroComDois)[0]?.current?.id, s1);
  // Pátio desativado segue no quadro enquanto tem caixa a fechar, e sai dele depois.
  await h.admin.yard.update({ where: { id: c.yardId }, data: { active: false } });
  const quadroInativo = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers });
  assert.equal(boardOf(quadroInativo)[0]?.current?.id, s1);
  await h.admin.yard.update({ where: { id: other.yardId }, data: { active: false } });
  const quadroSemPatio = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: other.headers });
  assert.deepEqual(boardOf(quadroSemPatio), []);
  // E não abre caixa novo: o mesmo 404 do pátio que não existe, sem gravar nada.
  const abreDesativado = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: other.headers,
    body: { yard_id: other.yardId, opening_amount: "10.00" },
  });
  assert.equal(abreDesativado.status, 404, JSON.stringify(abreDesativado.body));
  assert.equal(reasonOf(abreDesativado), "cash_session_not_found");
  assert.equal(await h.admin.financialCashSession.count({ where: { tenant_id: other.tenantId, yard_id: other.yardId, status: "open" } }), 0);

  // Caixa do outro pátio da mesma organização, na conta dele → 404 no detalhe e no fechamento, e segue aberto.
  await h.admin.yard.update({ where: { id: yardB.id }, data: { financial_account_id: accountB.id } });
  const doVizinho = await h.admin.financialCashSession.create({
    data: { tenant_id: c.tenantId, yard_id: yardB.id, account_id: accountB.id, status: "open", opening_amount: 10, opened_by: c.userId },
  });
  for (const reply of [
    await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${doVizinho.id}`, { headers: c.headers }),
    await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${doVizinho.id}/close`, {
      method: "POST",
      headers: c.headers,
      body: { counted_amount: "10.00" },
    }),
  ]) {
    assert.equal(reply.status, 404, JSON.stringify(reply.body));
    assert.equal(reasonOf(reply), "cash_session_not_found");
  }
  assert.equal((await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: doVizinho.id } })).status, "open");

  // Sessão fantasma → 404.
  const ghost = randomUUID();
  const detalheGhost = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${ghost}`, { headers: c.headers });
  assert.equal(detalheGhost.status, 404);
  const closeGhost = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${ghost}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "10.00" },
  });
  assert.equal(closeGhost.status, 404);

  // Ator de outra organização não vê a sessão de c → 404.
  const cruzado = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s1}`, { headers: other.headers });
  assert.equal(cruzado.status, 404);
});

test("caixa: conta inativa ou ausente do patio recusa a abertura", opcoes(120_000), async () => {
  const h = await harness();

  const inativa = await seedCounter(h, { accountInactive: true });
  const quadroInativa = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: inativa.headers });
  assert.equal(quadroInativa.status, 200);
  assert.equal(boardOf(quadroInativa)[0]?.problem, "yard_account_inactive");
  const abreInativa = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: inativa.headers,
    body: { yard_id: inativa.yardId, opening_amount: "10.00" },
  });
  assert.equal(abreInativa.status, 422);
  assert.equal(reasonOf(abreInativa), "account_inactive");

  const semConta = await seedCounter(h, { withAccount: false });
  const quadroSem = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: semConta.headers });
  assert.equal(quadroSem.status, 200);
  assert.equal(boardOf(quadroSem)[0]?.problem, "yard_account_missing");
  const abreSem = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
    method: "POST",
    headers: semConta.headers,
    body: { yard_id: semConta.yardId, opening_amount: "10.00" },
  });
  assert.equal(abreSem.status, 422);
  assert.equal(reasonOf(abreSem), "yard_account_missing");
});

test("caixa: o nome de quem recebeu em cada recebimento", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const rec1 = await seedExtraUser(h, c.tenantId, "Recebedor Um");
  const rec2 = await seedExtraUser(h, c.tenantId, "Recebedor Dois");

  const s = await openCash(h, c, "100.00");
  const title = await h.admin.financialTitle.create({
    data: {
      tenant_id: c.tenantId,
      yard_id: c.yardId,
      direction: "receivable",
      party_type: "customer",
      party_name: "Cliente",
      amount: 300,
      currency: "BRL",
      issue_date: new Date(),
      due_date: new Date(),
      paid_amount: 300,
      status: "paid",
      competencia: month,
      source_type: "impound_process",
    },
  });
  // Recebimento de quitação (título de processo de apreensão) por Recebedor Um.
  const e1 = await seedEntry(h, {
    tenantId: c.tenantId,
    accountId: c.accountId,
    cashSessionId: s,
    direction: "in",
    amount: 300,
    createdBy: rec1,
    titleId: title.id,
  });
  // Entrada avulsa (outra origem) por Recebedor Dois.
  await seedEntry(h, {
    tenantId: c.tenantId,
    accountId: c.accountId,
    cashSessionId: s,
    direction: "in",
    amount: 150,
    createdBy: rec2,
  });
  // Despesa do caixa — só entra na soma otherOutflow, nunca nos recebimentos.
  await seedEntry(h, {
    tenantId: c.tenantId,
    accountId: c.accountId,
    cashSessionId: s,
    direction: "out",
    amount: 20,
    createdBy: c.userId,
  });

  // O quadro traz os totais prontos: a tela não soma nada.
  const aberto = boardOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers }))[0]?.current;
  assert.deepEqual([aberto?.received, aberto?.expected], ["300.00", "530.00"]);
  const vivo = detailOf(await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers }));
  assert.equal(vivo.differenceJustification, null);
  assert.deepEqual([vivo.received, vivo.expected, vivo.receiptTotal], ["300.00", "530.00", 3]);

  // Esperado congelado no fechamento = 100 abertura + 300 + 150 entradas − 20 saída = 530.
  const fechamento = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "530.00" },
  });
  assert.equal(fechamento.status, 200, `fechamento falhou: ${JSON.stringify(fechamento.body)}`);

  // Estorno do recebimento de 300 DEPOIS do fechamento (E3: aparece na lista, não muda os totais).
  await seedEntry(h, {
    tenantId: c.tenantId,
    accountId: c.accountId,
    cashSessionId: s,
    direction: "out",
    amount: 300,
    createdBy: rec1,
    reversalOf: e1,
    occurredAt: new Date(Date.now() + 60_000),
  });

  const reply = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}?limit=50&offset=0`, {
    headers: c.headers,
  });
  assert.equal(reply.status, 200);
  const d = detailOf(reply);

  // E3: totais são as colunas congeladas do fechamento — ao vivo daria "230.00".
  assert.equal(d.opening, "100.00");
  assert.equal(d.expected, "530.00");
  assert.equal(d.counted, "530.00");
  assert.equal(d.difference, "0.00");
  assert.equal(d.differenceJustification, null, "sem diferença não há motivo, e o campo vem assim mesmo");
  assert.equal(d.received, "300.00");
  assert.equal(d.otherInflow, "150.00");
  assert.equal(d.otherOutflow, "20.00");
  assert.equal(d.openedBy, "Atendente Um");
  assert.equal(d.closedBy, "Atendente Um");
  assert.ok(d.openedAt, "openedAt ausente");
  assert.ok(d.closedAt, "closedAt ausente");

  const porValor = (v: string) => d.receipts.find((r) => r.amount === v);
  const r300 = porValor("300.00");
  assert.ok(r300, "recebimento de 300 ausente");
  assert.equal(r300.receivedBy, "Recebedor Um");
  assert.equal(r300.origin, "settlement");
  assert.equal(r300.postClosure, false);
  assert.ok(r300.occurredAt, "occurredAt ausente");

  const r150 = porValor("150.00");
  assert.ok(r150, "recebimento de 150 ausente");
  assert.equal(r150.receivedBy, "Recebedor Dois");
  assert.equal(r150.origin, "other");

  // Estorno pós-fechamento: na lista, marcado, com o valor negativo congelado.
  const pos = d.receipts.find((r) => r.postClosure === true);
  assert.ok(pos, "estorno pós-fechamento ausente da lista");
  assert.equal(pos.amount, "-300.00");
  assert.equal(pos.receivedBy, "Recebedor Um");

  // A despesa de 20 (outra saída em dinheiro) aparece uma a uma, sem nome nem origem.
  const saida = d.receipts.find((r) => r.amount === "-20.00");
  assert.ok(saida, "outra saída ausente da lista");
  assert.equal(saida.origin, "other_out");
  assert.equal(saida.receivedBy, null);

  // Paginação vale só para a lista: as somas cobrem o conjunto inteiro.
  const paginado = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}?limit=2&offset=0`, {
    headers: c.headers,
  });
  assert.equal(paginado.status, 200);
  const dp = detailOf(paginado);
  assert.equal(dp.receipts.length, 2);
  assert.equal(dp.expected, "530.00");
  assert.equal(dp.receiptTotal, 4);
});

test("caixa: estorno com o caixa aberto desconta do recebido e as parcelas fecham", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const s = await openCash(h, c, "10.10");
  const title = await h.admin.financialTitle.create({
    data: {
      tenant_id: c.tenantId, yard_id: c.yardId, direction: "receivable", party_type: "customer", party_name: "Cliente",
      amount: 100.3, currency: "BRL", issue_date: new Date(), due_date: new Date(), paid_amount: 100.3, status: "paid",
      competencia: month, source_type: "impound_process",
    },
  });
  const base = { tenantId: c.tenantId, accountId: c.accountId, cashSessionId: s, createdBy: c.userId };
  const quitacao = await seedEntry(h, { ...base, direction: "in", amount: 70.1, titleId: title.id });
  await seedEntry(h, { ...base, direction: "in", amount: 30.2, titleId: title.id });
  const outra = await seedEntry(h, { ...base, direction: "in", amount: 5.05 });
  await seedEntry(h, { ...base, direction: "out", amount: 70.1, reversalOf: quitacao });
  await seedEntry(h, { ...base, direction: "out", amount: 5.05, reversalOf: outra });

  const d = detailOf(await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers }));
  assert.deepEqual(
    [d.opening, d.received, d.otherInflow, d.otherOutflow, d.expected, d.receiptTotal],
    ["10.10", "30.20", "5.05", "5.05", "40.30", 5],
  );
  const atual = boardOf(await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers }))[0]?.current;
  assert.deepEqual([atual?.received, atual?.expected], ["30.20", "40.30"]);
});

test("caixa: duas aberturas e um fechamento com diferenca", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);

  // Duas aberturas concorrentes do mesmo pátio: o índice único decide 201/409.
  // (Desvio registrado no diário: sem linha pré-existente não há barreira FOR UPDATE possível.)
  const abrir = () =>
    requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
      method: "POST",
      headers: c.headers,
      body: { yard_id: c.yardId, opening_amount: "250.00" },
    });
  const [a, b] = await Promise.all([abrir(), abrir()]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const perdedor = a.status === 409 ? a : b;
  const vencedor = a.status === 201 ? a : b;
  assert.equal(reasonOf(perdedor), "cash_session_already_open");
  const s = (vencedor.body.data as { id?: string } | undefined)?.id;
  assert.ok(s, "id da sessão vencedora ausente");

  assert.equal(
    await h.admin.financialCashSession.count({
      where: { tenant_id: c.tenantId, yard_id: c.yardId, status: "open" },
    }),
    1,
    "duas sessões abertas no mesmo pátio",
  );

  await seedEntry(h, {
    tenantId: c.tenantId,
    accountId: c.accountId,
    cashSessionId: s,
    direction: "in",
    amount: 300,
    createdBy: c.userId,
  });

  // Esperado 250 + 300 = 550; contado 540 → diferença sem justificativa → 422, caixa segue aberto.
  const semJustificativa = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "540.00" },
  });
  assert.equal(semJustificativa.status, 422);
  assert.equal(reasonOf(semJustificativa), "cash_session_difference_justification_required");
  assert.equal(
    (await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: s } })).status,
    "open",
  );

  // Com justificativa → 200, status fechado e justificativa gravada.
  const comJustificativa = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "540.00", difference_justification: "Conferência de balcão" },
  });
  assert.equal(comJustificativa.status, 200);
  const fechada = await h.admin.financialCashSession.findUniqueOrThrow({ where: { id: s } });
  assert.equal(fechada.status, "closed");
  assert.equal(fechada.difference_justification, "Conferência de balcão");

  // O detalhe traz o motivo gravado; quem não alcança o pátio não recebe nada dele.
  const caminho = `/api/v1/yard-cash-sessions/${s}`;
  const comMotivo = detailOf(await requestJson(h.baseUrl, caminho, { headers: c.headers }));
  assert.deepEqual([comMotivo.difference, comMotivo.differenceJustification], ["-10.00", "Conferência de balcão"]);
  await h.admin.userAccessScope.deleteMany({ where: { tenant_id: c.tenantId, user_id: c.userId } });
  const outraFilial = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, c.tenantId);
  const outroPatio = await h.admin.yard.create({ data: { tenant_id: c.tenantId, branch_id: outraFilial, name: "Pátio vizinho", address: "Endereço 3" } });
  const alcance = (yard_id: string) =>
    h.admin.userAccessScope.create({
      data: { tenant_id: c.tenantId, user_id: c.userId, scope_type: "YARD", yard_id, created_by: c.userId, updated_by: c.userId },
    });
  await alcance(outroPatio.id);
  const semAlcance = await requestJson(h.baseUrl, caminho, { headers: c.headers });
  assert.equal(semAlcance.status, 404);
  assert.equal(JSON.stringify(semAlcance.body).includes("Conferência de balcão"), false);
  await alcance(c.yardId);

  // Fechar de novo → 404 (o close do balcão só alcança a sessão aberta do pátio do ator).
  const deNovo = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "540.00" },
  });
  assert.equal(deNovo.status, 404);
  assert.equal(reasonOf(deNovo), "cash_session_not_found");
});

test("caixa: receber enquanto fecha nao deixa dinheiro fora", opcoes(180_000), async () => {
  const h = await harness();
  // tenant_admin + módulo finance: a entrada avulsa passa pelo gate de /financial-entries
  // (desvios registrados no diário).
  const c = await seedCounter(h, { modules: ["patios", "finance"], roleKey: "tenant_admin" });
  const s = await openCash(h, c, "200.00");

  // Barreira: trava a linha da sessão como um fechamento em andamento faria.
  const holder = new PgClient(connectionString);
  await holder.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT id FROM financial_cash_sessions WHERE id = $1 FOR UPDATE", [s]);

  // Dispara os DOIS pedidos sem aguardar: ambos vão bloquear na trava do holder.
  const closePromise = requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "500.00", difference_justification: "Conferência de balcão" },
  });
  const entryPromise = requestJson(h.baseUrl, "/api/v1/financial-entries", {
    method: "POST",
    headers: c.headers,
    body: { yard_id: c.yardId, account_id: c.accountId, direction: "in", amount: 300, payment_method: "cash" },
  });

  // Falhou no meio, a trava não pode ficar presa: soltar antes de desmontar.
  let closeReply: Awaited<typeof closePromise>;
  let entryReply: Awaited<typeof entryPromise>;
  try {
    // Conta os pedidos do app presos em Lock, por OUTRA conexão: dentro da transação que segura a trava, o PostgreSQL
    // congela a primeira leitura de `pg_stat_activity`, e quem chegou depois dela nunca apareceria.
    const deadline = Date.now() + 60_000;
    let blocked = 0;
    for (;;) {
      const fila = await h.admin.$queryRawUnsafe<Array<{ n: string }>>(
        `SELECT count(*)::text AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND application_name = $1`,
        APP,
      );
      blocked = Number(fila[0]?.n ?? "0");
      if (blocked >= 2 || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(blocked >= 2, `esperava 2 sentenças bloqueadas na trava, vi ${blocked}`);

    // Solta a trava e deixa os dois pedidos disputarem a linha: um ganha, o outro se ajusta.
    await holder.query("ROLLBACK");
  } finally {
    await holder.end();
    [closeReply, entryReply] = await Promise.all([closePromise, entryPromise]);
  }

  assert.equal(closeReply.status, 200, `fechamento falhou: ${JSON.stringify(closeReply.body)}`);

  const detalhe = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers });
  assert.equal(detalhe.status, 200);
  const d = detailOf(detalhe);

  if (entryReply.status === 201) {
    // Ramo (a): a entrada esperou o fechamento e entrou NO MESMO caixa — nada ficou fora.
    assert.equal(d.expected, "500.00");
    assert.equal(d.counted, "500.00");
    assert.equal(d.difference, "0.00");
  } else {
    // Ramo (b): a entrada foi recusada após o fechamento — e NADA foi escrito.
    assert.equal(entryReply.status, 422, `entrada: ${JSON.stringify(entryReply.body)}`);
    assert.equal(reasonOf(entryReply), "cash_session_required");
    assert.equal(d.expected, "200.00");
    assert.equal(d.counted, "500.00");
    assert.equal(d.difference, "300.00");
    assert.equal(
      await h.admin.financialEntry.count({
        where: { tenant_id: c.tenantId, cash_session_id: s, direction: "in" },
      }),
      0,
      "entrada recusada não pode deixar linha escrita",
    );
  }
});

test("caixa: dinheiro na quitacao so com o caixa do patio aberto", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  // Processo do pátio com uma cobrança em aberto, semeado como administrador do banco.
  const [profile] = await h.admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
    VALUES (${c.tenantId}::uuid, 'Perfil do balcão', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`;
  const [process] = await h.admin.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
    VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', ${c.tenantId}::uuid, ${profile!.id}::uuid, ${c.yardId}::uuid, 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', ${new Date(Date.now() - 3_600_000)}, 1, ${"a".repeat(64)})
    RETURNING id`;
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const lancador = {
    tenantId: c.tenantId,
    userId: c.userId,
    roles: ["manager"],
    permissions: ["charging:create", "impound:read"],
  } as never;
  await (await createDefaultChargeService()).createManual(lancador, process!.id, {
    kind: "ADDITIONAL",
    quantity: "1",
    unit_amount: "150.00",
  });

  // Chamada direta de quem atende, sem passar pela tela.
  const quitar = () =>
    requestJson(h.baseUrl, `/api/v1/impound-processes/${process!.id}/charges/settle`, {
      method: "POST",
      headers: c.headers,
      body: { account_id: c.accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() },
    });
  const gravados = async () => ({
    lancamentos: await h.admin.financialEntry.count({ where: { tenant_id: c.tenantId } }),
    titulos: await h.admin.financialTitle.count({ where: { tenant_id: c.tenantId } }),
    emAberto: await h.admin.processCharge.count({ where: { tenant_id: c.tenantId, settled_at: null } }),
  });

  const antes = await gravados();
  const semCaixa = await quitar();
  assert.equal(semCaixa.status, 422, `sem caixa: ${JSON.stringify(semCaixa.body)}`);
  assert.equal(reasonOf(semCaixa), "cash_session_required");
  assert.deepEqual(await gravados(), antes, "a recusa não pode gravar nada");

  // Com o caixa aberto pela própria pessoa, entra no caixa com o nome dela.
  const s = await openCash(h, c, "50.00");
  const comCaixa = await quitar();
  assert.equal(comCaixa.status, 200, `com caixa: ${JSON.stringify(comCaixa.body)}`);
  const d = detailOf(await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers }));
  assert.equal(d.expected, "200.00");
  assert.deepEqual(
    d.receipts.map((r) => [r.amount, r.receivedBy, r.origin]),
    [["150.00", "Atendente Um", "settlement"]],
  );
  assert.equal(d.otherInflow, "0.00");

  // Fechado o caixa, dinheiro volta a ser recusado.
  const fecha = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "200.00" },
  });
  assert.equal(fecha.status, 200);
  const avulso = await requestJson(h.baseUrl, `/api/v1/impound-processes/${process!.id}/charges/settle`, {
    method: "POST",
    headers: c.headers,
    body: { account_id: c.accountId, payment_method: "cash", amount: "150.00", client_action_id: randomUUID() },
  });
  assert.notEqual(avulso.status, 200, "nada em aberto e caixa fechado: não pode receber de novo");
  assert.equal((await gravados()).lancamentos, 1);
});

test("caixa: virada do dia nao fecha o caixa", opcoes(120_000), async () => {
  const h = await harness();
  const c = await seedCounter(h);
  const s = await openCash(h, c, "80.00");

  // E2: antecipa a abertura em 2 dias — a virada do dia NÃO fecha o caixa.
  const doisDias = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  await h.admin.financialCashSession.update({
    where: { id: s },
    data: { opened_at: doisDias },
  });

  const quadro = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers: c.headers });
  assert.equal(quadro.status, 200);
  const linha = boardOf(quadro)[0];
  assert.ok(linha?.current, "caixa aberto há 2 dias sumiu do quadro (E2)");
  assert.equal(linha?.current?.id, s);

  const detalhe = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}`, { headers: c.headers });
  assert.equal(detalhe.status, 200);
  assert.equal(detailOf(detalhe).openedAt.slice(0, 10), doisDias.toISOString().slice(0, 10));

  // Continua fechável normalmente no dia seguinte.
  const fecha = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${s}/close`, {
    method: "POST",
    headers: c.headers,
    body: { counted_amount: "80.00" },
  });
  assert.equal(fecha.status, 200, `fechamento pós-virada falhou: ${JSON.stringify(fecha.body)}`);
});

after(async () => {
  if (!cached) return;
  const h = cached;
  await closeServer(h.server);
  try {
    // `roles` fica para `cleanupIdentityFixture`, com as chaves estrangeiras ligadas: em modo réplica a cascata não corre, e
    // as concessões dos papéis sobrariam órfãs em `role_permissions` para os drills de migração contarem.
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
