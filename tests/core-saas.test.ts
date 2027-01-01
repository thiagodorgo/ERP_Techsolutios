import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { buildRbacContract, contractPaths } from "../scripts/census-contracts.mjs";

import {
  CoreSaasError,
  CoreSaasRegistry,
  DEFAULT_ROLES,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS as ROLE_PERMISSIONS_TYPED,
  STANDARD_ROLES,
  type Tenant,
  type User,
} from "../src/core-saas.js";
import { FLEET_SCREEN_PERMISSION_KEYS, LOCATION_SCREEN_KEYS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
const RBAC_APROVADO = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
const ROLE_PERMISSIONS: Record<string, readonly string[]> = ROLE_PERMISSIONS_TYPED;

test("censo RBAC M01-05a registra hold e revoga void revert dos tres admins", () => {
  const blocked = ["impound:hold", "impound:void", "release:revert"];
  for (const role of ["super_admin", "platform_admin", "tenant_admin"]) {
    for (const key of blocked) {
      assert.equal(ROLE_PERMISSIONS[role].includes(key), false, `${role} conserva ${key}`);
      assert.equal(RBAC_APROVADO.ROLE_PERMISSIONS[role].includes(key), false, `censo ${role} conserva ${key}`);
    }
  }
  const suffixes = {
    // D-DONO-0101-FROTA-TABELA-APROVADA: as telas da Frota do Gestor entram depois da sequência M04-07.
    manager: [
      "impound:hold", "screen:fleet.purchase-orders", "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", // D-DONO-0101-VIATURAS-E-COMPRAS-NO-PERFIL
      "screen:finance.accounts", "screen:finance.statement", "screen:finance.reconciliation", "screen:finance.archive",
      "screen:registry.vehicles", "vehicles:read", "vehicles:create", "vehicles:update", "screen:registry.providerVehicles", "provider_vehicles:read", "provider_vehicles:create", "provider_vehicles:update", "screen:registry.guincheiros", "tow_drivers:read", "tow_drivers:create", "tow_drivers:update", "screen:fleet.fuel", "fuel_logs:read", "fuel_logs:create", "fuel_logs:update", "screen:fleet.maintenance", "maintenance_orders:read", "maintenance_orders:create", "maintenance_orders:update", "maintenance_orders:workshop", "screen:fleet.damages", "damages:read", "damages:create", "damages:update", "screen:telemetry.quilometragem", "screen:telemetry.rastreamento",
    ],
    legacy_yard_supervisor: ["impound:hold"],
    legacy_unit_manager: ["impound:hold", "checklist_runs:execute_collection_exception", "screen:finance.accounts"],
    legacy_unit_authority_manager: ["impound:hold", "screen:finance.accounts"],
  };
  for (const [role, suffix] of Object.entries(suffixes)) {
    assert.deepEqual(ROLE_PERMISSIONS[role].slice(-suffix.length), suffix, `${role} deve preservar hold e a sequência M04-07`);
    assert.deepEqual(RBAC_APROVADO.ROLE_PERMISSIONS[role].slice(-suffix.length), suffix, `censo ${role} deve preservar hold e a sequência M04-07`);
  }
});

test("censo RBAC M01-05a preserva predecessor historico e aplica revokes ao final", () => {
  for (const role of ["super_admin", "platform_admin", "tenant_admin"]) {
    const approved = RBAC_APROVADO.ROLE_PERMISSIONS[role];
    assert.equal(approved.includes("impound_payments:cancel"), true, `${role} perdeu a concessao historica M03`);
    assert.equal(approved.includes("impound:void"), false, `${role} conserva impound:void`);
    assert.equal(approved.includes("release:revert"), false, `${role} conserva release:revert`);
    assert.deepEqual(ROLE_PERMISSIONS[role], approved, `${role} diverge do censo RBAC`);
  }
});

test("cria usuario vinculado a tenant ativo com papel validado", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({
    name: "Tech Guinchos",
    document: "12.345.678/0001-90",
    modules: ["operacao", "financeiro"],
  });

  const user = core.createUser({
    tenantId: tenant.id,
    name: "Ana Operacao",
    email: "Ana.Operacao@example.com",
    roles: ["tenant_admin"],
    branchIds: ["matriz", "matriz"],
  });

  assert.match(user.id, /^usr_/);
  assert.equal(user.tenantId, tenant.id);
  assert.equal(user.name, "Ana Operacao");
  assert.equal(user.email, "ana.operacao@example.com");
  assert.deepEqual(user.roles, ["tenant_admin"]);
  assert.deepEqual(user.branchIds, ["matriz"]);
  assert.equal(user.status, "active");
  assert.deepEqual(
    core.listUsersByTenant(tenant.id).map((tenantUser) => tenantUser.email),
    ["ana.operacao@example.com"],
  );
});

test("valida papeis oficiais e rejeita papel inexistente", () => {
  const core = new CoreSaasRegistry();

  assert.ok(DEFAULT_ROLES.includes("tenant_admin"));
  assert.equal(core.isValidRole("TENANT_ADMIN"), true);
  assert.equal(core.validateRole("Finance"), "finance");
  assert.throws(() => core.validateRole("owner"), /Invalid role: owner/);
});

// B-LEG-M05-08a: as 4 chaves de apresentacao nascem bloqueadas para o administrador (NG-6); o catalogo as tem, o super_admin nao.
const CHAVES_DE_APRESENTACAO = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"];
// B-FROTA-SEG (CA-01): as 8 telas de Frota também nascem FORA da herança dos administradores (governo por
// acesso nominal). Seguem catalogadas (catalog-only), mas super_admin/platform_admin/tenant_admin não as herdam.
const CHAVES_M01 = ["impound:hold", "impound:void", "release:revert"];
// B-LEG-M06-05a (DONO) — a chave individual da correção da autorização de retirada: cadastrada no catálogo, fora de TODO
// papel (inclusive os três administradores) e fora do censo de grants; só concessão individual vigente a entrega.
const CHAVE_INDIVIDUAL_RETIRADA = "auction:pickup_authorization_revoke";
const CHAVES_ADMIN_BLOQUEADAS = [
  "charging:cash_out", // B-CAIXA-SAIDAS: a plataforma não registra nem autoriza saída da organização
  "charging:cash_out_approve",
  ...CHAVES_DE_APRESENTACAO,
  ...FLEET_SCREEN_PERMISSION_KEYS,
  ...LOCATION_SCREEN_KEYS, // localização: só por liberação nominal da plataforma
  "impound:record_entry_inspection",
  "legacy_import:write",
  "legacy_import:run",
  "financial_entries:reverse",
  // B-LEG-M03-08a — o estorno da quitação do pátio segue a mesma regra: sai de super_admin e platform_admin.
  "charging:reverse_settlement",
  "screen:patios:termos:imprimir",
  "fiscal_documents:cancel",
  "fiscal_documents:refresh",
  "fiscal_documents:archive_rejected",
  "fiscal_documents:manual_entry", // B-LEG-M07-05 (05a-2)
  "screen:reports.vehicleMargin", // tela do núcleo; a chave serve para negar a uma pessoa
  "screen:reports.paymentReceipts", // B-LEG-M13-05: idem
  "screen:patios:processo:cte", // B-LEG-M07-03 (decisoes-dono.md:1386): a tela de CT-e é da organização
  ...CHAVES_M01,
  "mobile:tow:intake",
  "auction:send_lot",
  // B-GRV-MIGRACAO-MIDIA — a chave do envio da virada nasce bloqueada para super_admin e platform_admin.
  "legacy_import:media_upload",
  "suppliers:workshop",
  "maintenance_orders:workshop",
  // B-FROTA-DANO-APROVACAO (D-DONO-1812-PERMISSOES-LEGADO) — a aprovação do desconto nasce bloqueada para os
  // administradores herdados; só o tenant_admin a recebe por nome.
  "damages:approve_discount",
  // B-FROTA-COMPRAS fatia (b) — as chaves da cotação de compra nascem bloqueadas para os administradores.
  "purchase_quotes:read",
  "purchase_quotes:create",
  "purchase_quotes:approve",
  "purchase_quotes:share",
  "purchase_orders:update",
  "purchase_orders:receive",
  "purchase_orders:approve",
  CHAVE_INDIVIDUAL_RETIRADA,
  // B-USERS-CONCESSAO-PAINEL (decisoes-dono.md:1216) — só o tenant_admin a recebe, por nome.
  "users:grant_organization_view",
  // B-LEG-M13-03 F2 (decisoes-dono.md:2631) — a mesma regra na tela Estoque em custódia.
  "screen:reports.stock",
  "screen:reports.billing", // B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE)
  "screen:reports.noticeEdict", // B-LEG-M05-07 (decisoes-dono.md:2996)
  "screen:patios.cash", // B-PAGINA-DO-CAIXA F2 (decisoes-dono.md:2834): a tela Caixa é da organização
  "authority_removals:read", // triagem: só o administrador da organização
  "authority_removals:receive",
  "screen:registry.authorityUnits", // B-LEG-M09-02 (02b): a tela Órgãos e unidades é da organização
  "payouts:read", // B-LEG-M05-01: repasse do pátio é da organização; a plataforma não recebe
  "payouts:manage_rules",
  "payouts:reconcile", // B-LEG-M05-05 (decisoes-dono.md:1217): só administrador da organização e financeiro
  "screen:patios.yardPayoutRules", // B-LEG-M05-10: a seção do repasse segue as duas chaves acima
  "screen:finance.payouts", // B-LEG-M05-10 (F1): a tela Repasse, idem
  "impound:notice_edict", // B-LEG-M05-07 (decisoes-dono.md:2996): o edital mensal é da organização
  "impound:yard_exit_checklist_execute", // decisoes-dono.md:2000: a saída é ato da organização; a plataforma não a recebe
  "work_orders:claim", // B-LEG-M09-04c: tomar o chamado é só do motorista (field_technician), nunca de administrador
  // B-SEG-PERM-NOVA-BLOQUEADA (decisoes-dono.md:1206) — reverse sai de super_admin e platform_admin (trem 20/12: a chave
  // já está na lista acima, pelo B-J4 #979; uma entrada só, senão a conta de bloqueadas fica com uma a mais).
];
// Trem 20/12: no censo do trem a revogação de reverse vem do evento do B-J4 (#979), que mantém a chave na ordem
// do catálogo (catalog-only); por isso ela não entra mais na lista "fora da ordem" que o #993 tinha posto.
const CHAVES_FORA_DA_ORDEM_CATALOGO = [...CHAVES_DE_APRESENTACAO, ...CHAVES_M01, CHAVE_INDIVIDUAL_RETIRADA];
const CATALOGO_SEM_CHAVES_ADMIN_BLOQUEADAS = PERMISSION_CATALOG.filter(
  (permission) => !CHAVES_ADMIN_BLOQUEADAS.includes(permission),
);

test("mantem catalogo de permissoes integro", () => {
  assert.deepEqual(
    PERMISSION_CATALOG.filter((permission) => !CHAVES_FORA_DA_ORDEM_CATALOGO.includes(permission)),
    RBAC_APROVADO.CATALOG_ORDER,
  );
  assert.deepEqual(RBAC_APROVADO.CATALOG_ONLY_PERMISSIONS, [
    "screen:telemetry.quilometragem", // F8: localização só por liberação nominal da plataforma
    "screen:telemetry.rastreamento",
    "damages:approve_discount",
    "suppliers:workshop",
    "purchase_quotes:read",
    "purchase_quotes:create",
    "purchase_quotes:approve",
    "purchase_orders:update",
    "purchase_orders:receive",
    "purchase_orders:approve",
    "maintenance_orders:workshop",
    "purchase_quotes:share",
    ...FLEET_SCREEN_PERMISSION_KEYS.filter((permission) => permission !== "screen:fleet.purchase-quotes"),
    "charging:reverse_settlement", // B-LEG-M03-08a
    "financial_entries:reverse",
    "payouts:read",
    "payouts:manage_rules",
    "auction:send_lot",
    "mobile:tow:intake",
    "impound:record_entry_inspection",
    "legacy_import:write",
    "screen:reports.stock",
    "legacy_import:media_upload",
    "screen:patios:termos:imprimir",
    "legacy_import:run",
    "screen:patios.cash", // B-PAGINA-DO-CAIXA F2
    "fiscal_documents:cancel",
    "fiscal_documents:refresh",
    "fiscal_documents:archive_rejected",
    "users:grant_organization_view",
    "charging:cash_out",
    "charging:cash_out_approve",
    "authority_removals:read",
    "authority_removals:receive",
    "impound:notice_edict", // B-LEG-M05-07
    "work_orders:claim", // B-LEG-M09-04c
    "screen:reports.billing", // B-LEG-M13-04
    "screen:patios.yardPayoutRules", // B-LEG-M05-10
    "payouts:reconcile", // B-LEG-M05-05
    "screen:registry.authorityUnits", // B-LEG-M09-02 (02b)
    "screen:reports.noticeEdict", // B-LEG-M05-07
    "screen:finance.payouts",
    "screen:patios:processo:cte", // B-LEG-M07-03
    "fiscal_documents:manual_entry", // B-LEG-M07-05
    "impound:yard_exit_checklist_execute", // M02-04
    "screen:reports.vehicleMargin",
    "screen:reports.paymentReceipts",
    "screen:fleet.purchase-quotes", // D-DONO-0101-COTACAO-QUEM-PEDE-E-APROVA: Cotações passou a ter chave própria
  ]);
  assert.deepEqual(CATALOGO_SEM_CHAVES_ADMIN_BLOQUEADAS, RBAC_APROVADO.ROLE_PERMISSIONS.super_admin);
  assert.equal(
    PERMISSION_CATALOG.length - CATALOGO_SEM_CHAVES_ADMIN_BLOQUEADAS.length,
    CHAVES_ADMIN_BLOQUEADAS.length,
  );
  assert.equal(new Set(PERMISSION_CATALOG).size, PERMISSION_CATALOG.length);
  assert.equal(PERMISSION_CATALOG.includes("impound:record_entry_inspection"), true);
});

test("mantem roles padrao coerentes com o catalogo RBAC", () => {
  assert.deepEqual(STANDARD_ROLES, [
    "super_admin",
    "tenant_admin",
    "manager",
    "field_dispatcher",
    "technician",
    "viewer",
  ]);

  const permissionCatalog = new Set<string>(PERMISSION_CATALOG);

  for (const role of DEFAULT_ROLES) {
    if (role === "organization_view") {
      assert.deepEqual(ROLE_PERMISSIONS[role], []);
    } else {
      assert.ok(ROLE_PERMISSIONS[role].length > 0);
    }

    for (const permission of ROLE_PERMISSIONS[role]) {
      assert.ok(permissionCatalog.has(permission));
    }
  }

  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    assert.deepEqual(ROLE_PERMISSIONS[role], RBAC_APROVADO.ROLE_PERMISSIONS[role]);
  }
  assert.equal(ROLE_PERMISSIONS.super_admin.includes("impound:record_entry_inspection"), false);
  assert.equal(PERMISSION_CATALOG.includes("impound:record_entry_inspection"), true);
  assert.deepEqual(ROLE_PERMISSIONS.super_admin, CATALOGO_SEM_CHAVES_ADMIN_BLOQUEADAS);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-charge-rules:read"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-charge-rules:write"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-charges:read"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-charges:calculate"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-cost-allocation:read"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-cost-allocation:run"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-costs:read"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-costs:import"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("platform:cloud-usage:read"), false);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("tenant.manage"), true);
  assert.equal(ROLE_PERMISSIONS.viewer.includes("users.manage"), false);
  assert.equal(ROLE_PERMISSIONS.technician.includes("finance.manage"), false);

  // Ω4-6 — fechamento de período: read amplo; close só tesouraria/admins; reopen SÓ admins (fora de finance,
  // separação de funções RN-FIN-009).
  assert.equal(ROLE_PERMISSIONS.finance.includes("financial_period:read"), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("financial_period:close"), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("financial_period:reopen"), false);
  assert.equal(ROLE_PERMISSIONS.manager.includes("financial_period:read"), true);
  assert.equal(ROLE_PERMISSIONS.manager.includes("financial_period:close"), false);
  assert.equal(ROLE_PERMISSIONS.auditor.includes("financial_period:read"), true);
  assert.equal(ROLE_PERMISSIONS.viewer.includes("financial_period:read"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("financial_period:reopen"), true);
  assert.equal(ROLE_PERMISSIONS.operator.includes("financial_period:read"), false);

  // Ω4C PR-03 (D-Ω4C-EXTRATO-RBAC) — Extrato do profissional: read amplo (finance+auditor+viewer+admins);
  // create/update SÓ tesouraria+admins. Folha sensível → NÃO para operator/inventory/field/technician/support.
  // D-DONO-0101-FROTA-TABELA-APROVADA: o Extrato do Profissional saiu do Gestor.
  for (const role of ["finance", "auditor", "viewer", "tenant_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("professional_statements:read"), true);
  }
  assert.equal(ROLE_PERMISSIONS.manager.includes("professional_statements:read"), false);
  assert.equal(ROLE_PERMISSIONS.super_admin.includes("professional_statements:read"), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("professional_statements:create"), true);
  assert.equal(ROLE_PERMISSIONS.finance.includes("professional_statements:update"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("professional_statements:create"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("professional_statements:update"), true);
  // read amplo, mas write SÓ finance+admins: manager/auditor/viewer NÃO escrevem.
  for (const role of ["manager", "auditor", "viewer"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("professional_statements:create"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("professional_statements:update"), false);
  }
  // Folha do profissional é sensível → operator/inventory/field_technician/support não veem (nem read).
  for (const role of ["operator", "inventory", "field_technician", "field_dispatcher", "technician", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("professional_statements:read"), false);
  }

  // Ω4C PR-04 (D-Ω4C-NOTIF-RBAC) — `notifications:create` (criar/gerir/broadcast AGENDADAS) só a gestão/operação:
  // super_admin, platform_admin, tenant_admin, manager, operator, field_dispatcher. Ler/agir no PRÓPRIO inbox
  // (read/update) fica INTOCADO e amplo. Campo/finance/auditor/viewer/support/technician/inventory NÃO criam.
  for (const role of ["manager", "operator", "field_dispatcher", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("notifications:create"), true);
  }
  for (const role of ["finance", "inventory", "field_technician", "technician", "auditor", "viewer", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("notifications:create"), false);
  }
  // read/update do inbox seguem AMPLOS e INTOCADOS (o create não os altera).
  for (const role of ["manager", "operator", "field_dispatcher", "finance", "inventory", "field_technician", "technician", "auditor"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("notifications:read"), true);
  }

  // Ω4C PR-11 (D-Ω4C-SESS-PERM) — Sessões: `sessions:read` = tenant_admin + auditor + admins;
  // `sessions:revoke` = ADMINISTRATIVA forte, SÓ tenant_admin/super_admin/platform_admin (auditor NÃO revoga).
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("sessions:read"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("sessions:revoke"), true);
  assert.equal(ROLE_PERMISSIONS.super_admin.includes("sessions:read"), true);
  assert.equal(ROLE_PERMISSIONS.super_admin.includes("sessions:revoke"), true);
  assert.equal(ROLE_PERMISSIONS.platform_admin.includes("sessions:read"), true);
  assert.equal(ROLE_PERMISSIONS.platform_admin.includes("sessions:revoke"), true);
  // auditor LÊ sessões, mas NÃO revoga (segregação de funções — não escala).
  assert.equal(ROLE_PERMISSIONS.auditor.includes("sessions:read"), true);
  assert.equal(ROLE_PERMISSIONS.auditor.includes("sessions:revoke"), false);
  // Ninguém mais lê nem revoga sessões (manager/operator/finance/inventory/campo/viewer/support/technician).
  for (const role of [
    "manager",
    "operator",
    "finance",
    "inventory",
    "field_technician",
    "field_dispatcher",
    "technician",
    "viewer",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("sessions:read"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("sessions:revoke"), false);
  }

  // Ω4C PR-12 (D-Ω4C-TELE-PERM) — `telemetry:read` (console de Telemetria: acessos/km/rastreamento/recusas/
  // dispositivos) = gestão/despacho/auditoria: tenant_admin [auto] + manager + field_dispatcher + auditor +
  // admins. field_technician ENVIA telemetria (field_location:send) mas NÃO lê o console (backend autoridade).
  // D-DONO-0101-FROTA-TABELA-APROVADA: o Operador do escritório consulta o Rastreamento.
  for (const role of ["manager", "field_dispatcher", "operator", "auditor", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("telemetry:read"), true);
  }
  for (const role of ["field_technician", "technician", "finance", "inventory", "viewer", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("telemetry:read"), false);
  }

  // D-CHK-DISPATCH-CREATE — `checklist_runs:create` = OPERADOR + admins (RBAC_MATRIX:44 operator=create/answer/
  // complete-by-scope; field_technician=answer-assigned). No campo, a criação da run é EFEITO DE DOMÍNIO do
  // despacho (field_dispatch:create), NÃO permissão do guincheiro → create fica FORA de field_technician,
  // technician (paridade de campo) e manager (só operator+admins).
  for (const role of ["operator", "super_admin", "tenant_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:create"), true);
  }
  for (const role of [
    "manager",
    "technician",
    "field_technician",
    "field_dispatcher",
    "finance",
    "inventory",
    "auditor",
    "viewer",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:create"), false);
  }
  // "answer-assigned": o campo (field_technician + technician) RESPONDE a run pré-criada = read/update/complete/
  // acknowledge (SEM create).
  for (const role of ["field_technician", "technician"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:read"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:update"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:complete"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:acknowledge"), true);
  }
  // D-DONO-0101: operator também dá ciência, preservando o alcance do objeto no servidor.
  assert.equal(ROLE_PERMISSIONS.operator.includes("checklist_runs:read"), true);
  assert.equal(ROLE_PERMISSIONS.operator.includes("checklist_runs:update"), true);
  assert.equal(ROLE_PERMISSIONS.operator.includes("checklist_runs:complete"), true);
  assert.equal(ROLE_PERMISSIONS.operator.includes("checklist_runs:acknowledge"), true);

  // CHECKLIST P1 PR-03 (D-CHK-P1-REOPEN-RBAC) — REABRIR vistoria concluída (nova versão auditada) é ato de
  // GESTÃO sobre prova jurídica: gestão + admins têm; quem preenche no campo (e o despacho) NÃO tem — senão o
  // próprio autor destravaria a assinatura que acabou de dar.
  for (const role of ["tenant_admin", "super_admin", "platform_admin", "manager"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:reopen"), true);
  }
  for (const role of [
    "operator",
    "field_technician",
    "technician",
    "field_dispatcher",
    "finance",
    "inventory",
    "auditor",
    "viewer",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("checklist_runs:reopen"), false);
  }

  // Ω5P PR-18a (D-Ω5P-AUTH-03) — `authority_credentials:manage` (provisionar a credencial da autoridade do
  // authority-portal) = SÓ tenant_admin + super_admin + platform_admin (herança do catálogo, sem lista explícita).
  // SoD: quem OPERA o pátio (manager/operator) NÃO provisiona a autoridade que SOLICITA a remoção.
  for (const role of ["tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("authority_credentials:manage"), true);
  }
  for (const role of [
    "manager",
    "operator",
    "finance",
    "inventory",
    "field_technician",
    "field_dispatcher",
    "technician",
    "viewer",
    "auditor",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("authority_credentials:manage"), false);
  }

  // Ω5P PR-01 (D-Ω5P-YARD-03) — Pátios/áreas/vagas: `yard:read` = MESMO conjunto de `branches:read`
  // (manager+operator+field_dispatcher+technician+field_technician+viewer+auditor+admins); `yard:create`/
  // `yard:update` = SÓ manager+admins (espelha branches:create/update). `yard:manage` NÃO existe (PR-06).
  for (const role of [
    "manager",
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "tenant_admin",
    "super_admin",
    "platform_admin",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:read"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("branches:read"), true);
  }
  // Folha física NÃO sensível, mas espelha branches: finance/support NÃO leem Pátios (nem branches).
  for (const role of ["finance", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:read"), false);
  }
  // D-DONO-0101-COTACAO-QUEM-PEDE-E-APROVA: o Estoque pede compra, e o pátio é campo do pedido.
  assert.equal(ROLE_PERMISSIONS.inventory.includes("yard:read"), true);
  // create/update = gestão+admins (manager + tenant_admin/super_admin/platform_admin), NUNCA os demais.
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:create"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:update"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:create"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:update"), false);
  }
  // yard:manage DEFERIDO ao PR-06 — não pode existir no catálogo ainda (permissão sem guard/rota = permissão morta).
  assert.equal(PERMISSION_CATALOG.includes("yard:manage" as (typeof PERMISSION_CATALOG)[number]), false);

  // Ω5P PR-02 (D-Ω5P-JUR-03) — Perfis normativos: `jurisdiction:read` = MESMO conjunto de `yard:read`/`branches:read`
  // (manager+operator+field_dispatcher+technician+field_technician+viewer+auditor+admins); `jurisdiction:create`/
  // `jurisdiction:update` = SÓ manager+admins. `jurisdiction:manage` NÃO existe (sem guard/rota = permissão morta).
  for (const role of [
    "manager",
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "tenant_admin",
    "super_admin",
    "platform_admin",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:read"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:read"), true);
  }
  // Espelha yard/branches: finance/inventory/support NÃO leem Perfis normativos.
  for (const role of ["finance", "inventory", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:read"), false);
  }
  // create/update = gestão+admins (manager + tenant_admin/super_admin/platform_admin), NUNCA os demais.
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:create"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:update"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:create"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("jurisdiction:update"), false);
  }
  // jurisdiction:manage NÃO existe (sem guard/rota = permissão morta — mesma disciplina do yard:manage diferido).
  assert.equal(PERMISSION_CATALOG.includes("jurisdiction:manage" as (typeof PERMISSION_CATALOG)[number]), false);

  // Ω5P PR-05 + D-DONO-0101 — Custódia: conjunto operacional de yard/jurisdiction mais a consulta financeira.
  // Os leitores operacionais abaixo mantêm também yard:read; `impound:create`/
  // `impound:update`/`impound:transition` = SÓ manager+admins. `impound:manage` NÃO existe (sem guard/rota).
  for (const role of [
    "manager",
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "tenant_admin",
    "super_admin",
    "platform_admin",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:read"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("yard:read"), true);
  }
  // D-DONO-0101: Financeiro consulta a ficha; Estoque e Suporte continuam sem leitura.
  for (const role of ["finance", "legacy_finance"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:read"), true);
  }
  for (const role of ["inventory", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:read"), false);
  }
  // create/update/transition = gestão+admins (manager + tenant_admin/super_admin/platform_admin), NUNCA os demais.
  // Ω5P PR-06 — impound:inspect (vistoria I3) + impound:allocate (vaga I1) espelham a MESMA distribuição.
  // Ω5P PR-09 — impound:notify (EMISSÃO/DISPENSA de notificações legais I6) espelha a MESMA distribuição
  // (gestão+admins). A DUE-marking é do SISTEMA (job), sem ponta HTTP.
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:create"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:update"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:transition"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:inspect"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:allocate"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:notify"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:create"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:update"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:transition"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:inspect"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:allocate"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:notify"), false);
  }
  // impound:manage NÃO existe (sem guard/rota = permissão morta — mesma disciplina do yard:manage diferido).
  assert.equal(PERMISSION_CATALOG.includes("impound:manage" as (typeof PERMISSION_CATALOG)[number]), false);

  // Ω5P PR-07 (D-Ω5P-CHG) — Encargos/motor de diárias: `charging:read` = MESMO conjunto de `impound:read` (read
  // amplo); `charging:create` = SÓ manager+admins (= impound:create). SEM charging:update/:delete/:manage (ledger
  // amount-imutável; DIÁRIA acumulada pelo SISTEMA; correção = ADJUSTMENT via charging:create).
  for (const role of [
    "manager",
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "tenant_admin",
    "super_admin",
    "platform_admin",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:read"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("impound:read"), true);
  }
  for (const role of ["finance", "legacy_finance"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:read"), true);
  }
  for (const role of ["inventory", "support"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:read"), false);
  }
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:create"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:create"), false);
  }
  // charging:update/:delete/:manage NÃO existem (ledger append-only; correção = ADJUSTMENT).
  assert.equal(PERMISSION_CATALOG.includes("charging:update" as (typeof PERMISSION_CATALOG)[number]), false);
  assert.equal(PERMISSION_CATALOG.includes("charging:manage" as (typeof PERMISSION_CATALOG)[number]), false);

  // Ω5P PR-10a (D-Ω5P-REL / D-Ω5P-07 / D-Ω5P-12) — Liberação I5: `charging:settle` (QUITAÇÃO — ATO DE DINHEIRO,
  // = charging:create), `release:process` (dossiê recipient+checks) e `release:approve` (ATO DA AUTORIDADE,
  // stand-in tenant_admin+manager) = SÓ manager+admins (gestão+admins). Os SALTOS da FSM reusam impound:transition.
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:settle"), true);
    // B-PATIO-REC-01 — gerar a cobrança on-line da taxa de pátio tem a MESMA distribuição de charging:settle.
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:online_payment"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("release:process"), true);
    assert.equal(ROLE_PERMISSIONS[role].includes("release:approve"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    // D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA e D-DONO-0101-OPERADOR-TRABALHA-COM-O-CAIXA: os dois recebem no
    // Caixa; não geram cobrança on-line, não montam nem aprovam a liberação.
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:settle"), role === "operator" || role === "finance");
    assert.equal(ROLE_PERMISSIONS[role].includes("charging:online_payment"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("release:process"), false);
    assert.equal(ROLE_PERMISSIONS[role].includes("release:approve"), false);
  }
  // Sem permissão morta: release:read/:manage NÃO existem (a leitura da liberação reusa impound:read).
  assert.equal(PERMISSION_CATALOG.includes("release:read" as (typeof PERMISSION_CATALOG)[number]), false);
  assert.equal(PERMISSION_CATALOG.includes("release:manage" as (typeof PERMISSION_CATALOG)[number]), false);

  // Ω5P PR-13b (D-Ω5P-AUC-APPRAISE) — Máquina de VENDA: `auction:appraise` (SIGILO da avaliação art. 28 — registrar/
  // ler appraisal+min_bid) = SÓ manager+admins (gestão+admins = impound:transition). As transições da FSM (prep/lot/
  // sale/close/default/reclaim) REUSAM impound:transition. `auction:appraise` NÃO vai a finance/inventory/support/campo.
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("auction:appraise"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("auction:appraise"), false);
  }
  // Sem permissão morta: auction:read/:manage/:transition NÃO existem (a leitura reusa impound:read; a FSM reusa
  // impound:transition — só o SIGILO da avaliação ganhou eixo próprio).
  assert.equal(PERMISSION_CATALOG.includes("auction:read" as (typeof PERMISSION_CATALOG)[number]), false);
  assert.equal(PERMISSION_CATALOG.includes("auction:transition" as (typeof PERMISSION_CATALOG)[number]), false);
  assert.equal(PERMISSION_CATALOG.includes("auction:manage"), true);

  // Ω-VID PR-04 (D-Ω-VID-01) — merge manual de identidade de veículo de terceiro: `vehicle_identity:merge` =
  // SÓ manager+admins (mesmo padrão de release:approve/auction:appraise). `platform:vehicle-identity-unmerge:
  // manage` (estorno administrativo) é AINDA mais restrita — só super_admin/platform_admin (prefixo "platform:"
  // é filtrado de tenant_admin, distribuição por herança pura do catálogo).
  for (const role of ["manager", "tenant_admin", "super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("vehicle_identity:merge"), true);
  }
  for (const role of [
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("vehicle_identity:merge"), false);
  }
  for (const role of ["super_admin", "platform_admin"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("platform:vehicle-identity-unmerge:manage"), true);
  }
  for (const role of [
    "tenant_admin",
    "manager",
    "operator",
    "field_dispatcher",
    "technician",
    "field_technician",
    "viewer",
    "auditor",
    "finance",
    "inventory",
    "support",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("platform:vehicle-identity-unmerge:manage"), false);
  }

  // PR-SCALE-1 — Purchasing + Reports (autorização do dono; RBAC_MATRIX "Purchasing"/"Reports and analytics").
  // reports:read é concedido a TODOS os papéis não-admin (a matriz dá escopo de relatório a todos).
  for (const role of [
    "manager",
    "operator",
    "finance",
    "inventory",
    "field_technician",
    "auditor",
    "support",
    "field_dispatcher",
    "technician",
    "viewer",
  ] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("reports:read"), true);
  }
  // super_admin/platform_admin recebem tudo via PERMISSION_CATALOG; tenant_admin via TENANT_ADMIN_PERMISSIONS.
  assert.equal(ROLE_PERMISSIONS.super_admin.includes("reports:read"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("reports:read"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("purchase_orders:read"), true);
  assert.equal(ROLE_PERMISSIONS.tenant_admin.includes("purchase_orders:create"), true);

  // purchase_orders:read conforme RBAC_MATRIX "Purchasing": todos com escopo de leitura+ →
  // manager/operator/finance/inventory/auditor + support(support-view) + viewer(read-only do catálogo).
  for (const role of ["manager", "operator", "finance", "inventory", "auditor", "support", "viewer"] as const) {
    assert.equal(ROLE_PERMISSIONS[role].includes("purchase_orders:read"), true);
  }
  // purchase_orders:create conforme RBAC_MATRIX "Purchasing"=request/approve → manager/operator/inventory
  // (D-SCALE-RBAC-PURCHASING: "request" mapeia p/ create enquanto não houver perm dedicada requisição×aprovação).
  assert.equal(ROLE_PERMISSIONS.manager.includes("purchase_orders:create"), true);
  assert.equal(ROLE_PERMISSIONS.inventory.includes("purchase_orders:create"), true);
  assert.equal(ROLE_PERMISSIONS.operator.includes("purchase_orders:create"), true);
  // finance=budget-check e support=support-view e auditor=read → só leem (create=false).
  assert.equal(ROLE_PERMISSIONS.finance.includes("purchase_orders:create"), false);
  assert.equal(ROLE_PERMISSIONS.support.includes("purchase_orders:create"), false);
  assert.equal(ROLE_PERMISSIONS.auditor.includes("purchase_orders:create"), false);
  // Purchasing=none para campo/despacho: NÃO recebem purchase_orders (nem read).
  assert.equal(ROLE_PERMISSIONS.field_technician.includes("purchase_orders:read"), false);
  assert.equal(ROLE_PERMISSIONS.field_technician.includes("reports:read"), true);
  assert.equal(ROLE_PERMISSIONS.field_dispatcher.includes("purchase_orders:read"), false);
  assert.equal(ROLE_PERMISSIONS.technician.includes("purchase_orders:read"), false);
});

test("bloqueia criacao de usuario com papel invalido", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({
    name: "Tenant Operacional",
  });

  assert.throws(
    () =>
      core.createUser({
        tenantId: tenant.id,
        name: "Usuario Sem Papel",
        email: "usuario@example.com",
        roles: ["owner"],
      }),
    /Invalid role: owner/,
  );
});

test("lista tenants cadastrados e permite filtro por status", () => {
  const core = new CoreSaasRegistry();

  const activeTenant = core.createTenant({
    name: "Operacao Ativa",
    modules: ["operacao", "financeiro", "operacao"],
  });
  core.createTenant({
    name: "Operacao Inativa",
    status: "inactive",
    modules: ["auditoria"],
  });

  const allTenants = core.listTenants();
  const activeTenants = core.listTenants({ status: "active" });

  assert.deepEqual(
    allTenants.map((tenant) => tenant.name),
    ["Operacao Ativa", "Operacao Inativa"],
  );
  assert.deepEqual(activeTenant.modules, ["operacao", "financeiro"]);
  assert.deepEqual(
    activeTenants.map((tenant) => tenant.id),
    [activeTenant.id],
  );
});

test("permite acesso quando role possui permissao", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const users = await requestJson(baseUrl, "/api/v1/users", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    const roles = await requestJson(baseUrl, "/api/v1/roles", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });

    assert.equal(users.status, 200);
    assert.deepEqual(
      users.body.data.map((user: User) => user.email),
      ["admin-a@example.com", "viewer-a@example.com"],
    );
    assert.equal(roles.status, 200);
    assert.ok(
      roles.body.data.some(
        (role: { role: string }) => role.role === "tenant_admin",
      ),
    );
  });
});

test("nega acesso sem tenant e sem role", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const withoutTenant = await requestJson(baseUrl, "/api/v1/users", {
      headers: {
        "x-user-id": seed.adminA.id,
        "x-role": "tenant_admin",
      },
    });
    const withoutRole = await requestJson(baseUrl, "/api/v1/users", {
      headers: {
        "x-tenant-id": seed.tenantA.id,
        "x-user-id": seed.adminA.id,
      },
    });

    assert.equal(withoutTenant.status, 403);
    assert.equal(withoutTenant.body.error.reason, "tenant_required");
    assert.equal(withoutRole.status, 403);
    assert.equal(withoutRole.body.error.reason, "role_required");
  });
});

test("mantem isolamento por tenant na listagem de usuarios e tenants", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const users = await requestJson(baseUrl, "/api/v1/users", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    const tenants = await requestJson(baseUrl, "/api/v1/tenants", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });

    assert.equal(users.status, 200);
    assert.deepEqual(
      users.body.data.map((user: User) => user.tenantId),
      [seed.tenantA.id, seed.tenantA.id],
    );
    assert.equal(tenants.status, 200);
    assert.deepEqual(
      tenants.body.data.map((tenant: Tenant) => tenant.id),
      [seed.tenantA.id],
    );
  });
});

test("nega acesso quando permission claim nao cobre permissao exigida", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/users", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", [
        "os.read",
      ]),
    });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "permission_required");
  });
});

test("nega role valida sem permissao suficiente", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/users", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: {
        cpf: "10000000108",
        name: "Usuario Bloqueado",
        email: "bloqueado@example.com",
        roles: ["viewer"],
      },
    });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "permission_required");
  });
});

test("bloqueia acesso cruzado entre tenants", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.userB.id}`,
      {
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      },
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error.reason, "user_not_found");
  });
});

test("B-GRAVE-M02-404: GET /users/:id devolve a mesma resposta para id sem cadastro e usuario de outra organizacao", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const unknownUserId = randomUUID();

    const crossTenant = await requestJson(baseUrl, `/api/v1/users/${seed.userB.id}`, { headers });
    const missing = await requestJson(baseUrl, `/api/v1/users/${unknownUserId}`, { headers });

    // A resposta inteira tem de ser indistinguível, salvo o id que o próprio chamador forneceu:
    // qualquer bit a mais (status, reason ou mensagem diversos) é oráculo de existência entre
    // organizações. O id sem cadastro é o grupo de controle do usuário de outra organização.
    assert.equal(crossTenant.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(crossTenant.body.error, {
      code: "NOT_FOUND",
      reason: "user_not_found",
      message: `User not found: ${seed.userB.id}`,
    });
    assert.deepEqual(missing.body.error, {
      code: "NOT_FOUND",
      reason: "user_not_found",
      message: `User not found: ${unknownUserId}`,
    });
  });
});

test("registra auditoria minima em operacoes protegidas", async () => {
  await withApi(async ({ baseUrl, seed, service }) => {
    const response = await requestJson(baseUrl, "/api/v1/users", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: {
        cpf: "10000000280",
        name: "Novo Usuario",
        email: "novo@example.com",
        roles: ["viewer"],
      },
    });

    const auditEvents = service.getAuditEventsForTenant(seed.tenantA.id);
    const lastEvent = auditEvents.at(-1);

    assert.equal(response.status, 201);
    assert.equal(lastEvent?.action, "user.created");
    assert.equal(lastEvent?.actor_user_id, seed.adminA.id);
    assert.equal(lastEvent?.tenant_id, seed.tenantA.id);
    assert.ok(lastEvent?.timestamp instanceof Date);
  });
});

test("ignora tenantId do body ao criar usuario tenant-scoped", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/users", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: {
        tenantId: seed.tenantB.id,
        cpf: "10000000361",
        name: "Usuario Tenant Seguro",
        email: "tenant-seguro@example.com",
        roles: ["viewer"],
      },
    });

    assert.equal(response.status, 201);
    assert.equal(response.body.data.tenantId, seed.tenantA.id);
  });
});

test("bloqueia supervisor e operador em RBAC avancado", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const supervisorRoles = await requestJson(baseUrl, "/api/v1/roles", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "manager"),
    });
    const operatorRoles = await requestJson(baseUrl, "/api/v1/roles", {
      headers: authHeaders(seed.tenantA, seed.viewerA, "operator"),
    });
    const operatorCreateUser = await requestJson(baseUrl, "/api/v1/users", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "operator"),
      body: {
        cpf: "10000000442",
        name: "Usuario Indevido",
        email: "indevido@example.com",
        roles: ["viewer"],
      },
    });

    assert.equal(supervisorRoles.status, 403);
    assert.equal(supervisorRoles.body.error.reason, "permission_required");
    assert.equal(operatorRoles.status, 403);
    assert.equal(operatorRoles.body.error.reason, "permission_required");
    assert.equal(operatorCreateUser.status, 403);
    assert.equal(operatorCreateUser.body.error.reason, "permission_required");
  });
});

test("updateUser atualiza papeis do usuario tenant-scoped", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Tenant Update" });
  const user = core.createUser({
    tenantId: tenant.id,
    name: "Usuario Papel",
    email: "papel@example.com",
    roles: ["viewer"],
  });

  const updated = core.updateUser({
    userId: user.id,
    tenantId: tenant.id,
    roles: ["manager", "manager"],
  });

  assert.deepEqual(updated.roles, ["manager"]);
  assert.equal(updated.id, user.id);
  assert.equal(updated.email, "papel@example.com");
  assert.deepEqual(
    core.getUserForTenant(user.id, tenant.id).roles,
    ["manager"],
  );
});

test("updateUser desativa e reativa usuario (status logico reversivel)", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Tenant Status" });
  const user = core.createUser({
    tenantId: tenant.id,
    name: "Usuario Status",
    email: "status@example.com",
    roles: ["viewer"],
  });

  const deactivated = core.updateUser({
    userId: user.id,
    tenantId: tenant.id,
    status: "inactive",
  });

  assert.equal(deactivated.status, "inactive");

  const reactivated = core.updateUser({
    userId: user.id,
    tenantId: tenant.id,
    status: "active",
  });

  assert.equal(reactivated.status, "active");
  assert.equal(core.getUserForTenant(user.id, tenant.id).status, "active");
});

test("updateUser rejeita papel invalido com invalid_role 400", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Tenant Papel Invalido" });
  const user = core.createUser({
    tenantId: tenant.id,
    name: "Usuario",
    email: "invalido@example.com",
    roles: ["viewer"],
  });

  assert.throws(
    () =>
      core.updateUser({
        userId: user.id,
        tenantId: tenant.id,
        roles: ["owner"],
      }),
    (error: unknown) =>
      error instanceof CoreSaasError &&
      error.statusCode === 400 &&
      error.reason === "invalid_role",
  );
});

test("updateUser exige ao menos um campo", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Tenant Vazio" });
  const user = core.createUser({
    tenantId: tenant.id,
    name: "Usuario",
    email: "vazio@example.com",
    roles: ["viewer"],
  });

  assert.throws(
    () => core.updateUser({ userId: user.id, tenantId: tenant.id }),
    (error: unknown) =>
      error instanceof CoreSaasError &&
      error.statusCode === 400 &&
      error.reason === "user_update_empty",
  );
});

test("updateUser trata userId de outro tenant como 404", () => {
  const core = new CoreSaasRegistry();
  const tenantA = core.createTenant({ name: "Tenant A" });
  const tenantB = core.createTenant({ name: "Tenant B" });
  const userB = core.createUser({
    tenantId: tenantB.id,
    name: "User B",
    email: "user-b@example.com",
    roles: ["viewer"],
  });

  assert.throws(
    () =>
      core.updateUser({
        userId: userB.id,
        tenantId: tenantA.id,
        status: "inactive",
      }),
    (error: unknown) =>
      error instanceof CoreSaasError &&
      error.statusCode === 404 &&
      error.reason === "user_not_found",
  );
});

test("PATCH /users/:id atualiza papeis e registra auditoria user.updated", async () => {
  await withApi(async ({ baseUrl, seed, service }) => {
    const response = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { roles: ["manager"], expected_roles: seed.viewerA.roles },
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.roles, ["manager"]);

    const detail = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      },
    );

    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.roles, ["manager"]);

    const list = await requestJson(baseUrl, "/api/v1/users", {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    const listed = list.body.data.find(
      (user: User) => user.id === seed.viewerA.id,
    );

    assert.deepEqual(listed.roles, ["manager"]);

    const auditEvents = service.getAuditEventsForTenant(seed.tenantA.id);
    const lastEvent = auditEvents.at(-1);

    assert.equal(lastEvent?.action, "user.updated");
    assert.equal(lastEvent?.actor_user_id, seed.adminA.id);
    assert.equal(lastEvent?.tenant_id, seed.tenantA.id);
  });
});

test("PATCH /users/:id desativa e reativa usuario", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const deactivate = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { status: "inactive" },
      },
    );

    assert.equal(deactivate.status, 200);
    assert.equal(deactivate.body.data.status, "inactive");

    const reactivate = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { status: "active" },
      },
    );

    assert.equal(reactivate.status, 200);
    assert.equal(reactivate.body.data.status, "active");
  });
});

test("PATCH /users/:id rejeita papel invalido e corpo vazio", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const invalidRole = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { roles: ["owner"] },
      },
    );
    const emptyBody = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: {},
      },
    );

    assert.equal(invalidRole.status, 400);
    assert.equal(invalidRole.body.error.reason, "invalid_role");
    assert.equal(emptyBody.status, 400);
    assert.equal(emptyBody.body.error.reason, "user_update_empty");
  });
});

test("PATCH /users/:id de outro tenant retorna 404 not_found", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.userB.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { status: "inactive" },
      },
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error.reason, "user_not_found");
  });
});

test("PATCH /users/:id exige users.manage (viewer 403, admin 200)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const readOnly = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
        body: { status: "inactive" },
      },
    );
    const managed = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { status: "inactive" },
      },
    );

    assert.equal(readOnly.status, 403);
    assert.equal(readOnly.body.error.reason, "permission_required");
    assert.equal(managed.status, 200);
    assert.equal(managed.body.data.status, "inactive");
  });
});

test("PATCH /users/:id ignora tenantId do body", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.viewerA.id}`,
      {
        method: "PATCH",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        body: { tenantId: seed.tenantB.id, roles: ["manager"], expected_roles: seed.viewerA.roles },
      },
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.tenantId, seed.tenantA.id);
    assert.deepEqual(response.body.data.roles, ["manager"]);
  });
});

test("permission grants: confere autoridade, prazo financeiro, tenant do ator e revogação lógica", async () => {
  await withApi(async ({ baseUrl, seed, service }) => {
    const path = `/api/v1/users/${seed.viewerA.id}/permission-grants`;
    const denied = await requestJson(baseUrl, path, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: { permission: "reports:billing", effect: "allow", reason: "operação" },
    });
    assert.equal(denied.status, 403);

    const managerDenied = await requestJson(baseUrl, path, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "legacy_unit_manager"),
      body: {
        permission: "financial_period:reopen",
        effect: "allow",
        startsAt: "2026-12-01T12:00:00.000Z",
        expiresAt: "2026-12-02T12:00:00.000Z",
        reason: "sonda de autoridade",
      },
    });
    assert.equal(managerDenied.status, 403);

    const permanentAllowDenied = await requestJson(baseUrl, path, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: {
        permission: "reports:billing",
        effect: "allow",
        startsAt: "2026-12-01T12:00:00.000Z",
        reason: "sem prazo final",
      },
    });
    assert.equal(permanentAllowDenied.status, 400);
    assert.equal(permanentAllowDenied.body.error.reason, "allow_expiration_required");

    const created = await requestJson(baseUrl, path, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: {
        tenantId: seed.tenantB.id,
        permission: "reports:billing",
        effect: "allow",
        startsAt: "2026-12-01T12:00:00.000Z",
        expiresAt: "2026-12-02T12:00:00.000Z",
        reason: "operação",
      },
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.data.userId, seed.viewerA.id);
    assert.equal("tenantId" in created.body.data, false);

    const listed = await requestJson(baseUrl, path, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 1);

    const crossTenant = await requestJson(
      baseUrl,
      `/api/v1/users/${seed.userB.id}/permission-grants`,
      { headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin") },
    );
    assert.equal(crossTenant.status, 404);
    assert.equal(crossTenant.body.error.reason, "user_not_found");

    const revoked = await requestJson(baseUrl, `${path}/${created.body.data.id}`, {
      method: "DELETE",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { reason: "restaurar padrão do perfil" },
    });
    assert.equal(revoked.status, 204);
    const actions = service.getAuditEventsForTenant(seed.tenantA.id).map((event) => event.action);
    assert.ok(actions.includes("user_permission_grant.upserted"));
    assert.ok(actions.includes("user_permission_grant.revoked"));
  });
});

test("T-03A-10P/R: mobile:tow:intake allow permanente vale até a revogação (ramo A, rota)", async () => {
  await withApi(async ({ baseUrl, seed, service }) => {
    const path = `/api/v1/users/${seed.viewerA.id}/permission-grants`;

    const created = await requestJson(baseUrl, path, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["users.manage", "mobile:tow:intake"]),
      body: {
        permission: "mobile:tow:intake",
        effect: "allow",
        startsAt: "2026-12-01T12:00:00.000Z",
        reason: "liberação nominal do guincho",
      },
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.data.effect, "allow");
    assert.equal(created.body.data.expiresAt, null);
    assert.equal(created.body.data.revokedAt, null);
    const grantId = created.body.data.id;

    const listed = await requestJson(baseUrl, path, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["users.manage", "mobile:tow:intake"]),
    });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 1);
    assert.equal(listed.body.data[0].permission, "mobile:tow:intake");
    assert.equal(listed.body.data[0].expiresAt, null);

    const revoked = await requestJson(baseUrl, `${path}/${grantId}`, {
      method: "DELETE",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["users.manage", "mobile:tow:intake"]),
      body: { reason: "revogação da liberação nominal do guincho" },
    });
    assert.equal(revoked.status, 204);

    const afterRevoke = await requestJson(baseUrl, path, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["users.manage", "mobile:tow:intake"]),
    });
    assert.equal(afterRevoke.status, 200);
    // Revogação é lógica: o item é preservado, mas marcado como revogado (a permissão deixa de valer).
    assert.equal(afterRevoke.body.data.length, 1);
    assert.equal(afterRevoke.body.data[0].permission, "mobile:tow:intake");
    assert.ok(afterRevoke.body.data[0].revokedAt);

    const actions = service.getAuditEventsForTenant(seed.tenantA.id).map((event) => event.action);
    assert.ok(actions.includes("user_permission_grant.upserted"));
    assert.ok(actions.includes("user_permission_grant.revoked"));
  }, ["mobile:tow:intake"]);
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly viewerA: User;
  readonly userB: User;
};

type ApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly service: CoreSaasRegistry;
};

async function withApi(
  callback: (context: ApiContext) => Promise<void>,
  authorIndividualPermissions: readonly (typeof PERMISSION_CATALOG)[number][] = [],
): Promise<void> {
  process.env.LOG_LEVEL = "silent";

  const [{ app }, { coreSaasService }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/index.js"),
  ]);

  coreSaasService.reset();
  const seed = seedCoreSaas(coreSaasService);
  let testApp = app;
  if (authorIndividualPermissions.length) {
    // Dado de autenticação da fixture: o autor já recebeu a ação nominal.
    // Cabeçalho legado não representa concessões individuais persistidas.
    const [{ default: express }, { tenantContextMiddleware }, { createUsersRouter }, { MemoryCoreSaasAdapter }] = await Promise.all([
      import("express"), import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/routes/users.routes.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    ]);
    testApp = express();
    testApp.use(express.json(), tenantContextMiddleware);
    testApp.use((request, _response, next) => {
      if (request.tenantContext?.tenantId === seed.tenantA.id && request.tenantContext.userId === seed.adminA.id) {
        request.tenantContext = { ...request.tenantContext, permissions: [...new Set([...request.tenantContext.permissions, ...authorIndividualPermissions])] };
      }
      next();
    });
    testApp.use("/api/v1/users", createUsersRouter(new MemoryCoreSaasAdapter(coreSaasService)));
  }
  const server = testApp.listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({
      baseUrl,
      seed,
      service: coreSaasService,
    });
  } finally {
    await closeServer(server);
  }
}

function seedCoreSaas(service: CoreSaasRegistry): SeedData {
  const tenantA = service.createTenant({
    name: "Tenant A",
    modules: ["operacao", "financeiro"],
  });
  const tenantB = service.createTenant({
    name: "Tenant B",
    modules: ["operacao"],
  });
  const adminA = service.createUser({
    tenantId: tenantA.id,
    name: "Admin A",
    email: "admin-a@example.com",
    roles: ["tenant_admin"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer A",
    email: "viewer-a@example.com",
    roles: ["viewer"],
  });
  const userB = service.createUser({
    tenantId: tenantB.id,
    name: "User B",
    email: "user-b@example.com",
    roles: ["tenant_admin"],
  });

  return {
    tenantA,
    tenantB,
    adminA,
    viewerA,
    userB,
  };
}

function authHeaders(
  tenant: Tenant,
  user: User,
  role: string,
  permissions?: readonly string[],
): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  const responseText = await response.text();
  return {
    status: response.status,
    body: responseText ? JSON.parse(responseText) : null,
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();

  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

test("B-LEG-M06-05a — a chave individual da correção da retirada existe no catálogo e em nenhum papel", () => {
  assert.equal(PERMISSION_CATALOG.filter((permission) => permission === CHAVE_INDIVIDUAL_RETIRADA).length, 1, "uma chave no catálogo");
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    assert.equal(permissions.includes(CHAVE_INDIVIDUAL_RETIRADA), false, `${role} não recebe a chave por padrão`);
  }
  for (const [role, permissions] of Object.entries(RBAC_APROVADO.ROLE_PERMISSIONS as Record<string, readonly string[]>)) {
    assert.equal(permissions.includes(CHAVE_INDIVIDUAL_RETIRADA), false, `censo ${role} sem a chave`);
  }
});
