import assert from "node:assert/strict";
import test from "node:test";

import {
  DELEGATED_ONLY_PERMISSIONS,
  M01_ADMIN_BORN_BLOCKED,
  PERMISSION_CATALOG,
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  FLEET_SCREEN_PERMISSION_KEYS,
  LOCATION_SCREEN_KEYS,
  LEGACY_ACCESS_PERMISSION_KEYS,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

// B-LEG-M11-07 — M5 herancaAdmM1107: a herança de permissões dos administradores é provada por CATÁLOGO
// (fonte única, sem banco e sem ator onipotente). Fatos medidos em catalog.ts:
//   • super_admin (:791) = semPresentationKeys(DEFAULT_ADMIN_PERMISSIONS); platform_admin (:1203)
//     recebe ainda a exceção nominal legacy_import:write do B-LEG-M10-05p;
//   • tenant_admin (:792) = TENANT_ADMIN_PERMISSIONS (:631-632) + as 4 chaves de apresentação (R4,
//     decisoes-dono.md:1393) = DEFAULT_ADMIN_PERMISSIONS SEM `platform:` e `impound:record_entry_inspection`,
//     COM as 4 chaves born-blocked (lista explícita). super_admin/platform_admin permanecem SEM as 4.
// Asserções por igualdade de conjunto derivada dos exportados — nunca chaves hardcoded além do necessário.

type KeySet = ReadonlySet<string>;
const catalog = (): KeySet => new Set(PERMISSION_CATALOG as readonly string[]);
const blocked = (): KeySet =>
  new Set([
    ...PRESENTATION_ADMIN_BORN_BLOCKED,
    ...DELEGATED_ONLY_PERMISSIONS,
    ...M01_ADMIN_BORN_BLOCKED,
    ...AUCTION_SEND_LOT_BORN_BLOCKED,
    "purchase_orders:approve",
    ...DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED,
    ...AUCTION_PICKUP_REVOKE_INDIVIDUAL,
    "work_orders:claim",
  ]);

const withoutBlocked = (keys: readonly string[]): string[] =>
  keys.filter((key) => !blocked().has(key));

// B-FROTA-SEG (CA-01) — as 8 telas de Frota saem da HERANÇA dos três administradores (governo por
// acesso nominal): `ROLE_PERMISSIONS` dos admin deriva do catálogo MENOS as chaves de tela de Frota.
const fleetScreens = (): KeySet => new Set([
  ...FLEET_SCREEN_PERMISSION_KEYS,
  // Localização (RBAC_MATRIX.md, F8): Rastreamento e Quilometragem são só por concessão pessoal; nenhum papel herda.
  ...LOCATION_SCREEN_KEYS,
] as readonly string[]);
const withoutFleetScreens = (keys: readonly string[]): string[] =>
  keys.filter((key) => !fleetScreens().has(key));

// B-LEG-M10-05p — exceção nominal e FECHADA: `legacy_import:write` NÃO é herança de super_admin
// (fica fora de DEFAULT_ADMIN_PERMISSIONS), mas entra nominalmente em tenant_admin e platform_admin.
// Não pertence a DELEGATED_ONLY_PERMISSIONS nem a PRESENTATION_ADMIN_BORN_BLOCKED (05p-2.2.1).
const LEGACY_IMPORT_WRITE_EXCEPTION: readonly string[] = ["legacy_import:write"];

// B-LEG-M10-03b (R3/R4) — `mobile:tow:intake` é catalog-only: nenhum papel a recebe por DERIVAÇÃO
// (DEFAULT_ADMIN_PERMISSIONS a exclui, como impound:record_entry_inspection e legacy_import:write); só a
// concessão nominal individual a entrega ao guincheiro. Fica FORA dos três administradores.
const CATALOG_ONLY_NO_ROLE: readonly string[] = ["mobile:tow:intake"];

// B-LEG-M06-09 (F1) — `auction:send_lot` NÃO é herança de DEFAULT_ADMIN_PERMISSIONS: super_admin/platform_admin derivam
// SEM a chave; tenant_admin a recebe nominalmente (B-PERM-LEILAO-ENVIO-ADMIN).
const AUCTION_SEND_LOT_BORN_BLOCKED: readonly string[] = ["auction:send_lot"];

// B-LEG-M06-05a (decisoes-dono.md:1129 e :1140) — `auction:pickup_authorization_revoke` é chave INDIVIDUAL: nenhum dos
// três administradores a recebe por papel; só concessão individual vigente.
const AUCTION_PICKUP_REVOKE_INDIVIDUAL: readonly string[] = ["auction:pickup_authorization_revoke"];

// B-GRV-MIGRACAO-MIDIA — `legacy_import:media_upload` NÃO é herança de super_admin nem de platform_admin (born-block
// no efetivo final e fora de DEFAULT_ADMIN_PERMISSIONS); entra nominalmente SÓ em tenant_admin.
const LEGACY_MEDIA_UPLOAD_TENANT_ONLY: readonly string[] = ["legacy_import:media_upload"];
const LEGACY_IMPORT_RUN_TENANT_ONLY: readonly string[] = ["legacy_import:run"];

// B-FROTA-COMPRAS fatia (a) — `suppliers:workshop` nasce BLOQUEADA (D-DONO-1312-SEM-PERMISSAO-NAO-APARECE):
// fora de DEFAULT_ADMIN_PERMISSIONS, então nenhum dos três administradores a deriva; só concessão explícita.
const WORKSHOP_KEYS_BORN_BLOCKED: readonly string[] = ["suppliers:workshop", "maintenance_orders:workshop"];

// B-FROTA-DANO-APROVACAO (D-DONO-1812-PERMISSOES-LEGADO) — `damages:approve_discount` nasce BLOQUEADA para
// super_admin e platform_admin (fora de DEFAULT_ADMIN_PERMISSIONS), mas tenant_admin a recebe por inserção
// nominal (TENANT_ADMIN_PERMISSIONS), como o molde de `legacy_import:write`.
const DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED: readonly string[] = ["damages:approve_discount"];
// B-FROTA-COMPRAS fatia (b) — as chaves da cotação de compra nascem BLOQUEADAS (CA-08): fora de
// DEFAULT_ADMIN_PERMISSIONS, nenhum dos três administradores as deriva; só concessão explícita por pessoa.
const PURCHASE_QUOTE_KEYS_BORN_BLOCKED: readonly string[] = [
  "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:approve", "purchase_quotes:share",
];
const PURCHASE_ORDER_KEYS_BORN_BLOCKED: readonly string[] = ["purchase_orders:update", "purchase_orders:receive", "purchase_orders:approve"];
// D-DONO-0101-FROTA-TABELA-APROVADA — o administrador da organização recebe NOMINALMENTE as telas e ações da Frota, da
// localização e das compras; os dois perfis da plataforma continuam sem elas.
const FLEET_APPROVED_TENANT_ONLY: readonly string[] = [
  "screen:registry.vehicles", "screen:fleet.fuel", "screen:fleet.maintenance", "maintenance_orders:workshop",
  "suppliers:workshop", "screen:fleet.fines", "screen:fleet.insurance", "screen:fleet.damages", "screen:fleet.statement",
  "screen:fleet.statementDetail", "screen:telemetry.quilometragem", "screen:telemetry.rastreamento",
  "screen:fleet.purchase-orders", "purchase_orders:update", "purchase_orders:receive", "screen:fleet.purchase-quotes",
  "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", "purchase_quotes:approve",
];
const PURCHASE_ORDER_TENANT_BLOCKED: readonly string[] = ["purchase_orders:update", "purchase_orders:receive"];

// B-SEG-PERM-NOVA-BLOQUEADA (R7.8, decisoes-dono.md:1206) — `financial_entries:reverse` sai da herança de
// super_admin e platform_admin (entram em DELIBERATE_REVOCATIONS no catalog); tenant_admin/finance seguem com ela.
// B-J4-FINANCEIRO-DIA (trem 20/12, união com o #979) — a mesma retirada, pela EMENDA R2 do B-J4; uma constante só
// para não duplicar a chave nas uniões abaixo.
// B-LEG-M03-08a — a mesma retirada no estorno da quitação do pátio (plataforma sozinha não estorna).
// B-CAIXA-SAIDAS — a mesma retirada nas saídas do caixa do pátio (registrar e autorizar).
const REVERSE_ADMIN_WITHDRAWN: readonly string[] = [
  "financial_entries:reverse", "charging:reverse_settlement", "charging:cash_out", "charging:cash_out_approve",
];

// B-USERS-CONCESSAO-PAINEL (decisoes-dono.md:1216) — dar e tirar a Visão da organização: dos três administradores, só
// tenant_admin.
const ORGANIZATION_VIEW_TENANT_ONLY: readonly string[] = ["users:grant_organization_view"];
// B-LEG-M13-03 F2 (decisoes-dono.md:2631) — a tela Estoque em custódia: dos três administradores, só tenant_admin.
const STOCK_SCREEN_TENANT_ONLY: readonly string[] = ["screen:reports.stock"];
// B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE) — a tela Faturamento: a mesma regra do Estoque em custódia.
const BILLING_SCREEN_TENANT_ONLY: readonly string[] = ["screen:reports.billing"];
// B-PAGINA-DO-CAIXA F2 (decisoes-dono.md:2834) — a tela Caixa: dos três administradores, só tenant_admin.
const CASH_SCREEN_TENANT_ONLY: readonly string[] = ["screen:patios.cash"];
// B-LEG-M09-02 (decisoes-dono.md:1212) — a tela Órgãos e unidades: dos três administradores, só tenant_admin.
const AUTHORITY_UNITS_SCREEN_TENANT_ONLY: readonly string[] = ["screen:registry.authorityUnits"];
// B-LEG-M05-07 (decisoes-dono.md:2996) — o edital mensal: dos três administradores, só tenant_admin.
const NOTICE_EDICT_TENANT_ONLY: readonly string[] = ["impound:notice_edict", "screen:reports.noticeEdict"];
// A saída do veículo (decisoes-dono.md:2000) e a tela de CT-e (decisoes-dono.md:1386): dos três administradores, só tenant_admin.
const YARD_EXIT_AND_CTE_TENANT_ONLY: readonly string[] = ["impound:yard_exit_checklist_execute", "screen:patios:processo:cte"];
// Triagem: as duas chaves são apenas do administrador da organização.
const AUTHORITY_REMOVALS_TENANT_ONLY: readonly string[] = ["authority_removals:read", "authority_removals:receive"];
// B-LEG-M05-01 (decisoes-dono.md:1186, RBAC_MATRIX.md) — repasse do pátio: dos três administradores, só tenant_admin.
// B-LEG-M05-05 (decisoes-dono.md:1217) — a mesma regra em decidir a pendência de repasse.
const PAYOUTS_TENANT_ONLY: readonly string[] = ["payouts:read", "payouts:manage_rules", "payouts:reconcile", "screen:patios.yardPayoutRules", "screen:finance.payouts"];

const expectedSuperAdmin = withoutFleetScreens(
  withoutBlocked([...catalog()]).filter(
    (key) =>
      ![
        ...LEGACY_IMPORT_WRITE_EXCEPTION,
        ...CATALOG_ONLY_NO_ROLE,
        ...AUCTION_SEND_LOT_BORN_BLOCKED,
        ...LEGACY_MEDIA_UPLOAD_TENANT_ONLY,
        ...LEGACY_IMPORT_RUN_TENANT_ONLY,
        ...WORKSHOP_KEYS_BORN_BLOCKED,
        ...DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED,
        ...PURCHASE_QUOTE_KEYS_BORN_BLOCKED,
        ...PURCHASE_ORDER_KEYS_BORN_BLOCKED,
        ...REVERSE_ADMIN_WITHDRAWN,
        ...ORGANIZATION_VIEW_TENANT_ONLY,
        ...STOCK_SCREEN_TENANT_ONLY,
        ...BILLING_SCREEN_TENANT_ONLY,
        ...CASH_SCREEN_TENANT_ONLY,
        ...AUTHORITY_UNITS_SCREEN_TENANT_ONLY,
        ...NOTICE_EDICT_TENANT_ONLY,
        ...YARD_EXIT_AND_CTE_TENANT_ONLY,
        ...AUTHORITY_REMOVALS_TENANT_ONLY,
        ...PAYOUTS_TENANT_ONLY,
      ].includes(key),
  ),
);
const expectedPlatformAdmin = [...expectedSuperAdmin, ...LEGACY_IMPORT_WRITE_EXCEPTION];
const delegatedOnly = (): KeySet => new Set(DELEGATED_ONLY_PERMISSIONS as readonly string[]);
// R4 (decisoes-dono.md:1393): tenant_admin = catálogo sem `platform:`, sem as só-delegáveis e sem as
// catalog-only (mobile:tow:intake), COM as 4 born-blocked.
const expectedTenantAdmin = [...FLEET_APPROVED_TENANT_ONLY, ...withoutFleetScreens(
  [...catalog()].filter(
    (key) =>
      !key.startsWith("platform:") &&
      !delegatedOnly().has(key) &&
      !M01_ADMIN_BORN_BLOCKED.has(key as never) &&
      !CATALOG_ONLY_NO_ROLE.includes(key) &&
      !WORKSHOP_KEYS_BORN_BLOCKED.includes(key) &&
      !PURCHASE_QUOTE_KEYS_BORN_BLOCKED.includes(key) &&
      !PURCHASE_ORDER_TENANT_BLOCKED.includes(key) &&
      !AUCTION_PICKUP_REVOKE_INDIVIDUAL.includes(key) &&
      key !== "work_orders:claim",
  ),
)];

const sorted = (set: KeySet): string[] => [...set].sort();
const sameSet = (actual: readonly string[] | undefined, expected: readonly string[]): void => {
  assert.ok(actual, "papel existe em ROLE_PERMISSIONS");
  assert.deepEqual(sorted(new Set(actual)), sorted(new Set(expected)));
};

// As 22 chaves do mandato B-LEG-M11-07 (19 ativas + 3 dormentes de rota). A herança M5 responde:
// nenhuma delas exige grant novo — todas chegam aos três administradores via catálogo.
const MANDATE_KEYS: readonly string[] = [
  "yard:read",
  "branches:read",
  "dashboard:read",
  "notifications:read",
  "notifications:update",
  "impound:notify",
  "impound:read_notifications",
  "release:process",
  "impound:read",
  "late_entry:grant",
  "impound:transition",
  "charging:settle",
  "reports:money:read",
  "inventory_items:read",
  "cycle_counts:read",
  "cycle_counts:create",
  "reports:read",
  "reports:statistics",
  "reports:yard_in_out",
  "parties:external_lookup",
  "parties:screen_authorized_transporters",
  "screen:impound_settlement",
];

test("B-LEG-M11-07 herancaAdmM1107: super_admin e platform_admin diferem exatamente por legacy_import:write", () => {
  sameSet(ROLE_PERMISSIONS.super_admin, expectedSuperAdmin);
  sameSet(ROLE_PERMISSIONS.platform_admin, expectedPlatformAdmin);

  // Duas diferenças exatas (não igualdade literal de listas): a 05p dá a chave nominal SÓ a platform_admin.
  const superSet = new Set(ROLE_PERMISSIONS.super_admin);
  const platformSet = new Set(ROLE_PERMISSIONS.platform_admin);
  assert.deepEqual(
    sorted(new Set([...platformSet].filter((key) => !superSet.has(key)))),
    [...LEGACY_IMPORT_WRITE_EXCEPTION],
    "platform_admin − super_admin === ['legacy_import:write']",
  );
  assert.deepEqual(
    sorted(new Set([...superSet].filter((key) => !platformSet.has(key)))),
    [],
    "super_admin − platform_admin === []",
  );

  // Nenhuma chave born-blocked/delegada sobrevive no super-papel; e a 05p nasce negada a super_admin.
  for (const key of blocked()) {
    assert.equal(superSet.has(key), false, `${key} nasce bloqueada`);
  }
  assert.equal(superSet.has("legacy_import:write"), false, "legacy_import:write nasce negado a super_admin");
});

test("B-LEG-M11-07 herancaAdmM1107: tenant_admin = catálogo sem platform: (com as 4 chaves born-blocked)", () => {
  sameSet(ROLE_PERMISSIONS.tenant_admin, expectedTenantAdmin);

  // Sem nenhuma chave platform:* (território só dos super-papéis).
  const tenant = new Set(ROLE_PERMISSIONS.tenant_admin);
  for (const key of catalog()) {
    if (key.startsWith("platform:")) {
      assert.equal(tenant.has(key), false, `tenant_admin não herda ${key}`);
    }
  }
  // R4 (decisoes-dono.md:1393): as 4 chaves born-blocked ESTÃO; a única só-delegável
  // (impound:record_entry_inspection) continua FORA do tenant_admin (nasce só por concessão individual).
  for (const key of PRESENTATION_ADMIN_BORN_BLOCKED) {
    assert.equal(tenant.has(key), true, `tenant_admin recebe ${key} (R4)`);
  }
  for (const key of DELEGATED_ONLY_PERMISSIONS) {
    assert.equal(tenant.has(key as string), false, `tenant_admin não herda ${key} (delegada-only)`);
  }
  // B-FROTA-DANO-APROVACAO: tenant_admin recebe a chave por inserção nominal (bloqueada só para os super-papéis).
  for (const key of DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED) {
    assert.equal(tenant.has(key), true, `tenant_admin recebe ${key} (nominal)`);
  }
});

test("B-LEG-M11-07 herancaAdmM1107: tenant_admin ∪ platform:* === platform_admin ∪ born-block", () => {
  const tenant = new Set(ROLE_PERMISSIONS.tenant_admin);
  const platformKeys = [...catalog()].filter((key) => key.startsWith("platform:"));
  const union = new Set([...tenant, ...platformKeys]);
  const platformPlusBlocked = new Set([
    ...ROLE_PERMISSIONS.platform_admin,
    ...PRESENTATION_ADMIN_BORN_BLOCKED,
    ...DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED,
    ...LEGACY_MEDIA_UPLOAD_TENANT_ONLY,
    ...LEGACY_IMPORT_RUN_TENANT_ONLY,
    ...REVERSE_ADMIN_WITHDRAWN,
    ...AUCTION_SEND_LOT_BORN_BLOCKED,
    "purchase_orders:approve",
    ...ORGANIZATION_VIEW_TENANT_ONLY,
    ...STOCK_SCREEN_TENANT_ONLY,
    ...BILLING_SCREEN_TENANT_ONLY,
    ...CASH_SCREEN_TENANT_ONLY,
    ...AUTHORITY_UNITS_SCREEN_TENANT_ONLY,
    ...NOTICE_EDICT_TENANT_ONLY,
    ...YARD_EXIT_AND_CTE_TENANT_ONLY,
    ...AUTHORITY_REMOVALS_TENANT_ONLY,
    ...PAYOUTS_TENANT_ONLY,
    ...FLEET_APPROVED_TENANT_ONLY,
  ]);
  assert.deepEqual(sorted(union), sorted(platformPlusBlocked));

  const superPlusBlocked = new Set([
    ...ROLE_PERMISSIONS.super_admin,
    ...PRESENTATION_ADMIN_BORN_BLOCKED,
    ...LEGACY_IMPORT_WRITE_EXCEPTION,
    ...DAMAGE_DISCOUNT_APPROVAL_BORN_BLOCKED,
    ...LEGACY_MEDIA_UPLOAD_TENANT_ONLY,
    ...LEGACY_IMPORT_RUN_TENANT_ONLY,
    ...REVERSE_ADMIN_WITHDRAWN,
    ...AUCTION_SEND_LOT_BORN_BLOCKED,
    "purchase_orders:approve",
    ...ORGANIZATION_VIEW_TENANT_ONLY,
    ...STOCK_SCREEN_TENANT_ONLY,
    ...BILLING_SCREEN_TENANT_ONLY,
    ...CASH_SCREEN_TENANT_ONLY,
    ...AUTHORITY_UNITS_SCREEN_TENANT_ONLY,
    ...NOTICE_EDICT_TENANT_ONLY,
    ...YARD_EXIT_AND_CTE_TENANT_ONLY,
    ...AUTHORITY_REMOVALS_TENANT_ONLY,
    ...PAYOUTS_TENANT_ONLY,
    ...FLEET_APPROVED_TENANT_ONLY,
  ]);
  assert.deepEqual(sorted(union), sorted(superPlusBlocked));
});

test("B-LEG-M11-07 herancaAdmM1107: as 22 chaves chegam por herança aos 3 administradores", () => {
  const superSet = new Set(ROLE_PERMISSIONS.super_admin);
  const platformSet = new Set(ROLE_PERMISSIONS.platform_admin);
  const tenantSet = new Set(ROLE_PERMISSIONS.tenant_admin);

  assert.equal(MANDATE_KEYS.length, 22);
  assert.equal(new Set(MANDATE_KEYS).size, 22, "chaves do mandato únicas");

  for (const key of MANDATE_KEYS) {
    // As 3 dormentes ainda pertencem ao catálogo via spread do catálogo legado (catalog.ts:426).
    assert.equal(catalog().has(key), true, `${key} no PERMISSION_CATALOG`);
    if (LEGACY_ACCESS_PERMISSION_KEYS.includes(key as never)) {
      assert.equal((LEGACY_ACCESS_PERMISSION_KEYS as readonly string[]).includes(key), true, `${key} legada`);
    }
    // Nenhuma das 22 nasce bloqueada: a herança a alcança por inteiro.
    assert.equal(blocked().has(key), false, `${key} não é born-blocked`);
    // Herança para os três administradores, sem grant um-a-um.
    assert.equal(superSet.has(key), true, `super_admin herda ${key}`);
    assert.equal(platformSet.has(key), true, `platform_admin herda ${key}`);
    assert.equal(tenantSet.has(key), true, `tenant_admin herda ${key}`);
  }
});
