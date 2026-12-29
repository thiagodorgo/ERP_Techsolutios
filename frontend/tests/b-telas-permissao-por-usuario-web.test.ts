import assert from "node:assert/strict";
import test from "node:test";

import { canPermission, hasAnyPermission, type PermissionDecisionInput } from "../src/providers/permission-logic";

// B-TELAS-PERMISSAO-POR-USUARIO-b (T-05/T-E6, parte pura) — o predicado único de tela: `screen:*` decide SÓ
// pelo conjunto efetivo vindo do menu (deny já aplicado, derivação incluída), SEM bypass de administrador de
// plataforma. As chaves de ação seguem o predicado antigo (papel OU administrador de plataforma).

const adminInput: PermissionDecisionInput = {
  roles: ["Super Admin"],
  permissions: ["platform:tenants:read"],
  allowedScreenPermissions: new Set<string>(),
};

test("tela derivada no conjunto efetivo abre (manager moderno sem a chave no login)", () => {
  const input: PermissionDecisionInput = {
    roles: ["Gestor Operacional"],
    permissions: ["vehicles:read"], // a chave vem derivada do menu, NÃO do login
    allowedScreenPermissions: new Set(["screen:registry.vehicles"]),
  };
  assert.equal(canPermission("screen:registry.vehicles", input), true);
  assert.equal(canPermission("vehicles:read", input), true);
});

test("deny de tela vence até para administrador de plataforma (sem bypass em screen:*)", () => {
  // A chave NÃO está no conjunto efetivo → negada, mesmo com papel Super Admin e platform:tenants:read.
  assert.equal(canPermission("screen:registry.vehicles", adminInput), false);
  assert.equal(canPermission("screen:impound_settlement", adminInput), false);
});

test("chave legacy de tela respeita o conjunto efetivo (presente → abre, ausente → fecha)", () => {
  const withKey: PermissionDecisionInput = {
    roles: [],
    permissions: [],
    allowedScreenPermissions: new Set(["screen:impound_settlement", "screen:patios.cash"]),
  };
  assert.equal(canPermission("screen:impound_settlement", withKey), true);
  assert.equal(canPermission("screen:patios.cash", withKey), true);
  assert.equal(canPermission("screen:finance.fiscalDocuments", withKey), false);
});

test("ação continua com bypass de administrador de plataforma, tela nunca", () => {
  assert.equal(canPermission("financial_entries:read", adminInput), true, "ação tem bypass");
  assert.equal(canPermission("screen:anything", adminInput), false, "tela não tem bypass");
  // O bypass só existe para administrador de plataforma: papel comum sem a chave de ação é negado.
  const plain: PermissionDecisionInput = { roles: ["Financeiro"], permissions: [], allowedScreenPermissions: new Set() };
  assert.equal(canPermission("some_unknown_action", plain), false);
});

test("hasAny mistura tela (conjunto efetivo) e ação (papel/bypass)", () => {
  const input: PermissionDecisionInput = {
    roles: ["Financeiro"],
    permissions: ["financial_entries:read"],
    allowedScreenPermissions: new Set(["screen:finance.payouts"]),
  };
  assert.equal(hasAnyPermission(["screen:finance.payouts"], input), true);
  assert.equal(hasAnyPermission(["screen:finance.statement", "financial_entries:read"], input), true);
  assert.equal(hasAnyPermission(["screen:finance.statement"], input), false);
});

test("conjunto efetivo vazio (menu em carregamento ou erro) é fail-closed para toda tela", () => {
  const empty: PermissionDecisionInput = { roles: ["Super Admin"], permissions: ["platform:tenants:read"], allowedScreenPermissions: new Set() };
  assert.equal(hasAnyPermission(["screen:registry.vehicles"], empty), false);
  assert.equal(canPermission("screen:registry.vehicles", empty), false);
});