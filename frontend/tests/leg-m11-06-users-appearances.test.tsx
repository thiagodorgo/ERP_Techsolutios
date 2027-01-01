import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { APPEARANCE_SCREENS, READY_SCREENS } from "../src/modules/appearance/appearance.registry";
import type { AccessView, SessionView } from "../src/modules/sessions/sessions.types";
import {
  UsersAnalyticsB,
  UsersCompositionA,
  UsersFilterChips,
  UsersHealthC,
  UsersKpisA,
  UsersKpisB,
  UsersMatrixC,
} from "../src/modules/users/components/UsersAccessPanels";
import { roleLabel, USER_ROLE_OPTIONS, USER_REASON_FEEDBACK, validateUser } from "../src/modules/users/users.adapter";
import {
  attentionSignals,
  buildRoleModuleMatrix,
  buildUsersAccessModel,
  joinUserAccess,
  matchesUserSearch,
  resolveUserFilter,
  userModuleLevel,
} from "../src/modules/users/users.appearance";
import type { RoleDefinition, User } from "../src/modules/users/users.types";

// B-LEG-M11-06 — conserto do VOLTA visual do PR #714 (V1–V8). Cada teste fica vermelho no head anterior ao conserto
// (5379488bc/6d086d36a): lá não existiam a junção com os acessos, o filtro nomeado, a matriz, "Suporte" nem
// "Perfis de acesso", e os blocos da B/C não filtravam.

// 03/12/2026 12:00 em São Paulo (15:00 UTC).
const NOW = new Date("2026-12-03T15:00:00.000Z");

function user(partial: Partial<User> & Pick<User, "id" | "name" | "email">): User {
  return { roles: ["field_technician"], branchIds: [], status: "active", createdAt: "2026-01-10T13:00:00.000Z", ...partial };
}

const USERS: readonly User[] = [
  user({ id: "u-hoje", name: "Ana Hoje", email: "ana@exemplo.invalid", roles: ["manager", "finance"] }),
  user({ id: "u-semana", name: "Bruno Semana", email: "bruno@exemplo.invalid" }),
  user({ id: "u-admin", name: "Carla Admin", email: "carla@exemplo.invalid", roles: ["tenant_admin"] }),
  user({ id: "u-nunca", name: "Davi Nunca", email: "davi@exemplo.invalid", createdAt: "2026-11-20T13:00:00.000Z" }),
  user({ id: "u-novo", name: "Eva Nova", email: "eva@exemplo.invalid", createdAt: "2026-12-01T13:00:00.000Z" }),
  user({ id: "u-inativo", name: "Fábio Inativo", email: "fabio@exemplo.invalid", roles: ["support"], status: "inactive" }),
];

const ACCESSES: readonly AccessView[] = [
  { userLabel: "ANA@exemplo.invalid", lastAccessAt: "2026-12-03T11:05:00.000Z" },
  { userLabel: "bruno@exemplo.invalid", lastAccessAt: "2026-11-29T10:00:00.000Z" },
  { userLabel: "carla@exemplo.invalid", lastAccessAt: "2026-09-01T10:00:00.000Z" },
  { userLabel: "fabio@exemplo.invalid", lastAccessAt: "2026-11-25T10:00:00.000Z" },
];

const SESSIONS: readonly SessionView[] = [
  { id: "s1", userLabel: "ana@exemplo.invalid", loginAt: "2026-12-03T11:05:00.000Z", lastActivityAt: "2026-12-03T14:50:00.000Z", deviceLabel: "Chrome · Windows", status: "active" },
  { id: "s2", userLabel: "fabio@exemplo.invalid", loginAt: "2026-11-25T10:00:00.000Z", lastActivityAt: "2026-11-25T10:10:00.000Z", deviceLabel: "Chrome · Android", status: "active" },
];

const KNOWN = { accesses: ACCESSES, sessions: SESSIONS };
const UNKNOWN = { accesses: null, sessions: null };

test("Rótulos distintos mantêm busca textual e filtros pela chave do perfil", () => {
  const names = {
    finance: "Financeiro · geral", legacy_finance: "Financeiro · pátio",
    viewer: "Visualizador", auditor: "Auditor",
    operator: "Operador Logístico", technician: "Operador Logístico · básico",
  };
  const rows = joinUserAccess(Object.keys(names).map((role, i) => user({
    id: role, name: `Pessoa ${i}`, email: `pessoa${i}@example.invalid`, roles: [role],
  })), UNKNOWN, NOW);
  for (const [role, label] of Object.entries(names)) {
    const row = rows.find((item) => item.user.id === role)!;
    assert.equal(matchesUserSearch(row, label), true, label);
    const filter = resolveUserFilter(`perfil:${role}`, NOW);
    assert.ok(filter);
    assert.equal(filter.label, `Perfil: ${label}`);
    assert.deepEqual(rows.filter(filter.test).map((item) => item.user.id), [role]);
  }
  assert.deepEqual(rows.filter((row) => matchesUserSearch(row, "financeiro")).map((row) => row.user.id), ["finance", "legacy_finance"]);
  assert.deepEqual(rows.filter((row) => matchesUserSearch(row, "básico")).map((row) => row.user.id), ["technician"]);
  assert.deepEqual(rows.filter((row) => matchesUserSearch(row, "visualizador")).map((row) => row.user.id), ["viewer"]);
});

test("B-LEG-M11-06: Usuários mantém a visão analítica fora do seletor pessoal", () => {
  const screen = APPEARANCE_SCREENS.find((candidate) => candidate.key === "usuarios");
  assert.equal(screen, undefined);
  assert.equal(READY_SCREENS.usuarios, "B");
});

test("B-LEG-M11-06 (V1–V3): último acesso e sessões juntados pelo e-mail; recência por dia de São Paulo", () => {
  const rows = joinUserAccess(USERS, KNOWN, NOW);
  const byId = new Map(rows.map((row) => [row.user.id, row]));
  assert.equal(byId.get("u-hoje")?.recency, "hoje");
  assert.equal(byId.get("u-semana")?.recency, "7d");
  assert.equal(byId.get("u-admin")?.recency, "dormente");
  assert.equal(byId.get("u-nunca")?.recency, "nunca");
  assert.equal(byId.get("u-inativo")?.recency, "inativo");
  assert.equal(byId.get("u-hoje")?.sessions?.length, 1);
  assert.equal(byId.get("u-inativo")?.sessions?.length, 1);
});

test("B-LEG-M11-06: sem o histórico de acessos ninguém vira 'nunca acessou' — o número sai nulo", () => {
  const rows = joinUserAccess(USERS, UNKNOWN, NOW);
  assert.ok(rows.filter((row) => row.user.status === "active").every((row) => row.recency === "desconhecido"));
  const model = buildUsersAccessModel(rows, UNKNOWN, NOW);
  assert.equal(model.never, null);
  assert.equal(model.today, null);
  assert.equal(model.openSessions, null);
  assert.equal(model.total, 6);
});

test("B-LEG-M11-06 (V1/V2/V3): contagens reais das três aparências", () => {
  const rows = joinUserAccess(USERS, KNOWN, NOW);
  const model = buildUsersAccessModel(rows, KNOWN, NOW);
  assert.equal(model.total, 6);
  assert.equal(model.active, 5);
  assert.equal(model.inactive, 1);
  assert.equal(model.today, 1);
  assert.equal(model.last7Days, 2);
  assert.equal(model.dormant, 1);
  assert.equal(model.never, 2);
  assert.equal(model.neverOver7Days, 1);
  assert.equal(model.adminDormant, 1);
  assert.equal(model.openSessions, 2);
  assert.equal(model.inactiveWithSession, 1);
  assert.equal(model.multipleProfiles, 1);
  assert.deepEqual(model.recency.map((item) => [item.key, item.count]), [["hoje", 1], ["7d", 1], ["30d", 0], ["dormente", 1], ["nunca", 2], ["inativo", 1]]);
  assert.equal(model.months.length, 12);
  assert.equal(model.months.at(-1)?.count, 1);
  const signals = attentionSignals(rows.find((row) => row.user.id === "u-admin")!, NOW).map((signal) => signal.label);
  assert.ok(signals.some((label) => /^Acesso total sem uso há \d+ dias$/.test(label)));
});

test("B-LEG-M11-06 (V5): o filtro tem NOME e cada bloco filtra a lista", () => {
  const rows = joinUserAccess(USERS, KNOWN, NOW);
  const cases: [string, string, string[]][] = [
    ["ativos", "Situação: Ativos", ["u-hoje", "u-semana", "u-admin", "u-nunca", "u-novo"]],
    ["inativos", "Situação: Inativos", ["u-inativo"]],
    ["nunca", "Último acesso: nunca acessaram", ["u-nunca", "u-novo"]],
    ["sem-primeiro", "Cadastrados há 7 dias ou mais sem primeiro acesso", ["u-nunca"]],
    ["admin-dormente", "Acesso total sem uso há mais de 30 dias", ["u-admin"]],
    ["inativo-sessao", "Inativos com sessão aberta", ["u-inativo"]],
    ["multi", "Com mais de um perfil", ["u-hoje"]],
    ["perfil:support", "Perfil: Suporte", ["u-inativo"]],
    ["rec:7d", "Último acesso: 1 a 7 dias", ["u-semana"]],
    ["mes:2026-12", "Cadastrados em dez/26", ["u-novo"]],
  ];
  for (const [key, label, ids] of cases) {
    const filter = resolveUserFilter(key, NOW);
    assert.ok(filter, key);
    assert.equal(filter.label, label);
    assert.deepEqual(rows.filter(filter.test).map((row) => row.user.id), ids, key);
  }
  assert.equal(resolveUserFilter(null, NOW), null);
});

test("B-LEG-M11-06 (V3): matriz perfil × módulo sai das permissões reais de cada perfil", () => {
  const definitions: RoleDefinition[] = [
    { role: "tenant_admin", permissions: ["work_orders:read", "work_orders:create", "audit.read", "users.read", "users.manage"] },
    { role: "manager", permissions: ["work_orders:read", "work_orders:create", "audit.read", "users.read"] },
    { role: "auditor", permissions: ["work_orders:read", "audit.read", "users.read"] },
    { role: "legacy_consultation", permissions: ["work_orders:read"] },
  ];
  const matrix = buildRoleModuleMatrix(definitions);
  // VOLTA A1 — perfil da organização fora dos nove do formulário ENTRA na matriz (antes era descartado e virava "sem acesso").
  assert.equal(matrix.has("legacy_consultation"), true);
  assert.equal(matrix.get("legacy_consultation")?.os, "consulta");
  assert.equal(matrix.get("tenant_admin")?.os, "total");
  assert.equal(matrix.get("tenant_admin")?.auditoria, "consulta");
  assert.equal(matrix.get("tenant_admin")?.usuarios, "total");
  assert.equal(matrix.get("manager")?.usuarios, "consulta");
  assert.equal(matrix.get("auditor")?.os, "consulta");
  assert.equal(matrix.get("auditor")?.financeiro, "nenhum");
  assert.equal(userModuleLevel(USERS[0], "os", matrix), "total");
  const rows = joinUserAccess(USERS, KNOWN, NOW);
  const mod = resolveUserFilter("mod:usuarios", NOW, matrix);
  assert.equal(mod?.label, "Quem altera Usuários");
  assert.deepEqual(rows.filter(mod!.test).map((row) => row.user.id), ["u-admin"]);
  assert.equal(resolveUserFilter("mx:auditor:os", NOW, matrix)?.label, "Auditor · Ordens de serviço: consulta");
});

test("B-LEG-M11-06 (V5): a faixa nomeia o filtro e sai com um clique", () => {
  const html = renderToString(<UsersFilterChips chips={[{ id: "alvo", label: "Situação: Ativos", onClear: () => undefined }]} />);
  assert.match(html, /Filtro: Situação: Ativos/);
  assert.match(html, /aria-label="Remover o filtro Situação: Ativos"/);
  assert.doesNotMatch(html, /Filtro aplicado à lista/);
});

function panelProps(sources: typeof KNOWN | typeof UNKNOWN) {
  const rows = joinUserAccess(USERS, sources, NOW);
  return { model: buildUsersAccessModel(rows, sources, NOW), alvo: null, onAlvo: () => undefined, accessNote: "seu perfil não vê o histórico de acessos", sessionsNote: "seu perfil não vê as sessões" };
}

const buttonCount = (html: string, pattern: RegExp) => (html.match(pattern) ?? []).length;

test("B-LEG-M11-06 (V1/V4/V6): opção A — 5 indicadores clicáveis, composição por perfil e por último acesso", () => {
  const props = panelProps(KNOWN);
  const kpis = renderToString(<UsersKpisA {...props} tenantHint="na organização Exemplo" />);
  assert.equal(buttonCount(kpis, /class="pat-kpi pat-kpi--clickable"/g), 5);
  assert.match(kpis, /Usuários cadastrados/);
  assert.doesNotMatch(kpis, /Usuários com acesso/);
  assert.match(kpis, /Nunca acessaram/);
  assert.match(kpis, /1 há 7\+ dias/);
  assert.match(kpis, /1 com sessão aberta/);
  const comp = renderToString(<UsersCompositionA {...props} />);
  assert.match(comp, /Perfis de acesso/);
  assert.match(comp, /Último acesso/);
  assert.match(comp, /aria-label="Suporte: 1 — filtrar a lista"/);
  assert.match(comp, /aria-label="Nunca acessou: 2 — filtrar a lista"/);
});

test("B-LEG-M11-06 (V2/V4/V7): opção B — KPIs de acesso, painéis clicáveis, sem convites", () => {
  const props = panelProps(KNOWN);
  const kpis = renderToString(<UsersKpisB {...props} />);
  for (const label of ["Acessaram hoje", "Ativos nos últimos 7 dias", "Sem acesso há 30+ dias", "Nunca acessaram", "Sessões abertas agora"]) assert.match(kpis, new RegExp(label.replace("+", "\\+")));
  assert.equal(buttonCount(kpis, /class="pat-kpi pat-kpi--clickable"/g), 5);
  const panels = renderToString(<UsersAnalyticsB {...props} />);
  for (const title of ["Perfis de acesso", "Último acesso", "Cadastros por mês", "Higiene do acesso"]) assert.match(panels, new RegExp(title));
  assert.doesNotMatch(panels, /Convites pendentes|Movimento|Entradas por dia/);
  // Combinação de perfis: só a contagem. O alerta espera a decisão do dono (P-CONFIG-USUARIO-ALERTA-PERFIS).
  const combination = panels.match(/<button[^>]*aria-label="Com mais de um perfil: 1 — filtrar a lista"[^>]*>/)?.[0] ?? "";
  assert.ok(combination, "a contagem existe e filtra a lista");
  assert.doesNotMatch(combination, /users-hygiene--/);
  assert.doesNotMatch(panels, /confira se é intencional/);
  assert.ok(buttonCount(panels, /aria-pressed="false"/g) >= 15);
  // Sem a permissão das sessões, o número não vira zero: sai travado com o motivo.
  const locked = renderToString(<UsersKpisB {...panelProps(UNKNOWN)} />);
  assert.match(locked, /seu perfil não vê as sessões/);
  assert.equal(buttonCount(locked, /class="pat-kpi pat-kpi--clickable"/g), 0);
});

test("B-LEG-M11-06 (V3/V4): opção C — lista do que revisar clicável, matriz clicável, sem pontuação inventada", () => {
  const props = panelProps(KNOWN);
  const health = renderToString(<UsersHealthC {...props} />);
  assert.equal(buttonCount(health, /class="users-check"/g), 5);
  assert.match(health, /Inativos com sessão aberta/);
  assert.doesNotMatch(health, /de 100|pontua[çc][ãa]o|duas etapas|tentativas|convite/i);
  const matrix = buildRoleModuleMatrix([{ role: "tenant_admin", permissions: ["users.read", "users.manage"] }, { role: "manager", permissions: ["users.read"] }]);
  const html = renderToString(<UsersMatrixC model={props.model} matrix={matrix} state="ok" alvo={null} onAlvo={() => undefined} />);
  assert.match(html, /Quem pode o quê/);
  assert.match(html, /aria-label="Quem altera Usuários — filtrar a lista"/);
  assert.match(html, /Administrador em Usuários: Total/);
  assert.match(html, /Gestor Operacional em Usuários: Consulta/);
  const forbidden = renderToString(<UsersMatrixC model={props.model} matrix={new Map()} state="forbidden" alvo={null} onAlvo={() => undefined} />);
  assert.match(forbidden, /Acesso não permitido\./);
});

test("B-LEG-M11-06 (V6/V8): Suporte, Perfis de acesso e os nove perfis atribuíveis", () => {
  assert.equal(roleLabel("support"), "Suporte");
  assert.equal(USER_ROLE_OPTIONS.length, 9);
  assert.ok(USER_ROLE_OPTIONS.some((option) => option.value === "field_technician" && option.label === "Técnico de Campo"));
  assert.ok(USER_ROLE_OPTIONS.some((option) => option.value === "inventory" && option.label === "Estoque"));
  assert.ok(USER_ROLE_OPTIONS.some((option) => option.value === "support" && option.label === "Suporte"));
  assert.ok(USER_ROLE_OPTIONS.every((option) => !["platform_admin", "super_admin"].includes(option.value)));
  assert.deepEqual(validateUser({ name: "X", email: "x@exemplo.invalid", cpf: "11144477735", roles: [] }).map((error) => error.message), ["Selecione ao menos um perfil de acesso."]);
  assert.match(USER_REASON_FEEDBACK.invalid_role.message, /Perfil de acesso inválido/);
});
