import assert from "node:assert/strict";
import test from "node:test";

// ── extractModuleAccess & grantedModuleKeys ──

test("extractModuleAccess extrai módulo e nível de papéis module_*", async () => {
  const { extractModuleAccess } = await import("../src/modules/auth/auth.adapter");

  const result = extractModuleAccess([
    "tenant_admin",
    "module_financeiro_view",
    "module_estoque_edit",
    "operator",
    "module_patios_view",
  ]);

  assert.deepEqual(result, [
    { module: "financeiro", level: "view" },
    { module: "estoque", level: "edit" },
    { module: "patios", level: "view" },
  ]);
});

test("extractModuleAccess retorna vazio quando não há papéis de módulo", async () => {
  const { extractModuleAccess } = await import("../src/modules/auth/auth.adapter");
  assert.deepEqual(extractModuleAccess(["tenant_admin", "operator"]), []);
  assert.deepEqual(extractModuleAccess([]), []);
});

test("grantedModuleKeys deduplica módulos com view e edit", async () => {
  const { grantedModuleKeys } = await import("../src/modules/auth/auth.adapter");

  const keys = grantedModuleKeys([
    "module_financeiro_view",
    "module_financeiro_edit",
    "module_estoque_view",
    "tenant_admin",
  ]);

  assert.deepEqual(keys.sort(), ["estoque", "financeiro"]);
});

// ── isModuleRole, profileRolesOnly, countModuleAccessRoles ──

test("isModuleRole identifica papéis de módulo", async () => {
  const { isModuleRole } = await import("../src/modules/users/users.adapter");

  assert.equal(isModuleRole("module_financeiro_view"), true);
  assert.equal(isModuleRole("module_estoque_edit"), true);
  assert.equal(isModuleRole("tenant_admin"), false);
  assert.equal(isModuleRole("operator"), false);
  assert.equal(isModuleRole(""), false);
});

test("profileRolesOnly filtra papéis de módulo", async () => {
  const { profileRolesOnly } = await import("../src/modules/users/users.adapter");

  const result = profileRolesOnly([
    "tenant_admin",
    "module_financeiro_view",
    "operator",
    "module_patios_edit",
  ]);

  assert.deepEqual(result, ["tenant_admin", "operator"]);
});

test("countModuleAccessRoles conta só papéis de módulo", async () => {
  const { countModuleAccessRoles } = await import("../src/modules/users/users.adapter");

  assert.equal(
    countModuleAccessRoles(["tenant_admin", "module_financeiro_view", "module_estoque_edit"]),
    2,
  );
  assert.equal(countModuleAccessRoles(["operator"]), 0);
  assert.equal(countModuleAccessRoles([]), 0);
});

// ── formatUserRoles não exibe papéis de módulo ──

test("formatUserRoles omite papéis module_* dos chips de perfil", async () => {
  const { formatUserRoles } = await import("../src/modules/users/users.adapter");

  const label = formatUserRoles(["tenant_admin", "module_financeiro_view", "module_patios_edit"]);
  assert.ok(!label.includes("module_"), `label não deve conter "module_": ${label}`);
  assert.ok(label.length > 0 && label !== "—", "deve ter ao menos o rótulo do perfil");
});

test("formatUserRoles retorna '—' quando só há papéis de módulo", async () => {
  const { formatUserRoles } = await import("../src/modules/users/users.adapter");

  assert.equal(formatUserRoles(["module_financeiro_view"]), "—");
});

// ── MODULE_NAV ──

test("MODULE_NAV tem os 12 módulos do inventário", async () => {
  const { MODULE_NAV } = await import("../src/layouts/appSidebarNav");

  const expected = [
    "painel", "os", "despacho", "orcamentos", "vistorias", "frota",
    "cadastros", "estoque", "financeiro", "remuneracoes", "patios", "telemetria",
  ];

  assert.deepEqual(Object.keys(MODULE_NAV).sort(), expected.sort());
});

test("MODULE_NAV — cada módulo tem ao menos 1 NavItem com path", async () => {
  const { MODULE_NAV } = await import("../src/layouts/appSidebarNav");

  for (const [mod, items] of Object.entries(MODULE_NAV)) {
    assert.ok(
      Array.isArray(items) && items.length > 0,
      `${mod} deve ter ao menos 1 item`,
    );
    for (const item of items) {
      assert.ok(
        typeof (item as { path?: string }).path === "string",
        `${mod}: item deve ter path`,
      );
    }
  }
});

// ── ACCESS_MODULE_ROLE_PREFIX ──

test("ACCESS_MODULE_ROLE_PREFIX exportado como 'module_'", async () => {
  const { ACCESS_MODULE_ROLE_PREFIX } = await import("../src/layouts/appSidebarNav");
  assert.equal(ACCESS_MODULE_ROLE_PREFIX, "module_");
});
