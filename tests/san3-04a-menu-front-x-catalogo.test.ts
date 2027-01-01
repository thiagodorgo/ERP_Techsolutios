import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

// B-SAN3-04a — T3 (itens 38 e 13, P1/P2 no menu): o sidebar do FRONT, montado como o AppShell monta (rótulo →
// RoleKind → NAV_BY_ROLE → allowlist MVP → esconde-fino com o menu do backend), só oferece ao papel itens cuja rota o
// `PermissionGuard` deixa entrar com as permissões do catálogo. Item visível que o guard nega é "menu que mente".
//
// Sem banco. Lê `.ts/.tsx` do front POR TEXTO (padrão da casa: os contratos front vivem na suíte backend —
// `reference-frontend-contract-tests-backend-suite`), e usa o registro de navegação IMPORTADO com os módulos demo
// lidos do `prisma/seed.ts`. Porte do §7 de `agent-orchestration/omega/planos/B-SAN3-04a-apoio/mapa-rbac.mts`.
//
// Default fail-closed: item negado fora de `ALLOWLIST_MENU` (com pendência) → falha; entrada morta → falha; rótulo,
// kind ou ramo de `roleKindFor` que o parser não entenda → `throw`.
//
// Vermelho-controle no head-base (`13e3783c`): `inventory` sem rótulo cai em `gestor` com 24 itens negados; `finance`
// sem OS/Clientes/Serviços e com Auditoria negada. Mutações: devolver AUDITORIA ao finance → vermelho; tirar o ramo
// "Estoque" de `roleKindFor` → inventory cai em `gestor` → vermelho.

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(`${ROOT}${rel}`, "utf8");

const CANON_TENANT = ["tenant_admin", "manager", "operator", "finance", "inventory", "field_technician", "auditor", "support"] as const;
type TenantRole = (typeof CANON_TENANT)[number];

// ---------- fontes do front, por texto ----------
const sbText = read("frontend/src/layouts/appSidebarNav.ts");
const adapterText = read("frontend/src/modules/auth/auth.adapter.ts");
const appText = read("frontend/src/App.tsx");
const seedText = read("prisma/seed.ts");

const DEMO_MODULES = [...seedText.match(/const DEMO_TENANT_MODULES = \[([^\]]*)\]/)![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

type Item = { label: string; path: string };
type Group = { label: string; items: string[] };
type NavByRole = Record<string, Group[]>;

const ITEMS: Record<string, Item> = {};
for (const m of sbText.matchAll(/const (\w+): NavItem = \{ label: "([^"]+)", path: "([^"]+)"/g)) ITEMS[m[1]] = { label: m[2], path: m[3] };
// Itens de relatório: o caminho vem da constante exportada de report-navigation.access.ts (`path: X.path`).
const reportNavText = read("frontend/src/modules/navigation/report-navigation.access.ts");
for (const m of sbText.matchAll(/const (\w+): NavItem = \{ label: "([^"]+)", path: (\w+)\.path/g)) {
  const path = reportNavText.match(new RegExp(`export const ${m[3]} = \\{\\s*path: "([^"]+)"`))?.[1];
  if (!path) throw new Error(`caminho não resolvido: ${m[1]} (${m[3]}.path)`);
  ITEMS[m[1]] = { label: m[2], path };
}

// Contas antigas: o caminho e a regra própria (duas chaves e o papel técnico) vêm do texto do sidebar.
const REACTIVATION_PATH = sbText.match(/export const REACTIVATION_PATH = "([^"]+)"/)?.[1];
if (!REACTIVATION_PATH) throw new Error("REACTIVATION_PATH não resolvido");
for (const m of sbText.matchAll(/const (\w+): NavItem = \{ label: "([^"]+)", path: REACTIVATION_PATH\b/g)) ITEMS[m[1]] = { label: m[2], path: REACTIVATION_PATH };
const REACTIVATION_RULE = (() => {
  const start = sbText.indexOf("export function canReactivateLegacyAccounts");
  const body = sbText.slice(start, sbText.indexOf("\n}", start));
  const permissions = [...body.matchAll(/permissions\.includes\("([^"]+)"\)/g)].map((m) => m[1]);
  const role = body.match(/\(backendRoles \?\? \[\]\)\.includes\("([^"]+)"\)/)?.[1];
  if (start < 0 || permissions.length !== 2 || !role || body.includes("||")) throw new Error("canReactivateLegacyAccounts: forma não interpretada");
  return { permissions, role };
})();

const GROUPS: Record<string, Group> = {};
for (const m of sbText.matchAll(/const (G_\w+): NavGroup = \{\s*label: "([^"]+)",\s*items: \[([^\]]*)\]/g)) {
  GROUPS[m[1]] = { label: m[2], items: m[3].split(",").map((s) => s.trim()).filter(Boolean) };
}

const ROLE_KINDS = [...(sbText.match(/export type RoleKind = ([^;]+);/)![1]).matchAll(/"(\w+)"/g)].map((m) => m[1]);

function parseNavByRole(text: string): NavByRole {
  const block = text.slice(text.indexOf("export const NAV_BY_ROLE"), text.indexOf("export const ROLE_SUBTITLE"));
  const out: NavByRole = {};
  for (const kind of ROLE_KINDS) {
    const start = block.indexOf(`\n  ${kind}: [`);
    if (start < 0) throw new Error(`NAV_BY_ROLE sem a chave "${kind}" (RoleKind declara e o mapa não tem)`);
    const rest = block.slice(start + 1);
    const endIdx = rest.slice(1).search(/^\s{2}[a-z]+: \[|^\};/m) + 1;
    const body = rest.slice(rest.indexOf("["), endIdx);
    const list: Group[] = [];
    for (const m of body.matchAll(/G_\w+|\{ label: "([^"]+)", items: \[([^\]]*)\] \}/g)) {
      if (m[0].startsWith("G_")) {
        const g = GROUPS[m[0]];
        if (!g) throw new Error(`grupo não resolvido: ${m[0]}`);
        list.push(g);
      } else {
        list.push({ label: m[1], items: m[2].split(",").map((s) => s.trim()).filter(Boolean) });
      }
    }
    out[kind] = list;
  }
  return out;
}
const NAV_BY_ROLE = parseNavByRole(sbText);
const MVP = new Set([...sbText.slice(sbText.indexOf("MVP_NAV_PATHS")).matchAll(/"(\/[^"]+)"/g)].map((m) => m[1]));
const ROLE_SUBTITLE: Record<string, string> = Object.fromEntries(
  [...sbText.slice(sbText.indexOf("export const ROLE_SUBTITLE")).matchAll(/^\s{2}(\w+): "([^"]+)",$/gm)].map((m) => [m[1], m[2]]),
);

// `roleKindFor` interpretado a partir do TEXTO da função: cada `if (<cond>) return "<kind>";` na ordem, `<cond>` composta
// de `roles.includes("X")` com `!`, `||` e `&&`. Forma fora disso → throw (o teste não adivinha).
type Rule = { terms: { atom: string; negated: boolean }[][]; kind: string };
function parseRoleKindFor(text: string): { rules: Rule[]; fallback: string } {
  const start = text.indexOf("export function roleKindFor");
  const body = text.slice(start, text.indexOf("\n}", start));
  const rules: Rule[] = [];
  for (const m of body.matchAll(/if \((.+?)\) return "(\w+)";/g)) {
    const terms = m[1].split("||").map((orTerm) =>
      orTerm.split("&&").map((andTerm) => {
        const atom = andTerm.trim().match(/^(!?)roles\.includes\("([^"]+)"\)$/);
        if (!atom) throw new Error(`roleKindFor: átomo não interpretado: ${andTerm.trim()}`);
        return { atom: atom[2], negated: atom[1] === "!" };
      }),
    );
    rules.push({ terms, kind: m[2] });
  }
  const fallback = body.match(/\n\s+return "(\w+)";\n?$/)?.[1] ?? body.match(/return "(\w+)";\s*$/)?.[1];
  if (!fallback) throw new Error("roleKindFor: sem retorno padrão");
  return { rules, fallback };
}
const ROLE_KIND_FOR = parseRoleKindFor(sbText);
function roleKindFor(roles: readonly string[], parsed = ROLE_KIND_FOR): string {
  for (const rule of parsed.rules) {
    const hit = rule.terms.some((and) => and.every((a) => (roles.includes(a.atom) ? !a.negated : a.negated)));
    if (hit) return rule.kind;
  }
  return parsed.fallback;
}

// `mapBackendRole` interpretado do texto de auth.adapter.ts.
const LABEL_BY_BACKEND_ROLE: Record<string, string> = {};
{
  const start = adapterText.indexOf("function mapBackendRole");
  const body = adapterText.slice(start, adapterText.indexOf("\n}", start));
  for (const m of body.matchAll(/if \(([^)]+)\) return "([^"]+)";/g)) {
    for (const r of m[1].matchAll(/normalized === "([a-z_]+)"/g)) LABEL_BY_BACKEND_ROLE[r[1]] = m[2];
  }
}

// Guards de rota do App.tsx: `path="..."` → primeiro <PermissionGuard permissions={[...]}> que se segue.
const ROUTE_GUARD: Record<string, string[]> = {};
for (const m of appText.matchAll(/path="([^"]+)"(?:(?!<Route\b)[\s\S]){0,400}?<PermissionGuard permissions=\{\[([^\]]*)\]\}/g)) {
  ROUTE_GUARD[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

// ---------- composição: menu do backend (registro × catálogo × módulos demo) → esconde-fino → sidebar ----------
const GOVERNED = getGovernedNavigationPaths();

type Visible = { group: string; label: string; path: string; guard: string[] | null; ok: boolean };
function sidebarFor(role: TenantRole, nav: NavByRole = NAV_BY_ROLE, kindFor: typeof roleKindFor = roleKindFor, menuConcede: readonly string[] = []) {
  // Produção: o `/menu` (navigation.routes.ts) funde a derivação de tela ANTES do getMenuForCurrentUser; o
  // `PermissionGuard` do front confere as permissões CRUAS do auth. Então o menu usa o conjunto derivado e o
  // guard, o cru (o guard nunca usa chave `screen:*` — as guards de tela são aninhadas, e o parser pega a 1ª).
  const rawPerms = [...ROLE_PERMISSIONS[role]];
  const menuPerms = new Set<string>(rawPerms);
  for (const derived of deriveScreenPermissions(rawPerms, DEMO_MODULES)) menuPerms.add(derived);
  const menu = getMenuForCurrentUser({ userId: "u", tenantId: "t", roles: [role], permissions: [...menuPerms], enabledModules: DEMO_MODULES });
  // `menuConcede` só serve às mutações: finge que o menu publicou um caminho que não devia.
  const menuPaths = new Set([...menu.map((i) => i.path), ...menuConcede]);
  const hidden = new Set<string>(menu.filter((i) => i.status === "planned").map((i) => i.path));
  for (const p of GOVERNED) if (!menuPaths.has(p)) hidden.add(p);
  const label = LABEL_BY_BACKEND_ROLE[role];
  const labels = label ? [label] : [];
  const kind = kindFor(labels);
  if (!nav[kind]) throw new Error(`kind "${kind}" sem NAV_BY_ROLE`);
  const rawPermSet = new Set<string>(rawPerms);
  // Checklists é uma entrada para duas abas (`computeHiddenNavPaths`): aparece com Vistorias OU Montagem.
  const holds = (...keys: string[]) => keys.some((key) => rawPermSet.has(key));
  const served = (path: string) => !GOVERNED.includes(path) || menuPaths.has(path);
  const runs = served("/operations/checklists") && holds("checklist_runs:read", "checklist_runs:create");
  const build = served("/administrator/checklists") && holds("tenant_checklists:read");
  if (runs || build) hidden.delete("/operations/checklists");
  else hidden.add("/operations/checklists");
  const visible: Visible[] = [];
  for (const g of nav[kind]) {
    for (const id of g.items) {
      const it = ITEMS[id];
      if (!it) throw new Error(`item não resolvido: ${id}`);
      if (hidden.has(it.path)) continue;
      if (it.path === REACTIVATION_PATH) {
        if (role !== REACTIVATION_RULE.role || !REACTIVATION_RULE.permissions.every((p) => rawPermSet.has(p))) continue;
      } else if (!MVP.has(it.path)) continue;
      const guard = ROUTE_GUARD[it.path.split("?")[0]] ?? null;
      visible.push({ group: g.label, label: it.label, path: it.path, guard, ok: guard ? guard.some((p) => rawPermSet.has(p)) : true });
    }
  }
  return { labels, kind, visible, negados: visible.filter((v) => !v.ok).map((v) => v.label) };
}

// Itens visíveis que o guard nega, MANTIDOS com pendência nomeada (resíduo da P-026 → `P-SAN3-04A-MENU-RESIDUAL`,
// dono `B-SAN3-06a`). Qualquer outro negado → falha; entrada que deixou de ser negada → falha (não apodrece).
const ALLOWLIST_MENU: Record<string, { negados: string[]; pendencia: string }> = {
  manager: { negados: ["Sessões"], pendencia: "P-SAN3-04A-MENU-RESIDUAL (manager × sessions:read)" },
  field_technician: { negados: ["Estoque"], pendencia: "P-SAN3-04A-MENU-RESIDUAL (operator×field_technician fundidos)" },
};

for (const role of CANON_TENANT) {
  test(`[menu × guard] ${role}: todo item visível passa no PermissionGuard — negados só os da allowlist com pendência`, () => {
    const { negados, kind, labels } = sidebarFor(role);
    const allow = ALLOWLIST_MENU[role];
    if (allow) assert.ok(allow.pendencia.length > 0, "allowlist sem pendência");
    assert.deepEqual([...negados].sort(), [...(allow?.negados ?? [])].sort(), `${role} (rótulos ${JSON.stringify(labels)} → kind ${kind}) — itens visíveis negados pelo guard`);
  });
}

test("[P1/P2/item 13] finance vê OS, Clientes, Serviços, Checklists, Financeiro, Cobranças, Pagamentos — e NÃO vê Auditoria", () => {
  const { visible, kind } = sidebarFor("finance");
  assert.equal(kind, "finance");
  const labels = new Set(visible.map((v) => v.label));
  for (const l of ["Ordens de Serviço", "Clientes", "Serviços", "Checklists", "Financeiro", "Cobranças", "Pagamentos", "Orçamentos", "Aprovações"]) {
    assert.ok(labels.has(l), `finance sem "${l}" no sidebar`);
  }
  assert.equal(labels.has("Modelos de Checklist"), false, "os modelos são a aba Montagem de Checklists");
  assert.equal(labels.has("Auditoria"), false, "Auditoria: guard audit:read, matriz l.56 `scoped` não concedida");
});

test("[item 38] inventory tem rótulo Estoque, kind próprio e o conjunto EXATO de itens do §4.5 (Dashboard escondido até o 04b)", () => {
  const { labels, kind, visible } = sidebarFor("inventory");
  assert.deepEqual(labels, ["Estoque"]);
  assert.equal(kind, "inventory");
  assert.deepEqual(
    visible.map((v) => `${v.group}/${v.label}`),
    // B-SAN3-06a (D-TELAS-SAN3-06a): Pedidos e Relatórios saíram do menu e da rota (telas literais, sem servidor).
    // Decisões de 01/01/2027: D-DONO-0101-VIATURAS-E-COMPRAS-NO-PERFIL e D-DONO-0101-COTACAO-QUEM-PEDE-E-APROVA.
    ["OPERAÇÃO/Checklists", "GESTÃO/Estoque", "COMPRAS/Pedidos de compra", "COMPRAS/Cotações", "ADMINISTRAÇÃO/Notificações"],
  );
  assert.equal(visible.some((v) => v.path === "/dashboard"), false, "/dashboard é governado e o inventory ainda não tem dashboard:read (P-SAN3-04A-DASHBOARD-SCOPED → B-SAN3-04b)");
  assert.equal(ROLE_SUBTITLE.inventory, "Estoque");
});

test("[item 38] roleKindFor lido por regex: Estoque → inventory; Financeiro vence Estoque (precedência declarada); [] segue gestor", () => {
  assert.equal(roleKindFor(["Estoque"]), "inventory");
  assert.equal(roleKindFor(["Financeiro", "Estoque"]), "finance");
  assert.equal(roleKindFor([]), "gestor");
  assert.ok(ROLE_KINDS.includes("inventory"), "RoleKind sem \"inventory\"");
});

test("[§3] nenhum termo técnico nos rótulos do sidebar nem nos subtítulos", () => {
  const tecnicos = /\b(tenant|rbac|inventory|platform_admin|field_technician|permission)\b/i;
  for (const it of Object.values(ITEMS)) assert.doesNotMatch(it.label, tecnicos, `rótulo técnico: ${it.label}`);
  for (const s of Object.values(ROLE_SUBTITLE)) assert.doesNotMatch(s, tecnicos, `subtítulo técnico: ${s}`);
});

// ---------- mutações (executadas sobre cópias em memória) ----------
test("[mutação] devolver AUDITORIA ao finance → item visível negado pelo guard (vermelho)", () => {
  const nav: NavByRole = JSON.parse(JSON.stringify(NAV_BY_ROLE));
  const admin = nav.finance.find((g) => g.label === "ADMINISTRAÇÃO");
  assert.ok(admin, "finance sem grupo ADMINISTRAÇÃO");
  admin.items.push("AUDITORIA");
  assert.equal(sidebarFor("finance", nav).visible.some((v) => v.label === "Auditoria"), false, "o menu do servidor já esconde a Auditoria");
  const { negados } = sidebarFor("finance", nav, roleKindFor, [ITEMS.AUDITORIA.path]);
  assert.deepEqual(negados, ["Auditoria"], "se o menu também falhasse, o guard acusaria");
});

test("[mutação] tirar o ramo Estoque de roleKindFor → inventory cai em gestor e encontra itens negados", () => {
  const semEstoque = { ...ROLE_KIND_FOR, rules: ROLE_KIND_FOR.rules.filter((r) => !r.terms.some((and) => and.some((a) => a.atom === "Estoque"))) };
  const { kind, negados } = sidebarFor("inventory", NAV_BY_ROLE, (roles) => roleKindFor(roles, semEstoque));
  assert.equal(kind, "gestor");
  // Decisões de 01/01/2027: D-DONO-0101-VIATURAS-E-COMPRAS-NO-PERFIL e D-DONO-0101-COTACAO-QUEM-PEDE-E-APROVA.
  // Estoque pede cotação e lê Fornecedores; os demais itens continuam negados.
  assert.deepEqual(negados.sort(), [
    "Aprovações", "Clientes", "Equipes", "Filiais", "Pontos de Interesse",
    "Profissionais", "Remunerações", "Sessões", "Tabela de Valores", "Tags", "Tipos de Veículo", "Usuários",
  ]);
  // Acessos e Auditoria o menu do servidor já não entrega a este papel: nem chegam ao guard.
  assert.equal(negados.includes("Viaturas"), false, "Viaturas sem tela nominal permanece oculta mesmo na mutacao");
});
