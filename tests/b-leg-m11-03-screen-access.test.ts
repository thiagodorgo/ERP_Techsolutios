import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

import {
  SCREEN_ACCESS_CATALOG,
  SCREEN_ACCESS_CATALOG_VERSION,
  SCREEN_ROUTE_ALIASES,
  TENANT_SCREEN_PERMISSION_KEYS,
  screensForOperation,
} from "../src/modules/navigation/screen-access.registry.js";
import { requirePermission } from "../src/modules/core-saas/middleware/rbac.middleware.js";
import { isAdminPermissionAllowedForRole, PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { FINANCE_SUBSCREEN_READ, FLEET_SCREEN_PERMISSION_KEYS, LOCATION_SCREEN_KEYS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";

const MONEY_REPORTS = [
  ["screen:reports.financialTitles", "/relatorios/financeiro"],
  ["screen:reports.monthlyAuthority", "/relatorios/autoridade-mensal"],
] as const;

const PUBLIC_OR_REDIRECT_ROUTES = new Set([
  "/login",
  "/change-password",
  "/accept-invitation", // B-USUARIO-CONVITE-EMAIL F4: página pública do link do e-mail, sem sessão (como /login)
  "/reset-password", // B-USUARIO-CONVITE-EMAIL F4: idem, recuperação de senha
  "/confirm-email-change", // B-USUARIO-TROCA-EMAIL: página pública do link do e-mail, sem sessão (como /accept-invitation)
  "/cotacao", // página pública do fornecedor, aberta pelo link da cotação, sem sessão (como /accept-invitation)
  "/select-context",
  "/minhas-configuracoes", // B-CONFIGURACOES-USUARIO: a conta da própria pessoa, todo usuário autenticado, sem chave de tela
  "/platform/minhas-configuracoes", // idem, no console da plataforma
  "/patios",
  // B-PATIO-ETIQUETA-QR: só resolve o código e redireciona ao dossiê (replace), que tem a chave dele; a rota exige impound:read.
  "/patios/processos/qr/:code",
  "/finance/charges",
  "/finance/payments",
  "/cadastros/centros-de-custo", // D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO: redireciona para a tela única
  "*",
]);

test("A-03: todas as telas atuais têm chave estável no catálogo versionado", async () => {
  const appSource = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const currentRoutes = [...appSource.matchAll(/<Route\b[^>]*?\bpath="([^"]+)"/gs)]
    .map((match) => match[1]!)
    .filter((path) => !PUBLIC_OR_REDIRECT_ROUTES.has(path));
  // Rota que abre a mesma tela por outro endereço usa a chave da tela dona (SCREEN_ROUTE_ALIASES); a dona tem de existir.
  const catalogIds = new Set(SCREEN_ACCESS_CATALOG.map((screen) => screen.id));
  assert.deepEqual(Object.keys(SCREEN_ROUTE_ALIASES).filter((id) => !catalogIds.has(id)), [], "endereço alternativo sem tela dona");
  const catalogPaths = new Set([
    ...SCREEN_ACCESS_CATALOG.map((screen) => screen.path),
    ...Object.values(SCREEN_ROUTE_ALIASES).flat(),
  ]);
  const missing = currentRoutes.filter((path) => !catalogPaths.has(path));

  assert.match(SCREEN_ACCESS_CATALOG_VERSION, /^\d{4}-\d{2}-\d{2}\.m01-01$/);
  assert.deepEqual(missing, [], `rotas sem chave de tela: ${missing.join(", ")}`);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((screen) => screen.id)).size, SCREEN_ACCESS_CATALOG.length);
  assert.equal(new Set(SCREEN_ACCESS_CATALOG.map((screen) => screen.permission)).size, SCREEN_ACCESS_CATALOG.length);
  assert.ok(SCREEN_ACCESS_CATALOG.every((screen) => screen.permission === `screen:${screen.id}`));
  assert.ok(TENANT_SCREEN_PERMISSION_KEYS.every((permission) => PERMISSION_CATALOG.includes(permission)));
  assert.ok(
    TENANT_SCREEN_PERMISSION_KEYS.filter(
      (permission) => !(FLEET_SCREEN_PERMISSION_KEYS as readonly string[]).includes(permission) && permission !== "screen:reports.stock"
        && !(LOCATION_SCREEN_KEYS as readonly string[]).includes(permission) // liberação nominal da plataforma: nenhum papel herda
        && permission !== "screen:reports.billing"
        && !MONEY_REPORTS.some(([screen]) => screen === permission)
        && permission !== "screen:reports.noticeEdict"
        && permission !== "screen:finance.payouts"
        && permission !== "screen:tenant.integrations"
        && permission !== "screen:reports.vehicleMargin" // tela do núcleo, sem concessão de fábrica
        && permission !== "screen:reports.paymentReceipts" // abre com as duas leituras, sem concessão de fábrica
        && permission !== "screen:tenant.legacyRollback" // exige legacy_import:read, que a Consulta não tem
        && permission !== "screen:patios.cash" && !Object.hasOwn(FINANCE_SUBSCREEN_READ, permission),
    ).every((permission) => ROLE_PERMISSIONS.legacy_consultation.includes(permission)),
  );
  // B-LEG-M13-03 F2 (decisoes-dono.md:2631) — Estoque em custódia mostra saldo: só quatro perfis, e a Consulta não é um deles.
  const stock = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "reports.stock");
  assert.deepEqual([stock?.path, stock?.actionPermissions], ["/relatorios/estoque", ["screen:reports.stock"]]);
  assert.deepEqual(NAVIGATION_REGISTRY.find((item) => item.id === "reports.stock")?.requiredPermissions, ["reports:money:read"]);
  assert.deepEqual(
    Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => (permissions as readonly string[]).includes("screen:reports.stock")).map(([role]) => role).sort(),
    ["auditor", "finance", "manager", "tenant_admin"],
  );
  // B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE) — Faturamento: os mesmos quatro perfis.
  const billing = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "reports.billing");
  assert.deepEqual([billing?.path, billing?.actionPermissions], ["/relatorios/faturamento", ["screen:reports.billing"]]);
  assert.deepEqual(
    Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => (permissions as readonly string[]).includes("screen:reports.billing")).map(([role]) => role).sort(),
    ["auditor", "finance", "manager", "tenant_admin"],
  );
  // B-LEG-M05-10 (F1) — Repasse: os quatro perfis que leem o repasse (payouts:read).
  const payouts = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "finance.payouts");
  assert.deepEqual([payouts?.path, payouts?.actionPermissions], ["/finance/repasses", ["screen:finance.payouts"]]);
  assert.deepEqual(
    Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => (permissions as readonly string[]).includes("screen:finance.payouts")).map(([role]) => role).sort(),
    ["auditor", "finance", "manager", "tenant_admin"],
  );
  // B-PAGINA-DO-CAIXA F2 — a tela Caixa vai só a quem já quita: os mesmos perfis de charging:settle, e a Consulta não.
  // D-DONO-0101: o operador do escritório e os dois Financeiros também respondem pelo caixa dos pátios do alcance.
  const rolesWith = (key: string) =>
    Object.entries(ROLE_PERMISSIONS).filter(([, permissions]) => (permissions as readonly string[]).includes(key)).map(([role]) => role).sort();
  assert.equal(SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "patios.cash")?.path, "/patios/caixa");
  assert.deepEqual(rolesWith("screen:patios.cash"), [
    "finance", "legacy_finance", "legacy_release_operator", "legacy_unit_manager", "legacy_yard_supervisor", "manager",
    "operator", "tenant_admin",
  ]);
  // B-LEG-M05-07 (07b) — Edital de notificação: a chave da tela só com quem já tem impound:notice_edict.
  const edict = SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "reports.noticeEdict");
  assert.deepEqual([edict?.path, edict?.actionPermissions], ["/relatorios/edital-notificacao", ["screen:reports.noticeEdict"]]);
  assert.deepEqual(rolesWith("screen:reports.noticeEdict"), ["manager", "tenant_admin"]);
  assert.deepEqual(rolesWith("impound:notice_edict"), ["manager", "tenant_admin"]);
  // B-LEG-M09-02 (02b) — Órgãos e unidades: exatamente quem já lê unidades ou jurisdições, menos os dois da plataforma.
  assert.equal(SCREEN_ACCESS_CATALOG.find((screen) => screen.id === "registry.authorityUnits")?.path, "/cadastros/orgaos-unidades");
  assert.deepEqual(
    rolesWith("screen:registry.authorityUnits"),
    [...new Set([...rolesWith("authority_units:read"), ...rolesWith("jurisdiction:read")])]
      .filter((role) => role !== "super_admin" && role !== "platform_admin").sort(),
  );
  assert.ok(ROLE_PERMISSIONS.legacy_complement_void_impound.every((permission) => !permission.startsWith("screen:")));

  const migrationsDir = new URL("../prisma/migrations/", import.meta.url);
  const migrationNames = await readdir(migrationsDir);
  const migrations = await Promise.all(
    migrationNames.map((name) =>
      readFile(new URL(`${name}/migration.sql`, migrationsDir), "utf8").catch(() => ""),
    ),
  );
  const screenSql = migrations.join("\n");
  assert.deepEqual(
    TENANT_SCREEN_PERMISSION_KEYS.filter((permission) => !screenSql.includes(`'${permission}'`)),
    [],
    "toda chave de tela tenant deve ser provisionada pelo migrate deploy",
  );
});
test("A-03: operação de tela exige módulo, tela classificada e ação no backend", async () => {
  const middleware = requirePermission("impound:read");

  const permission = "screen:patios.processDetail";
  const baseRequest = {
    method: "GET",
    baseUrl: "/api/v1/impound-processes",
    route: { path: "/:processId" },
    path: "/process-1",
    tenantContext: {
      tenantId: "tenant-a",
      userId: "user-a",
      roles: ["legacy_consultation"],
      permissions: ["impound:read", permission],
      explicitPermissions: false,
    },
  };
  let status = 0;
  let reason = "";
  let nextCalls = 0;
  const response = {
    status(code: number) { status = code; return this; },
    json(body: { error?: { reason?: string } }) { reason = body.error?.reason ?? ""; return this; },
  };

  // B-GRV-TELA-OPERACAO-PATIO: sem nenhuma das telas ligadas, 403 — a página informada não substitui a chave.
  const withoutScreenKey = { ...baseRequest.tenantContext, permissions: ["impound:read"] };
  await middleware(
    { ...baseRequest, tenantContext: withoutScreenKey, header: () => "/patios/processos/process-1" } as never,
    response as never,
    (() => { nextCalls += 1; }) as never,
  );
  assert.equal(status, 403);
  assert.equal(reason, "screen_permission_required");
  assert.equal(nextCalls, 0);

  status = 0;
  reason = "";
  await middleware(
    { ...baseRequest, header: () => "/patios/processos/process-1" } as never,
    response as never,
    (() => { nextCalls += 1; }) as never,
  );
  assert.equal(status, 0);
  assert.equal(nextCalls, 1);
  await middleware(
    { ...baseRequest, header: () => undefined } as never,
    response as never,
    (() => { nextCalls += 1; }) as never,
  );
  assert.equal(status, 0, "com a chave, a falta do cabeçalho não barra");
  assert.equal(nextCalls, 2);
  assert.deepEqual(
    screensForOperation("GET", "/api/v1/impound-processes/process-1").map((screen) => screen.permission),
    ["screen:patios.processes", permission],
  );
});

// B-LEG-M01-01 (fatia 01c, T-16 / E-01C-02) — as duas filas de saída deixam de ser "planned": a tela web existe. Cada
// entrada conserva o caminho e as DUAS permissões aprovadas (leitura de processos + a chave de operação da própria fila),
// e o catálogo de telas ganha a versão da fatia.
test("T-16 (B-LEG-M01-01c): Outros destinos e Ordens judiciais implementadas, com caminho e permissões aprovados", () => {
  const expected = [
    { id: "patios.otherDestinations", path: "/patios/outros-destinos", operation: "impound:read_other_destinations" },
    { id: "patios.judicialRemovals", path: "/patios/ordens-judiciais", operation: "impound:read_judicial_removals" },
  ];
  for (const item of expected) {
    const entry = NAVIGATION_REGISTRY.find((candidate) => candidate.id === item.id);
    assert.ok(entry, `${item.id} no registro de navegação`);
    assert.equal(entry.status, "implemented", `${item.id} implementada`);
    assert.equal(entry.path, item.path);
    assert.deepEqual([...entry.requiredPermissions], ["impound:read", item.operation]);
    const screen = SCREEN_ACCESS_CATALOG.find((candidate) => candidate.id === item.id);
    assert.ok(screen, `${item.id} no catálogo de telas`);
    assert.equal(screen.permission, `screen:${item.id}`);
  }
  assert.match(SCREEN_ACCESS_CATALOG_VERSION, /^\d{4}-\d{2}-\d{2}\.m01-01$/);
});

test("T-07A-07: catálogo, leitura, navegação e provisão das quatro telas financeiras", async () => {
  const expected = [
    ["screen:finance.accounts", "/finance?aba=contas", ["financial_accounts:read"]],
    ["screen:finance.statement", "/finance?aba=extrato", ["financial_entries:read"]],
    ["screen:finance.reconciliation", "/finance?aba=conc", ["financial_entries:read"]],
    ["screen:finance.archive", "/finance?aba=arquivo", ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial"]],
  ] as const;
  const sql = await readFile(new URL("../prisma/migrations/20270110140400_m04_07_finance_screen_permissions/migration.sql", import.meta.url), "utf8");
  const grants = new Map([...sql.matchAll(/\('(screen:finance\.[^']+)', ARRAY\[([^\]]+)\]\)/g)].map(([, key, roles]) => [
    key,
    [...roles!.matchAll(/'([^']+)'/g)].map(([, role]) => role).sort(),
  ]));
  assert.equal(grants.size, expected.length);
  for (const [key, path, read] of expected) {
    assert.equal(PERMISSION_CATALOG.filter((permission) => permission === key).length, 1, key);
    const entry = SCREEN_ACCESS_CATALOG.find((screen) => screen.permission === key);
    assert.equal(entry?.path, path, key);
    assert.deepEqual(entry?.gatePermissions, [key], key);
    assert.deepEqual(entry?.actionPermissions, read, key);
    assert.match(sql, new RegExp(`\\('${key.replace(".", "\\.")}', '[^']+'\\)`));

    const roles: string[] = [];
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      const hasRead = read.every((action) => permissions.includes(action));
      assert.equal(permissions.includes(key), hasRead, `${role}: ${key}`);
      if (hasRead) roles.push(role);
    }
    assert.deepEqual(grants.get(key), roles.sort(), key);
    for (const role of ["super_admin", "platform_admin", "tenant_admin"] as const) {
      assert.equal(isAdminPermissionAllowedForRole(role, key), ROLE_PERMISSIONS[role].includes(key), `${role}: gate persistido de ${key}`);
    }
  }
});

test("A-03 · relatórios financeiros preservam o acesso por papel e módulo", () => {
  const actionKeys = ["reports:read", "reports:money:read"];
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const keys: readonly string[] = permissions;
    for (const [screen, path] of MONEY_REPORTS) {
      // D-DONO-0101: o Financeiro do sistema antigo ganhou só as contas; a prestação mensal da autoridade continua fechada a ele.
      const hadAccess = actionKeys.every((key) => keys.includes(key))
        && !(role === "legacy_finance" && screen === "screen:reports.monthlyAuthority");
      assert.equal(keys.includes(screen), hadAccess, `${role}: concessão de ${screen}`);
      for (const enabledModules of [[], ["finance"]]) {
        const menu = getMenuForCurrentUser({
          tenantId: "11111111-1111-1111-1111-111111111111",
          roles: [role], permissions: keys, enabledModules,
        });
        assert.equal(menu.some((item) => item.path === path), hadAccess && enabledModules.includes("finance"),
          `${role}: ${path} com módulos ${enabledModules.join(",")}`);
      }
      assert.equal(getMenuForCurrentUser({
        tenantId: "11111111-1111-1111-1111-111111111111", roles: [role],
        permissions: [screen, "reports:money:read"], enabledModules: ["finance"],
      }).some((item) => item.path === path), false, `${screen} não substitui reports:read`);
    }
  }
});
