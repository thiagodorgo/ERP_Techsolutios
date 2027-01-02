import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

// B-FECHA-RECEPCAO-TELA F0 — T-REC-11 (CA-11) no PostgreSQL 16, com o app inteiro (`createApp`) no modo prisma, sob papel
// efêmero NOSUPERUSER NOBYPASSRLS. Duas organizações; dois pátios na primeira.
//
// - Os cinco perfis de pátio (e os dois de consulta) usam o papel GLOBAL do banco, no estado que o DEPLOY deixa: as
//   migrações e, depois, `db:provision-rbac`. Num banco só migrado a permissão `impound:create` ainda não existe quando a
//   migração de concessões roda, e ela não grava a ligação; o preparo completa o que falta a partir do catálogo, só
//   somando, como o provisionamento faz. A premissa confere que cada um tem a chave de abrir.
// - Os papéis modernos nascem na organização do teste com as permissões do catálogo.
// - Toda chamada vai com token de sessão. Pelos cabeçalhos de desenvolvimento (`x-role`) o servidor usaria as permissões do
//   catálogo e não leria concessão nem negação do banco; a T-REC-11d prova que aqui ele lê.
// - Toda chamada manda o X-Screen-Path da página que a faz; o servidor confere tela × rota nos perfis do legado.
// Dados sintéticos; preços fictícios.

const connectionString = process.env.DATABASE_URL;
const CASE_TIMEOUT_MS = 180_000;
const FIVE = ["legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const;
const CONSULTATION = ["legacy_consultation", "legacy_management_consultation"] as const;
const MODERN = ["manager", "tenant_admin", "finance", "inventory", "support", "auditor", "operator", "field_technician"] as const;
// Só as chaves que o cenário exercita: papel e concessão são tabelas globais, lidas por outras suítes no mesmo banco. As
// chaves de tela dos perfis do legado são as que as migrações gravaram; os papéis modernos não passam por essa conferência.
const SCENARIO_KEYS: ReadonlySet<string> = new Set([
  "impound:read", "impound:create", "impound:allocate", "impound:inspect", "impound:transition", "impound:receive", "charging:read", "charging:create",
  "yard:read", "jurisdiction:read", "vehicle_types:read",
]);
const LIST_SCREEN = "/patios/processos";
const REMOVAL_PRICE = "317.43";
const DAILY_PRICE = "41.87";

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json; readonly text: string };
type Actor = { readonly tenantId: string; readonly userId: string; readonly token: string; readonly permissions: readonly string[] };
type Yard = { readonly id: string; readonly name: string };
type Org = {
  readonly id: string;
  readonly yards: readonly Yard[];
  readonly profile: Yard;
  readonly vehicleType: Yard;
  readonly removalCatalogId: string;
  readonly removalTariffId: string;
  readonly additionalCatalogId: string;
  readonly additionalTariffId: string;
};

if (!connectionString) {
  test("T-REC-11 no PostgreSQL requer DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let catalog: Record<string, readonly string[]> = {};
  let signToken: (input: { user_id: string; tenant_id: string; email: string; roles: string[] }) => Promise<string>;
  let screenFor: (operation: string, permission: string) => string;
  let orgA: Org;
  let orgB: Org;
  const tenants: string[] = [];
  const storageDir = mkdtempSync(path.join(tmpdir(), "rec-acesso-"));

  after(async () => {
    if (server) await closeServer(server);
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          // A trilha de custódia é append-only (gatilho): a limpeza roda em modo réplica, só nesta transação.
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  async function call(actor: Actor, method: string, route: string, screen: string, body?: Json | FormData): Promise<Reply> {
    const form = body instanceof FormData;
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: {
        authorization: `Bearer ${actor.token}`, "x-screen-path": screen,
        ...(form || body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as Json, text };
  }

  async function seedOrg(label: string, yardNames: readonly string[]): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({
      data: { name: `Recepção ${label} ${tag}`, slug: `recepcao-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] },
    });
    tenants.push(tenant.id);
    const tenant_id = tenant.id;
    // Filial criada aqui: o auxiliar comum carrega a configuração do servidor antes de este arquivo escolher o modo prisma.
    const branchId = (await admin.branch.create({ data: { tenant_id, name: `Filial ${label}`, code: `FIL-${tag}`, kind: "FILIAL", status: "active" } })).id;
    const yards: Yard[] = [];
    for (const name of yardNames) {
      const yard = await admin.yard.create({ data: { tenant_id, branch_id: branchId, name, address: "Rua Exemplo, 1" } });
      yards.push({ id: yard.id, name });
    }
    await admin.yard.create({ data: { tenant_id, branch_id: branchId, name: `Pátio ${label} desativado`, address: "Rua Exemplo, 2", active: false } });
    const service = async (name: string, custody_profile_id?: string) => (await admin.serviceCatalog.create({ data: { tenant_id, name, custody_profile_id } })).id;
    const profileBase = { tenant_id, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" } as const;
    const dailyCatalogId = await service("Diária");
    const profile = await admin.jurisdictionProfile.create({
      data: { ...profileBase, name: `Perfil ${label}`, daily_service_catalog_id: dailyCatalogId, required_photo_sets: ["FRONT", "REAR"], notes: "NOTA INTERNA DO PERFIL" },
    });
    await admin.jurisdictionProfile.create({ data: { ...profileBase, name: `Perfil ${label} desativado`, active: false } });
    const removalCatalogId = await service("Remoção", profile.id);
    const additionalCatalogId = await service("Adicional de pátio");
    const table = await admin.priceTable.create({ data: { tenant_id, name: `Tabela ${tag}`, currency: "BRL", status: "published", is_active: true } });
    const tariff = async (service_catalog_id: string, unit_price: string, billing_mode: string) =>
      (await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id, name: null, unit_price, currency: "BRL", origin: "test", status: "active", is_active: true, billing_mode } })).id;
    await tariff(dailyCatalogId, DAILY_PRICE, "DAILY");
    const vehicleType = await admin.vehicleType.create({ data: { tenant_id, name: `Automóvel ${label}`, category: "CAR" } });
    await admin.vehicleType.create({ data: { tenant_id, name: `Tipo ${label} desativado`, category: "CAR", is_active: false } });
    return {
      id: tenant_id, yards, profile: { id: profile.id, name: profile.name }, vehicleType: { id: vehicleType.id, name: vehicleType.name },
      removalCatalogId, removalTariffId: await tariff(removalCatalogId, REMOVAL_PRICE, "AMOUNT"),
      additionalCatalogId, additionalTariffId: await tariff(additionalCatalogId, "35.50", "AMOUNT"),
    };
  }

  type Scope = { readonly yardId?: string; readonly profileId?: string; readonly organization?: true };
  async function actorOf(org: Org, roleKey: string, scopes: readonly Scope[], denied?: string): Promise<Actor> {
    const tenant_id = org.id;
    const user = await admin.user.create({ data: { tenant_id, name: roleKey, email: `${roleKey}-${randomUUID().slice(0, 8)}@recepcao.test`, status: "active" } });
    let roleId: string;
    let permissions: readonly string[];
    if (roleKey.startsWith("legacy_")) {
      const row = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey }, include: { role_permissions: { include: { permission: true } } } });
      roleId = row.id;
      permissions = row.role_permissions.map((entry) => entry.permission.key);
    } else {
      permissions = catalog[roleKey]!.filter((key) => SCENARIO_KEYS.has(key));
      const known = await admin.role.findFirst({ where: { tenant_id, key: roleKey } });
      roleId = known?.id ?? (await admin.role.create({ data: { tenant_id, key: roleKey, name: roleKey, scope: "tenant" } })).id;
      if (!known) {
        const ids: string[] = [];
        for (const key of permissions) ids.push((await ensurePermission(admin as never, key)).id);
        await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: roleId, permission_id })), skipDuplicates: true });
      }
    }
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: roleId } });
    for (const scope of scopes) {
      await admin.userAccessScope.create({
        data: {
          tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id,
          scope_type: scope.organization ? "ORGANIZATION" : scope.yardId ? "YARD" : "AUTHORITY",
          ...(scope.yardId ? { yard_id: scope.yardId } : {}), ...(scope.profileId ? { jurisdiction_profile_id: scope.profileId } : {}),
        },
      });
    }
    if (denied) {
      const permission_id = (await ensurePermission(admin as never, denied)).id;
      await admin.userPermissionGrant.create({ data: { tenant_id, user_id: user.id, permission_id, effect: "deny", starts_at: new Date(Date.now() - 3_600_000), reason: "negação individual do teste", created_by: user.id, updated_by: user.id } });
    }
    const token = await signToken({ user_id: user.id, tenant_id, email: user.email, roles: [roleKey] });
    return { tenantId: tenant_id, userId: user.id, token, permissions };
  }

  const query = (org: Org, yardId: string) => `?profile_id=${org.profile.id}&yard_id=${yardId}&vehicle_type_id=${org.vehicleType.id}`;
  const options = (actor: Actor) => call(actor, "GET", "/impound-processes/entry-options", LIST_SCREEN);
  const suggestion = (actor: Actor, org: Org, yardId: string) => call(actor, "GET", `/impound-processes/entry-charge-suggestion${query(org, yardId)}`, LIST_SCREEN);
  const preview = (actor: Actor, org: Org, yardId: string) => call(actor, "GET", `/impound-processes/entry-charge-preview${query(org, yardId)}`, LIST_SCREEN);
  const entry = (org: Org, yardId: string, item?: Json): Json => ({
    profile_id: org.profile.id, yard_id: yardId, vehicle_type_id: org.vehicleType.id, origin_authority: "Autoridade Municipal",
    vehicle_plate: `R${randomUUID().slice(0, 6).toUpperCase()}`, owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor",
    removal_document_number: "REM-0001", ...(item ? { charge_items: [item] } : {}),
  });
  const suggestedItem = (org: Org): Json => ({ kind: "REMOVAL", tariff_id: org.removalTariffId, service_catalog_id: org.removalCatalogId, quantity: "1" });
  const otherItem = (org: Org): Json => ({ kind: "ADDITIONAL", tariff_id: org.additionalTariffId, service_catalog_id: org.additionalCatalogId, quantity: "2" });
  const post = (actor: Actor, body: Json) => call(actor, "POST", "/impound-processes", LIST_SCREEN, body);

  async function counts(tenantId: string): Promise<Json> {
    const [row] = await admin.$queryRaw<Json[]>`
      SELECT (SELECT count(*)::int FROM impound_processes WHERE tenant_id = ${tenantId}::uuid) AS processes,
             (SELECT count(*)::int FROM process_charges WHERE tenant_id = ${tenantId}::uuid) AS charges,
             (SELECT count(*)::int FROM custody_events WHERE tenant_id = ${tenantId}::uuid) AS events`;
    return row!;
  }
  /** Recusa com o status e SEM efeito: as três tabelas ficam como estavam. */
  async function refused(tenantId: string, status: number, label: string, run: () => Promise<Reply>): Promise<void> {
    const before = await counts(tenantId);
    const response = await run();
    assert.equal(response.status, status, `${label}: ${response.text}`);
    assert.deepEqual(await counts(tenantId), before, `${label}: nada gravado`);
  }

  function fieldPaths(value: unknown, prefix = ""): string[] {
    if (Array.isArray(value)) return [...new Set(value.flatMap((item) => fieldPaths(item, `${prefix}[]`)))];
    if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => fieldPaths(child, prefix ? `${prefix}.${key}` : key));
    return [prefix];
  }
  function assertNoMoney(response: Reply, label: string): void {
    const paths = fieldPaths(response.body).filter((field) => /amount|price|total|currency|value|daily|debt|balance|billing|(?:^|\W)valor/i.test(field));
    // `declaredVehicleValue` é o valor declarado do veículo (cadastro), não cobrança.
    assert.deepEqual(paths.filter((field) => !field.endsWith("declaredVehicleValue")), [], `${label}: nenhum campo de valor`);
    // Um instante JSON como "2026-12-30T12:08:41.870Z" pode conter o texto do preço.
    const withoutTimestamps = response.text.replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"/g, '""');
    for (const price of [REMOVAL_PRICE, DAILY_PRICE]) assert.ok(!withoutTimestamps.includes(price), `${label}: ${price} não aparece`);
  }

  test("preparo: papel sem superusuário e sem bypass, app no modo prisma, e os cinco perfis com a chave de abrir no estado que o deploy deixa", { timeout: CASE_TIMEOUT_MS }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storageDir });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, permissions, screens, storage, evidence, auth] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/navigation/screen-access.registry.js"),
      import("../src/modules/attachments/attachment.storage.js"),
      import("../src/modules/evidence/evidence-storage.js"),
      import("../src/modules/auth/index.js"),
    ]);
    assert.equal((await import("../src/config/env.js")).env.CORE_SAAS_PERSISTENCE, "prisma", "o app lê e grava no PostgreSQL");
    impound.resetImpoundRuntimeForTests();
    storage.configureAttachmentScannerForTests(new evidence.FakeEvidenceScanner({ status: "clean" }));
    signToken = auth.signAccessToken;
    catalog = permissions.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    // A página de verdade de uma operação: a tela que a lista e aceita a permissão pedida.
    screenFor = (operation, permission) => {
      const [method, route] = operation.split(" ");
      const found = screens.screensForOperation(method!, `/api/v1${route}`).find((screen) => screen.actionPermissions.includes(permission));
      return found?.path ?? LIST_SCREEN;
    };
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    orgA = await seedOrg("A", ["Pátio A1", "Pátio A2"]);
    orgB = await seedOrg("B", ["Pátio B1"]);
    for (const key of [...FIVE, ...CONSULTATION]) {
      const { id: role_id } = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key }, select: { id: true } });
      const ids: string[] = [];
      for (const permission of catalog[key]!.filter((item) => SCENARIO_KEYS.has(item))) ids.push((await ensurePermission(admin as never, permission)).id);
      await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id, permission_id })), skipDuplicates: true });
    }
    for (const key of FIVE) {
      const row = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key }, include: { role_permissions: { include: { permission: true } } } });
      const keys = row.role_permissions.map((item) => item.permission.key);
      for (const needed of ["impound:create", "impound:inspect", "impound:transition", "impound:receive"]) assert.ok(keys.includes(needed), `${key} tem ${needed}`);
      for (const closed of ["jurisdiction:read", "vehicle_types:read"]) assert.ok(!keys.includes(closed), `${key} não tem ${closed}`);
    }
  });

  test("T-REC-11a: matriz papel × rota, célula a célula, no próprio pátio", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard] = orgA.yards as [Yard, Yard];
    const mismatches: string[] = [];
    const cell = (label: string, got: Reply, expected: number) => {
      if (got.status !== expected) mismatches.push(`${label}: ${got.status} ${got.body.error?.reason ?? ""}, esperado ${expected}`);
    };
    for (const roleKey of [...FIVE, ...CONSULTATION, ...MODERN]) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: yard.id }]);
      const has = (key: string) => actor.permissions.includes(key);
      const opens = has("impound:create");
      // Quem abre é decisão do dono: os cinco e a gestão. Consulta e os demais ficam de fora.
      assert.equal(opens, (FIVE as readonly string[]).includes(roleKey) || ["manager", "tenant_admin"].includes(roleKey), `${roleKey}: abre?`);

      const read = await options(actor);
      cell(`${roleKey} entry-options`, read, opens ? 200 : 403);
      if (read.status === 200) assert.deepEqual(read.body, { data: { yards: [yard], profiles: [orgA.profile], vehicleTypes: [orgA.vehicleType] } }, `${roleKey}: só o próprio pátio, só id e nome`);
      const suggested = await suggestion(actor, orgA, yard.id);
      cell(`${roleKey} entry-charge-suggestion`, suggested, opens ? 200 : 403);
      if (suggested.status === 200) {
        assert.deepEqual(suggested.body, {
          data: { items: [{ tariffId: orgA.removalTariffId, serviceCatalogId: orgA.removalCatalogId, serviceCatalogName: "Remoção", kind: "REMOVAL", kindLabel: "Remoção", quantity: "1" }] },
        });
      }
      // O Financeiro lê só a ficha do processo; a prévia da entrada continua fechada para ele.
      const recordOnly = ["finance", "legacy_finance"].includes(roleKey);
      cell(`${roleKey} entry-charge-preview`, await preview(actor, orgA, yard.id), !recordOnly && has("impound:read") && has("charging:read") ? 200 : 403);
      cell(`${roleKey} GET /yards`, await call(actor, "GET", "/yards", screenFor("GET /yards", "yard:read")), has("yard:read") ? 200 : 403);
      cell(`${roleKey} GET /jurisdiction-profiles`, await call(actor, "GET", "/jurisdiction-profiles", screenFor("GET /jurisdiction-profiles", "jurisdiction:read")), has("jurisdiction:read") ? 200 : 403);

      const other = () => post(actor, entry(orgA, yard.id, otherItem(orgA)));
      if (has("charging:create") && opens) cell(`${roleKey} POST outro item`, await other(), 201);
      else await refused(orgA.id, 403, `${roleKey} POST outro item`, other);
      const own = () => post(actor, entry(orgA, yard.id, suggestedItem(orgA)));
      if (opens) cell(`${roleKey} POST item sugerido`, await own(), 201);
      else await refused(orgA.id, 403, `${roleKey} POST item sugerido`, own);
    }
    assert.deepEqual(mismatches, []);
  });

  test("T-REC-11b: pátio de outro recorte e outra organização não aparecem e dão 404, para todo papel que abre", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard, otherYard] = orgA.yards as [Yard, Yard];
    for (const roleKey of ["manager", ...FIVE]) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: yard.id }]);
      for (const [label, org, yardId] of [["outro pátio", orgA, otherYard.id], ["outra organização", orgB, orgB.yards[0]!.id]] as const) {
        await refused(org.id, 404, `${roleKey} · ${label} · criação`, () => post(actor, entry(org, yardId, suggestedItem(org))));
        const suggested = await suggestion(actor, org, yardId);
        assert.equal(suggested.status, 404, `${roleKey} · ${label} · sugestão: ${suggested.text}`);
      }
      const read = await options(actor);
      assert.equal(read.status, 200, read.text);
      for (const hidden of [otherYard, ...orgB.yards, orgB.profile, orgB.vehicleType]) assert.ok(!read.text.includes(hidden.id), `${roleKey}: ${hidden.name} não aparece`);
    }
  });

  test("T-REC-11e: organização inteira vê os seus pátios ativos; sem recorte nenhum, nem pátio nem perfil", { timeout: CASE_TIMEOUT_MS }, async () => {
    const wide = await options(await actorOf(orgA, "manager", [{ organization: true }]));
    assert.deepEqual(wide.body.data?.yards, [...orgA.yards], wide.text);
    const none = await options(await actorOf(orgA, "manager", []));
    assert.deepEqual([none.body.data?.yards, none.body.data?.profiles], [[], []], none.text);
  });

  test("T-REC-11c (R-2): recorte de autoridade igual ao perfil não abre pátio alheio", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard, otherYard] = orgA.yards as [Yard, Yard];
    for (const roleKey of ["manager", "legacy_yard_operator"]) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: yard.id }, { profileId: orgA.profile.id }]);
      const read = await options(actor);
      assert.deepEqual(read.body.data?.yards, [yard], read.text);
      assert.equal((await suggestion(actor, orgA, yard.id)).status, 200, roleKey);
      assert.equal((await suggestion(actor, orgA, otherYard.id)).status, 404, roleKey);
    }
    const operator = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard.id }, { profileId: orgA.profile.id }]);
    await refused(orgA.id, 404, "criação com item no pátio alheio", () => post(operator, entry(orgA, otherYard.id, suggestedItem(orgA))));
  });

  test("T-REC-11d: negação individual de abrir vale para as leituras e para a criação", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard] = orgA.yards as [Yard, Yard];
    for (const roleKey of [...FIVE, "manager"]) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: yard.id }], "impound:create");
      for (const response of [await options(actor), await suggestion(actor, orgA, yard.id)]) {
        assert.deepEqual([response.status, response.body.error?.reason], [403, "permission_required"], `${roleKey}: ${response.text}`);
      }
      await refused(orgA.id, 403, roleKey, () => post(actor, entry(orgA, yard.id, suggestedItem(orgA))));
    }
  });

  // B-LEG-M10-03 03d (Vale 29/12): confirmar a RECEPÇÃO deixa de reusar a transição e exige a permissão própria
  // `impound:receive`. O técnico de campo (guincheiro) tenta confirmar o próprio reboque e é recusado; a negação
  // individual da permissão também recusa; o operador de pátio (web) confirma.
  test("T-REC-02 03d: só impound:receive confirma a recepção, o entregador não confirma a própria e o recebimento final exige a chave", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard] = orgA.yards as [Yard, Yard];
    const opener = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard.id }]);
    const created = await post(opener, entry(orgA, yard.id, suggestedItem(orgA)));
    assert.equal(created.status, 201, created.text);
    const processId = created.body.data?.id as string;
    const route = `/impound-processes/${processId}`;
    const screen = `${LIST_SCREEN}/${processId}`;
    assert.equal((await call(opener, "POST", `${route}/transitions`, screen, { to: "RECEPTION" })).status, 200, "leva o processo à recepção");

    const confirm = (actor: Actor) => call(actor, "POST", `${route}/reception-documents/confirm`, screen, { paper: ["trv"], version: 0 });
    const receive = (actor: Actor) => call(actor, "POST", `${route}/transitions`, screen, { to: "ACTIVE_CUSTODY" });

    // Papel: guincheiro (field_technician) não tem impound:receive — nem o próprio reboque ele confirma.
    const guincheiro = await actorOf(orgA, "field_technician", [{ yardId: yard.id }]);
    const recusa = await confirm(guincheiro);
    assert.equal(recusa.status, 403, recusa.text);
    assert.equal(recusa.body.error?.reason, "permission_required");

    // Mutação: a negação individual de impound:receive recusa mesmo para quem carrega o papel de pátio, sem gravar nada.
    const bloqueado = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard.id }], "impound:receive");
    await refused(orgA.id, 403, "negação individual de impound:receive", () => confirm(bloqueado));

    // B-LEG-M10-03 03d (fix d14appxfix) — o entregador da OS é vinculado DE VERDADE: concluiu a OS deste processo.
    const deliverer = await actorOf(orgA, "legacy_yard_operator", [{ yardId: yard.id }]);
    const order = await admin.workOrder.create({
      data: {
        tenant_id: orgA.id, code: `OS-${randomUUID().slice(0, 8)}`, title: "Remoção", yard_id: yard.id,
        status: "completed", completed_at: new Date(), completed_by: deliverer.userId,
      },
    });
    await admin.impoundProcess.update({ where: { id: processId }, data: { service_order_id: order.id } });

    // O entregador TEM impound:receive, mas não confirma a própria recepção (a mesma regra da pendência).
    const auto = await confirm(deliverer);
    assert.equal(auto.status, 409, auto.text);
    assert.equal(auto.body.error?.reason, "reception_deliverer_cannot_receive");

    // Quem recebe de verdade (não é o entregador) confirma.
    assert.equal((await confirm(opener)).status, 200, "operador de pátio confirma a recepção");

    // O recebimento FINAL (RECEPTION→ACTIVE_CUSTODY) também exige impound:receive: a negação individual recusa sem gravar.
    await refused(orgA.id, 403, "recebimento final sem impound:receive", () => receive(bloqueado));
  });

  test("T-REC-F0b-db: Operador, Liberação e Supervisor escolhem e ocupam vaga pelo dossiê", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard, otherYard] = orgA.yards as [Yard, Yard];
    const tenant_id = orgA.id;
    const area = await admin.yardArea.create({ data: { tenant_id, yard_id: yard.id, kind: "BLOCK", name: "Área F0b" } });
    for (const [index, roleKey] of FIVE.slice(0, 3).entries()) {
      const actor = await actorOf(orgA, roleKey, [{ yardId: yard.id }]);
      const denied = await actorOf(orgA, roleKey, [{ yardId: yard.id }], "impound:allocate");
      const opened = await post(actor, entry(orgA, yard.id, suggestedItem(orgA)));
      assert.equal(opened.status, 201, opened.text);
      const processId = opened.body.data.id;
      const route = `/impound-processes/${processId}/spot`;
      const screen = `${LIST_SCREEN}/${processId}`;
      const spot = await admin.yardSpot.create({ data: { tenant_id, area_id: area.id, code: `R-0${index + 1}`, vehicle_class: "CAR", covered: true } });
      const options = (actor: Actor, yardId: string) => call(actor, "GET", `/impound-processes/spot-options?yard_id=${yardId}`, screen);
      const assign = (actor: Actor, spotId: string) => call(actor, "POST", route, screen, { spot_id: spotId });
      const occupancy = () => admin.yardSpot.findUniqueOrThrow({ where: { id: spot.id }, select: { status: true, current_process_id: true } });

      const available = await options(actor, yard.id);
      assert.equal(available.status, 200, available.text);
      assert.deepEqual(available.body.data, {
        yards: [yard],
        spots: [{ id: spot.id, code: spot.code, vehicleClass: "CAR", covered: true }],
      });
      assert.equal((await options(actor, otherYard.id)).status, 404, roleKey);
      await refused(tenant_id, 404, roleKey, () => assign(actor, randomUUID()));
      assert.equal((await options(denied, yard.id)).status, 403, roleKey);
      await refused(tenant_id, 403, roleKey, () => assign(denied, spot.id));
      assert.deepEqual(await occupancy(), { status: "FREE", current_process_id: null });

      const allocated = await assign(actor, spot.id);
      assert.equal(allocated.status, 200, allocated.text);
      assert.deepEqual(await occupancy(), { status: "OCCUPIED", current_process_id: processId });
      assert.deepEqual((await options(actor, yard.id)).body.data.spots, []);
    }
  });

  for (const roleKey of FIVE) {
    test(`T-REC-05 (servidor) ${roleKey}: da abertura à custódia ativa, só com o que as leituras da tela devolvem`, { timeout: CASE_TIMEOUT_MS }, async () => {
      const actor = await actorOf(orgA, roleKey, [{ yardId: orgA.yards[0]!.id }]);
      const strangers = [await actorOf(orgA, roleKey, [{ yardId: orgA.yards[1]!.id }]), await actorOf(orgB, roleKey, [{ yardId: orgB.yards[0]!.id }])];
      const seesValues = actor.permissions.includes("charging:read");
      const step = async (label: string, status: number, response: Reply): Promise<any> => {
        assert.equal(response.status, status, `${label}: ${response.text}`);
        if (!seesValues) assertNoMoney(response, label);
        return response.body.data ?? response.body;
      };
      const opts = await step("opções", 200, await options(actor));
      const [yard] = opts.yards;
      const [profile] = opts.profiles;
      const [type] = opts.vehicleTypes;
      const itemPath = `/impound-processes/entry-charge-${seesValues ? "preview" : "suggestion"}?profile_id=${profile.id}&yard_id=${yard.id}&vehicle_type_id=${type.id}`;
      const [item] = (await step("item", 200, await call(actor, "GET", itemPath, LIST_SCREEN))).items;
      const created = await step("abertura", 201, await post(actor, {
        profile_id: profile.id, yard_id: yard.id, vehicle_type_id: type.id, origin_authority: "Autoridade Municipal",
        vehicle_plate: `J${randomUUID().slice(0, 6).toUpperCase()}`, owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-0005",
        charge_items: [{ kind: item.kind, tariff_id: item.tariffId, service_catalog_id: item.serviceCatalogId, quantity: item.quantity, ...(seesValues ? { unit_amount: item.unitAmount } : {}) }],
      }));
      const charges = await admin.$queryRaw<Json[]>`SELECT kind, quantity::text, unit_amount::text, total_amount::text FROM process_charges WHERE process_id = ${created.id}::uuid`;
      assert.deepEqual(charges.map((row) => [row.kind, Number(row.quantity), row.unit_amount, row.total_amount]), [["REMOVAL", 1, REMOVAL_PRICE, REMOVAL_PRICE]], "a remoção é gravada com o preço do servidor");

      const route = `/impound-processes/${created.id}`;
      const screen = `${LIST_SCREEN}/${created.id}`;
      // Antes de cada passo, um colega de outro pátio e um de outra organização tentam o mesmo e recebem 404 sem efeito.
      const act = async (label: string, status: number, method: string, sub: string, body?: () => Json | FormData): Promise<any> => {
        for (const stranger of strangers) await refused(orgA.id, 404, `${label} por fora do recorte`, () => call(stranger, method, `${route}${sub}`, screen, body?.()));
        return step(label, status, await call(actor, method, `${route}${sub}`, screen, body?.()));
      };
      await act("ficha", 200, "GET", "");
      await act("chegada", 200, "POST", "/transitions", () => ({ to: "RECEPTION" }));
      await act("início da vistoria", 200, "PUT", "/inspection", () => ({ inspected_at: new Date(Date.now() - 60_000).toISOString() }));
      await act("ativar antes da vistoria", 409, "POST", "/transitions", () => ({ to: "ACTIVE_CUSTODY" }));
      await act("dados da vistoria", 200, "PUT", "/inspection", () => ({
        inspected_at: new Date(Date.now() - 60_000).toISOString(), bodywork_state: "Sem avarias", paint_state: "Regular", tires_state: "Bons",
        internal_objects: "Nenhum", missing_equipment: "Nenhum",
      }));
      const view = await act("leitura da vistoria", 200, "GET", "/inspection");
      assert.deepEqual([...view.requiredSets].sort(), ["FRONT", "REAR"]);
      for (const position of view.requiredSets) {
        await act(`foto ${position}`, 201, "POST", "/inspection/photos", () => {
          const form = new FormData();
          form.set("stage", "ENTRY");
          form.set("position", position);
          form.set("file", new Blob([Uint8Array.from(JPEG_BYTES)], { type: "image/jpeg" }), "entrada.jpg");
          return form;
        });
      }
      await act("concluir vistoria", 200, "POST", "/inspection/complete");
      await act("confirmar documentos", 200, "POST", "/reception-documents/confirm", () => ({ paper: ["trv"], version: 0 }));
      const active = await act("ativar custódia", 200, "POST", "/transitions", () => ({ to: "ACTIVE_CUSTODY" }));
      assert.equal(active.status, "ACTIVE_CUSTODY");
    });
  }
}
