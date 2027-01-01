import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React, { type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../../src/modules/core-saas/permissions/catalog";
import { KpiStatCard } from "../src/components/patterns";
import { StatePanel, StatePanelAction } from "../src/components/patterns/StatePanel";
import type { EnrichedRole, ProfileFilter, ProfilesTab, ProfilesView } from "../src/modules/users/access-profiles.types";
import { UsersFilterChips } from "../src/modules/users/components/UsersAccessPanels";
import {
  AccessProfilesView,
  type AccessProfilesViewModel,
  type AccessProfilesViewState,
  CompareView,
  isBroadAccess,
  MATRIX_SCREENS,
  MatrixView,
  PERMISSION_LABELS,
  principalScreenCount,
  ProfileList,
  toggleFilter,
  visibleProfiles,
} from "../src/modules/users/pages/AccessProfilesPage";
import { enrichRole, enrichRoles } from "../src/modules/users/useAccessProfiles";

// B-LEG-M11-06b — conserto do PR #750 pela emenda EM-M11-06b-conserto-750 (T-10 a T-20). Os casos renderizam a tela
// com o catálogo REAL do servidor (ROLE_PERMISSIONS, 31 perfis; 29 visíveis) e afirmam o texto e o DOM. Cada um fica
// vermelho no head 1cf02a157, antes do conserto.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.resolve(HERE, "..");
const PAGE_FILE = path.join(FRONT, "src/modules/users/pages/AccessProfilesPage.tsx");
const HOOK_FILE = path.join(FRONT, "src/modules/users/useAccessProfiles.ts");
const USERS_DIR = path.join(FRONT, "src/modules/users");

const ROLES: readonly EnrichedRole[] = enrichRoles(
  Object.entries(ROLE_PERMISSIONS).map(([role, permissions]) => ({ role, permissions: [...(permissions as readonly string[])] })),
);
const VISIBLE = visibleProfiles(ROLES);

type Calls = { filter: ProfileFilter[]; tab: ProfilesTab[]; search: string[]; toggle: string[]; retry: number };

function model(overrides: Partial<AccessProfilesViewModel> = {}, calls?: Calls): AccessProfilesViewModel {
  const state: AccessProfilesViewState = { kind: "data", roles: ROLES, stale: false, lastUpdatedAt: "2026-12-05T15:00:00.000Z" };
  return {
    state,
    tab: "todos",
    filter: "todos",
    view: "painel",
    search: "",
    expandedId: null,
    onTab: (tab) => calls?.tab.push(tab),
    onFilter: (filter) => calls?.filter.push(filter),
    onView: () => undefined,
    onSearch: (search) => calls?.search.push(search),
    onToggle: (role) => calls?.toggle.push(role),
    onRetry: () => {
      if (calls) calls.retry += 1;
    },
    onExport: () => undefined,
    ...overrides,
  };
}

function render(overrides: Partial<AccessProfilesViewModel> = {}): string {
  return renderToStaticMarkup(<AccessProfilesView model={model(overrides)} />);
}

function newCalls(): Calls {
  return { filter: [], tab: [], search: [], toggle: [], retry: 0 };
}

// Texto que a pessoa vê: o conteúdo sem as marcas, mais os `title` e `aria-label` (aparecem no hover e no leitor).
function visibleText(html: string): string {
  const attrs = [...html.matchAll(/\b(?:title|aria-label|placeholder)="([^"]*)"/g)].map((match) => match[1]);
  return [html.replace(/<[^>]*>/g, " "), ...attrs].join(" ").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

function rowCount(html: string): number {
  return (html.match(/data-row-key="/g) ?? []).length;
}

// Percorre a árvore de elementos devolvida por um componente SEM hooks (AccessProfilesView e ProfileList).
function findElements(node: ReactNode, type: unknown): ReactElement[] {
  const found: ReactElement[] = [];
  const walk = (current: ReactNode) => {
    if (Array.isArray(current)) {
      current.forEach(walk);
      return;
    }
    if (!current || typeof current !== "object" || !("props" in current)) return;
    const element = current as ReactElement<Record<string, unknown>>;
    if (element.type === type) found.push(element);
    for (const value of Object.values(element.props)) {
      if (value && typeof value === "object") walk(value as ReactNode);
    }
  };
  walk(node);
  return found;
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return cssFiles(full);
    return name.endsWith(".css") ? [full] : [];
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

const OLD_CLASSES = [
  "pat-tabs", "pat-tab", "pat-tab--on", "pat-kpi-row--3", "pat-kpi--on", "pat-kpi__v", "pat-kpi__l", "pat-kpi__h",
  "pat-pill--info", "pat-pill--roxo", "pat-input", "pat-ab-row--open",
];

test("T-10 (A-1): toda classe pat-* da tela existe no CSS, todo token var(--) existe, e os KPIs são KpiStatCard", () => {
  const source = readFileSync(PAGE_FILE, "utf8");
  const css = cssFiles(path.join(FRONT, "src")).map((file) => readFileSync(file, "utf8")).join("\n");
  const used = [...new Set([...source.matchAll(/\bpat-[a-z0-9_-]*[a-z0-9]/g)].map((match) => match[0]))];
  assert.ok(used.length > 10, `classes lidas: ${used.length}`);
  const missing = used.filter((cls) => !new RegExp(`\\.${cls.replace(/[-_]/g, "\\$&")}(?![a-z0-9_-])`).test(css));
  assert.deepEqual(missing, [], `classes sem definição em CSS: ${missing.join(", ")}`);
  for (const old of OLD_CLASSES) {
    assert.ok(!new RegExp(`["' ]${old}["' ]`).test(source), `classe inexistente de volta no fonte: ${old}`);
  }
  const tokens = [...new Set([...source.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((match) => match[1]))];
  const missingTokens = tokens.filter((token) => !css.includes(`${token}:`));
  assert.deepEqual(missingTokens, [], `tokens sem definição: ${missingTokens.join(", ")}`);

  assert.match(source, /import \{[^}]*\bKpiStatCard\b[^}]*\} from "\.\.\/\.\.\/\.\.\/components\/patterns"/);
  const kpis = findElements(AccessProfilesView({ model: model() }), KpiStatCard);
  assert.deepEqual(kpis.map((kpi) => kpi.props.label), ["Perfis no catálogo", "Dão acesso amplo", "Com ajuste individual", "Do sistema antigo sem par"]);
  const html = render();
  assert.match(html, /class="pat-kpi-row pat-kpi-row--4"/);
  assert.match(html, /class="pat-os-tabs"/);
  // Uma fileira só (a visão da tela); o tipo de perfil é filtro.
  assert.equal(html.match(/role="tablist"/g)?.length, 1);
  assert.match(html, /<select[^>]*>[\s\S]*Perfis principais \d+/);
});

test("T-11 (A-2): o bloco clicável filtra, publica aria-pressed e o chip acima da lista sai com um clique", () => {
  const all = render();
  const filtered = render({ filter: "amplo" });
  assert.equal(rowCount(all), 29);
  assert.equal(rowCount(filtered), 4);
  assert.match(filtered, /<button[^>]*aria-label="Dão acesso amplo — 4 perfis\. Filtrar a lista"[^>]*aria-pressed="true"/);
  assert.match(all, /<button[^>]*aria-label="Dão acesso amplo — 4 perfis\. Filtrar a lista"[^>]*aria-pressed="false"/);
  assert.match(filtered, /Filtro: Dão acesso amplo/);
  assert.ok(filtered.indexOf("Filtro: Dão acesso amplo") < filtered.indexOf('data-row-key="'), "o chip vem acima da lista");
  assert.doesNotMatch(all, /Filtro: /);

  const calls = newCalls();
  const tree = AccessProfilesView({ model: model({ filter: "amplo" }, calls) });
  const [chips] = findElements(tree, UsersFilterChips);
  const chipList = chips?.props.chips as readonly { label: string; onClear: () => void }[];
  assert.deepEqual(chipList.map((chip) => chip.label), ["Dão acesso amplo"]);
  chipList[0]!.onClear();
  const amplo = findElements(tree, KpiStatCard).find((kpi) => kpi.props.label === "Dão acesso amplo");
  (amplo?.props.onClick as () => void)();
  assert.deepEqual(calls.filter, ["todos", "todos"], "com o filtro ligado, o chip e o próprio bloco desligam");
  assert.equal(toggleFilter("todos", "amplo"), "amplo");
  assert.equal(toggleFilter("amplo", "amplo"), "todos");
});

test("T-12 (A-3): sem contagem do servidor a lista fica disponível e os filtros de uso somem", () => {
  for (const filter of ["todos", "em-uso", "sem-ninguem"] as const) {
    const markup = render({ filter });
    const html = visibleText(markup);
    assert.match(html, /Perfis no catálogo/);
    assert.doesNotMatch(html, /Perfis em uso|Perfis sem ninguém|Usuários por perfil|quem tem cada um/);
    assert.equal(rowCount(markup), VISIBLE.length, "um filtro antigo não esconde perfis sem contagem");
  }
});

test("T-13 (A-4): 'Dão acesso amplo' = gere usuários OU perfis — 4 dos 29 perfis do catálogo real", () => {
  assert.equal(VISIBLE.length, 29);
  const broad = VISIBLE.filter(isBroadAccess).map((role) => role.role).sort();
  assert.deepEqual(broad, ["legacy_complement_manage_users", "legacy_unit_authority_manager", "legacy_unit_manager", "tenant_admin"]);
  const many = VISIBLE.filter((role) => role.permissions.length >= 15).length;
  assert.notEqual(many, 4, `a régua antiga (≥15 permissões) daria ${many}`);
  assert.match(render(), /<div class="pat-kpi__value">4<\/div><div class="pat-kpi__label">Dão acesso amplo<\/div>/);
});

test("T-14 (A-5): toda chave da matriz por tela e do dicionário existe no catálogo; Frota e Checklists têm perfil", () => {
  const catalog = new Set<string>(PERMISSION_CATALOG as readonly string[]);
  const matrixKeys = MATRIX_SCREENS.flatMap((screen) => screen.perms);
  assert.deepEqual(matrixKeys.filter((key) => !catalog.has(key)), []);
  assert.deepEqual(Object.keys(PERMISSION_LABELS).filter((key) => !catalog.has(key)), []);
  const html = renderToStaticMarkup(<MatrixView roles={VISIBLE} />);
  for (const label of ["Frota", "Checklists"]) {
    const row = html.split("<tr").find((chunk) => chunk.includes(`>${label}</td>`));
    assert.ok(row, label);
    assert.match(row, /aria-label="[^"]+: /, `${label} tem ao menos um perfil com acesso`);
  }
  assert.match(html, /<th title="Gestor de unidade — autoridade"[^>]*>Gestor de unidade — autoridade<\/th>/);
});

test("T-15 (A-6): nenhum texto visível traz chave técnica nem grupo em caixa alta cru; o resto vira contagem por área", () => {
  // Ações futuras continuam sem chave técnica na tela, mesmo com o catálogo atual todo traduzido.
  const roles = ROLES.map((role) => role.role === "tenant_admin"
    ? { ...role, permissions: [...role.permissions, "legacy_archive:future_one", "legacy_archive:future_two"] }
    : role);
  const painel = render({ expandedId: "tenant_admin", state: { kind: "data", roles, stale: false, lastUpdatedAt: "2026-12-05T15:00:00.000Z" } });
  const compare = renderToStaticMarkup(<CompareView roles={VISIBLE} initialA="tenant_admin" initialB="legacy_consultation" />);
  const matrix = renderToStaticMarkup(<MatrixView roles={VISIBLE} />);
  for (const [name, html] of [["painel", painel], ["comparar", compare], ["matriz", matrix]] as const) {
    const text = visibleText(html);
    const raw = text.match(/\b[a-z][a-z_]*[:.][a-z][a-z_]*\b/g) ?? [];
    assert.deepEqual(raw, [], `${name}: chave técnica visível`);
    assert.deepEqual(text.match(/\b[A-Z]{2,}_[A-Z_]+\b/g) ?? [], [], `${name}: grupo cru em caixa alta`);
  }
  const detail = visibleText(painel);
  assert.match(detail, /Acervo do sistema antigo · \d+/);
  assert.match(detail, /\+\d+ outras ações de Acervo do sistema antigo/);
  assert.match(detail, /Ver o acervo/);
});

test("T-16 (A-7): nenhum código de bloco nem 'carga' em texto visível", () => {
  const views: ProfilesView[] = ["painel", "matriz", "comparar", "antigo"];
  for (const view of views) {
    const text = visibleText(render({ view }));
    assert.doesNotMatch(text, /B-LEG-|\bM11\b|\bM14\b|carga/i, view);
  }
  assert.match(visibleText(render({ view: "antigo" })), /ainda não tem leitura/);
});

test("T-17 (A-8): Financeiro · pátio e Financeiro · geral, com o aviso dos dois nomes", () => {
  assert.equal(enrichRole("legacy_finance", []).label, "Financeiro · pátio");
  assert.equal(enrichRole("finance", []).label, "Financeiro · geral");
  const text = visibleText(render());
  assert.match(text, /Dois perfis com o nome Financeiro/);
  assert.match(text, /Financeiro · pátio/);
  assert.match(text, /Financeiro · geral/);
});

test("T-18 (A-9): o módulo de Usuários tem UM carregamento de GET /roles, e a tela o reusa", () => {
  const callers = sourceFiles(USERS_DIR)
    .filter((file) => !file.endsWith("users.service.ts"))
    .filter((file) => /\blistRoleDefinitions\s*\(/.test(readFileSync(file, "utf8")))
    .map((file) => path.basename(file));
  assert.deepEqual(callers, ["useRoleDefinitions.ts"]);
  assert.match(readFileSync(HOOK_FILE, "utf8"), /import \{ useRoleDefinitions \} from "\.\/useRoleDefinitions"/);
});

test("T-19 (A-10): dados desatualizados com o StaleDataBanner, sem trocar a lista", () => {
  assert.match(readFileSync(PAGE_FILE, "utf8"), /import \{ StaleDataBanner \} from "\.\.\/\.\.\/\.\.\/components\/patterns\/StaleDataBanner"/);
  const stale = render({ state: { kind: "data", roles: ROLES, stale: true, lastUpdatedAt: "2026-12-05T15:00:00.000Z" } });
  assert.match(stale, /data-state="stale"/);
  assert.match(stale, /Dados desatualizados/);
  assert.equal(rowCount(stale), 29);
  assert.doesNotMatch(render(), /data-state="stale"/);
  // Os demais estados §7.
  assert.match(render({ state: { kind: "loading" } }), /aria-busy="true"/);
  assert.match(render({ state: { kind: "error" } }), /Não foi possível carregar os perfis/);
  assert.match(render({ state: { kind: "forbidden" } }), /Acesso não permitido/);
  assert.match(render({ state: { kind: "data", roles: [], stale: false, lastUpdatedAt: null } }), /Nenhum perfil para mostrar/);
});

test("T-20 (A-11, A-12, A-13): limpar a busca não recarrega, o número de telas vem dos dados e as ações ficam no cabeçalho", () => {
  const source = readFileSync(PAGE_FILE, "utf8");
  assert.doesNotMatch(source, /window\.location\.reload/);

  const onClearSearch = () => undefined;
  const empty = ProfileList({ roles: [], expandedId: null, onToggle: () => undefined, onClearSearch, search: "xyz" });
  const [panel] = findElements(empty, StatePanel);
  const [action] = findElements(panel?.props.actions as ReactNode, StatePanelAction);
  assert.equal(action?.props.label, "Limpar a busca");
  assert.equal(action?.props.onClick, onClearSearch, "o botão limpa o estado da busca, não recarrega a aplicação");

  const text = visibleText(render());
  assert.doesNotMatch(text, /80 telas/);
  const screens = principalScreenCount(VISIBLE);
  const principals = Object.entries(ROLE_PERMISSIONS)
    .filter(([role]) => enrichRole(role, []).kind === "principal")
    .map(([, permissions]) => (permissions as readonly string[]).filter((p) => p.startsWith("screen:")));
  assert.equal(principals.length, 8);
  const common = principals[0]!.filter((screen) => principals.every((list) => list.includes(screen)));
  assert.ok(common.length > 80, `telas em comum: ${common.length}`);
  assert.equal(screens, common.length);
  assert.match(text, new RegExp(`as ${screens} telas do menu`));

  const html = render();
  const actions = html.slice(html.indexOf('class="pat-page-header__actions"'));
  assert.ok(html.includes('class="pat-page-header__actions"'), "o PageHeader recebe as ações");
  assert.doesNotMatch(actions.slice(0, 900), /class="pat-header-search"|type="search"/);
  assert.match(readFileSync(PAGE_FILE, "utf8"), /searchParams\.get\("q"\)/);
  assert.match(actions.slice(0, 900), /Exportar/);
});

test("Perfis de acesso mostra as contagens recebidas e filtra os perfis", () => {
  const roles = enrichRoles([
    { role: "tenant_admin", permissions: ["users.manage"], userCount: 2 },
    { role: "viewer", permissions: [], userCount: 0 },
  ]);
  const state = { kind: "data", roles, stale: false, lastUpdatedAt: null } as const;
  const pane = visibleText(render({ state }));
  assert.match(pane, /Perfis em uso/);
  assert.match(pane, /Perfis sem ninguém/);
  assert.match(pane, /Usuários por perfil/);
  assert.equal(rowCount(render({ state, filter: "em-uso" })), 1);
  assert.equal(rowCount(render({ state, filter: "sem-ninguem" })), 1);
  assert.doesNotMatch(visibleText(render()), /Perfis em uso|Perfis sem ninguém|Usuários por perfil/);
});
