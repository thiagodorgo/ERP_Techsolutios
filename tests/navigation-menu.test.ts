import assert from "node:assert/strict";
import test from "node:test";

import {
  filterNavigationByPermissions,
  filterNavigationByTenantModules,
  getMenuForCurrentUser,
  NAVIGATION_REGISTRY,
  type NavigationItem,
} from "../src/modules/navigation/index.js";

test("ator de plataforma não recebe item de plataforma do servidor", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-platform",
    roles: ["super_admin"],
    permissions: ["platform:dashboard:read", "platform:tenants:read", "platform:cloud-cost-allocation:read", "platform:audit:read"],
  });

  assert.equal(menu.some((item) => item.group === "platform"), false);
});

test("Tenant Admin nao recebe itens Platform", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-admin",
    tenantId: "ten-a",
    roles: ["tenant_admin"],
    permissions: ["tenant_checklists:read", "dashboard:read"],
    enabledModules: ["tenant_checklist", "dashboard"],
  });

  assert.equal(menu.some((item) => item.group === "platform"), false);
  assert.equal(menu.some((item) => item.id === "tenant.checklists"), true);
});

test("Usuario sem permissao nao recebe item protegido", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-viewer",
    tenantId: "ten-a",
    roles: ["viewer"],
    permissions: ["dashboard:read"],
    enabledModules: ["dashboard", "tenant_checklist"],
  });

  assert.equal(menu.some((item) => item.id === "tenant.dashboard"), true);
  assert.equal(menu.some((item) => item.id === "tenant.checklists"), false);
});

test("Item com permissao e modulo aparece", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-ops",
    tenantId: "ten-a",
    roles: ["operator"],
    permissions: ["checklist_runs:read"],
    enabledModules: ["tenant_checklist"],
  });

  assert.equal(menu.some((item) => item.id === "operations.checklists"), true);
});

test("Children sem permissao sao removidos", () => {
  const items: NavigationItem[] = [
    {
      id: "parent",
      label: "Parent",
      path: "/parent",
      icon: "Folder",
      group: "tenant",
      order: 1,
      status: "implemented",
      requiredPermissions: ["parent:read"],
      children: [
        {
          id: "child.allowed",
          label: "Allowed",
          path: "/parent/allowed",
          icon: "Check",
          group: "tenant",
          order: 1,
          status: "implemented",
          requiredPermissions: ["child:read"],
        },
        {
          id: "child.denied",
          label: "Denied",
          path: "/parent/denied",
          icon: "Lock",
          group: "tenant",
          order: 2,
          status: "implemented",
          requiredPermissions: ["child:write"],
        },
      ],
    },
  ];

  const filtered = filterNavigationByPermissions(items, ["child:read"]);

  assert.equal(filtered.length, 1);
  assert.deepEqual(filtered[0].children?.map((item) => item.id), ["child.allowed"]);
});

test("Ordenacao e estavel por order e id", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-admin",
    tenantId: "ten-a",
    roles: ["tenant_admin"],
    permissions: ["dashboard:read", "tenant_checklists:read"],
    enabledModules: ["dashboard", "tenant_checklist"],
  });

  assert.ok(menu.length >= 2);
  assert.equal(menu.some((item) => item.group === "platform"), false);
  const keys = menu.map((item) => `${String(item.order).padStart(8, "0")}:${item.id}`);
  assert.deepEqual(keys, [...keys].sort());
});

test("Item planned/future pode aparecer com permissao e status correto", () => {
  const menu = getMenuForCurrentUser({
    userId: "usr-finance",
    tenantId: "ten-a",
    roles: ["tenant_admin"],
    permissions: ["financial_entries:read", "financial_titles:read"],
    enabledModules: ["finance"],
    scope: "finance",
  });

  // B-SAN3-04a (item 13): /finance, /finance/charges e /finance/payments passaram a "implemented", governados pelas
  // permissões que as rotas e o App.tsx comparam (financial_entries:read / financial_titles:read); /finance/invoices
  // segue "future" e continua aparecendo com a permissão — é o caso "future com permissão" que este teste pina.
  assert.equal(menu.find((item) => item.id === "finance.dashboard")?.status, "implemented");
  assert.equal(menu.find((item) => item.id === "finance.charges")?.status, "implemented");
  assert.equal(menu.find((item) => item.id === "finance.invoices")?.status, "future");
});

// B-SAN3-24 (A9, P-MENU) — Cheques é item IMPLEMENTADO do Financeiro, governado pela mesma permissão que a rota do
// servidor e o PermissionGuard do App.tsx comparam (`cheques:read`): aparece com ela, some sem ela.
test("B-SAN3-24: finance.cheques é implementado e só aparece com cheques:read", () => {
  const actor = { userId: "usr-finance", tenantId: "ten-a", roles: ["finance"], enabledModules: ["finance"], scope: "finance" } as const;
  const withPermission = getMenuForCurrentUser({ ...actor, permissions: ["cheques:read"] });
  const cheques = withPermission.find((item) => item.id === "finance.cheques");
  assert.equal(cheques?.status, "implemented");
  assert.equal(cheques?.path, "/finance/cheques");
  assert.deepEqual(cheques?.requiredPermissions, ["cheques:read"]);
  assert.deepEqual(cheques?.requiredModules, ["finance"]);
  const without = getMenuForCurrentUser({ ...actor, permissions: ["financial_entries:read", "financial_titles:read", "financial_period:read"] });
  assert.equal(without.find((item) => item.id === "finance.cheques"), undefined);
});

// B-SAN3-24 (A9, parte do fechamento; P-MENU) — Fechamento do mês governado por `financial_period:read`.
test("B-SAN3-24: finance.period_closes é implementado e só aparece com financial_period:read", () => {
  const actor = { userId: "usr-finance", tenantId: "ten-a", roles: ["finance"], enabledModules: ["finance"], scope: "finance" } as const;
  const item = getMenuForCurrentUser({ ...actor, permissions: ["financial_period:read"] }).find((entry) => entry.id === "finance.period_closes");
  assert.equal(item?.status, "implemented");
  assert.equal(item?.path, "/finance/fechamento");
  assert.deepEqual(item?.requiredPermissions, ["financial_period:read"]);
  assert.deepEqual(item?.requiredModules, ["finance"]);
  const without = getMenuForCurrentUser({ ...actor, permissions: ["financial_entries:read", "cheques:read"] });
  assert.equal(without.find((entry) => entry.id === "finance.period_closes"), undefined);
});

// B-GRUPO-GESTOR-1b — Painel do grupo governado por `financial_entries:read` e pelo módulo `finance` (o mesmo gate do
// PermissionGuard de /group no App.tsx). A porta real (a marca de gestor do grupo) é do servidor, no /group-panel/*.
test("B-GRUPO-GESTOR-1b: group.panel é implementado, só aparece com financial_entries:read e com o módulo finance", () => {
  const actor = { userId: "usr-manager", tenantId: "ten-a", roles: ["manager"], scope: "finance" } as const;
  const item = getMenuForCurrentUser({ ...actor, permissions: ["financial_entries:read"], enabledModules: ["finance"] }).find((entry) => entry.id === "group.panel");
  assert.equal(item?.status, "implemented");
  assert.equal(item?.path, "/group");
  assert.equal(item?.label, "Painel do grupo");
  assert.deepEqual(item?.requiredPermissions, ["financial_entries:read"]);
  assert.deepEqual(item?.requiredModules, ["finance"]);
  assert.equal(item?.tenantOnly, true);
  const semPermissao = getMenuForCurrentUser({ ...actor, permissions: ["financial_titles:read", "cheques:read"], enabledModules: ["finance"] });
  assert.equal(semPermissao.find((entry) => entry.id === "group.panel"), undefined);
  const semModulo = getMenuForCurrentUser({ ...actor, permissions: ["financial_entries:read"], enabledModules: ["field_operations"] });
  assert.equal(semModulo.find((entry) => entry.id === "group.panel"), undefined);
});

test("nenhum relatedEndpoints do registro expõe rota sensível", () => {
  // Nome de ação legado: a resposta gira a credencial, mas não devolve segredo.
  const ENDPOINT_NAME_ALLOWLIST = ["POST /api/v1/authority-credentials/:credentialId/rotate-password"] as const;
  const endpoints = NAVIGATION_REGISTRY.flatMap((item) => item.relatedEndpoints ?? []);
  const sensitiveNames = endpoints.filter(
    (endpoint) => /secret|token|password/i.test(endpoint) && !ENDPOINT_NAME_ALLOWLIST.includes(endpoint as (typeof ENDPOINT_NAME_ALLOWLIST)[number]),
  );
  assert.deepEqual(sensitiveNames, []);
});

test("Filtro de modulo remove item quando tenant nao possui modulo exigido", () => {
  const filtered = filterNavigationByTenantModules(
    [
      {
        id: "tenant.checklists",
        label: "Checklists",
        path: "/administrator/checklists",
        icon: "ClipboardCheck",
        group: "tenant",
        order: 1,
        status: "implemented",
        requiredPermissions: ["tenant_checklists:read"],
        requiredModules: ["tenant_checklist"],
      },
    ],
    ["dashboard"],
  );

  assert.equal(filtered.length, 0);
});

test("T-ST-36 (B-ASS-04): Minha assinatura aparece com billing:read, sem exigir módulo, e some sem a permissão", () => {
  const withRead = getMenuForCurrentUser({
    userId: "usr-finance",
    tenantId: "ten-a",
    roles: ["finance"],
    permissions: ["billing:read"],
    enabledModules: [],
  });
  const item = withRead.find((entry) => entry.id === "tenant.billing");
  assert.ok(item, "o item aparece com billing:read e nenhum módulo");
  assert.equal(item.path, "/administrator/subscription");

  const withoutRead = getMenuForCurrentUser({
    userId: "usr-operator",
    tenantId: "ten-a",
    roles: ["operator"],
    permissions: ["dashboard:read"],
    enabledModules: ["dashboard"],
  });
  assert.equal(withoutRead.some((entry) => entry.id === "tenant.billing"), false);

  const platform = getMenuForCurrentUser({
    userId: "usr-platform",
    roles: ["super_admin"],
    permissions: ["billing:read", "platform:billing:read"],
  });
  assert.equal(platform.some((entry) => entry.id === "tenant.billing"), false, "ator de plataforma não é cliente");
});

test("acervo no menu aceita concessão individual completa ou leitura do pátio", () => {
  const keys = ["legacy_archive:read", "legacy_archive:read_people", "users.read"];
  const visible = (permissions: string[]) => getMenuForCurrentUser({
    userId: "usr-archive", tenantId: "ten-a", roles: ["operator"],
    permissions, enabledModules: ["patios"],
  }).some((item) => item.id === "tenant.legacyArchive");
  assert.equal(visible(keys), true);
  assert.equal(visible(["legacy_archive:read_yard"]), true);
  assert.equal(visible([]), false);
  for (const key of keys) assert.equal(visible(keys.filter((value) => value !== key)), false, key);
});
