import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { deriveBusinessDate, deriveCompetencia } from "../src/config/business-time.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL deve apontar para um Postgres descartável migrado");
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ||= "dev-only-change-me";
let h: SessaoRealHarness;

before(async () => {
  const { env } = await import("../src/config/env.js");
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  h = await montarSessaoReal(databaseUrl);
});
after(async () => { if (h) await desmontarSessaoReal(h); });

const gate = ["charging:settle", "screen:impound_settlement"];
const cashier = [...gate, "charging:cash_out"];
const manager = [...cashier, "screen:patios.cash", "charging:cash_out_approve", "financial_entries:read", "financial_entries:update", "screen:finance.reconciliation",
  "financial_entries:reverse", "financial_entries:unreconcile", "reports:read", "reports:money:read", "financial_period:close"];

async function fixture(opening = 100, actorPermissions = manager, roleKey = "tenant_admin") {
  // O freio de entradas por endereço vive no servidor: cada caso começa com um servidor novo, sem afrouxar o limite.
  await h.religarServidor();
  const org = await novaOrganizacao(h, "entrada", { roleKey });
  const tenant = org.tenantId;
  await h.admin.tenant.update({ where: { id: tenant }, data: { modules: [...TODOS_OS_MODULOS] } });
  const account = await h.admin.financialAccount.create({ data: { tenant_id: tenant, name: "Caixa" } });
  const yard = await h.admin.yard.create({ data: { tenant_id: tenant, branch_id: await insertFilialSql(h.admin, tenant), name: "Pátio", address: "Endereço", financial_account_id: account.id } });
  await h.admin.financialAccountYard.create({ data: { tenant_id: tenant, account_id: account.id, yard_id: yard.id } });
  await h.admin.userAccessScope.create({ data: {
    tenant_id: tenant, user_id: org.userId, scope_type: "ORGANIZATION", created_by: org.userId, updated_by: org.userId,
  } });
  const session = await h.admin.financialCashSession.create({ data: {
    tenant_id: tenant, yard_id: yard.id, account_id: account.id, opening_amount: opening, opened_by: org.userId,
  } });
  async function grant(roleId: string, keys: string[]) {
    for (const key of keys) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: roleId, permission_id: permission.id } },
        update: {},
        create: { role_id: roleId, permission_id: permission.id },
      });
    }
  }
  async function headers(user: { email: string; password: string }) {
    return portador((await entrar(h, { tenantId: tenant, email: user.email, password: user.password })).accessToken);
  }
  await grant(org.roleId, actorPermissions);
  const actor = await headers(org);
  const author = await h.admin.user.findUniqueOrThrow({ where: { id: org.userId }, select: { name: true } });

  async function other(yards: string[], denial?: string) {
    const roleKey = "legacy_release_operator";
    const user = await novoUsuario(h, tenant, "caixa", roleKey);
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenant, key: roleKey } });
    // O portão legado verifica também a tela vinculada à operação na navegação.
    await grant(role.id, [...cashier, "screen:patios.releases", "screen:patios.cash"]);
    await h.admin.userAccessScope.createMany({ data: yards.map((yardId) => ({
      tenant_id: tenant, user_id: user.userId, yard_id: yardId, scope_type: "YARD",
      created_by: org.userId, updated_by: org.userId,
    })) });
    if (denial !== undefined) {
      const permission = await ensurePermission(h.admin, denial);
      await h.admin.userPermissionGrant.create({ data: {
        tenant_id: tenant, user_id: user.userId, permission_id: permission.id, effect: "deny",
        reason: "Negação individual da fixture", created_by: org.userId, updated_by: org.userId,
      } });
    }
    return headers(user);
  }

  function request(path: string, method = "GET", body?: Record<string, unknown>, auth = actor) {
    return requestJson(h.baseUrl, "/api/v1" + path, { method, headers: auth, body });
  }
  const root = "/yard-cash-sessions";
  return {
    tenant, org, author, yard, account, session, other, request,
    register: (body = supply(), auth = actor, sessionId = session.id) => request(`${root}/${sessionId}/cash-ins`, "POST", body, auth),
    reverse: (id: string, body = { reason: "Corrigir valor" }, auth = actor) => request(`${root}/cash-ins/${id}/reverse`, "POST", body, auth),
    withdraw: (amount: number, code = randomUUID()) => request(`${root}/${session.id}/cash-outs`, "POST", {
      kind: "withdrawal", amount, client_action_id: code, destination: "Banco", responsible_name: "Pessoa Exemplo",
    }),
    close: (amount: number) => request(`${root}/${session.id}/close`, "POST", { counted_amount: amount }),
    detail: (auth = actor) => request(`${root}/${session.id}`, "GET", undefined, auth),
    board: () => request(root),
    movements: (query = "", auth = actor) => request(`${root}/movements${query}`, "GET", undefined, auth),
    history: () => request(`${root}/history`),
  };
}

function supply(amount = 50, code = randomUUID()) {
  return { amount, reason: "  Troco   para o dia ", brought_by: " Pessoa   Exemplo ", client_action_id: code };
}

// As rotas da fixture têm DTOs distintos; cada caso verifica os campos do contrato que lê.
function data(reply: Awaited<ReturnType<typeof requestJson>>, status: number): any {
  assert.equal(reply.status, status, JSON.stringify(reply.body));
  return reply.body.data;
}

function error(reply: Awaited<ReturnType<typeof requestJson>>, status: number, reason: string) {
  assert.equal(reply.status, status, JSON.stringify(reply.body));
  assert.equal(reply.body.error?.reason, reason, JSON.stringify(reply.body));
}

async function persisted(f: Awaited<ReturnType<typeof fixture>>) {
  const [requests, entries, session, audit] = await Promise.all([
    h.admin.cashOutRequest.findMany({ where: { tenant_id: f.tenant }, orderBy: { id: "asc" } }),
    h.admin.financialEntry.findMany({ where: { tenant_id: f.tenant }, orderBy: { id: "asc" } }),
    h.admin.financialCashSession.findUniqueOrThrow({ where: { id: f.session.id } }),
    h.admin.auditLog.findMany({ where: { tenant_id: f.tenant, action: { startsWith: "cash_in." } }, orderBy: { id: "asc" } }),
  ]);
  return { requests, entries, session, audit };
}

test("T-01 · a entrada soma na gaveta e fecha sem diferença", async () => {
  const f = await fixture();
  const saved = data(await f.register(), 201);
  const state = await persisted(f);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].kind, "supply");
  assert.equal(state.requests[0].status, "paid");
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].direction, "in");
  assert.equal(state.entries[0].id, saved.entry.id);
  assert.equal(state.entries[0].cash_out_request_id, saved.id);
  assert.equal(state.entries[0].description, "Entrada avulsa no caixa: Troco para o dia");
  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].action, "cash_in.registered");
  assert.equal(state.audit[0].entity_id, saved.id);
  assert.doesNotMatch(JSON.stringify(state.audit[0].metadata), /Pessoa Exemplo/);
  assert.equal(data(await f.board(), 200)[0].current.expected, "150.00");
  assert.equal(data(await f.detail(), 200).expected, "150.00");
  data(await f.close(150), 200);
  assert.equal(data(await f.detail(), 200).difference, "0.00");
});

test("T-02 · entrada e estorno preservam os recebimentos do dia e do caixa", async () => {
  const f = await fixture();
  const initial = data(await f.movements(), 200).totals;
  const saved = data(await f.register(), 201);
  const detail = data(await f.detail(), 200);
  assert.equal(detail.otherInflow, "50.00");
  assert.equal(detail.received, "0.00");
  assert.deepEqual(data(await f.movements(), 200).totals, initial);
  assert.equal(data(await f.board(), 200)[0].current.received, "0.00");
  data(await f.reverse(saved.id), 200);
  assert.deepEqual(data(await f.movements(), 200).totals, initial);
  assert.equal(data(await f.detail(), 200).received, "0.00");
  data(await f.close(100), 200);
  assert.equal(data(await f.history(), 200).items[0].received, "0.00");
});

test("T-04 · reenvio mantém um lançamento e os códigos não são compartilhados entre portas", async () => {
  const f = await fixture();
  const body = supply();
  const first = data(await f.register(body), 201);
  assert.deepEqual(data(await f.register(body), 201), first);
  const concurrent = supply();
  const [a, b] = await Promise.all([f.register(concurrent), f.register(concurrent)]);
  assert.deepEqual(data(a, 201), data(b, 201));
  error(await f.withdraw(1, body.client_action_id), 409, "cash_action_reused");
  const withdrawalCode = randomUUID();
  data(await f.withdraw(1, withdrawalCode), 201);
  error(await f.register(supply(50, withdrawalCode)), 409, "cash_action_reused");
  data(await f.close(199), 200);
  assert.deepEqual(data(await f.register(body), 201), first);
  const state = await persisted(f);
  assert.equal(state.requests.length, 3);
  assert.equal(state.entries.length, 3);
});

test("T-05 · o resumo mantém recebimentos e reconhece o saldo temporário", async () => {
  const f = await fixture();
  const summary = async () => data(await f.request("/financial-summary"), 200);
  const now = new Date();
  const day = deriveBusinessDate(now);
  const period = deriveCompetencia(now);
  // Usa o mesmo leitor Prisma e a mesma composição financeira do painel.
  const [{ createPrismaGroupPanelReaders }, { GroupPanelService }] = await Promise.all([
    import("../src/modules/group-panel/group-panel.prisma.js"),
    import("../src/modules/group-panel/group-panel.service.js"),
  ]);
  const reader = createPrismaGroupPanelReaders(h.client, {} as ICoreSaasService);
  const groupId = randomUUID();
  const panel = new GroupPanelService({
    ...reader,
    activeGroupLive: async () => true,
    groupMemberships: async () => [{ groupId, tenantId: f.tenant, validFrom: day, validTo: null }],
    identityMemberships: async () => [{ tenantId: f.tenant, tenantName: "Organização", userId: f.org.userId }],
    managerMarks: async () => [{ groupId, revokedAt: null }],
    modules: async () => ["finance"],
  }, () => now);
  const group = async () => {
    const result = await panel.getSummary({
      authType: "jwt", tenantId: f.tenant, userId: f.org.userId, roles: ["tenant_admin"], email: f.org.email,
    });
    assert.ok(result.consolidated);
    return result.consolidated.finance;
  };
  const initialGroup = await group();
  const original = await summary();
  const saved = data(await f.register(), 201);
  const afterSupply = await summary();
  const suppliedGroup = await group();
  data(await f.reverse(saved.id), 200);
  const afterReverse = await summary();
  const reversedGroup = await group();
  assert.equal(suppliedGroup.receivedThisMonth, initialGroup.receivedThisMonth);
  assert.equal(reversedGroup.receivedThisMonth, initialGroup.receivedThisMonth);
  assert.equal(suppliedGroup.cashBalance, initialGroup.cashBalance + 50);
  assert.equal(reversedGroup.cashBalance, initialGroup.cashBalance);
  for (const current of [afterSupply, afterReverse]) {
    assert.deepEqual(current.settledThisMonth, original.settledThisMonth);
    assert.deepEqual(current.cashFlow, original.cashFlow);
    assert.deepEqual(current.settledByPaymentMethod, original.settledByPaymentMethod);
  }
  assert.equal(afterSupply.cash.totalBalance, original.cash.totalBalance + 50);
  assert.equal(afterReverse.cash.totalBalance, original.cash.totalBalance);
  const projection = data(await f.request(`/reports/cash-flow-projection?from=${day}&to=${day}`), 200);
  assert.equal(projection.totals.confirmedIn, "50.00");
  assert.equal(projection.totals.confirmedOut, "50.00");
  const close = data(await f.request(`/financial-periods/${period}/close`, "POST", {}), 200);
  // B-61: o par lançado e estornado no mesmo mês não soma nos totais; os dois seguem no retrato.
  assert.deepEqual(close.snapshot.entries, { in: { count: 0, sumAmount: 0 }, out: { count: 0, sumAmount: 0 }, net: 0 });
  assert.deepEqual(close.snapshot.material.entries, { in: { count: 1, sumAmount: 50 }, out: { count: 1, sumAmount: 50 }, net: 0 });
});

test("T-07A-02-db: conciliação exige chave de tela e ação na sessão real", async () => {
  const refusals = [
    ["screen:finance.reconciliation", "screen_permission_required"],
    ["financial_entries:update", "permission_required"],
  ] as const;
  for (const [missing, reason] of refusals) {
    const f = await fixture(100, manager.filter((permission) => permission !== missing));
    const saved = data(await f.register(), 201);
    const before = await persisted(f);
    error(await f.request(`/financial-entries/${saved.entry.id}/reconcile`, "PATCH", {
      reconciled: true, expected_reconciled: false, expected_reconciled_at: null,
    }), 403, reason);
    assert.deepEqual(await persisted(f), before, missing);
  }
});

test("T-07A-02-db · Contas, política de Conciliação e Arquivo financeiro na sessão real", async () => {
  const accountRead = "financial_accounts:read";
  const accountsScreen = "screen:finance.accounts";
  const entriesRead = "financial_entries:read";
  const reconciliationScreen = "screen:finance.reconciliation";
  const archiveScreen = "screen:finance.archive";
  const archiveActions = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"];
  const listAccounts = "/financial-accounts";
  const policy = "/financial-entries/reconciliation-policy";
  const archive = ["/legacy-archive/records?screen=finance&source_table=conta_corrente", "/legacy-archive/summary?screen=finance"];

  const onlyAccountAction = await fixture(100, [accountRead]);
  error(await onlyAccountAction.request(listAccounts), 403, "screen_permission_required");
  error(await onlyAccountAction.request(`${listAccounts}/${onlyAccountAction.account.id}`), 403, "screen_permission_required");

  const onlyOtherActions = await fixture(100, [entriesRead, ...archiveActions]);
  for (const path of [policy, ...archive]) {
    error(await onlyOtherActions.request(path), 403, "screen_permission_required");
  }
  assert.equal((await onlyOtherActions.request("/legacy-archive/records?screen=yard&source_table=conta_corrente")).status, 200);

  const onlyScreens = await fixture(100, [accountsScreen, reconciliationScreen, archiveScreen]);
  for (const path of [listAccounts, `${listAccounts}/${onlyScreens.account.id}`, policy, ...archive]) {
    error(await onlyScreens.request(path), 403, "permission_required");
  }

  const authorized = await fixture(100, [accountRead, accountsScreen, entriesRead, reconciliationScreen, archiveScreen, ...archiveActions]);
  for (const path of [listAccounts, `${listAccounts}/${authorized.account.id}`, policy, ...archive]) {
    assert.equal((await authorized.request(path)).status, 200, path);
  }

  for (const [screen, action] of [
    ["screen:finance.receivables", "financial_receivables:read"],
    ["screen:finance.payables", "financial_payables:read"],
    ["screen:finance.statement", entriesRead],
    ["screen:patios.yards", "yard:read"],
  ]) {
    const consumer = await fixture(100, [accountRead, screen, action]);
    assert.equal((await consumer.request(listAccounts)).status, 200, screen);
  }
  const cheques = await fixture(100, [accountRead, "cheques:read"]);
  assert.equal((await cheques.request(listAccounts)).status, 200);
});

test("G-02-db · sessão legada personalizada lista contas de cada tela consumidora", async (t) => {
  const accountRead = "financial_accounts:read";
  const list = "/financial-accounts?limit=100";
  async function deny(f: Awaited<ReturnType<typeof fixture>>, keys: readonly string[]) {
    for (const key of keys) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: f.tenant, user_id: f.org.userId, permission_id: permission.id, effect: "deny",
          reason: "Isolar o acesso à tela de liquidações", created_by: f.org.userId, updated_by: f.org.userId,
        },
      });
    }
  }
  for (const [screen, ...permissions] of [
    ["Contas", "screen:finance.accounts"],
    ["Extrato", "screen:finance.statement", "financial_entries:read"],
    ["Conciliação", "screen:finance.reconciliation", "financial_entries:read"],
    ["Financeiro", "screen:finance.dashboard", "financial_entries:read"],
    ["Cheques", "cheques:read"],
    ["A receber", "screen:finance.receivables", "financial_receivables:read"],
    ["A pagar", "screen:finance.payables", "financial_payables:read"],
    ["Recebidos", "financial_entries:read", "financial_receivables:read"],
    ["Pagos", "financial_entries:read", "financial_payables:read"],
    ["Sem pátio", "financial_titles:update", "financial_entries:update"],
    ["Pátios", "screen:patios.yards", "yard:read"],
    ["Detalhe do pátio", "screen:patios.yardDetail", "yard:read"],
  ]) {
    await t.test(screen, async () => {
      const f = await fixture(100, [accountRead, ...permissions], "legacy_finance");
      if (screen === "Recebidos" || screen === "Pagos") {
        // A derivação pelo módulo também abre o painel e as abas de títulos.
        // Isole o predicado da tela de liquidações no perfil personalizado.
        await deny(f, ["screen:finance.dashboard", "screen:finance.receivables", "screen:finance.payables"]);
      }
      const response = await f.request(list);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body.items.map((item: { id: string }) => item.id), [f.account.id]);
    });
  }
  await t.test("sem tela consumidora", async () => {
    const f = await fixture(100, [accountRead], "legacy_finance");
    error(await f.request(list), 403, "screen_permission_required");
  });
  await t.test("leitura geral não reabre os lados negados individualmente", async () => {
    const f = await fixture(100, [accountRead, "financial_entries:read", "financial_titles:read"], "legacy_finance");
    await deny(f, ["screen:finance.dashboard", "financial_receivables:read", "financial_payables:read"]);
    error(await f.request(list), 403, "screen_permission_required");
  });
  await t.test("Sem pátio exige leitura de contas", async () => {
    const f = await fixture(100, ["financial_titles:update", "financial_entries:update"], "legacy_finance");
    error(await f.request(list), 403, "permission_required");
  });
  await t.test("Sem pátio exige alcance da organização inteira", async () => {
    const f = await fixture(100, [accountRead, "financial_titles:update", "financial_entries:update"], "legacy_finance");
    await h.admin.userAccessScope.updateMany({
      where: { tenant_id: f.tenant, user_id: f.org.userId },
      data: { scope_type: "YARD", yard_id: f.yard.id },
    });
    error(await f.request(list), 403, "area_needs_whole_company");
  });
});

test("T-06 · conciliação impede estorno sem mudar estado e desconciliação permite uma contrapartida", async () => {
  const f = await fixture();
  const saved = data(await f.register(), 201);
  const path = `/financial-entries/${saved.entry.id}/reconcile`;
  const mark = data(await f.request(path, "PATCH", { reconciled: true, expected_reconciled: false, expected_reconciled_at: null }), 200);
  const original = await persisted(f);
  const originalDetail = data(await f.detail(), 200);
  error(await f.reverse(saved.id, { reason: "" }), 422, "cash_in_reason_invalid");
  error(await f.reverse(saved.id), 422, "entry_reconciled");
  assert.deepEqual(await persisted(f), original);
  assert.deepEqual(data(await f.detail(), 200), originalDetail);
  data(await f.request(path, "PATCH", { reconciled: false, expected_reconciled: true, expected_reconciled_at: mark.reconciledAt }), 200);
  const results = await Promise.all([f.reverse(saved.id), f.reverse(saved.id)]);
  const success = results.find((result) => result.status === 200);
  const duplicate = results.find((result) => result.status === 409);
  assert.ok(success && duplicate, JSON.stringify(results));
  error(duplicate, 409, "already_reversed");
  const reversed = data(success, 200);
  error(await f.reverse(saved.id), 409, "already_reversed");
  assert.equal(data(await f.detail(), 200).expected, "100.00");
  const state = await persisted(f);
  assert.equal(state.requests[0].status, "cancelled");
  assert.equal(state.entries.length, 2);
  const counter = state.entries.find((entry) => entry.id === reversed.counterEntryId);
  assert.equal(counter?.cash_session_id, f.session.id);
  assert.equal(counter?.direction, "out");
  assert.equal(counter?.reversal_of, saved.entry.id);
  assert.equal(state.audit.filter((row) => row.action === "cash_in.reversed").length, 1);
});

test("T-07 · gaveta insuficiente recusa estorno sem efeitos", async () => {
  const f = await fixture(0);
  const saved = data(await f.register(), 201);
  data(await f.withdraw(30), 201);
  const original = await persisted(f);
  error(await f.reverse(saved.id), 409, "cash_drawer_insufficient");
  assert.deepEqual(await persisted(f), original);
  assert.equal(data(await f.detail(), 200).expected, "20.00");

  const concurrent = await fixture(0);
  const second = data(await concurrent.register(), 201);
  const outcomes = await Promise.all([concurrent.withdraw(30), concurrent.reverse(second.id)]);
  assert.equal(outcomes.filter((outcome) => [200, 201].includes(outcome.status)).length, 1, JSON.stringify(outcomes));
  assert.ok(Number(data(await concurrent.detail(), 200).expected) >= 0);
});

test("T-08 · caixa fechado conserva o fechamento e recusa novas escritas", async () => {
  const f = await fixture();
  const saved = data(await f.register(), 201);
  data(await f.request(`/financial-entries/${saved.entry.id}/reconcile`, "PATCH", {
    reconciled: true, expected_reconciled: false, expected_reconciled_at: null,
  }), 200);
  data(await f.close(150), 200);
  data(await f.request(`/financial-periods/${deriveCompetencia(new Date())}/close`, "POST", {}), 200);
  const original = await persisted(f);
  error(await f.register(), 409, "cash_session_closed");
  error(await f.reverse(saved.id), 409, "cash_session_closed");
  assert.deepEqual(await persisted(f), original);
});

test("T-09 · estorno de outra pessoa exige a permissão de aprovação", async () => {
  const f = await fixture();
  const operator = await f.other([f.yard.id]);
  const denied = await f.other([f.yard.id], "charging:cash_out");
  const saved = data(await f.register(), 201);
  const forbidden = await f.register(supply(), denied);
  error(forbidden, 403, "permission_required");
  assert.match((forbidden.body.error as { message?: string } | undefined)?.message ?? "", /charging:cash_out/);
  error(await f.reverse(saved.id, { reason: "Corrigir valor" }, operator), 403, "cash_in_reverse_forbidden");
  const foreign = await fixture();
  const foreignSupply = data(await foreign.register(), 201);
  const state = await persisted(f);
  const otherYard = await h.admin.yard.create({ data: { tenant_id: f.tenant, branch_id: await insertFilialSql(h.admin, f.tenant), name: "Outro pátio", address: "Endereço" } });
  const unseen = await f.other([otherYard.id]);
  error(await f.register(supply(), undefined, foreign.session.id), 404, "cash_session_not_found");
  error(await f.reverse(foreignSupply.id), 404, "cash_in_not_found");
  error(await f.register(supply(), unseen), 404, "cash_session_not_found");
  error(await f.reverse(saved.id, { reason: "Corrigir valor" }, unseen), 404, "cash_in_not_found");
  assert.deepEqual(await persisted(f), state);
  const fromOperator = data(await f.register(supply(), operator), 201);
  const lookup = (rows: Array<{ cashIn?: { id: string; canReverse: boolean } }>, id: string) =>
    rows.find((row) => row.cashIn?.id === id)?.cashIn?.canReverse;
  assert.equal(lookup(data(await f.movements("", operator), 200).items, saved.id), false);
  assert.equal(lookup(data(await f.detail(denied), 200).receipts, fromOperator.id), false);
  assert.equal(lookup(data(await f.detail(), 200).receipts, fromOperator.id), true);
  data(await f.reverse(fromOperator.id), 200);
});

test("T-10 · entrada não consome limite ou aparece em portas de saída", async () => {
  const f = await fixture();
  const root = "/yard-cash-sessions";
  data(await f.request(`${root}/cash-out-limit`, "PATCH", { limit_cents: 5000 }), 200);
  const saved = data(await f.register(supply(200)), 201);
  const receipt = await h.admin.attachment.create({ data: {
    tenant_id: f.tenant, entity_type: "financial_cash_session", entity_id: f.session.id,
    file_url: "fixture", metadata: {}, uploaded_by: f.org.userId,
  } });
  const expense = data(await f.request(`${root}/${f.session.id}/cash-outs`, "POST", {
    kind: "expense", amount: 40, client_action_id: randomUUID(), destination: "Fornecedor",
    description: "Material", receipt: receipt.id,
  }), 201);
  const pending = data(await f.withdraw(20), 202);
  assert.deepEqual(data(await f.request(`${root}/cash-outs/pending`), 200).items.map((row: { id: string }) => row.id), [pending.id]);
  for (const operation of ["approve", "reject", "reverse"]) {
    const reply = await f.request(`${root}/cash-outs/${saved.id}/${operation}`, "POST", operation === "approve" ? {} : { reason: "Corrigir valor" });
    error(reply, 404, "cash_out_not_found");
  }
  error(await f.reverse(expense.id), 404, "cash_in_not_found");
  const [{ PrismaCashOutPaymentUow }, { RlsPrismaAttachmentRepository }] = await Promise.all([
    import("../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js"),
    import("../src/modules/attachments/attachment-prisma.repository.js"),
  ]);
  const tx = new PrismaCashOutPaymentUow(h.client);
  await tx.run(f.tenant, async (ctx) => {
    assert.equal(await ctx.receiptForReview(f.tenant, f.session.id, f.org.userId, receipt.id, expense.id), true);
    assert.equal(await ctx.receiptForReview(f.tenant, f.session.id, f.org.userId, receipt.id, saved.id), false);
    assert.equal(await ctx.receiptAvailable(f.tenant, f.session.id, f.org.userId, receipt.id), false);
  });
  await assert.rejects(new RlsPrismaAttachmentRepository(h.client).requestPurge(f.tenant, receipt.id), {
    reason: "attachment_retained_by_cash_out",
  });
  const rows = data(await f.detail(), 200).receipts;
  assert.equal(rows.find((row: { cashOutRequestId?: string }) => row.cashOutRequestId === expense.id)?.cashOutReceiptId, receipt.id);
});

test("T-11 · os dois leitores apresentam entrada, conciliação e estorno", async () => {
  const f = await fixture();
  const saved = data(await f.register(), 201);
  const path = `/financial-entries/${saved.entry.id}/reconcile`;
  const reason = "Este lançamento já foi conferido com o banco. Desfaça a conciliação antes de estornar.";
  const lists = async () => [data(await f.movements(), 200).items, data(await f.detail(), 200).receipts];
  const original = {
    id: saved.id, reason: "Troco para o dia", broughtBy: "Pessoa Exemplo", registeredBy: f.author.name,
    reversed: false, reversal: false, canReverse: true,
  };
  for (const [row] of await lists()) assert.deepEqual(row.cashIn, original);
  const marked = data(await f.request(path, "PATCH", { reconciled: true, expected_reconciled: false, expected_reconciled_at: null }), 200);
  for (const [row] of await lists()) assert.deepEqual(row.cashIn, { ...original, canReverse: false, reverseUnavailableReason: reason });
  data(await f.request(path, "PATCH", { reconciled: false, expected_reconciled: true, expected_reconciled_at: marked.reconciledAt }), 200);
  for (const [row] of await lists()) assert.deepEqual(row.cashIn, original);
  data(await f.reverse(saved.id), 200);
  for (const rows of await lists()) {
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.cashIn.id, saved.id);
      assert.equal(row.cashIn.reversed, true);
      assert.equal(row.cashIn.canReverse, false);
      for (const key of ["cashOutRequestId", "cashOutKind", "destination"]) assert.ok(!(key in row));
    }
    assert.deepEqual(rows.map((row: { cashIn: { reversal: boolean } }) => row.cashIn.reversal).sort(), [false, true]);
  }
  assert.deepEqual(data(await f.movements("?search=XYZ1234"), 200).items, []);
});

test("T-12 · o Financeiro não exclui nem estorna a entrada avulsa", async () => {
  const f = await fixture();
  const saved = data(await f.register(), 201);
  const path = `/financial-entries/${saved.entry.id}`;
  const original = await persisted(f);
  error(await f.request(path, "DELETE"), 409, "cash_out_entry_immutable");
  error(await f.request(`${path}/reverse`, "POST", { reason: "Corrigir valor" }), 409, "cash_out_reverse_use_cashier");
  assert.deepEqual(await persisted(f), original);
});
