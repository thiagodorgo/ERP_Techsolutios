import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// O catálogo REAL do servidor entra só no teste (nunca no bundle): é ele que diz quais perfis existem.
import { listRoleDefinitions, PLATFORM_ROLES, TENANT_ASSIGNABLE_ROLES } from "../../src/modules/core-saas/permissions/catalog";
import { UsersKpisA, UsersMatrixC } from "../src/modules/users/components/UsersAccessPanels";
import { roleLabel, USER_ROLE_OPTIONS } from "../src/modules/users/users.adapter";
import {
  ACCESS_MODULES,
  buildRoleModuleMatrix,
  buildUsersAccessModel,
  explainUserAccess,
  joinUserAccess,
  userModuleLevel,
} from "../src/modules/users/users.appearance";
import { initialUsersState, nextUsersState } from "../src/modules/users/users.state";
import type { RoleDefinition, User, UsersData } from "../src/modules/users/users.types";

// B-LEG-M11-06 — VOLTA do PR #714 (conf-pr714-seg-1-90; estudo estudo-falha-pr714-2). Cada teste fica vermelho no head
// julgado 72e0f9132:
//   A1 — a matriz recortava aos nove perfis do formulário e o perfil sem definição virava "nenhum" (ficha dizia "sem
//        acesso" para technician, viewer e os perfis fixos do sistema antigo, que o servidor concede);
//   A2 — não havia estado "dados desatualizados" (o reducer é novo);
//   A4 — na aparência A o indicador "Nunca acessaram" sem histórico continuava filtrando (a lista ia a vazia).

const NOW = new Date("2026-12-03T15:00:00.000Z");
const REAL = listRoleDefinitions() as unknown as RoleDefinition[];
const REAL_MATRIX = buildRoleModuleMatrix(REAL);

function user(partial: Partial<User> & Pick<User, "id">): User {
  return { name: `Usuário ${partial.id}`, email: `${partial.id}@exemplo.invalid`, roles: [], branchIds: [], status: "active", createdAt: "2026-01-10T13:00:00.000Z", ...partial };
}

test("A1: a matriz preserva TODO perfil da organização que o catálogo real do servidor devolve", () => {
  const missing = TENANT_ASSIGNABLE_ROLES.filter((role) => !REAL_MATRIX.has(role));
  assert.deepEqual(missing, [], "perfis atribuíveis fora da matriz");
  assert.ok(TENANT_ASSIGNABLE_ROLES.length > USER_ROLE_OPTIONS.length, "o catálogo real tem mais perfis que o formulário");
  // Nenhum perfil de plataforma entra na matriz da organização (nem no denominador do "Total").
  for (const role of PLATFORM_ROLES) assert.equal(REAL_MATRIX.has(role), false, role);
});

test("A1: technician, viewer e os perfis fixos do sistema antigo explicam o acesso que o servidor concede", () => {
  const permsOf = (role: string) => REAL.find((definition) => definition.role === role)?.permissions ?? [];
  for (const role of ["technician", "viewer", "legacy_consultation", "legacy_unit_manager", "legacy_complement_manage_users"]) {
    assert.ok(permsOf(role).length > 0, `${role} tem permissões no servidor`);
    const access = explainUserAccess(user({ id: role, roles: [role] }), REAL_MATRIX, REAL);
    assert.equal(access.knownRoles, 1, role);
    assert.deepEqual(access.unknownRoles, [], role);
    const explained = access.changes.length + access.reads.length + access.otherPermissions;
    assert.ok(explained > 0, `${role}: a ficha não pode dizer que não há acesso`);
  }
  // A permissão de gestão de usuários do complemento aparece no módulo Usuários.
  assert.notEqual(REAL_MATRIX.get("legacy_complement_manage_users")?.usuarios, "nenhum");
  assert.ok(explainUserAccess(user({ id: "c", roles: ["legacy_complement_manage_users"] }), REAL_MATRIX, REAL).changes.includes("Usuários"));
  // O gestor de unidade altera Pátios pelo catálogo real.
  assert.equal(userModuleLevel(user({ id: "g", roles: ["legacy_unit_manager"] }), "patios", REAL_MATRIX) !== "nenhum", true);
});

test("A1: perfil sem definição não vira 'sem acesso' — é indisponível; o conhecido continua explicado", () => {
  const matrix = buildRoleModuleMatrix([{ role: "manager", permissions: ["work_orders:read", "work_orders:create"] }]);
  const onlyUnknown = user({ id: "x", roles: ["perfil_que_nao_veio"] });
  assert.equal(userModuleLevel(onlyUnknown, "os", matrix), null);
  const explained = explainUserAccess(onlyUnknown, matrix, []);
  assert.deepEqual(explained.unknownRoles, ["perfil_que_nao_veio"]);
  assert.equal(explained.knownRoles, 0);
  const mixed = user({ id: "y", roles: ["manager", "perfil_que_nao_veio"] });
  assert.equal(userModuleLevel(mixed, "os", matrix), "total");
  assert.equal(userModuleLevel(mixed, "financeiro", matrix), null, "nenhum conhecido + um desconhecido = indisponível");
  const mixedExplained = explainUserAccess(mixed, matrix, []);
  assert.deepEqual(mixedExplained.changes, ["Ordens de serviço"]);
  assert.deepEqual(mixedExplained.unknownRoles, ["perfil_que_nao_veio"]);
  // Usuário com perfil conhecido e sem acesso a um módulo continua "nenhum" (dado conhecido).
  assert.equal(userModuleLevel(user({ id: "z", roles: ["manager"] }), "financeiro", matrix), "nenhum");
});

test("A1: perfil de plataforma é explicado à parte e não é opção do formulário", () => {
  const access = explainUserAccess(user({ id: "p", roles: ["super_admin"] }), REAL_MATRIX, REAL);
  assert.deepEqual(access.platformRoles, ["super_admin"]);
  assert.deepEqual(access.unknownRoles, []);
  assert.equal(access.knownRoles, 0);
  assert.ok(USER_ROLE_OPTIONS.every((option) => !PLATFORM_ROLES.includes(option.value as (typeof PLATFORM_ROLES)[number])));
});

test("A1 (§3): todo perfil da organização do catálogo real tem rótulo de negócio, nunca a chave técnica", () => {
  for (const role of TENANT_ASSIGNABLE_ROLES) {
    const label = roleLabel(role);
    assert.notEqual(label, role, role);
    assert.doesNotMatch(label, /_/, `${role} → ${label}`);
  }
});

test("A1: a matriz da aparência C mostra os perfis fora dos nove e explica os que ficam fora dela", () => {
  const users = [
    user({ id: "u1", roles: ["legacy_unit_manager"] }),
    user({ id: "u2", roles: ["viewer"] }),
    user({ id: "u3", roles: ["super_admin"] }),
    user({ id: "u4", roles: ["perfil_que_nao_veio"] }),
  ];
  const sources = { accesses: null, sessions: null };
  const model = buildUsersAccessModel(joinUserAccess(users, sources, NOW), sources, NOW);
  const html = renderToString(<UsersMatrixC model={model} matrix={REAL_MATRIX} state="ok" alvo={null} onAlvo={() => undefined} />);
  assert.match(html, /aria-label="Gestor de unidade: 1 usuários — filtrar a lista"/);
  assert.match(html, /Gestor de unidade em Pátios: (Total|Altera|Consulta)/);
  assert.match(html, /perfil de plataforma, fora da definição dos perfis da organização/);
  assert.match(html, /Perfil sem definição \(1\): definição indisponível/);
  assert.doesNotMatch(html, /perfil_que_nao_veio/, "a chave técnica não chega à tela (VOLTA visual V1, §3)");
  // Cada módulo da matriz tem cabeçalho clicável.
  for (const module of ACCESS_MODULES) assert.match(html, new RegExp(`aria-label="Quem altera ${module.label} — filtrar a lista"`));
});

// ── A4 ──────────────────────────────────────────────────────────────────────────
type KpiElement = React.ReactElement<{ label?: string; onClick?: () => void }>;
function kpiChildren(element: React.ReactElement): KpiElement[] {
  return React.Children.toArray((element.props as { children?: React.ReactNode }).children) as KpiElement[];
}

function kpisA(sources: { accesses: { userLabel: string; lastAccessAt: string }[] | null; sessions: null }, users: User[]) {
  const rows = joinUserAccess(users, sources, NOW);
  const model = buildUsersAccessModel(rows, sources, NOW);
  let selected: string | null | undefined;
  const props = { model, alvo: null, onAlvo: (key: string | null) => (selected = key), accessNote: "seu perfil não vê o histórico de acessos", sessionsNote: "x", tenantHint: "h" };
  return { props, rows, model, selected: () => selected, element: UsersKpisA(props) as React.ReactElement };
}

test("A4: sem o histórico de acessos, 'Nunca acessaram' sai travado na A e não filtra; os outros quatro seguem", () => {
  const { props, element } = kpisA({ accesses: null, sessions: null }, [user({ id: "u1", roles: ["manager"] })]);
  const never = kpiChildren(element).find((child) => child.props.label === "Nunca acessaram");
  assert.ok(never, "bloco presente");
  assert.equal(never.props.onClick, undefined, "bloco travado não tem ação");
  const html = renderToString(<UsersKpisA {...props} />);
  assert.equal((html.match(/class="pat-kpi pat-kpi--clickable"/g) ?? []).length, 4);
  assert.match(html, /seu perfil não vê o histórico de acessos/);
});

test("A4: zero conhecido e valor positivo continuam filtrando", () => {
  const zero = kpisA({ accesses: [{ userLabel: "u1@exemplo.invalid", lastAccessAt: "2026-12-03T11:00:00.000Z" }], sessions: null }, [user({ id: "u1", roles: ["manager"] })]);
  assert.equal(zero.model.never, 0);
  const zeroBlock = kpiChildren(zero.element).find((child) => child.props.label === "Nunca acessaram");
  assert.equal(typeof zeroBlock?.props.onClick, "function");
  zeroBlock!.props.onClick!();
  assert.equal(zero.selected(), "nunca");
  const some = kpisA({ accesses: [], sessions: null }, [user({ id: "u1", roles: ["manager"] })]);
  assert.equal(some.model.never, 1);
  const someBlock = kpiChildren(some.element).find((child) => child.props.label === "Nunca acessaram");
  someBlock!.props.onClick!();
  assert.equal(some.selected(), "nunca");
});

// ── A2 (reducer) ─────────────────────────────────────────────────────────────────
const OK = (ids: string[]): UsersData => ({ items: ids.map((id) => user({ id })), pagination: { limit: 20, offset: 0, total: ids.length }, source: "api" });
const FAIL: UsersData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "fallback", fallbackReason: "Não foi possível consultar os usuários." };
const DENIED: UsersData = { ...FAIL, forbidden: true };
const T1 = "2026-12-03T14:00:00.000Z";
const T2 = "2026-12-03T14:05:00.000Z";

test("A2: falha em segundo plano mantém a última carga boa e a hora dela; sucesso posterior limpa a faixa", () => {
  const loaded = nextUsersState(initialUsersState("org|fil|u"), OK(["a", "b"]), false, "org|fil|u", T1);
  assert.equal(loaded.lastUpdatedAt, T1);
  const stale = nextUsersState(loaded, FAIL, true, "org|fil|u", T2);
  assert.equal(stale.stale, true);
  assert.equal(stale.error, null);
  assert.deepEqual(stale.data.items.map((item) => item.id), ["a", "b"]);
  assert.equal(stale.lastUpdatedAt, T1, "a hora é a da última carga BOA, não a da falha");
  const again = nextUsersState(stale, OK(["a"]), true, "org|fil|u", T2);
  assert.equal(again.stale, false);
  assert.equal(again.lastUpdatedAt, T2);
  assert.deepEqual(again.data.items.map((item) => item.id), ["a"]);
});

test("A2: falha na primeira carga é erro, sem inventar última carga", () => {
  const first = nextUsersState(initialUsersState("k"), FAIL, true, "k", T1);
  assert.equal(first.stale, false);
  assert.equal(first.lastUpdatedAt, null);
  assert.ok(first.error);
  assert.deepEqual(first.data.items, []);
  const empty = nextUsersState(initialUsersState("k"), OK([]), false, "k", T1);
  assert.equal(empty.error, null);
  assert.equal(empty.stale, false);
});

test("A2: 403 com dado na tela tira a lista (não vira desatualizado)", () => {
  const loaded = nextUsersState(initialUsersState("k"), OK(["a"]), false, "k", T1);
  const denied = nextUsersState(loaded, DENIED, true, "k", T2);
  assert.equal(denied.forbidden, true);
  assert.equal(denied.stale, false);
  assert.deepEqual(denied.data.items, []);
  assert.equal(denied.lastUpdatedAt, null);
});

test("A2: falha de outro contexto não repovoa o contexto atual com dado antigo", () => {
  const loaded = nextUsersState(initialUsersState("org-a|f|u"), OK(["a"]), false, "org-a|f|u", T1);
  const other = nextUsersState(loaded, FAIL, true, "org-b|f|u", T2);
  assert.equal(other.stale, false);
  assert.deepEqual(other.data.items, []);
  assert.equal(other.lastUpdatedAt, null);
  assert.equal(other.contextKey, "org-b|f|u");
});
