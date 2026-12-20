// B-J4-FINANCEIRO-DIA (plano-B-J4-FINANCEIRO-DIA, EMENDA R2) — T-08/CA-01: catálogo em memória.
// `financial_entries:reverse` (Estornar) nasce BLOQUEADA para super_admin e platform_admin no efetivo FINAL
// (papel, união de papéis) por born-block no catálogo; tenant_admin, finance e legacy_finance mantêm a chave
// (decisoes-dono.md:1204-1206 — "Só Admin da org mantém"). Papel misto que some um papel bloqueado a outro
// continua bloqueado (basta um papel bloqueado). O par persistente (line global de super_admin) é a migração
// DELETE, coberta em T-01/-db. Esta perna de memória cobre a face real de platform_admin (papel sem linha em
// `roles`, que só existe como pseudo-papel de JWT — cf. permission-catalog-db-parity.test.ts).
import assert from "node:assert/strict";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  FINANCIAL_ENTRIES_REVERSE_ADMIN_BORN_BLOCKED,
  FINANCIAL_ENTRIES_REVERSE_BORN_BLOCKED_ROLES,
  FINANCIAL_ENTRIES_REVERSE_KEEPER_ROLES,
  ROLE_PERMISSIONS,
  applyFinancialEntriesReverseBornBlock,
  resolvePermissionsForRoles,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";

const REVERSE = "financial_entries:reverse" as const satisfies Permission;
const UPDATE = "financial_entries:update" as const satisfies Permission;
const BLOQUEADOS = ["super_admin", "platform_admin"] as const satisfies readonly Role[];
const MANTEM = ["tenant_admin", "finance", "legacy_finance"] as const satisfies readonly Role[];

// Matriz INDEPENDENTE do catálogo, escrita à mão a partir de decisoes-dono.md:1204-1206 e da concessão 03b:
// super_admin/platform_admin PERDEM a chave; tenant_admin/finance/legacy_finance MANTÊM.
const MATRIZ: Partial<Record<Role, boolean>> = {
  super_admin: false,
  platform_admin: false,
  tenant_admin: true,
  finance: true,
  legacy_finance: true,
};

test("[CA-01] catálogo: super_admin/platform_admin sem reverse (sozinhos ou só com papel que não estorna); com tenant_admin/finance/legacy_finance, com reverse", () => {
  // (a) os 5 papéis do invariante, no objeto estático ROLE_PERMISSIONS.
  for (const role of BLOQUEADOS) {
    assert.equal(
      (ROLE_PERMISSIONS[role] as readonly string[]).includes(REVERSE),
      MATRIZ[role],
      `${role} deve nascer SEM ${REVERSE}`,
    );
  }
  for (const role of MANTEM) {
    assert.equal(
      (ROLE_PERMISSIONS[role] as readonly string[]).includes(REVERSE),
      MATRIZ[role],
      `${role} deve manter ${REVERSE}`,
    );
  }

  // (b) união de papéis na memória (resolvePermissionsForRoles) — D-DONO-2012-ESTORNO-PAPEL-MISTO (20/12, resposta (b)):
  // papel de plataforma JUNTO com papel da organização que estorna (tenant_admin, finance, legacy_finance) conserva o
  // estorno; papel de plataforma sozinho, ou só com papel que não estorna, segue SEM.
  for (const mixed of [["super_admin", "tenant_admin"], ["platform_admin", "finance"], ["super_admin", "legacy_finance"]] as const) {
    const permissions = resolvePermissionsForRoles([...mixed]);
    assert.equal(permissions.includes(REVERSE), true, `${mixed.join("+")} conserva ${REVERSE} (papel da organização)`);
    assert.equal(permissions.includes(UPDATE), true, `${mixed.join("+")} conserva ${UPDATE}`);
  }
  for (const mixed of [["super_admin"], ["platform_admin"], ["super_admin", "platform_admin"], ["super_admin", "manager"]] as const) {
    const permissions = resolvePermissionsForRoles([...mixed]);
    assert.equal(permissions.includes(REVERSE), false, `${mixed.join("+")} deve continuar SEM ${REVERSE}`);
    assert.equal(permissions.includes(UPDATE), true, `o resto da união de ${mixed.join("+")} segue intacto (${UPDATE} não é bloqueado)`);
  }

  // (c) controles positivos: cada papel mantenedor sozinho conserva a chave.
  for (const role of MANTEM) {
    assert.equal(resolvePermissionsForRoles([role]).includes(REVERSE), true, `${role} sozinho conserva ${REVERSE}`);
  }

  // (d) as constantes do born-block espelham exatamente o desenho do plano.
  assert.deepEqual([...FINANCIAL_ENTRIES_REVERSE_ADMIN_BORN_BLOCKED].sort(), [REVERSE].sort());
  assert.deepEqual([...FINANCIAL_ENTRIES_REVERSE_BORN_BLOCKED_ROLES].sort(), [...BLOQUEADOS].sort());
  assert.deepEqual([...FINANCIAL_ENTRIES_REVERSE_KEEPER_ROLES].sort(), [...MANTEM].sort());

  // (e) o aplicador literal: sem papel bloqueado, nada muda; com um papel bloqueado, só a chave bloqueada sai.
  assert.deepEqual(
    applyFinancialEntriesReverseBornBlock([REVERSE, UPDATE], ["manager"]),
    [REVERSE, UPDATE],
    "sem papel bloqueado, o aplicador preserva a lista",
  );
  assert.deepEqual(
    applyFinancialEntriesReverseBornBlock([REVERSE, UPDATE], ["manager", "super_admin"]),
    [UPDATE],
    "com super_admin, o aplicador remove só a chave bloqueada",
  );
  // Aplicador com allow individual já somado: plataforma sozinha perde; com papel da organização, conserva.
  assert.deepEqual(applyFinancialEntriesReverseBornBlock([REVERSE, UPDATE], ["platform_admin"]), [UPDATE], "plataforma sozinha não estorna");
  assert.deepEqual(
    applyFinancialEntriesReverseBornBlock([REVERSE, UPDATE], ["super_admin", "finance"]),
    [REVERSE, UPDATE],
    "plataforma + financeiro conserva o estorno",
  );
});