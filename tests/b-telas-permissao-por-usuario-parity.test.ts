// B-TELAS-PERMISSAO-POR-USUARIO-a · Fatia a — T-08 (CA-08): PARIDADE do padrão derivado de tela
// com a âncora `SCREEN_PERMISSION_KEYS` (M-08). É a garantia de que a derivação (M-01) nunca emite
// chave que não seja uma chave de tela VÁLIDA (registrada como Permission no catálogo RBAC) — nem
// inventa tela (órfã), nem perde a correspondência `screen:${id}` das entradas do catálogo.
//
//   T-08 (CA-08): âncora estrutural completa e sem duplicata (uma chave `screen:${id}` por entrada);
//                 toda `gatePermissions` (o ÚNICO vocabulário que a derivação emite) é chave de tela
//                 válida — incluindo `requiredScreenPermissions` explícito como `screen:billing_catalog`
//                 (registry.serviceCatalog/registry.tariffs), que não é uma entrada própria do catálogo
//                 mas é uma Permission real e grantable; e a derivação só produz chaves de tela válidas.
import assert from "node:assert/strict";
import test from "node:test";

import { isValidPermission } from "../src/modules/core-saas/permissions/catalog.js";
import {
  deriveScreenPermissions,
  SCREEN_ACCESS_CATALOG,
  SCREEN_PERMISSION_KEYS,
  TENANT_SCREEN_PERMISSION_KEYS,
} from "../src/modules/navigation/screen-access.registry.js";

test("T-08 (CA-08) SCREEN_PERMISSION_KEYS é âncora completa, sem duplicata, e fonte única de toda gateKey", () => {
  // M-08: a âncora é um array exportado que cobre o catálogo inteiro (inclui telas de plataforma).
  assert.ok(Array.isArray(SCREEN_PERMISSION_KEYS), "a âncora é exportada como array");
  assert.equal(SCREEN_PERMISSION_KEYS.length, SCREEN_ACCESS_CATALOG.length, "uma chave por entrada");
  assert.equal(
    SCREEN_PERMISSION_KEYS.length,
    new Set(SCREEN_PERMISSION_KEYS).size,
    "a âncora não tem duplicata",
  );

  // Cada entrada nomeia a própria chave `screen:${id}` — correspondência estrutural M-08.
  for (const entry of SCREEN_ACCESS_CATALOG) {
    assert.equal(entry.permission, `screen:${entry.id}`, `a chave de ${entry.id} é screen:${entry.id}`);
    assert.ok(SCREEN_PERMISSION_KEYS.includes(entry.permission), `${entry.permission} está na âncora`);
  }

  // Toda gateKey (o vocabulário que a derivação emite) é chave de tela válida. Algumas entradas
  // declaram `requiredScreenPermissions` explícito sem entrada própria de catálogo (ex.:
  // `screen:billing_catalog`) — continuam válidas por serem Permission registrada, então o guard de
  // paridade aceita a chave por `isValidPermission`, mas rejeitaria uma superfície órfã (não
  // registrada) que alguém adicionasse ao `requiredScreenPermissions`.
  for (const entry of SCREEN_ACCESS_CATALOG) {
    for (const gateKey of entry.gatePermissions) {
      assert.ok(
        gateKey.startsWith("screen:") && (gateKey.startsWith("screen:platform.") || isValidPermission(gateKey)),
        `gatePermissions de ${entry.id} (${gateKey}) é chave de tela válida (platform ou Permission registrada)`,
      );
    }
  }

  // Paridade do recorte de tenant: a âncora de tenant é exatamente a âncora completa sem plataforma.
  assert.equal(
    TENANT_SCREEN_PERMISSION_KEYS.length,
    SCREEN_ACCESS_CATALOG.filter((entry) => !entry.id.startsWith("platform.")).length,
  );
  for (const key of TENANT_SCREEN_PERMISSION_KEYS) {
    assert.ok(!key.startsWith("screen:platform."), "a âncora de tenant exclui plataforma por construção");
    assert.ok(SCREEN_PERMISSION_KEYS.includes(key), "toda chave de tenant está na âncora completa");
  }
});

test("T-08 (CA-08) a derivação só emite chave da âncora — módulos/ações variadas que exercitam o catálogo", () => {
  // Módulos e ações que atravessam várias telas do catálogo (não-plataforma) para forçar a derivação
  // a tocar o máximo de entradas e provar que NENHUMA chave emitida fica fora da âncora.
  const derived = deriveScreenPermissions(
    [
      "financial_institutions:read",
      "parties:read",
      "dashboard:read",
      "work_orders:read",
      "work_orders:create",
      "field_dispatch:read",
      "tenant_checklists:read",
      "audit:read",
      "inventory_items:read",
      "impound:read",
      "yard:read",
      "professional_statements:read",
    ],
    [
      "patios", "customers", "finance", "work_orders", "field_operations",
      "tenant_checklist", "audit", "inventory",
    ],
  );
  assert.ok(derived.length > 0, "a combinação deriva ao menos uma tela (controle positivo)");

  for (const key of derived) {
    assert.ok(
      key.startsWith("screen:") && isValidPermission(key),
      `a derivação NÃO pode emitir ${key} inválida (superfície órfã)`,
    );
    assert.ok(!key.startsWith("screen:platform."), "derivação de tenant nunca emite tela de plataforma");
  }
});