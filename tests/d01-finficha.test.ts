import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { ROLE_PERMISSIONS, resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import { createProcessPartyRouter } from "../src/modules/parties/process-party.routes.js";
import { createProcessDocumentRouter } from "../src/modules/parties/process-document.routes.js";
import { createReleaseRouter } from "../src/modules/release/release.routes.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { toImpoundProcessDetailDto } from "../src/modules/impound/impound.dto.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { getGovernedNavigationPaths, getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { buildSidebarNav, computeHiddenNavPaths, canAccessExitQueue } from "../frontend/src/layouts/appSidebarNav.js";
import { resolveFrontendRoles } from "../frontend/src/modules/auth/auth.adapter.js";
import { maskName } from "../src/modules/parties/party.dto.js";

const FINANCE_ROLES = ["finance", "legacy_finance"] as const;
const PRIOR_READERS = new Set([
  "super_admin", "tenant_admin", "manager", "technician", "field_dispatcher", "viewer", "platform_admin",
  "operator", "field_technician", "auditor", "legacy_consultation", "legacy_management_consultation",
  "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
]);

test("T-47-1: somente os dois perfis financeiros ganham leitura da ficha e da cobrança", () => {
  for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
    const permissions = resolvePermissionsForRoles([role]);
    assert.equal(permissions.includes("impound:read"), PRIOR_READERS.has(role) || FINANCE_ROLES.some((r) => r === role), role);
  }
  for (const role of FINANCE_ROLES) {
    const permissions = resolvePermissionsForRoles([role]);
    for (const key of ["impound:read", "charging:read", "screen:impound_charges"] as const) assert.ok(permissions.includes(key), `${role}: ${key}`);
    for (const key of ["impound:create", "impound:update", "impound:transition", "impound:void", "impound:allocate", "impound:receive", "impound:read_dashboard", "charging:create", "charging:settle", "charging:entry_items"] as const) {
      assert.equal(permissions.includes(key), false, `${role}: ${key}`);
    }
    const menu = getMenuForCurrentUser({ tenantId: randomUUID(), roles: [role], permissions, enabledModules: ["patios"], scope: "tenant" });
    assert.ok(menu.some((item) => item.path === "/patios/processos"), role);
    const effective = composeEffectiveScreenPermissions(permissions, ["patios"], []);
    assert.equal(canAccessExitQueue(effective, [role], ["impound:read"], ["screen:patios.processes", "screen:patios.processDetail"]), true, role);
    const paths = getGovernedNavigationPaths();
    const hidden = computeHiddenNavPaths(menu, paths, effective, [role]);
    assert.deepEqual(resolveFrontendRoles([role]), ["Financeiro"]);
    const sidebar = buildSidebarNav(resolveFrontendRoles([role]), hidden);
    assert.ok(sidebar.flatMap((group) => group.items).some((item) => item.path === "/patios/processos"), role);
    const deniedMenu = getMenuForCurrentUser({ tenantId: randomUUID(), roles: [role], permissions: permissions.filter((key) => key !== "impound:read"), enabledModules: ["patios"], scope: "tenant" });
    const deniedSidebar = buildSidebarNav(["Financeiro"], computeHiddenNavPaths(deniedMenu, paths));
    assert.equal(deniedSidebar.flatMap((group) => group.items).some((item) => item.path === "/patios/processos"), false, role);
  }
  const sidebar = readFileSync(new URL("../frontend/src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  const financeMenu = sidebar.slice(sidebar.indexOf("  finance: ["), sidebar.indexOf("  inventory: ["));
  assert.match(financeMenu, /\bPROCESSOS_CUSTODIA\b/);
});

test("T-47-2: HTTP real da ficha respeita papel, pátio, organização e máscara pessoal", async (t) => {
  resetImpoundRuntimeForTests();
  const repository = getMemoryImpoundRepositoryForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const now = new Date();
  const seed = (changes: Partial<ImpoundProcess> = {}) => {
    const process: ImpoundProcess = {
      id: randomUUID(), tenantId, yardId, profileId: randomUUID(), status: "IN_REMOVAL",
      originAuthority: "Autoridade de teste", vehicleUnidentified: false, vehiclePlate: "ABC1D23",
      ownerName: "Pessoa de Teste", ownerStreet: "Rua de Teste", ownerPostalCode: "12345000",
      ownerNumber: "42", driverName: "Condutor de Teste", custodySeqHead: 0, createdAt: now, updatedAt: now, ...changes,
    };
    repository.seedProcessForTests(process);
    return process;
  };
  const own = seed();
  const otherYard = seed({ yardId: randomUUID() });
  const otherTenant = seed({ tenantId: randomUUID() });
  const service = new ImpoundService(repository, undefined, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  });
  const charges = new InMemoryChargeRepository(repository);
  const chargeService = new ChargeService(charges, async () => undefined, undefined, undefined,
    undefined, undefined, undefined, (actor, id) => service.get(actor, id));
  const app = express();
  app.use(express.json());
  // Ator já autenticado, como entregue pelo middleware JWT ao roteador; nenhum header de permissão.
  app.use((req, _res, next) => {
    req.actor = { authType: "jwt", tenantId, userId: "20000000-0000-4000-8000-000000000001", email: "", roles: [String(req.headers["test-role"])] };
    next();
  });
  const router = createImpoundRouter(async () => service);
  app.use("/api/v1", router);
  app.use("/api/v1", createChargeRouter(async () => chargeService));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const read = (role: string, id: string) => fetch(`${base}/impound-processes/${id}`, { headers: { "test-role": role } });
  for (const role of FINANCE_ROLES) {
    const allowed = await read(role, own.id);
    assert.equal(allowed.status, 200, `${role}: ${await allowed.clone().text()}`);
    const data = (await allowed.json()).data;
    assert.equal(data.vehiclePlate, own.vehiclePlate);
    assert.equal(data.owner.name, role === "finance" ? maskName(own.ownerName) : own.ownerName);
    assert.equal(data.owner.address.street, role === "finance" ? null : own.ownerStreet);
    assert.equal(data.driverName, role === "finance" ? maskName(own.driverName) : own.driverName);
    const statement = await fetch(`${base}/impound-processes/${own.id}/charges/statement`, { headers: { "test-role": role } });
    assert.equal(statement.status, 200, `${role}: ${await statement.clone().text()}`);
    const billing = await statement.json();
    assert.equal(billing.balance, "0.00");
    assert.deepEqual(billing.lines, []);
    for (const deniedProcess of [otherYard, otherTenant]) {
      const denied = await read(role, deniedProcess.id);
      assert.equal(denied.status, 404, `${role}: ${await denied.clone().text()}`);
      assert.equal((await denied.json()).error.reason, "not_found");
      const deniedStatement = await fetch(`${base}/impound-processes/${deniedProcess.id}/charges/statement`, { headers: { "test-role": role } });
      assert.equal(deniedStatement.status, 404, `${role}: cobrança fora do alcance`);
    }
  }
  assert.deepEqual(await charges.listCharges({ tenantId, processId: own.id }), [], "consulta não cria lançamentos");
  for (const role of ["support", "inventory"]) {
    const denied = await read(role, own.id);
    assert.equal(denied.status, 403, role);
    assert.equal((await denied.json()).error.reason, "permission_required");
  }
  assert.equal((await read("manager", own.id)).status, 200);
});

test("T-47-3: toda escrita registrada nos roteadores de processo e cobrança retorna 403 para Financeiro", async (t) => {
  const app = express();
  app.use(express.json());
  const tenantId = randomUUID();
  app.use((req, _res, next) => {
    req.actor = { authType: "jwt", tenantId, userId: randomUUID(), email: "", roles: [String(req.headers["test-role"])] };
    next();
  });
  let serviceCalls = 0;
  const neverResolve = async (): Promise<never> => { serviceCalls += 1; throw new Error("A escrita não deve alcançar o serviço"); };
  const routers = [
    createImpoundRouter(neverResolve), createChargeRouter(neverResolve),
    createProcessPartyRouter(neverResolve), createProcessDocumentRouter(neverResolve),
    createReleaseRouter(neverResolve, neverResolve), createImpoundPaymentRouter(neverResolve),
    createAuctionRouter(neverResolve, neverResolve, neverResolve, neverResolve),
  ];
  for (const router of routers) app.use("/api/v1", router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  let routes = 0;
  for (const router of routers) {
    for (const layer of router.stack) {
      const route = layer.route;
      if (!route) continue;
      for (const method of ["post", "patch", "put", "delete"]) {
        if (!route.methods[method]) continue;
        // A prévia usa POST para transportar a seleção, mas só consulta contagem/saldo (previewLots).
        if (method === "post" && route.path === "/auction-events/:eventId/lots/preview") continue;
        const path = String(route.path).replace(/:[A-Za-z]+/g, "10000000-0000-4000-8000-000000000001");
        for (const role of FINANCE_ROLES) {
          const response = await fetch(`${base}${path}`, { method: method.toUpperCase(), headers: { "test-role": role, "content-type": "application/json" }, body: "{}" });
          assert.equal(response.status, 403, `${role}: ${method} ${route.path}: ${await response.text()}`);
        }
        routes += 1;
      }
    }
  }
  assert.ok(routes > 50, `censo de escritas: ${routes}`);
  assert.equal(serviceCalls, 0);
  t.diagnostic(`${routes} rotas de escrita verificadas para cada perfil financeiro`);
});

test("T-47-4: projeção da ficha mascara os dados pessoais por padrão sem alterar o registro", () => {
  const now = new Date();
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId: randomUUID(), profileId: randomUUID(), status: "IN_REMOVAL",
    originAuthority: "Autoridade de teste", vehicleUnidentified: false, custodySeqHead: 0,
    createdAt: now, updatedAt: now, ownerName: "Pessoa de Teste", driverName: "Condutor de Teste",
    ownerStreet: "Rua de Teste", ownerNumber: "42", ownerPostalCode: "12345000",
  };
  const detail = { process, legalRestrictions: [], activeAuctionEvent: null };
  const masked = toImpoundProcessDetailDto(detail);
  assert.equal(masked.owner.name, maskName(process.ownerName));
  assert.equal(masked.driverName, maskName(process.driverName));
  assert.equal(masked.owner.address.street, null);
  assert.equal(masked.owner.address.postalCode, null);
  const personal = toImpoundProcessDetailDto(detail, { personalDataRead: true });
  assert.equal(personal.owner.name, process.ownerName);
  assert.equal(personal.owner.address.street, process.ownerStreet);
  assert.equal(personal.driverName, process.driverName);
  assert.equal(process.ownerName, "Pessoa de Teste");
  assert.equal(process.ownerStreet, "Rua de Teste");
});
