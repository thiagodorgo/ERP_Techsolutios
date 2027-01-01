import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

// Fixa a persistência em memória ANTES dos imports de módulos do app (que carregam config/env.ts, cujo
// snapshot de env é congelado no 1º import). Sem isto o `.env` local (CORE_SAAS_PERSISTENCE="prisma") faria
// o harness — que usa MemoryCoreSaasAdapter + serviços em memória — resolver serviços Prisma e falhar. Mesmo
// padrão dos demais testes de contrato (ex.: auction-edict-gate). Não altera código de produção.
process.env.CORE_SAAS_PERSISTENCE = "memory";

import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import {
  configureMobileEvidenceUploadScannerForTests,
  getMobileEvidenceUploadAuditEventsForTests,
} from "../src/modules/mobile/mobile-evidence-upload.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import express from "express";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import type { PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import {
  resolvePermissionsForRoles,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { createMobileRouter } from "../src/modules/mobile/mobile.routes.js";
import { resetMobileWorkOrderSyncRuntimeForTests } from "../src/modules/mobile/mobile-work-order-sync.js";
import { verifyCheckin } from "../src/modules/work-orders/work-order.checkin.js";
import {
  createMemoryWorkOrderService,
  getMemoryWorkOrderRepositoryForTests,
  resetWorkOrderRuntimeForTests,
} from "../src/modules/work-orders/work-order.service.js";
import { ROLE_PERMISSIONS, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
};

type ApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly grantOperatorConsent: (tenantId: string, profileId: string, userId: string) => Promise<void>;
};

test("mobile bootstrap returns tenant-scoped contract and ignores requested tenant override", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, `/api/v1/mobile/bootstrap?tenantId=${seed.tenantB.id}`, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.data.contract.name, "mobile_bootstrap");
    assert.equal(response.body.data.contract.version, "2026-06-14.b098a");
    assert.equal(response.body.data.contract.schemaVersion, 2);
    assert.equal(response.body.data.contract.status, "expanded");
    assert.equal(response.body.data.mobile_app.platform, "flutter");
    assert.equal(response.body.data.mobile_app.min_supported_version, "0.1.0");
    assert.equal(response.body.data.cache.ttl_seconds, 300);
    assert.equal(response.body.data.cache.stale_while_revalidate_seconds, 900);
    assert.deepEqual(response.body.data.cache.vary_by, ["tenant", "user", "roles", "permissions", "modules"]);
    assert.match(response.body.data.cache.cache_key, /^mobile-bootstrap:2026-06-14\.b098a:tenant:/);
    assert.equal(response.body.data.tenant.id, seed.tenantA.id);
    assert.equal(response.body.data.tenant.name, "Mobile Tenant A");
    assert.equal(response.body.data.user.id, seed.adminA.id);
    assert.equal(response.body.data.user.email, seed.adminA.email);
    assert.deepEqual(response.body.data.roles, ["tenant_admin"]);
    assert.equal(response.body.data.permissions.includes("work_orders:read"), true);
    assert.equal(response.body.data.modules.some((item: { key: string; enabled: boolean }) => item.key === "mobile" && item.enabled), true);
    assert.equal(response.body.data.modules.some((item: { key: string }) => item.key === "expense_management"), true);
    assert.equal(response.body.data.feature_flags.mobile_bootstrap_expanded.enabled, true);
    assert.equal(response.body.data.feature_flags.mobile_bootstrap_expanded.status, "implemented");
    assert.equal(response.body.data.feature_flags.work_order_sync.enabled, true);
    assert.equal(response.body.data.feature_flags.work_order_sync.status, "implemented");
    assert.equal(response.body.data.feature_flags.checklist_sync.enabled, true);
    assert.equal(response.body.data.feature_flags.checklist_sync.status, "partial");
    assert.equal(response.body.data.feature_flags.inventory_mobile.enabled, true);
    assert.equal(response.body.data.feature_flags.inventory_mobile.status, "implemented");
    assert.equal(response.body.data.feature_flags.inventory_sync.enabled, true);
    assert.equal(response.body.data.feature_flags.inventory_sync.status, "implemented");
    assert.equal(response.body.data.feature_flags.generic_evidence_upload.enabled, true);
    assert.equal(response.body.data.feature_flags.generic_evidence_upload.status, "partial");
    assert.equal(response.body.data.mobile_policy.auth.bearer_required, true);
    assert.equal(response.body.data.mobile_policy.auth.tenant_source, "authenticated_actor");
    assert.equal(response.body.data.mobile_policy.sync.actions_enabled, true);
    assert.deepEqual(response.body.data.mobile_policy.sync.implemented_domains, ["expenses", "work_orders", "inventory"]);
    assert.deepEqual(response.body.data.mobile_policy.sync.partial_domains, ["checklists", "evidence"]);
    assert.deepEqual(response.body.data.mobile_policy.sync.planned_domains, []);
    assert.equal(response.body.data.mobile_policy.evidence.work_order_evidence, "partial");
    assert.equal(response.body.data.mobile_policy.evidence.generic_upload, "partial");
    assert.equal(response.body.data.catalogs.version, "mobile-catalogs:v1");
    assert.equal(response.body.data.catalogs.modules.status, "implemented");
    assert.equal(response.body.data.catalogs.permissions.status, "implemented");
    assert.equal(response.body.data.catalogs.expense_categories.status, "implemented");
    assert.equal(response.body.data.catalogs.endpoints.status, "partial");
    assert.equal(findCatalogEndpoint(response.body, "expense_sync").status, "implemented");
    assert.equal(findCatalogEndpoint(response.body, "work_order_sync").status, "implemented");
    assert.equal(findCatalogEndpoint(response.body, "checklist_sync").status, "partial");
    assert.equal(findCatalogEndpoint(response.body, "technician_stock").status, "implemented");
    assert.equal(findCatalogEndpoint(response.body, "inventory_sync").status, "implemented");
    assert.equal(findCatalogEndpoint(response.body, "evidence_sync").status, "partial");
    assert.equal(findCatalogEndpoint(response.body, "evidence_upload").status, "partial");
    assert.equal(response.body.data.expenseCategories.length > 0, true);
    assert.equal(response.body.data.sync.workOrdersCursor, null);
    assert.equal(response.body.data.sync.checklistsCursor, null);
    assert.equal(response.body.data.sync.expensesCursor, null);
    assert.equal(response.body.data.sync.inventoryCursor, null);
    assert.equal(response.body.data.sync.evidenceCursor, null);
    assert.equal(Number.isNaN(Date.parse(response.body.data.serverTime)), false);
    assert.equal(JSON.stringify(response.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(response.body);
  });
});

test("mobile bootstrap marks unavailable catalogs when the actor lacks expense permission", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const response = await requestJson(baseUrl, "/api/v1/mobile/bootstrap", {
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.roles, ["viewer"]);
    assert.equal(response.body.data.expenseCategories.length, 0);
    assert.equal(response.body.data.feature_flags.expense_management.enabled, false);
    assert.equal(response.body.data.feature_flags.expense_management.status, "implemented");
    assert.equal(response.body.data.catalogs.expense_categories.status, "unavailable");
    assert.equal(response.body.data.catalogs.expense_categories.reason, "permission_required");
    assert.deepEqual(response.body.data.catalogs.expense_categories.items, []);
    assertNoStackTrace(response.body);
  });
});

test("mobile bootstrap requires tenant, user and role context", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const missingTenant = await requestJson(baseUrl, "/api/v1/mobile/bootstrap", {
      headers: {
        "x-user-id": seed.adminA.id,
        "x-role": "tenant_admin",
      },
    });
    const missingUser = await requestJson(baseUrl, "/api/v1/mobile/bootstrap", {
      headers: {
        "x-tenant-id": seed.tenantA.id,
        "x-role": "tenant_admin",
      },
    });
    const missingRole = await requestJson(baseUrl, "/api/v1/mobile/bootstrap", {
      headers: {
        "x-tenant-id": seed.tenantA.id,
        "x-user-id": seed.adminA.id,
      },
    });

    assert.equal(missingTenant.status, 403);
    assert.equal(missingTenant.body.error.reason, "tenant_required");
    assert.equal(missingUser.status, 403);
    assert.equal(missingUser.body.error.reason, "user_required");
    assert.equal(missingRole.status, 403);
    assert.equal(missingRole.body.error.reason, "role_required");
    assertNoStackTrace(missingTenant.body);
    assertNoStackTrace(missingUser.body);
    assertNoStackTrace(missingRole.body);
  });
});

test("mobile backend exposes ready checklist, expense, work order, inventory, evidence and notification contracts", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const checklists = await requestJson(baseUrl, "/api/v1/mobile/checklists/available", { headers });
    const expenseSync = await requestJson(baseUrl, "/api/v1/mobile/sync/expense-actions", {
      method: "POST",
      headers,
      body: { actions: [] },
    });
    const workOrderSync = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "empty-work-order-batch", actions: [] },
    });
    const checklistSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "empty-checklist-batch", actions: [] },
    });
    const inventoryAvailability = await requestJson(baseUrl, "/api/v1/mobile/inventory/availability", { headers });
    const inventorySync = await requestJson(baseUrl, "/api/v1/mobile/sync/inventory-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "empty-inventory-batch", actions: [] },
    });
    const evidenceSync = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "empty-evidence-batch", actions: [] },
    });
    const workOrders = await requestJson(baseUrl, "/api/v1/work-orders", { headers });
    const notifications = await requestJson(baseUrl, "/api/v1/notifications", { headers });

    assert.equal(checklists.status, 200);
    assert.ok(Array.isArray(checklists.body.data));
    assert.equal(expenseSync.status, 200);
    assert.ok(Array.isArray(expenseSync.body.data.results));
    assert.equal(expenseSync.body.data.results.length, 0);
    assert.equal(workOrderSync.status, 200);
    assert.equal(workOrderSync.body.data.contract.name, "mobile_work_order_actions_sync");
    assert.equal(workOrderSync.body.data.summary.received, 0);
    assert.deepEqual(workOrderSync.body.data.accepted, []);
    assert.deepEqual(workOrderSync.body.data.rejected, []);
    assert.deepEqual(workOrderSync.body.data.conflicts, []);
    assert.deepEqual(workOrderSync.body.data.already_applied, []);
    assert.equal(checklistSync.status, 200);
    assert.equal(checklistSync.body.data.contract.name, "mobile_checklist_actions_sync");
    assert.equal(checklistSync.body.data.contract.status, "partial");
    assert.equal(checklistSync.body.data.summary.received, 0);
    assert.deepEqual(checklistSync.body.data.accepted, []);
    assert.deepEqual(checklistSync.body.data.rejected, []);
    assert.deepEqual(checklistSync.body.data.conflicts, []);
    assert.deepEqual(checklistSync.body.data.already_applied, []);
    // B-O6R-04b: a disponibilidade fabricada saiu (D3), e o lote de estoque do app é implementado (D5).
    assert.equal(inventoryAvailability.status, 404);
    assert.equal(inventorySync.status, 200);
    assert.equal(inventorySync.body.data.contract.name, "mobile_inventory_actions_sync");
    assert.equal(inventorySync.body.data.contract.status, "implemented");
    assert.equal(inventorySync.body.data.summary.received, 0);
    assert.deepEqual(inventorySync.body.data.accepted, []);
    assert.deepEqual(inventorySync.body.data.rejected, []);
    assert.deepEqual(inventorySync.body.data.conflicts, []);
    assert.deepEqual(inventorySync.body.data.already_applied, []);
    assert.equal(evidenceSync.status, 200);
    assert.equal(evidenceSync.body.data.contract.name, "mobile_evidence_actions_sync");
    assert.equal(evidenceSync.body.data.contract.status, "partial");
    assert.equal(evidenceSync.body.data.summary.received, 0);
    assert.deepEqual(evidenceSync.body.data.accepted, []);
    assert.deepEqual(evidenceSync.body.data.rejected, []);
    assert.deepEqual(evidenceSync.body.data.conflicts, []);
    assert.deepEqual(evidenceSync.body.data.already_applied, []);
    assert.equal(findCatalogEndpoint((await requestJson(baseUrl, "/api/v1/mobile/bootstrap", { headers })).body, "evidence_upload").status, "partial");
    assert.equal(workOrders.status, 200);
    assert.ok(Array.isArray(workOrders.body.items));
    assert.equal(notifications.status, 200);
    assert.ok(Array.isArray(notifications.body.data));
    assertNoStackTrace(checklists.body);
    assertNoStackTrace(expenseSync.body);
    assertNoStackTrace(workOrderSync.body);
    assertNoStackTrace(checklistSync.body);
    assertNoStackTrace(inventoryAvailability.body);
    assertNoStackTrace(inventorySync.body);
    assertNoStackTrace(evidenceSync.body);
    assertNoStackTrace(workOrders.body);
    assertNoStackTrace(notifications.body);
  });
});

test("mobile field location contract validates actor tenant, payload and history permissions", async () => {
  await withMobileContractApi(async ({ baseUrl, seed: registrySeed, grantOperatorConsent }) => {
    // B-SAN3-17 (CR17-04, item 52): o perfil de operador exige UUID, e a posição só é gravada com o consentimento
    // registrado. O ator de campo deste teste vira um UUID só de cabeçalho, e o aceite entra pelo repositório.
    const seed = { ...registrySeed, adminA: { ...registrySeed.adminA, id: randomUUID() } };
    const createdProfile = await requestJson(baseUrl, "/api/v1/operator-profiles", {
      method: "POST",
      headers: {
        ...authHeaders(registrySeed.tenantA, registrySeed.adminA, "manager"),
        "x-permissions": "operator_profiles:create",
      },
      body: { user_id: seed.adminA.id, full_name: "Pessoa Operadora", phone: "11999990000" },
    });
    assert.equal(createdProfile.status, 201, JSON.stringify(createdProfile.body));
    await grantOperatorConsent(registrySeed.tenantA.id, createdProfile.body.data.id as string, seed.adminA.id);
    const sendHeaders = {
      ...authHeaders(seed.tenantA, seed.adminA, "technician"),
      "x-permissions": "field_location:send",
    };
    const readHeaders = {
      ...authHeaders(seed.tenantA, seed.adminA, "manager"),
      "x-permissions": "field_location:read",
    };
    const historyHeaders = {
      ...authHeaders(seed.tenantA, seed.adminA, "manager"),
      "x-permissions": "field_location:history",
    };
    const tenantBReadHeaders = {
      ...authHeaders(seed.tenantB, seed.adminB, "manager"),
      "x-permissions": "field_location:read",
    };

    const accepted = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        tenant_id: seed.tenantB.id,
        latitude: -23.55052,
        longitude: -46.633308,
        accuracyMeters: 12.5,
        headingDegrees: 80,
        speedMetersPerSecond: 1.2,
        batteryLevel: 87,
        recordedAt: "2026-06-17T12:00:00.000Z",
        metadata: {
          work_order_id: "wo-server-b105",
          local_path: "C:/private/photo.jpg",
          path: "C:/private/photo.jpg",
          base64: "must-not-leak",
          file_data: "must-not-leak",
          accessToken: "must-not-leak",
        },
      },
    });
    const tenantSpoof = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        tenantId: seed.tenantB.id,
        latitude: -23.55053,
        longitude: -46.633309,
        recordedAt: "2026-06-17T12:01:00.000Z",
      },
    });
    const invalidLatitude = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: { latitude: 91, longitude: -46.633308 },
    });
    const invalidLongitude = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: { latitude: -23.55052, longitude: -181 },
    });
    const invalidAccuracy = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        latitude: -23.55052,
        longitude: -46.633308,
        accuracyMeters: -1,
      },
    });
    const invalidHeading = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        latitude: -23.55052,
        longitude: -46.633308,
        headingDegrees: 361,
      },
    });
    const invalidBattery = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        latitude: -23.55052,
        longitude: -46.633308,
        batteryLevel: 101,
      },
    });
    const invalidRecordedAt = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: sendHeaders,
      body: {
        latitude: -23.55052,
        longitude: -46.633308,
        recordedAt: "not-a-date",
      },
    });
    const missingSendPermission = await requestJson(baseUrl, "/api/v1/mobile/field-locations", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: { latitude: -23.55052, longitude: -46.633308 },
    });
    const latestTenantA = await requestJson(baseUrl, "/api/v1/field-locations/latest", {
      headers: readHeaders,
    });
    const latestTenantB = await requestJson(baseUrl, "/api/v1/field-locations/latest", {
      headers: tenantBReadHeaders,
    });
    const historyWithoutScreen = await requestJson(baseUrl, "/api/v1/field-locations/history", {
      headers: historyHeaders,
    });
    // Pessoa nominalmente liberada para a tela Rastreamento (nenhum papel a herda).
    const managerPermissions = ROLE_PERMISSIONS.manager as Permission[];
    const originalPermissions = [...managerPermissions];
    managerPermissions.push("screen:telemetry.rastreamento");
    const historyMissingOperator = await requestJson(baseUrl, "/api/v1/field-locations/history", {
      headers: { ...historyHeaders, "x-permissions": "field_location:history,screen:telemetry.rastreamento" },
    }).finally(() => managerPermissions.splice(0, managerPermissions.length, ...originalPermissions));
    const historyMissingPermission = await requestJson(
      baseUrl,
      `/api/v1/field-locations/history?operatorUserId=${seed.adminA.id}`,
      {
        headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      },
    );

    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.data.operatorUserId, seed.adminA.id);
    assert.equal(accepted.body.data.latitude, -23.55052);
    assert.equal(accepted.body.data.longitude, -46.633308);
    assert.equal(accepted.body.data.recordedAt, "2026-06-17T12:00:00.000Z");
    assert.equal(accepted.body.data.metadata, undefined);
    assert.equal(tenantSpoof.status, 201);
    assert.equal(JSON.stringify(tenantSpoof.body).includes(seed.tenantB.id), false);
    for (const term of ["accessToken", "base64", "file_data", "local_path", "\"path\"", "must-not-leak"]) {
      assert.equal(JSON.stringify(accepted.body).includes(term), false);
    }
    assert.equal(invalidLatitude.status, 400);
    assert.equal(invalidLatitude.body.error.reason, "invalid_coordinate");
    assert.equal(invalidLongitude.status, 400);
    assert.equal(invalidLongitude.body.error.reason, "invalid_coordinate");
    assert.equal(invalidAccuracy.status, 400);
    assert.equal(invalidAccuracy.body.error.reason, "invalid_number");
    assert.equal(invalidHeading.status, 400);
    assert.equal(invalidHeading.body.error.reason, "invalid_heading");
    assert.equal(invalidBattery.status, 400);
    assert.equal(invalidBattery.body.error.reason, "invalid_battery");
    assert.equal(invalidRecordedAt.status, 400);
    assert.equal(invalidRecordedAt.body.error.reason, "invalid_date");
    assert.equal(missingSendPermission.status, 403);
    assert.equal(missingSendPermission.body.error.reason, "permission_required");
    assert.equal(latestTenantA.status, 200);
    assert.equal(latestTenantA.body.data.length, 1);
    assert.equal(latestTenantB.status, 200);
    assert.deepEqual(latestTenantB.body.data, []);
    assert.equal(historyWithoutScreen.status, 403, "o histórico também pede a tela Rastreamento");
    assert.equal(historyMissingOperator.status, 400);
    assert.equal(historyMissingOperator.body.error.reason, "operator_required");
    assert.equal(historyMissingPermission.status, 403);
    assert.equal(historyMissingPermission.body.error.reason, "permission_required");
    assertNoStackTrace(accepted.body);
    assertNoStackTrace(tenantSpoof.body);
    assertNoStackTrace(invalidLatitude.body);
    assertNoStackTrace(invalidLongitude.body);
    assertNoStackTrace(invalidAccuracy.body);
    assertNoStackTrace(invalidHeading.body);
    assertNoStackTrace(invalidBattery.body);
    assertNoStackTrace(invalidRecordedAt.body);
    assertNoStackTrace(missingSendPermission.body);
    assertNoStackTrace(latestTenantA.body);
    assertNoStackTrace(latestTenantB.body);
    assertNoStackTrace(historyMissingOperator.body);
    assertNoStackTrace(historyMissingPermission.body);
  });
});

test("mobile work order action sync accepts, deduplicates, rejects and reports conflicts by action", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const created = await requestJson(baseUrl, "/api/v1/work-orders", {
      method: "POST",
      headers,
      body: {
        service_details: { is_vehicle: false }, title: "Mobile roadside assistance",
        priority: "high",
      },
    });

    assert.equal(created.status, 201);
    const workOrderId = created.body.data.id;

    const firstSync = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "wo-batch-1",
        tenant_id: seed.tenantB.id,
        actions: [
          {
            client_action_id: "wo-action-1",
            type: "work_order.status_change",
            local_created_at: "2026-06-14T12:00:00.000Z",
            payload: {
              tenant_id: seed.tenantB.id,
              work_order_id: workOrderId,
              status: "assigned",
              message: "Mobile accepted dispatch.",
            },
          },
          {
            client_action_id: "wo-action-invalid-status",
            type: "work_order.status_change",
            payload: {
              work_order_id: workOrderId,
              status: "invalid_status",
            },
          },
          {
            client_action_id: "wo-action-unsupported",
            type: "work_order.evidence_attach",
            payload: {
              work_order_id: workOrderId,
            },
          },
        ],
      },
    });

    assert.equal(firstSync.status, 200);
    assert.equal(firstSync.body.data.tenant_id, seed.tenantA.id);
    assert.equal(firstSync.body.data.summary.received, 3);
    assert.equal(firstSync.body.data.summary.accepted, 1);
    assert.equal(firstSync.body.data.summary.rejected, 2);
    assert.equal(firstSync.body.data.summary.conflicts, 0);
    assert.equal(firstSync.body.data.accepted[0].client_action_id, "wo-action-1");
    assert.equal(firstSync.body.data.accepted[0].server_state.status, "assigned");
    assert.equal(firstSync.body.data.rejected[0].client_action_id, "wo-action-invalid-status");
    assert.equal(firstSync.body.data.rejected[0].error.reason, "invalid_status");
    assert.equal(firstSync.body.data.rejected[1].client_action_id, "wo-action-unsupported");
    assert.equal(firstSync.body.data.rejected[1].error.reason, "unsupported_action_type");
    assert.equal(JSON.stringify(firstSync.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(firstSync.body);

    const duplicateSync = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "wo-batch-2",
        actions: [
          {
            client_action_id: "wo-action-1",
            type: "work_order.status_change",
            payload: {
              work_order_id: workOrderId,
              status: "assigned",
              message: "Mobile accepted dispatch.",
            },
          },
          {
            client_action_id: "wo-action-1",
            type: "work_order.status_change",
            payload: {
              work_order_id: workOrderId,
              status: "cancelled",
              cancellation_reason: "Different offline payload.",
            },
          },
          {
            client_action_id: "wo-action-invalid-transition",
            type: "work_order.status_change",
            payload: {
              work_order_id: workOrderId,
              status: "completed",
            },
          },
        ],
      },
    });

    assert.equal(duplicateSync.status, 200);
    assert.equal(duplicateSync.body.data.summary.accepted, 0);
    assert.equal(duplicateSync.body.data.summary.rejected, 0);
    assert.equal(duplicateSync.body.data.summary.conflicts, 2);
    assert.equal(duplicateSync.body.data.summary.already_applied, 1);
    assert.equal(duplicateSync.body.data.already_applied[0].client_action_id, "wo-action-1");
    assert.equal(duplicateSync.body.data.conflicts[0].conflict.conflict_type, "idempotency_payload_mismatch");
    assert.equal(duplicateSync.body.data.conflicts[1].conflict.conflict_type, "invalid_status_transition");
    assertNoStackTrace(duplicateSync.body);
  });
});

test("mobile work order create maps local client id idempotently and keeps tenant context safe", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const action = {
      client_action_id: "wo-create-local-1",
      type: "work_order.create",
      local_created_at: "2026-06-18T12:00:00.000Z",
      payload: {
        client_id: "wo-local-create-1",
        title: "OS criada offline", service_details: { is_vehicle: true, plate: "ABC1D23" },
        customer_name: "Cliente local",
        service_address: "Rua local, 10",
        priority: "high",
        scheduled_at: "2026-06-19T12:00:00.000Z",
        tenant_id: seed.tenantB.id,
        tenantId: seed.tenantB.id,
        Authorization: "Bearer forbidden",
        accessToken: "forbidden",
        refreshToken: "forbidden",
        base64: "forbidden",
        file_data: "forbidden",
        local_path: "forbidden",
        path: "forbidden",
      },
    };

    const sync = (details?: object) => requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST", headers,
      body: { client_batch_id: "vehicle-batch", actions: [{
        ...action, client_action_id: "legacy-create", payload: { title: "Offline", service_details: details },
      }] },
    });
    const legacy = await sync();
    assert.equal(legacy.body.data.conflicts[0]?.conflict.conflict_type, "work_order_vehicle_flag_required");
    assert.equal(legacy.body.data.rejected.length, 0);
    const incomplete = await sync({ is_vehicle: true });
    assert.equal(incomplete.body.data.conflicts[0]?.conflict.conflict_type, "plate_required");
    const corrected = await sync({ is_vehicle: false });
    assert.equal(corrected.body.data.summary.accepted, 1);
    const created = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "wo-create-batch-1", actions: [action] },
    });

    assert.equal(created.status, 200);
    assert.equal(created.body.data.summary.accepted, 1);
    assert.equal(created.body.data.accepted[0].client_action_id, action.client_action_id);
    assert.equal(typeof created.body.data.accepted[0].work_order_id, "string");
    assert.equal(created.body.data.accepted[0].server_state.title, "OS criada offline");
    assert.equal(created.body.data.accepted[0].server_state.priority, "high");
    assert.equal(JSON.stringify(created.body).includes(seed.tenantB.id), false);
    assert.equal(JSON.stringify(created.body).includes("forbidden"), false);

    const replay = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "wo-create-batch-2", actions: [action] },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.summary.already_applied, 1);
    assert.equal(
      replay.body.data.already_applied[0].work_order_id,
      created.body.data.accepted[0].work_order_id,
    );

    const mismatch = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "wo-create-batch-3",
        actions: [
          {
            ...action,
            payload: { ...action.payload, title: "Outro titulo" },
          },
        ],
      },
    });
    assert.equal(mismatch.status, 200);
    assert.equal(mismatch.body.data.summary.conflicts, 1);
    assert.equal(
      mismatch.body.data.conflicts[0].conflict.conflict_type,
      "idempotency_payload_mismatch",
    );
    assertNoStackTrace(created.body);
    assertNoStackTrace(replay.body);
    assertNoStackTrace(mismatch.body);
  });
});

test("mobile checklist action sync accepts, deduplicates, rejects and reports conflicts by action", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const checklist = await createChecklistRunForSync(baseUrl, seed, headers);

    const firstSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "checklist-batch-1",
        tenant_id: seed.tenantB.id,
        actions: [
          {
            client_action_id: "checklist-action-1",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T12:00:00.000Z",
            payload: {
              tenant_id: seed.tenantB.id,
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "Vehicle checked without damage.",
              metadata: { source: "offline_form" },
            },
          },
          {
            client_action_id: "checklist-action-note",
            type: "checklist.item_note",
            local_created_at: "2026-06-14T12:01:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              note: "Driver confirmed condition.",
            },
          },
          {
            client_action_id: "checklist-action-unsupported",
            type: "checklist.item_attachment",
            local_created_at: "2026-06-14T12:02:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
            },
          },
        ],
      },
    });

    assert.equal(firstSync.status, 200);
    assert.equal(firstSync.body.data.tenant_id, seed.tenantA.id);
    assert.equal(firstSync.body.data.summary.received, 3);
    assert.equal(firstSync.body.data.summary.accepted, 2);
    assert.equal(firstSync.body.data.summary.rejected, 1);
    assert.equal(firstSync.body.data.summary.conflicts, 0);
    assert.equal(firstSync.body.data.accepted[0].client_action_id, "checklist-action-1");
    assert.equal(firstSync.body.data.accepted[0].server_state.answers[0].value, "Vehicle checked without damage.");
    assert.equal(firstSync.body.data.accepted[1].server_state.answers[0].metadata.note, "Driver confirmed condition.");
    assert.equal(firstSync.body.data.rejected[0].client_action_id, "checklist-action-unsupported");
    assert.equal(firstSync.body.data.rejected[0].error.reason, "unsupported_action_type");
    assert.equal(JSON.stringify(firstSync.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(firstSync.body);

    const duplicateSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "checklist-batch-2",
        actions: [
          {
            client_action_id: "checklist-action-1",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T12:03:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "Vehicle checked without damage.",
              metadata: { source: "offline_form" },
            },
          },
          {
            client_action_id: "checklist-action-1",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T12:04:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "Different offline answer.",
            },
          },
          {
            client_action_id: "checklist-action-complete",
            type: "checklist.complete",
            local_created_at: "2026-06-14T12:05:00.000Z",
            payload: {
              run_id: checklist.runId,
              has_divergence: false,
            },
          },
        ],
      },
    });

    assert.equal(duplicateSync.status, 200);
    assert.equal(duplicateSync.body.data.summary.accepted, 1);
    assert.equal(duplicateSync.body.data.summary.rejected, 0);
    assert.equal(duplicateSync.body.data.summary.conflicts, 1);
    assert.equal(duplicateSync.body.data.summary.already_applied, 1);
    assert.equal(duplicateSync.body.data.already_applied[0].client_action_id, "checklist-action-1");
    assert.equal(duplicateSync.body.data.conflicts[0].conflict.conflict_type, "idempotency_payload_mismatch");
    assert.equal(duplicateSync.body.data.accepted[0].server_state.run.status, "completed");
    assertNoStackTrace(duplicateSync.body);
  });
});

// CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE) — o campo é onde a escrita TARDIA acontece: o guincheiro
// conclui, o telefone fica sem sinal e uma ação antiga sobe depois. Com a vistoria travada, essa ação NÃO
// pode ser aceita (reescreveria prova assinada) nem derrubar o lote inteiro: vira CONFLITO por ação, com
// instrução de atualizar a vistoria — o app já sabe tratar `conflict`.
test("mobile checklist action sync: escrita tardia em vistoria CONCLUÍDA vira conflito por ação, não perda nem 500", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const checklist = await createChecklistRunForSync(baseUrl, seed, headers);

    const complete = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${checklist.runId}/complete`, {
      method: "POST",
      headers,
      body: { hasDivergence: false },
    });
    assert.equal(complete.status, 200);
    assert.equal(complete.body.data.run.status, "completed");

    const lateSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "checklist-late-batch",
        actions: [
          {
            client_action_id: "checklist-late-answer",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T13:00:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "Resposta que subiu depois da conclusao.",
            },
          },
          {
            client_action_id: "checklist-late-marker",
            type: "checklist.marker_create",
            local_created_at: "2026-06-14T13:01:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              marker_type: "scratch",
            },
          },
          {
            // Reenviar a CONCLUSÃO continua idempotente (already_applied), não vira conflito.
            client_action_id: "checklist-late-complete",
            type: "checklist.complete",
            local_created_at: "2026-06-14T13:02:00.000Z",
            payload: { run_id: checklist.runId, has_divergence: false },
          },
        ],
      },
    });

    assert.equal(lateSync.status, 200);
    assert.equal(lateSync.body.data.summary.accepted, 0);
    assert.equal(lateSync.body.data.summary.conflicts, 2);
    assert.equal(lateSync.body.data.summary.already_applied, 1);
    for (const conflict of lateSync.body.data.conflicts) {
      assert.equal(conflict.conflict.conflict_type, "checklist_run_locked");
      // A trava é PERMANENTE: nenhum refresh muda o status e todo retry devolve o mesmo 409. Mandar "atualize e
      // tente de novo" prendia a ação reciclando na fila para sempre. A orientação é terminal e nomeia o
      // caminho real — reabrir, que é permissão de GESTÃO (o técnico só pede).
      assert.equal(conflict.conflict.next_action, "stop_retrying_and_request_run_reopen");
      assert.equal(conflict.conflict.retriable, false);
      assert.equal(conflict.error.code, "CHECKLIST_RUN_LOCKED");
    }

    // Junta PR-03 (2ª rodada, mutação A2 do verificador): o LADO RETRIÁVEL não tinha nenhuma asserção —
    // transformar todo conflito em terminal passava verde. `run.create` contra modelo INATIVADO é 409
    // transitório de verdade (o operador pode reativar o modelo; repetir depois FAZ sentido): tem que
    // sair retriable com a orientação de atualizar, nunca a terminal de reabertura.
    const currentChecklist = await requestJson(baseUrl, `/api/v1/tenant/checklists/${checklist.checklistId}`, { headers });
    const inactivate = await requestJson(baseUrl, `/api/v1/tenant/checklists/${checklist.checklistId}`, {
      method: "PATCH",
      headers,
      body: { expectedUpdatedAt: currentChecklist.body.data.updatedAt, status: "inactive" },
    });
    assert.equal(inactivate.status, 200);

    const retriableSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        actions: [
          {
            client_action_id: "checklist-retriable-create",
            type: "checklist.run_create",
            local_created_at: "2026-06-14T13:20:00.000Z",
            payload: { checklist_id: checklist.checklistId, local_run_id: "local-retriable-1" },
          },
        ],
      },
    });
    assert.equal(retriableSync.status, 200);
    const retriable = retriableSync.body.data.conflicts?.find(
      (item: { client_action_id: string }) => item.client_action_id === "checklist-retriable-create",
    );
    assert.ok(retriable, `esperava conflito retriável, veio: ${JSON.stringify(retriableSync.body.data)}`);
    assert.equal(retriable.conflict.conflict_type, "checklist_not_published");
    assert.equal(retriable.conflict.retriable, true);
    assert.equal(retriable.conflict.next_action, "refresh_checklist_run_and_retry");
    assert.equal(retriable.conflict.rejected_content, undefined);

    // O conteúdo recusado volta no corpo: o app tem o que MOSTRAR ao técnico em vez de descartar em silêncio.
    const lateAnswer = lateSync.body.data.conflicts.find(
      (item: { client_action_id: string }) => item.client_action_id === "checklist-late-answer",
    );
    assert.equal(lateAnswer.conflict.rejected_content.action_type, "checklist.item_answer");
    assert.equal(lateAnswer.conflict.rejected_content.component_id, checklist.componentId);
    assert.equal(lateAnswer.conflict.rejected_content.value, "Resposta que subiu depois da conclusao.");
    assert.equal(lateAnswer.conflict.rejected_content.captured_at, "2026-06-14T13:00:00.000Z");

    const lateMarker = lateSync.body.data.conflicts.find(
      (item: { client_action_id: string }) => item.client_action_id === "checklist-late-marker",
    );
    assert.equal(lateMarker.conflict.rejected_content.action_type, "checklist.marker_create");
    assert.equal(lateMarker.conflict.rejected_content.marker_type, "scratch");

    assert.equal(lateSync.body.data.already_applied[0].client_action_id, "checklist-late-complete");
    assertNoStackTrace(lateSync.body);

    // A vistoria concluída continua exatamente como estava.
    const after = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${checklist.runId}/comparison`, { headers });
    assert.equal(after.body.data.run.status, "completed");
    assert.equal(after.body.data.markers.length, 0);
  });
});

// CHECKLIST P1 PR-03 (junta, MÉDIA-5) — a FOTO DA AVARIA é o caso mais caro da escrita tardia: o contrato manda
// o binário subir DEPOIS do sync JSON (a ação `attachment.attach` só devolve o endpoint). Se a conclusão sobe
// antes da foto, o upload multipart bate na mesma trava e responde 409 para sempre. Devolver "aceito, suba aqui"
// nesse estado é uma promessa falsa que termina com a foto presa na fila local, sem ninguém saber.
test("mobile checklist action sync: foto tardia em vistoria CONCLUÍDA é recusada no sync, com o descritor do que não entrou", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const checklist = await createChecklistRunForSync(baseUrl, seed, headers);

    const complete = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${checklist.runId}/complete`, {
      method: "POST",
      headers,
      body: { hasDivergence: false },
    });
    assert.equal(complete.status, 200);

    const lateSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "checklist-late-photo-batch",
        actions: [
          {
            client_action_id: "checklist-late-photo",
            type: "checklist_attachment.attach",
            local_created_at: "2026-06-14T13:10:00.000Z",
            payload: {
              run_id: checklist.runId,
              local_att_id: "local-att-avaria-1",
              component_id: checklist.componentId,
              file_name: "avaria-porta-esquerda.jpg",
              mime_type: "image/jpeg",
            },
          },
          {
            client_action_id: "checklist-late-signature",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T13:11:00.000Z",
            payload: {
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "data:image/png;base64,DRIVER-SIGNATURE",
            },
          },
        ],
      },
    });

    assert.equal(lateSync.status, 200);
    assert.equal(lateSync.body.data.summary.accepted, 0);
    assert.equal(lateSync.body.data.summary.conflicts, 2);

    const photo = lateSync.body.data.conflicts.find(
      (item: { client_action_id: string }) => item.client_action_id === "checklist-late-photo",
    );
    // Nenhum endpoint de upload é prometido para uma vistoria travada.
    assert.equal(photo.attachment, undefined);
    assert.equal(photo.conflict.conflict_type, "checklist_run_locked");
    assert.equal(photo.conflict.next_action, "stop_retrying_and_request_run_reopen");
    assert.equal(photo.conflict.retriable, false);
    // O técnico consegue ver QUAL foto não entrou (nome e id local do arquivo no aparelho).
    assert.equal(photo.conflict.rejected_content.action_type, "checklist.attachment_attach");
    assert.equal(photo.conflict.rejected_content.file_name, "avaria-porta-esquerda.jpg");
    assert.equal(photo.conflict.rejected_content.local_att_id, "local-att-avaria-1");
    assert.equal(photo.conflict.rejected_content.component_id, checklist.componentId);

    // §2.8 — assinatura/foto em base64 NÃO voltam no descritor (o app já tem o original); a omissão é declarada
    // em vez de o campo simplesmente sumir, senão o app leria "item sem resposta".
    const signature = lateSync.body.data.conflicts.find(
      (item: { client_action_id: string }) => item.client_action_id === "checklist-late-signature",
    );
    assert.equal(signature.conflict.rejected_content.value, undefined);
    assert.equal(signature.conflict.rejected_content.value_omitted, "binary_content");
    // Junta PR-03 (2ª rodada, sonda do verificador): a asserção anterior olhava SÓ o rejected_content —
    // e o base64 voltava inteiro pelo campo AO LADO (`conflict.local.payload.value`). A varredura agora
    // cobre o CONFLITO INTEIRO: redigir um campo e vazar pelo vizinho é a mesma violação.
    assert.equal(JSON.stringify(signature.conflict).includes("base64"), false);
    assert.equal(signature.conflict.local.payload.value, undefined);
    assert.equal(signature.conflict.local.payload.value_omitted, "binary_content");
    assert.equal(JSON.stringify(photo.conflict).includes("base64"), false);
    assertNoStackTrace(lateSync.body);
  });
});

test("mobile checklist action sync validates envelope, actor context, permissions and tenant spoofing", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const checklist = await createChecklistRunForSync(baseUrl, seed, headers);

    const invalidEnvelope = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: { actions: "not-an-array" },
    });
    const missingTenant = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: {
        "x-user-id": seed.adminA.id,
        "x-role": "tenant_admin",
      },
      body: { actions: [] },
    });
    const missingPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: { actions: [] },
    });
    const perActionPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: {
        ...authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
        "x-permissions": "checklist_runs:update",
      },
      body: {
        actions: [
          {
            client_action_id: "checklist-read-only-complete",
            type: "checklist.complete",
            local_created_at: "2026-06-14T12:06:00.000Z",
            payload: { run_id: checklist.runId },
          },
        ],
      },
    });
    const tenantSpoof = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "checklist-spoof",
        actions: [
          {
            client_action_id: "checklist-spoof-action",
            type: "checklist.item_answer",
            local_created_at: "2026-06-14T12:07:00.000Z",
            payload: {
              tenant_id: seed.tenantB.id,
              run_id: checklist.runId,
              component_id: checklist.componentId,
              value: "Tenant spoof ignored.",
            },
          },
        ],
      },
    });

    assert.equal(invalidEnvelope.status, 400);
    assert.equal(invalidEnvelope.body.error.reason, "invalid_envelope");
    assert.equal(missingTenant.status, 403);
    assert.equal(missingTenant.body.error.reason, "tenant_required");
    assert.equal(missingPermission.status, 403);
    assert.equal(missingPermission.body.error.reason, "permission_required");
    assert.equal(perActionPermission.status, 200);
    assert.equal(perActionPermission.body.data.rejected[0].error.reason, "permission_required");
    assert.equal(tenantSpoof.status, 200);
    assert.equal(tenantSpoof.body.data.tenant_id, seed.tenantA.id);
    assert.equal(tenantSpoof.body.data.summary.accepted, 1);
    assert.equal(JSON.stringify(tenantSpoof.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(invalidEnvelope.body);
    assertNoStackTrace(missingTenant.body);
    assertNoStackTrace(missingPermission.body);
    assertNoStackTrace(perActionPermission.body);
    assertNoStackTrace(tenantSpoof.body);
  });
});

test("mobile checklist sync persists the full offline cycle in one batch and returns server_run_id", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const { templateId, componentId } = await publishChecklistTemplateForSync(baseUrl, adminHeaders);
    const localRunId = "local-run-cycle-1";

    // Executa o sync com o CONJUNTO de permissões do guincheiro (não o admin cru): prova que create/update/
    // complete/acknowledge por-ação bastam para o ciclo inteiro.
    const guincheiroHeaders = {
      ...adminHeaders,
      "x-permissions": "checklist_runs:create,checklist_runs:update,checklist_runs:complete,checklist_runs:acknowledge",
    };

    const sync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: guincheiroHeaders,
      body: {
        client_batch_id: "checklist-full-cycle-1",
        actions: fullChecklistCycleActions(localRunId, templateId, componentId, await createWorkOrderForEvidence(baseUrl, adminHeaders)),
      },
    });

    assert.equal(sync.status, 200);
    assert.equal(sync.body.data.contract.name, "mobile_checklist_actions_sync");
    assert.equal(sync.body.data.summary.received, 7);
    // run.create + answer + marker + divergence + acknowledgement + attachment = 6 aceitos; o complete final
    // vê a run já em completed_with_divergence (pós-acknowledgement) e é idempotente (already_applied).
    assert.equal(sync.body.data.summary.accepted, 6);
    assert.equal(sync.body.data.summary.already_applied, 1);
    assert.equal(sync.body.data.summary.rejected, 0);
    assert.equal(sync.body.data.summary.conflicts, 0);

    const runCreate = findSyncResult(sync.body, "cyc-run-create");
    assert.equal(runCreate.bucket, "accepted");
    const serverRunId = runCreate.result?.server_run_id as string;
    assert.equal(typeof serverRunId, "string");
    assert.equal(serverRunId.length > 0, true);

    // O item_answer referencia a run APENAS pelo local_run_id e resolve para a run criada no mesmo lote.
    const answer = findSyncResult(sync.body, "cyc-answer-signature");
    assert.equal(answer.bucket, "accepted");
    assert.equal(answer.result?.checklist_run_id, serverRunId);
    const answerState = answer.result?.server_state as { answers: Array<{ value: unknown }> };
    assert.equal(answerState.answers[0].value, "data:image/png;base64,DRIVER-SIGNATURE");

    // attachment.attach é SÓ metadado: devolve o endpoint multipart do binário e NÃO cria anexo.
    const attach = findSyncResult(sync.body, "cyc-attachment");
    assert.equal(attach.bucket, "accepted");
    const attachInfo = attach.result?.attachment as { status: string; upload_endpoint: string };
    assert.equal(attachInfo.status, "pending_binary_upload");
    assert.equal(attachInfo.upload_endpoint.includes(serverRunId), true);

    // Prova de persistência real (não só eco): a comparação retorna avaria persistida, assinatura e ZERO anexo
    // fantasma; o status final completed_with_divergence prova que o acknowledgement foi aplicado.
    const comparison = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${serverRunId}/comparison`, {
      headers: adminHeaders,
    });
    assert.equal(comparison.status, 200);
    assert.equal(comparison.body.data.run.status, "completed_with_divergence");
    assert.equal(comparison.body.data.markers.length, 1);
    assert.equal(comparison.body.data.markers[0].description, "Porta dianteira esquerda");
    assert.equal(comparison.body.data.attachments.length, 0);
    assert.equal(comparison.body.data.answers.length, 1);
    assert.equal(comparison.body.data.answers[0].value, "data:image/png;base64,DRIVER-SIGNATURE");
    assert.equal(JSON.stringify(sync.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(sync.body);
  });
});

test("mobile checklist sync: guincheiro SEM create preenche o ciclo contra uma run PRÉ-CRIADA e tudo persiste", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    // Despacho/operador cria a run (aqui: admin via POST /mobile/checklist-runs). O guincheiro NÃO cria.
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const preCreated = await createChecklistRunForSync(baseUrl, seed, adminHeaders);
    const serverRunId = preCreated.runId;
    const componentId = preCreated.componentId;

    // Ator = guincheiro (field_technician): SOMENTE read/update/complete/acknowledge — SEM checklist_runs:create.
    const guincheiroHeaders = {
      ...adminHeaders,
      "x-permissions": "checklist_runs:read,checklist_runs:update,checklist_runs:complete,checklist_runs:acknowledge",
    };

    // Ciclo do guincheiro referenciando a run PRÉ-CRIADA pelo server_run_id (NÃO há run.create no lote).
    const actions = [
      {
        client_action_id: "gnc-answer-signature",
        type: "checklist.item_answer",
        local_created_at: "2026-07-31T14:01:00.000Z",
        payload: {
          run_id: serverRunId,
          component_id: componentId,
          value: "data:image/png;base64,DRIVER-SIGNATURE",
          metadata: { field: "driver_signature" },
        },
      },
      {
        client_action_id: "gnc-marker",
        type: "checklist_marker.create",
        local_created_at: "2026-07-31T14:02:00.000Z",
        payload: {
          run_id: serverRunId,
          local_marker_id: "local-marker-gnc-1",
          field_id: componentId,
          type: "scratch",
          position_label: "Porta dianteira esquerda",
        },
      },
      // Anexo com a vistoria ainda ABERTA (mesma razão do ciclo completo: assinada, ela não recebe binário).
      {
        client_action_id: "gnc-attachment",
        type: "checklist_attachment.attach",
        local_created_at: "2026-07-31T14:02:30.000Z",
        payload: {
          run_id: serverRunId,
          local_att_id: "local-att-gnc-1",
          field_id: componentId,
          file_name: "avaria.jpg",
          mime_type: "image/jpeg",
        },
      },
      {
        client_action_id: "gnc-divergence",
        type: "checklist_divergence.create",
        local_created_at: "2026-07-31T14:03:00.000Z",
        payload: {
          run_id: serverRunId,
          component_id: componentId,
          observation: "Avaria não constava na coleta.",
        },
      },
      {
        client_action_id: "gnc-acknowledgement",
        type: "checklist_acknowledgement.create",
        local_created_at: "2026-07-31T14:04:00.000Z",
        payload: {
          run_id: serverRunId,
          message: "Motorista ciente da avaria registrada.",
        },
      },
      {
        client_action_id: "gnc-complete",
        type: "checklist_run.complete",
        local_created_at: "2026-07-31T14:06:00.000Z",
        payload: { run_id: serverRunId, has_divergence: true, observation: "Concluído com avaria." },
      },
    ];

    const sync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: guincheiroHeaders,
      body: { client_batch_id: "guincheiro-precreated-1", actions },
    });

    assert.equal(sync.status, 200);
    assert.equal(sync.body.data.summary.received, 6);
    // answer + marker + divergence + acknowledgement + attachment = 5 aceitos; complete vê a run já terminal
    // (completed_with_divergence pós-acknowledgement) → already_applied. ZERO rejeitado (o guincheiro tem as
    // permissões certas por-ação, sem precisar de create).
    assert.equal(sync.body.data.summary.accepted, 5);
    assert.equal(sync.body.data.summary.already_applied, 1);
    assert.equal(sync.body.data.summary.rejected, 0);
    assert.equal(sync.body.data.summary.conflicts, 0);

    const answer = findSyncResult(sync.body, "gnc-answer-signature");
    assert.equal(answer.bucket, "accepted");
    assert.equal(answer.result?.checklist_run_id, serverRunId);

    // Prova de persistência REAL via /comparison: avaria persistida, assinatura, ZERO anexo-fantasma, status final.
    const comparison = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${serverRunId}/comparison`, {
      headers: adminHeaders,
    });
    assert.equal(comparison.status, 200);
    assert.equal(comparison.body.data.run.status, "completed_with_divergence");
    assert.equal(comparison.body.data.markers.length, 1);
    assert.equal(comparison.body.data.markers[0].description, "Porta dianteira esquerda");
    assert.equal(comparison.body.data.attachments.length, 0);
    assert.equal(comparison.body.data.answers.length, 1);
    assert.equal(comparison.body.data.answers[0].value, "data:image/png;base64,DRIVER-SIGNATURE");
    assert.equal(JSON.stringify(sync.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(sync.body);
  });
});

test("mobile checklist sync is durably idempotent across a simulated restart with zero duplicates", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const { templateId, componentId } = await publishChecklistTemplateForSync(baseUrl, adminHeaders);
    const localRunId = "local-run-durable-1";
    const actions = fullChecklistCycleActions(localRunId, templateId, componentId, await createWorkOrderForEvidence(baseUrl, adminHeaders));

    const firstSync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: adminHeaders,
      body: { client_batch_id: "durable-batch-1", actions },
    });
    assert.equal(firstSync.status, 200);
    assert.equal(firstSync.body.data.summary.accepted, 6);
    const serverRunId = findSyncResult(firstSync.body, "cyc-run-create").result?.server_run_id as string;
    assert.equal(typeof serverRunId, "string");

    // Simula RESTART do processo: descarta o dedup in-memory (syncReceipts). A run/marker/answer/ack durável
    // permanece no "banco" (repositório). O replay NÃO pode duplicar nada.
    const { resetMobileChecklistSyncRuntimeForTests } = await import(
      "../src/modules/mobile/mobile-checklist-sync.js"
    );
    resetMobileChecklistSyncRuntimeForTests();

    const replaySync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: adminHeaders,
      body: { client_batch_id: "durable-batch-2", actions },
    });

    assert.equal(replaySync.status, 200);
    assert.equal(replaySync.body.data.summary.received, 7);
    // Pós-restart, sem o receipt in-memory: run/answer/marker/divergence/ack/complete resolvem para
    // already_applied pela idempotência DURÁVEL. O attachment.attach NÃO pode mais ser "accepted": a vistoria
    // já está assinada e o binário não tem como entrar — devolver o endpoint de upload seria mandar o app
    // subir uma foto que o multipart recusa. Vira conflito TERMINAL, com o descritor do arquivo.
    assert.equal(replaySync.body.data.summary.already_applied, 6);
    assert.equal(replaySync.body.data.summary.accepted, 0);
    assert.equal(replaySync.body.data.summary.rejected, 0);
    assert.equal(replaySync.body.data.summary.conflicts, 1);

    const replayAttachment = findSyncResult(replaySync.body, "cyc-attachment");
    assert.equal(replayAttachment.bucket, "conflicts");
    const replayConflict = replayAttachment.result?.conflict as {
      next_action: string;
      retriable: boolean;
      rejected_content: { file_name: string };
    };
    assert.equal(replayConflict.next_action, "stop_retrying_and_request_run_reopen");
    assert.equal(replayConflict.retriable, false);
    assert.equal(replayConflict.rejected_content.file_name, "avaria.jpg");

    const replayRunCreate = findSyncResult(replaySync.body, "cyc-run-create");
    assert.equal(replayRunCreate.bucket, "already_applied");
    assert.equal(replayRunCreate.result?.server_run_id, serverRunId);
    assert.equal(findSyncResult(replaySync.body, "cyc-marker").bucket, "already_applied");
    assert.equal(findSyncResult(replaySync.body, "cyc-acknowledgement").bucket, "already_applied");

    // ZERO duplicata: exatamente 1 run (mesmo id), 1 avaria, 0 anexo fantasma, 1 resposta.
    const comparison = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${serverRunId}/comparison`, {
      headers: adminHeaders,
    });
    assert.equal(comparison.status, 200);
    assert.equal(comparison.body.data.run.id, serverRunId);
    assert.equal(comparison.body.data.markers.length, 1);
    assert.equal(comparison.body.data.attachments.length, 0);
    assert.equal(comparison.body.data.answers.length, 1);
    assertNoStackTrace(replaySync.body);
  });
});

// B-SAN3-14 (R-A1) — CONTRATO `checklist_run_role@2026-11.b-san3-14`. Substitui o guard de ausência `[BLOQ 4]` de
// `tests/field-dispatch-multi-checklist.test.ts`, que mandava nomear este contrato antes de expor a fase. As 5
// exigências dele estão neste bloco: (1) `generic` vira coleta no app (`MobileChecklistRunKind.fromServerRole`);
// (2) o `role` do servidor nunca muda o `kind` de uma run local conhecida (pré-carga); (3) o casamento é por
// (modelo, fase); (4) este contrato; (5) a suíte Flutter com `generic` e `null`.
//
// A PORTA DE COMPATIBILIDADE é o `roleAware=1`: o app que já está nos aparelhos casa a run só por modelo e pega a
// primeira não terminal, então ver a ENTREGA do mesmo modelo faria a coleta gravar nela. Sem o parâmetro, a lista
// sai como antes deste bloco: sem a entrega e sem a chave `role`.
test("[contrato checklist_run_role@2026-11.b-san3-14] sem roleAware a entrega não aparece e não há chave role; com roleAware=1 aparecem as 2, com role", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const { templateId } = await publishChecklistTemplateForSync(baseUrl, headers);
    const workOrderId = "11111111-2222-4333-8444-555555555555";
    const { createMemoryChecklistService, getMemoryChecklistRepositoryForTests } = await import("../src/modules/checklists/checklist.service.js");
    const checklists = createMemoryChecklistService();
    const actor = { tenantId: seed.tenantA.id, userId: seed.adminA.id };
    // O despacho cria as duas do MESMO modelo (a chave de idempotência carrega a fase).
    const coleta = await checklists.provisionDispatchRun(actor, {
      checklistId: templateId,
      clientRunKey: `dispatch:${workOrderId}:${templateId}:collection`,
      relatedEntityType: "work_order",
      relatedEntityId: workOrderId,
      role: "collection",
    });
    const entrega = await checklists.provisionDispatchRun(actor, {
      checklistId: templateId,
      clientRunKey: `dispatch:${workOrderId}:${templateId}:delivery`,
      relatedEntityType: "work_order",
      relatedEntityId: workOrderId,
      role: "delivery",
    });

    // App antigo: a mesma chamada de hoje (com `checklistId`, sem `roleAware`).
    const antigo = await requestJson(
      baseUrl,
      `/api/v1/mobile/checklist-runs?workOrderId=${workOrderId}&checklistId=${templateId}`,
      { headers },
    );
    assert.equal(antigo.status, 200);
    assert.deepEqual(
      antigo.body.data.map((run: { id: string }) => run.id),
      [coleta.id],
      "o app antigo viu a vistoria de entrega",
    );
    for (const run of antigo.body.data as Record<string, unknown>[]) {
      assert.equal("role" in run, false, "a lista sem roleAware expôs a chave role");
    }
    assert.equal(JSON.stringify(antigo.body).includes("collection"), false);

    // App novo: `roleAware=1`, sem `checklistId` (a pré-carga baixa todas as da OS).
    const novo = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs?workOrderId=${workOrderId}&roleAware=1`, {
      headers,
    });
    assert.equal(novo.status, 200);
    const porId = new Map(
      (novo.body.data as Array<{ id: string; role: unknown }>).map((run) => [run.id, run.role] as const),
    );
    assert.equal(porId.size, 2);
    assert.equal(porId.get(coleta.id), "collection");
    assert.equal(porId.get(entrega.id), "delivery");

    // A vistoria sem fase (legada) sai com `role: null` para o app novo — nunca uma fase inventada.
    // A vistoria sem fase (legada) é um registro histórico: nasce direto no repositório (role nulo), porque
    // hoje toda criação pública de coleta/entrega exige a exceção + justificativa e o despacho sempre carimba
    // a fase — não há porta que "crie legada". O gate novo não muda como um registro legado se comporta.
    const legacyRepo = getMemoryChecklistRepositoryForTests();
    const legacyTemplate = await legacyRepo.getTemplate(seed.tenantA.id, templateId);
    assert.ok(legacyTemplate, "modelo publicado do arnês sumiu do repositório em memória");
    const legada = (
      await legacyRepo.createRun({
        tenantId: seed.tenantA.id,
        actorUserId: seed.adminA.id,
        checklistId: templateId,
        relatedEntityType: "work_order",
        relatedEntityId: workOrderId,
        answers: [],
      }, legacyTemplate)
    ).run;
    const comLegada = await requestJson(
      baseUrl,
      `/api/v1/mobile/checklist-runs?workOrderId=${workOrderId}&roleAware=1`,
      { headers },
    );
    const legadaDto = (comLegada.body.data as Array<Record<string, unknown>>).find((run) => run.id === legada.id);
    assert.ok(legadaDto);
    assert.equal("role" in legadaDto, true);
    assert.equal(legadaDto.role, null);

    // `roleAware` com outro valor que não "1" é a porta antiga (fail-closed para o app que não pediu).
    const outro = await requestJson(
      baseUrl,
      `/api/v1/mobile/checklist-runs?workOrderId=${workOrderId}&roleAware=true`,
      { headers },
    );
    assert.equal(
      (outro.body.data as Array<{ id: string }>).some((run) => run.id === entrega.id),
      false,
    );
  });
});

// CHECKLIST P1 PR-03 (junta, ALTA §2.8) — `POST /api/v1/mobile/checklist-runs/:runId/reopen` é superfície do
// aplicativo de campo, e o `sendRouteError` devolve QUALQUER `Error` solto como HTTP 400 com `error.message`
// literal. A mensagem do Prisma carrega caminho absoluto do servidor, trecho da query e nomes de coluna
// internas (inclusive `tenant_id`). Antes, só o `create` estava protegido: a trava `FOR UPDATE`, o getRun, a
// busca do modelo e os dois `createMany` corriam nus. Aqui cada ponto do método falha uma vez.
test("reabertura de vistoria: NENHUM ponto do método vaza detalhe interno do banco no corpo", async () => {
  const { PrismaChecklistRepository, RlsPrismaChecklistRepository } = await import(
    "../src/modules/checklists/checklist-prisma.repository.js"
  );

  const leakyMessage =
    "Invalid `prisma.checklistRun.createMany()` invocation in /srv/erp-techsolutions/src/modules/checklists/" +
    'checklist-prisma.repository.ts:744:52 — column "tenant_id" of relation "checklist_run_answers"';
  const assertSanitized = (error: unknown, expectedReason: string, expectedStatus: number): true => {
    const failure = error as { statusCode: number; reason: string; message: string };
    assert.equal(failure.statusCode, expectedStatus);
    assert.equal(failure.reason, expectedReason);
    assert.equal(failure.message.includes("/srv/"), false);
    assert.equal(failure.message.includes("tenant_id"), false);
    assert.equal(failure.message.includes("prisma."), false);
    assert.equal(failure.message.includes("P2028"), false);
    return true;
  };

  const failurePoints = ["lock", "get_run", "template", "create", "copy_answers", "copy_markers"] as const;

  for (const at of failurePoints) {
    // P2028: timeout dos 5s da transação interativa sob contenção da trava — a falha MAIS provável aqui, e a
    // única classificada como transitória (a resposta pode convidar a repetir sem mentir).
    const transient = Object.assign(new Error(leakyMessage), { code: "P2028" });
    const transientRepository = new PrismaChecklistRepository(
      buildReopenPrismaStub({ at, error: transient }) as never,
    );

    await assert.rejects(
      transientRepository.reopenRun(REOPEN_STUB_INPUT),
      (error: unknown) => assertSanitized(error, "checklist_run_reopen_unavailable", 503),
      `ponto sem sanitização (transitório): ${at}`,
    );

    // Falha DETERMINÍSTICA (violação de NOT NULL): repetir devolve o mesmo erro; a resposta não pode convidar
    // a tentar de novo — seria a mesma orientação impossível que a junta reprovou no sync.
    const deterministic = Object.assign(new Error(leakyMessage), { code: "P2010", meta: { code: "23502" } });
    const deterministicRepository = new PrismaChecklistRepository(
      buildReopenPrismaStub({ at, error: deterministic }) as never,
    );

    await assert.rejects(
      deterministicRepository.reopenRun(REOPEN_STUB_INPUT),
      (error: unknown) => assertSanitized(error, "checklist_run_reopen_failed", 500),
      `ponto sem sanitização (determinístico): ${at}`,
    );

    // Junta PR-03 (2ª rodada, mutação G do verificador): P2010 é "erro cru embrulhado" — o código de
    // VERDADE está em meta.code. 40001 (falha de serialização, esperável sob o FOR UPDATE concorrente)
    // é transitório e tem que sair 503, não 500. Antes deste caso, remover a leitura de meta.code
    // passava verde: o P2010 do caso acima já era determinístico sozinho.
    const wrappedTransient = Object.assign(new Error(leakyMessage), { code: "P2010", meta: { code: "40001" } });
    const wrappedTransientRepository = new PrismaChecklistRepository(
      buildReopenPrismaStub({ at, error: wrappedTransient }) as never,
    );

    await assert.rejects(
      wrappedTransientRepository.reopenRun(REOPEN_STUB_INPUT),
      (error: unknown) => assertSanitized(error, "checklist_run_reopen_unavailable", 503),
      `ponto sem sanitização (transitório embrulhado em P2010): ${at}`,
    );
  }

  // As recusas de NEGÓCIO não podem ser engolidas pelo catch genérico: elas são o único motivo que o gestor
  // consegue resolver sozinho.
  const archived = new PrismaChecklistRepository(
    buildReopenPrismaStub({ templateStatus: "archived" }) as never,
  );
  await assert.rejects(archived.reopenRun(REOPEN_STUB_INPUT), (error: unknown) => {
    const failure = error as { statusCode: number; code: string };
    assert.equal(failure.statusCode, 409);
    assert.equal(failure.code, "CHECKLIST_TEMPLATE_ARCHIVED");
    return true;
  });

  const notCompleted = new PrismaChecklistRepository(
    buildReopenPrismaStub({ lockedStatus: "in_progress" }) as never,
  );
  await assert.rejects(notCompleted.reopenRun(REOPEN_STUB_INPUT), (error: unknown) => {
    const failure = error as { statusCode: number; code: string };
    assert.equal(failure.statusCode, 409);
    assert.equal(failure.code, "CHECKLIST_RUN_NOT_COMPLETED");
    return true;
  });

  // Reabertura concorrente: a colisão no unique (tenant_id, reopened_from_run_id) continua virando recusa de
  // negócio, não 500 nem erro cru.
  const duplicate = new PrismaChecklistRepository(
    buildReopenPrismaStub({ at: "create", error: Object.assign(new Error(leakyMessage), { code: "P2002" }) }) as never,
  );
  await assert.rejects(duplicate.reopenRun(REOPEN_STUB_INPUT), (error: unknown) => {
    const failure = error as { statusCode: number; code: string };
    assert.equal(failure.statusCode, 409);
    assert.equal(failure.code, "CHECKLIST_RUN_ALREADY_REOPENED");
    return true;
  });

  // Segunda rede: o timeout da transação interativa estoura no `$transaction` do wrapper RLS — FORA do método
  // já protegido. Sem ela, a falha mais provável de todas escaparia crua para o HTTP.
  const wrapperFailure = Object.assign(new Error(leakyMessage), { code: "P2028" });
  const rlsRepository = new RlsPrismaChecklistRepository({
    $transaction: async () => {
      throw wrapperFailure;
    },
  } as never);

  await assert.rejects(
    rlsRepository.reopenRun(REOPEN_STUB_INPUT),
    (error: unknown) => assertSanitized(error, "checklist_run_reopen_unavailable", 503),
    "a transação do wrapper RLS ficou sem rede",
  );
});

test("mobile checklist sync enforces per-action permission for run.create", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const { templateId } = await publishChecklistTemplateForSync(baseUrl, adminHeaders);
    const runCreateAction = {
      client_action_id: "perm-run-create",
      type: "checklist_run.create",
      local_created_at: "2026-07-31T13:00:00.000Z",
      payload: { local_run_id: "local-run-perm-1", checklist_id: templateId },
    };

    // Ator com update/complete/acknowledge mas SEM create: passa o gate amplo, mas run.create é rejeitado por-ação.
    const denied = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: {
        ...adminHeaders,
        "x-permissions": "checklist_runs:update,checklist_runs:complete,checklist_runs:acknowledge",
      },
      body: { actions: [runCreateAction] },
    });

    // Ator com o create → run.create aceito.
    const allowed = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: {
        ...adminHeaders,
        "x-permissions": "checklist_runs:create,checklist_runs:update,checklist_runs:complete,checklist_runs:acknowledge",
      },
      body: { actions: [runCreateAction] },
    });

    assert.equal(denied.status, 200);
    assert.equal(denied.body.data.summary.rejected, 1);
    assert.equal(denied.body.data.rejected[0].error.reason, "permission_required");
    assert.equal(denied.body.data.rejected[0].error.message, "One of these permissions is required: checklist_runs:create.");
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.data.summary.accepted, 1);
    assert.equal(typeof allowed.body.data.accepted[0].server_run_id, "string");
    assertNoStackTrace(denied.body);
    assertNoStackTrace(allowed.body);
  });
});

test("mobile work order action sync validates envelope, actor context and permissions", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const invalidEnvelope = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { actions: "not-an-array" },
    });
    const missingTenant = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers: {
        "x-user-id": seed.adminA.id,
        "x-role": "tenant_admin",
      },
      body: { actions: [] },
    });
    const missingPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/work-order-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: { actions: [] },
    });

    assert.equal(invalidEnvelope.status, 400);
    assert.equal(invalidEnvelope.body.error.reason, "invalid_envelope");
    assert.equal(missingTenant.status, 403);
    assert.equal(missingTenant.body.error.reason, "tenant_required");
    assert.equal(missingPermission.status, 403);
    assert.equal(missingPermission.body.error.reason, "permission_required");
    assertNoStackTrace(invalidEnvelope.body);
    assertNoStackTrace(missingTenant.body);
    assertNoStackTrace(missingPermission.body);
  });
});

test("mobile inventory action sync validates envelope, actor context, permissions and tenant spoofing", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const invalidEnvelope = await requestJson(baseUrl, "/api/v1/mobile/sync/inventory-actions", {
      method: "POST",
      headers,
      body: { actions: "not-an-array" },
    });
    const missingTenant = await requestJson(baseUrl, "/api/v1/mobile/sync/inventory-actions", {
      method: "POST",
      headers: {
        "x-user-id": seed.adminA.id,
        "x-role": "tenant_admin",
      },
      body: { actions: [] },
    });
    const missingPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/inventory-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: { actions: [] },
    });
    const tenantSpoof = await requestJson(baseUrl, "/api/v1/mobile/sync/inventory-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "inventory-spoof",
        actions: [
          {
            client_action_id: "inventory-spoof-action",
            type: "inventory.reserve",
            local_created_at: "2026-06-15T12:08:00.000Z",
            payload: {
              tenant_id: seed.tenantB.id,
              item_id: "inv-item-safety-cone",
              quantity: 1,
            },
          },
        ],
      },
    });

    assert.equal(invalidEnvelope.status, 400);
    assert.equal(invalidEnvelope.body.error.reason, "invalid_envelope");
    assert.equal(missingTenant.status, 403);
    assert.equal(missingTenant.body.error.reason, "tenant_required");
    assert.equal(missingPermission.status, 403);
    assert.equal(missingPermission.body.error.reason, "permission_required");
    // B-O6R-04b (D1/D2): o tipo legado é recusado por ação; o contexto continua sendo o do ator, nunca o da carga.
    assert.equal(tenantSpoof.status, 200);
    assert.equal(tenantSpoof.body.data.tenant_id, seed.tenantA.id);
    assert.equal(tenantSpoof.body.data.summary.accepted, 0);
    assert.equal(tenantSpoof.body.data.summary.rejected, 1);
    assert.equal(tenantSpoof.body.data.rejected[0].error.reason, "unsupported_action_type");
    assert.equal(JSON.stringify(tenantSpoof.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(invalidEnvelope.body);
    assertNoStackTrace(missingTenant.body);
    assertNoStackTrace(missingPermission.body);
    assertNoStackTrace(tenantSpoof.body);
  });
});

test("mobile evidence sync accepts supported metadata, rejects invalid actions and isolates tenant context", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    // B-O6R-07c-b1 ciclo 2 (arnês, classe (iii)): `evidence.work_order_*` passou a exigir a OS desta organização para
    // TODOS os papéis (`D1-07c`, um critério só) — o `work_order_id` deixa de ser um rótulo inventado e vira uma OS real.
    const workOrderId = await createWorkOrderForEvidence(baseUrl, headers);
    const response = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "evidence-batch-1",
        tenant_id: seed.tenantB.id,
        actions: [
          {
            client_evidence_id: "evidence-work-order-photo",
            type: "evidence.work_order_photo",
            local_created_at: "2026-06-15T12:00:00.000Z",
            payload: {
              tenant_id: seed.tenantB.id,
              work_order_id: workOrderId,
              kind: "photo",
              file_name: "panel-before.jpg",
              content_type: "image/jpeg",
              size_bytes: 245000,
              sha256: "hash-or-placeholder",
              caption: "Before maintenance",
              gps: { lat: -23.55052, lng: -46.633308, accuracy_m: 18 },
              metadata: { tenant_id: seed.tenantB.id, source: "offline_queue" },
            },
          },
          {
            client_evidence_id: "evidence-field-observation",
            type: "evidence.field_observation",
            local_created_at: "2026-06-15T12:01:00.000Z",
            payload: {
              note: "Access gate was closed on arrival.",
              gps: { lat: -23.55, lng: -46.63 },
            },
          },
          {
            client_evidence_id: "evidence-unsupported",
            type: "evidence.video",
            local_created_at: "2026-06-15T12:02:00.000Z",
            payload: {},
          },
          {
            client_evidence_id: "evidence-invalid-photo",
            type: "evidence.field_photo",
            local_created_at: "2026-06-15T12:03:00.000Z",
            payload: {
              file_name: "missing-metadata.jpg",
              content_type: "image/jpeg",
            },
          },
          {
            client_evidence_id: "evidence-unsafe-path",
            type: "evidence.field_photo",
            local_created_at: "2026-06-15T12:04:00.000Z",
            payload: {
              file_name: "field.jpg",
              content_type: "image/jpeg",
              size_bytes: 1200,
              sha256: "field-hash",
              metadata: { local_path: "C:/private/field.jpg" },
            },
          },
        ],
      },
    });

    assert.equal(response.status, 200);
    assert.equal(response.body.data.tenant_id, seed.tenantA.id);
    assert.equal(response.body.data.contract.version, "2026-06-15.b098e");
    assert.equal(response.body.data.summary.received, 5);
    assert.equal(response.body.data.summary.accepted, 2);
    assert.equal(response.body.data.summary.rejected, 3);
    assert.equal(response.body.data.accepted[0].server_state.status, "metadata_registered");
    assert.equal(response.body.data.accepted[0].server_state.scope, "work_order");
    assert.equal(response.body.data.accepted[0].server_state.kind, "photo");
    assert.equal(response.body.data.accepted[1].server_state.scope, "field");
    assert.equal(response.body.data.rejected[0].error.reason, "unsupported_action_type");
    assert.equal(response.body.data.rejected[1].error.reason, "invalid_size_bytes");
    assert.equal(response.body.data.rejected[2].error.reason, "unsafe_payload");
    assert.equal(JSON.stringify(response.body).includes(seed.tenantB.id), false);
    assertNoStackTrace(response.body);
  });
});

test("mobile evidence sync is idempotent by tenant, user and client evidence id", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    // B-O6R-07c-b1 ciclo 2 (arnês, classe (iii)): `evidence.work_order_*` passou a exigir a OS desta organização para
    // TODOS os papéis (`D1-07c`, um critério só) — o `work_order_id` deixa de ser um rótulo inventado e vira uma OS real.
    const workOrderId = await createWorkOrderForEvidence(baseUrl, headers);
    const action = {
      client_evidence_id: "evidence-idempotent-1",
      type: "evidence.work_order_observation",
      local_created_at: "2026-06-15T13:00:00.000Z",
      payload: {
        work_order_id: workOrderId,
        note: "Equipment isolated before service.",
      },
    };
    const first = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: "evidence-idempotency-1", actions: [action] },
    });
    const replay = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "evidence-idempotency-2",
        actions: [
          action,
          {
            ...action,
            payload: {
              work_order_id: workOrderId,
              note: "Different offline observation.",
            },
          },
        ],
      },
    });

    assert.equal(first.status, 200);
    assert.equal(first.body.data.summary.accepted, 1);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.summary.already_applied, 1);
    assert.equal(replay.body.data.summary.conflicts, 1);
    assert.equal(replay.body.data.already_applied[0].client_evidence_id, "evidence-idempotent-1");
    assert.equal(replay.body.data.conflicts[0].error.reason, "idempotency_payload_mismatch");
    assert.equal(replay.body.data.conflicts[0].conflict.next_action, "drop_duplicate_or_create_new_client_evidence_id");
    assertNoStackTrace(first.body);
    assertNoStackTrace(replay.body);
  });
});

test("mobile evidence sync validates envelope, actor and per-action permissions", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const missingPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: { actions: [] },
    });
    const invalidEnvelope = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
      body: { actions: "not-an-array" },
    });
    const fieldOnlyHeaders = {
      ...authHeaders(seed.tenantA, seed.adminA, "technician"),
      "x-permissions": "field_location:send",
    };
    const perActionPermission = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers: fieldOnlyHeaders,
      body: {
        actions: [
          {
            client_evidence_id: "field-only-accepted",
            type: "evidence.field_observation",
            local_created_at: "2026-06-15T14:00:00.000Z",
            payload: { note: "Field observation allowed." },
          },
          {
            client_evidence_id: "work-order-rejected",
            type: "evidence.work_order_observation",
            local_created_at: "2026-06-15T14:01:00.000Z",
            payload: { work_order_id: "work-order-2", note: "Should be rejected." },
          },
        ],
      },
    });

    assert.equal(missingPermission.status, 403);
    assert.equal(missingPermission.body.error.reason, "permission_required");
    assert.equal(invalidEnvelope.status, 400);
    assert.equal(invalidEnvelope.body.error.reason, "invalid_envelope");
    assert.equal(perActionPermission.status, 200);
    assert.equal(perActionPermission.body.data.summary.accepted, 1);
    assert.equal(perActionPermission.body.data.summary.rejected, 1);
    assert.equal(perActionPermission.body.data.rejected[0].error.reason, "permission_required");
    assertNoStackTrace(missingPermission.body);
    assertNoStackTrace(invalidEnvelope.body);
    assertNoStackTrace(perActionPermission.body);
  });
});

test("mobile evidence file upload stores binary metadata safely and enforces tenant, permission and validation boundaries", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const clientEvidenceId = "woevid-local-upload-1";
    // B-O6R-07c-b1 ciclo 2 (arnês, classe (iii)): `evidence.work_order_*` passou a exigir a OS desta organização para
    // TODOS os papéis (`D1-07c`, um critério só) — o `work_order_id` deixa de ser um rótulo inventado e vira uma OS real.
    const workOrderId = await createWorkOrderForEvidence(baseUrl, headers);
    // B-O6R-07b: troca de FIXTURE (nenhuma assercao mudou). A string "fake-jpeg-bytes" nao tem
    // assinatura JPEG e o gate a recusa com 415 `content_unrecognized`. O caso NOVO "bytes falsos
    // declarados jpeg -> 415" nasce em tests/o6r07b-mime-sniff-routes.test.ts; esta suite de contrato
    // B-108 muda o minimo.
    const bytes = JPEG_BYTES;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const noMetadata = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: `evidence:${seed.tenantA.id}:woevid-local-unsynced`,
        client_evidence_id: "woevid-local-unsynced",
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "unsynced.jpg", contentType: "image/jpeg", bytes }],
    });
    const registered = await requestJson(baseUrl, "/api/v1/mobile/sync/evidence-actions", {
      method: "POST",
      headers,
      body: {
        client_batch_id: "evidence-upload-register",
        actions: [
          {
            client_evidence_id: clientEvidenceId,
            type: "evidence.work_order_photo",
            local_created_at: "2026-06-17T12:00:00.000Z",
            payload: {
              work_order_id: workOrderId,
              kind: "photo",
              file_name: "panel-before.jpg",
              content_type: "image/jpeg",
              size_bytes: bytes.length,
              sha256,
            },
          },
        ],
      },
    });

    assert.equal(registered.status, 200);
    const evidenceId = registered.body.data.accepted[0].evidence_id as string;
    const differentClientEvidenceId = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: `evidence:${seed.tenantA.id}:woevid-local-upload-different`,
        client_evidence_id: "woevid-local-upload-different",
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "different.jpg", contentType: "image/jpeg", bytes }],
    });
    const workOrderMismatch = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        work_order_id: "work-order-upload-divergent",
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const upload = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        tenant_id: seed.tenantB.id,
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        work_order_id: workOrderId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "../panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const tenantSpoof = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        tenant_id: seed.tenantB.id,
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const wrongTenantEvidence = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: `evidence:${seed.tenantB.id}:${clientEvidenceId}`,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const missingPermission = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    // O PDF passou a ser aceito na evidência avulsa (decisão do dono de 30/12); o tipo fora da lista agora é o GIF.
    const invalidMime = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/gif",
      },
      files: [{ fieldName: "file", fileName: "panel-before.gif", contentType: "image/gif", bytes }],
    });
    const jpegDeclaredAsPdf = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "application/pdf",
      },
      files: [{ fieldName: "file", fileName: "panel-before.pdf", contentType: "application/pdf", bytes }],
    });
    const checksumMismatch = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256: "0".repeat(64),
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const tooLarge = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(10 * 1024 * 1024 + 1),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    const multipleFiles = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [
        { fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes },
        { fieldName: "file", fileName: "panel-after.jpg", contentType: "image/jpeg", bytes },
      ],
    });
    const missingFile = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [],
    });
    configureMobileEvidenceUploadScannerForTests(new FakeEvidenceScanner({ status: "infected" }));
    const infected = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });
    configureMobileEvidenceUploadScannerForTests(new FakeEvidenceScanner({ status: "failed" }));
    const scanFailure = await requestMultipart(baseUrl, "/api/v1/mobile/evidence-uploads", {
      headers,
      fields: {
        evidence_id: evidenceId,
        client_evidence_id: clientEvidenceId,
        sha256,
        size_bytes: String(bytes.length),
        content_type: "image/jpeg",
      },
      files: [{ fieldName: "file", fileName: "panel-before.jpg", contentType: "image/jpeg", bytes }],
    });

    assert.equal(noMetadata.status, 409);
    assert.equal(noMetadata.body.error.reason, "evidence_metadata_required");
    assert.equal(differentClientEvidenceId.status, 409);
    assert.equal(differentClientEvidenceId.body.error.reason, "evidence_metadata_required");
    assert.equal(workOrderMismatch.status, 409);
    assert.equal(workOrderMismatch.body.error.reason, "work_order_mismatch");
    assert.equal(upload.status, 201);
    assert.equal(upload.body.data.contract.name, "mobile_evidence_file_upload");
    assert.equal(upload.body.data.contract.version, "2026-06-18.b108");
    assert.equal(upload.body.data.contract.status, "partial");
    assert.equal(upload.body.data.evidence_id, evidenceId);
    assert.equal(upload.body.data.status, "stored");
    assert.equal(upload.body.data.size_bytes, bytes.length);
    assert.equal(upload.body.data.mime_type, "image/jpeg");
    assert.equal(upload.body.data.content_type, "image/jpeg");
    assert.equal(upload.body.data.checksum_sha256, sha256);
    assert.equal(upload.body.data.sha256, sha256);
    assert.match(upload.body.data.file_id, /^evfile_[a-f0-9]{32}$/);
    assert.equal(JSON.stringify(upload.body).includes("panel-before.jpg"), false);
    assert.equal(JSON.stringify(upload.body).includes("erp-mobile-evidence"), false);
    assert.equal(JSON.stringify(upload.body).includes("storage_key"), false);
    assert.equal(JSON.stringify(upload.body).includes("bucket"), false);
    assert.equal(JSON.stringify(upload.body).includes("\\\\"), false);
    assert.equal(tenantSpoof.status, 201);
    assert.equal(tenantSpoof.body.data.evidence_id, evidenceId);
    assert.equal(wrongTenantEvidence.status, 403);
    assert.equal(wrongTenantEvidence.body.error.reason, "evidence_tenant_mismatch");
    assert.equal(missingPermission.status, 403);
    assert.equal(missingPermission.body.error.reason, "permission_required");
    assert.equal(invalidMime.status, 400);
    assert.equal(invalidMime.body.error.reason, "unsupported_content_type");
    assert.equal(jpegDeclaredAsPdf.status, 415, "declarar PDF não basta: os bytes têm de ser de PDF");
    assert.equal(jpegDeclaredAsPdf.body.error.reason, "content_type_mismatch");
    assert.equal(checksumMismatch.status, 400);
    assert.equal(checksumMismatch.body.error.reason, "sha256_mismatch");
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.body.error.reason, "file_too_large");
    assert.equal(multipleFiles.status, 400);
    assert.equal(multipleFiles.body.error.reason, "too_many_files");
    assert.equal(missingFile.status, 400);
    assert.equal(missingFile.body.error.reason, "file_required");
    assert.equal(infected.status, 422);
    assert.equal(infected.body.error.reason, "evidence_rejected");
    assert.equal(scanFailure.status, 503);
    assert.equal(scanFailure.body.error.reason, "evidence_scan_failed");
    const auditEvents = getMobileEvidenceUploadAuditEventsForTests();
    assert.equal(auditEvents.some((event) => event.action === "evidence.upload.accepted"), true);
    assert.equal(auditEvents.some((event) => event.action === "evidence.upload.stored"), true);
    assert.equal(auditEvents.some((event) => event.action === "evidence.upload.rejected"), true);
    assert.equal(auditEvents.some((event) => event.action === "evidence.upload.scan_failed"), true);
    assert.equal(auditEvents.every((event) => event.tenantId === seed.tenantA.id), true);
    for (const event of auditEvents) {
      const serialized = JSON.stringify(event);
      for (const forbidden of ["Authorization", "Bearer", "accessToken", "refreshToken", "base64", "file_data", "local_path", "\"path\"", "bucket", "storage_key", "storageKey", "\\\\"]) {
        assert.equal(serialized.includes(forbidden), false);
      }
    }
    assertNoStackTrace(noMetadata.body);
    assertNoStackTrace(differentClientEvidenceId.body);
    assertNoStackTrace(workOrderMismatch.body);
    assertNoStackTrace(upload.body);
    assertNoStackTrace(wrongTenantEvidence.body);
    assertNoStackTrace(missingPermission.body);
    assertNoStackTrace(invalidMime.body);
    assertNoStackTrace(checksumMismatch.body);
    assertNoStackTrace(tooLarge.body);
    assertNoStackTrace(multipleFiles.body);
    assertNoStackTrace(missingFile.body);
    assertNoStackTrace(infected.body);
    assertNoStackTrace(scanFailure.body);
  });
});

test("permission error contract uses stable message for one or many required permissions", async () => {
  await withMobileContractApi(async ({ baseUrl, seed }) => {
    const roles = await requestJson(baseUrl, "/api/v1/roles", {
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
    });
    const checklistRun = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "viewer"),
      body: {},
    });

    assert.equal(roles.status, 403);
    assert.equal(roles.body.error.reason, "permission_required");
    assert.equal(roles.body.error.message, "One of these permissions is required: roles.manage.");
    assert.equal(checklistRun.status, 403);
    assert.equal(checklistRun.body.error.reason, "permission_required");
    assert.equal(checklistRun.body.error.message, "One of these permissions is required: checklist_runs:create, checklist_runs:execute_collection_exception.");
    assertNoStackTrace(roles.body);
    assertNoStackTrace(checklistRun.body);
  });
});

// B-O6R-07c-b1 ciclo 2 — uma OS real da organização do ator, para as evidências `evidence.work_order_*`.
async function createWorkOrderForEvidence(baseUrl: string, headers: Record<string, string>): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/work-orders", {
    method: "POST",
    headers,
    body: { service_details: { is_vehicle: false }, title: "OS da evidência mobile" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.data.id as string;
}

async function withMobileContractApi(
  callback: (context: ApiContext) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";

  const { createApp } = await import("../src/app.js");
  const { resetChecklistRuntimeForTests } = await import("../src/modules/checklists/index.js");
  const { resetMobileChecklistSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-checklist-sync.js");
  const { resetMobileEvidenceSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-evidence-sync.js");
  const {
    configureMobileEvidenceUploadStorageForTests,
    resetMobileEvidenceUploadRuntimeForTests,
  } = await import("../src/modules/mobile/mobile-evidence-upload.js");
  const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  const { resetFieldLocationRuntimeForTests } = await import("../src/modules/field-location/index.js");
  const { resetWorkOrderRuntimeForTests } = await import("../src/modules/work-orders/index.js");
  const { getMemoryOperatorProfileRepositoryForTests, resetOperatorProfileRuntimeForTests } = await import("../src/modules/operator-profiles/operator-profile.service.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(registry);
  const app = createApp(new MemoryCoreSaasAdapter(registry));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);
  const uploadStorageRoot = path.join(tmpdir(), `erp-mobile-evidence-upload-${process.pid}-${Date.now()}`);

  resetChecklistRuntimeForTests();
  resetMobileChecklistSyncRuntimeForTests();
  resetMobileEvidenceSyncRuntimeForTests();
  configureMobileEvidenceUploadStorageForTests(uploadStorageRoot);
  await resetMobileEvidenceUploadRuntimeForTests();
  resetMobileWorkOrderSyncRuntimeForTests();
  resetFieldLocationRuntimeForTests();
  resetWorkOrderRuntimeForTests();
  resetOperatorProfileRuntimeForTests();

  try {
    await callback({
      baseUrl,
      seed,
      grantOperatorConsent: async (tenantId, profileId, userId) => {
        const granted = await getMemoryOperatorProfileRepositoryForTests().applyHolderConsentGrant({
          tenantId,
          profileId,
          decidedAt: new Date(Date.now() + 1_000),
          updatedBy: userId,
        });
        assert.equal(granted?.status, "applied", JSON.stringify(granted));
      },
    });
  } finally {
    await closeServer(server);
    await resetMobileEvidenceUploadRuntimeForTests();
    resetFieldLocationRuntimeForTests();
    resetOperatorProfileRuntimeForTests();
  }
}

async function createChecklistRunForSync(
  baseUrl: string,
  seed: SeedData,
  headers: Record<string, string>,
) {
  const create = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
    method: "POST",
    headers,
    body: {
      name: "Mobile checklist sync template",
      type: "technical_evidence",
      schema: { source: "mobile_contract_test" },
      components: [
        {
          componentKey: "condition_note",
          type: "observation",
          label: "Condition note",
          required: true,
          config: {},
          validationRules: {},
          visibilityRules: {},
        },
      ],
    },
  });

  assert.equal(create.status, 201);

  const publish = await requestJson(baseUrl, `/api/v1/tenant/checklists/${create.body.data.id}/publish`, {
    method: "POST",
    headers,
    body: { expectedUpdatedAt: create.body.data.updatedAt, applicability: regraSemEfeito() },
  });

  assert.equal(publish.status, 200);

  const run = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
    method: "POST",
    headers,
    body: {
      checklistId: publish.body.data.id,
      relatedEntityType: "work_order",
      relatedEntityId: await createWorkOrderForEvidence(baseUrl, headers),
      answers: [],
    },
  });

  assert.equal(run.status, 201);

  return {
    runId: run.body.data.id as string,
    checklistId: publish.body.data.id as string,
    componentId: publish.body.data.components[0].id as string,
    tenantId: seed.tenantA.id,
  };
}

// P0a — publica um template (admin) SEM criar a run: a criação da run é feita pelo SYNC (`checklist.run_create`),
// que é justamente o buraco que a P0a fecha.
async function publishChecklistTemplateForSync(
  baseUrl: string,
  headers: Record<string, string>,
) {
  const create = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
    method: "POST",
    headers,
    body: {
      name: "Mobile checklist full-cycle template",
      type: "custom",
      schema: { source: "p0a_full_cycle" },
      components: [
        {
          componentKey: "condition_note",
          type: "observation",
          label: "Condition note",
          required: true,
          config: {},
          validationRules: {},
          visibilityRules: {},
        },
      ],
    },
  });

  assert.equal(create.status, 201);

  const publish = await requestJson(baseUrl, `/api/v1/tenant/checklists/${create.body.data.id}/publish`, {
    method: "POST",
    headers,
    body: { expectedUpdatedAt: create.body.data.updatedAt, applicability: regraSemEfeito() },
  });

  assert.equal(publish.status, 200);

  return {
    templateId: publish.body.data.id as string,
    componentId: publish.body.data.components[0].id as string,
  };
}

function findSyncResult(
  body: { readonly data: Record<string, ReadonlyArray<{ readonly client_action_id: string }>> },
  clientActionId: string,
) {
  for (const bucket of ["accepted", "already_applied", "rejected", "conflicts"] as const) {
    const found = body.data[bucket]?.find((item) => item.client_action_id === clientActionId);

    if (found) {
      return { bucket, result: found as Record<string, unknown> };
    }
  }

  return { bucket: "none" as const, result: undefined };
}

function fullChecklistCycleActions(localRunId: string, templateId: string, componentId: string, workOrderId: string) {
  return [
    {
      client_action_id: "cyc-run-create",
      type: "checklist_run.create",
      local_created_at: "2026-07-31T12:00:00.000Z",
      payload: {
        local_run_id: localRunId,
        checklist_id: templateId,
        related_entity_type: "work_order",
        related_entity_id: workOrderId,
      },
    },
    {
      client_action_id: "cyc-answer-signature",
      type: "checklist.item_answer",
      local_created_at: "2026-07-31T12:01:00.000Z",
      payload: {
        local_run_id: localRunId,
        component_id: componentId,
        value: "data:image/png;base64,DRIVER-SIGNATURE",
        metadata: { field: "driver_signature" },
      },
    },
    {
      client_action_id: "cyc-marker",
      type: "checklist_marker.create",
      local_created_at: "2026-07-31T12:02:00.000Z",
      payload: {
        local_run_id: localRunId,
        local_marker_id: "local-marker-1",
        field_id: componentId,
        type: "scratch",
        position_label: "Porta dianteira esquerda",
      },
    },
    // A foto da avaria é anexada com a vistoria ABERTA (é assim no campo: fotografa junto com a marcação).
    // Anexar DEPOIS da conclusão não é mais "aceito com upload pendente" — a vistoria assinada não recebe
    // binário, e prometer o endpoint seria mandar o app subir uma foto que o multipart recusa (ver o teste da
    // foto tardia).
    {
      client_action_id: "cyc-attachment",
      type: "checklist_attachment.attach",
      local_created_at: "2026-07-31T12:02:30.000Z",
      payload: {
        local_run_id: localRunId,
        local_att_id: "local-att-1",
        field_id: componentId,
        file_name: "avaria.jpg",
        mime_type: "image/jpeg",
        size_bytes: 245000,
        checksum: "abc123",
      },
    },
    {
      client_action_id: "cyc-divergence",
      type: "checklist_divergence.create",
      local_created_at: "2026-07-31T12:03:00.000Z",
      payload: {
        local_run_id: localRunId,
        component_id: componentId,
        observation: "Avaria não constava na coleta.",
      },
    },
    {
      client_action_id: "cyc-acknowledgement",
      type: "checklist_acknowledgement.create",
      local_created_at: "2026-07-31T12:04:00.000Z",
      payload: {
        local_run_id: localRunId,
        message: "Motorista ciente da avaria registrada.",
      },
    },
    {
      client_action_id: "cyc-complete",
      type: "checklist_run.complete",
      local_created_at: "2026-07-31T12:06:00.000Z",
      payload: {
        local_run_id: localRunId,
        has_divergence: true,
        observation: "Concluído com avaria.",
      },
    },
  ];
}

// Stub do cliente Prisma para a reabertura: nenhum banco envolvido, só a capacidade de FALHAR num ponto
// escolhido do método. É o que permite provar que cada linha está coberta — a suíte com repositório em memória
// nunca exercita o caminho onde o erro cru do Prisma nasce.
const REOPEN_STUB_TENANT_ID = "11111111-1111-4111-8111-111111111111";
const REOPEN_STUB_RUN_ID = "22222222-2222-4222-8222-222222222222";
const REOPEN_STUB_ACTOR_ID = "33333333-3333-4333-8333-333333333333";
const REOPEN_STUB_INPUT = {
  tenantId: REOPEN_STUB_TENANT_ID,
  runId: REOPEN_STUB_RUN_ID,
  actorUserId: REOPEN_STUB_ACTOR_ID,
  reason: "Cliente contestou a avaria registrada.",
};

function buildReopenPrismaStub(options: {
  readonly at?: "lock" | "get_run" | "template" | "create" | "copy_answers" | "copy_markers";
  readonly error?: unknown;
  readonly lockedStatus?: string;
  readonly templateStatus?: string;
}) {
  const now = new Date("2026-08-01T10:00:00.000Z");
  const status = options.lockedStatus ?? "completed";
  const failAt = (point: string): void => {
    if (options.at === point) {
      throw options.error;
    }
  };

  const runRecord = {
    id: REOPEN_STUB_RUN_ID,
    tenant_id: REOPEN_STUB_TENANT_ID,
    template_id: "44444444-4444-4444-8444-444444444444",
    template_version: 3,
    related_entity_type: "work_order",
    related_entity_id: "55555555-5555-4555-8555-555555555555",
    client_run_key: null,
    reopened_from_run_id: null,
    reopen_reason: null,
    status,
    started_by: REOPEN_STUB_ACTOR_ID,
    completed_by: REOPEN_STUB_ACTOR_ID,
    started_at: now,
    completed_at: now,
    created_at: now,
    updated_at: now,
  };

  return {
    // As duas travas da reabertura (modelo e depois execução) se distinguem pela tabela, não pela ordem.
    $queryRaw: async (sql: TemplateStringsArray) => {
      if (sql.join("?").includes("FROM checklist_runs")) {
        failAt("lock");
        return [{ status }];
      }
      failAt("template");
      return [{
        id: runRecord.template_id,
        version: runRecord.template_version,
        status: options.templateStatus ?? "published",
      }];
    },
    checklistTemplate: {
      findFirst: async () => {
        failAt("template");
        return { status: options.templateStatus ?? "published" };
      },
    },
    checklistRun: {
      findFirst: async () => {
        failAt("get_run");
        return {
          ...runRecord,
          answers: [
            {
              id: "66666666-6666-4666-8666-666666666666",
              tenant_id: REOPEN_STUB_TENANT_ID,
              run_id: REOPEN_STUB_RUN_ID,
              component_id: "77777777-7777-4777-8777-777777777777",
              value: "Sem avarias na coleta.",
              metadata: {},
              created_at: now,
              updated_at: now,
            },
          ],
          markers: [
            {
              id: "88888888-8888-4888-8888-888888888888",
              tenant_id: REOPEN_STUB_TENANT_ID,
              run_id: REOPEN_STUB_RUN_ID,
              component_id: "77777777-7777-4777-8777-777777777777",
              x: 12,
              y: 34,
              marker_type: "scratch",
              description: "Porta dianteira esquerda",
              metadata: {},
              created_by: REOPEN_STUB_ACTOR_ID,
              created_at: now,
            },
          ],
          attachments: [],
          acknowledgements: [],
        };
      },
      create: async () => {
        failAt("create");
        return {
          ...runRecord,
          id: "99999999-9999-4999-8999-999999999999",
          reopened_from_run_id: REOPEN_STUB_RUN_ID,
          reopen_reason: REOPEN_STUB_INPUT.reason,
          status: "in_progress",
          completed_by: null,
          completed_at: null,
        };
      },
    },
    checklistRunAnswer: {
      createMany: async () => {
        failAt("copy_answers");
        return { count: 1 };
      },
    },
    checklistMarker: {
      createMany: async () => {
        failAt("copy_markers");
        return { count: 1 };
      },
    },
  };
}

function seedCoreSaas(service: CoreSaasRegistry): SeedData {
  const tenantA = service.createTenant({
    name: "Mobile Tenant A",
    modules: [
      "dashboard",
      "mobile",
      "work_orders",
      "tenant_checklist",
      "expense_management",
      "inventory",
      "notifications",
      "field_operations",
    ],
  });
  const tenantB = service.createTenant({
    name: "Mobile Tenant B",
    modules: ["dashboard", "mobile"],
  });
  const adminA = service.createUser({
    tenantId: tenantA.id,
    name: "Mobile Admin",
    email: "mobile-admin@example.com",
    roles: ["tenant_admin"],
  });
  const adminB = service.createUser({
    tenantId: tenantB.id,
    name: "Mobile Admin B",
    email: "mobile-admin-b@example.com",
    roles: ["tenant_admin"],
  });

  return { tenantA, tenantB, adminA, adminB };
}

function authHeaders(
  tenant: Tenant,
  user: User,
  role: string,
): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: Record<string, unknown>;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

async function requestMultipart(
  baseUrl: string,
  routePath: string,
  options: {
    readonly headers?: Record<string, string>;
    readonly fields: Record<string, string>;
    readonly files: readonly {
      readonly fieldName: string;
      readonly fileName: string;
      readonly contentType: string;
      readonly bytes: Buffer;
    }[];
  },
) {
  const form = new FormData();

  for (const [key, value] of Object.entries(options.fields)) {
    form.append(key, value);
  }

  for (const file of options.files) {
    form.append(file.fieldName, new Blob([file.bytes], { type: file.contentType }), file.fileName);
  }

  const response = await fetch(`${baseUrl}${routePath}`, {
    method: "POST",
    headers: options.headers,
    body: form,
  });
  const text = await response.text();

  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}

function assertNoStackTrace(body: unknown): void {
  const serialized = JSON.stringify(body);

  assert.equal(serialized.includes("stack"), false);
  assert.equal(serialized.includes("node_modules"), false);
  assert.equal(serialized.includes("at "), false);
}

function findCatalogEndpoint(
  body: { readonly data: { readonly catalogs: { readonly endpoints: { readonly items: readonly Array<{ readonly key: string; readonly status: string }> } } } },
  key: string,
) {
  const endpoint = body.data.catalogs.endpoints.items.find((item) => item.key === key);

  assert.notEqual(endpoint, undefined);

  return endpoint as { readonly key: string; readonly status: string };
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

// ── B-LEG-M10-03b · pré-entrada pelo app do guincho (T-03A-10 e T-03A-12) ─────────────────────────────
// Rota e produto REAIS (`createMobileRouter` + `WorkOrderService` em memória) com o resolvedor persistente
// INJETADO (mesmo padrão de `navigation-menu-jwt-boundaries.test.ts`). `mobile:tow:intake` é catalog-only
// (nenhum papel deriva a chave), então a única maneira dele alcançar o ator é por este resolver — mede o gate POR AÇÃO (G-1),
// nunca o header `x-permissions` (que o tenant-context intersecta com os papéis e apaga a chave).

type TowIntakeApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly createOpenWorkOrder: () => Promise<string>;
  readonly createWorkOrderInProgress: () => Promise<string>;
};

type TowIntakePerItem = {
  readonly status: number;
  readonly body: {
    readonly data: {
      readonly summary: {
        readonly received: number;
        readonly accepted: number;
        readonly rejected: number;
      };
      readonly accepted: readonly Array<{
        readonly client_action_id: string;
        readonly type: string;
        readonly status: string;
        readonly work_order_id: string;
        readonly server_state: Record<string, unknown>;
      }>;
      readonly rejected: readonly Array<{
        readonly client_action_id: string;
        readonly status: string;
        readonly error: { readonly code: string; readonly reason: string; readonly message: string };
      }>;
    };
  };
};

function intakeResolver(authorization: {
  readonly role: Role;
  readonly permissions: readonly Permission[];
}): PersistentAuthorizationResolver {
  return async () => ({
    roles: [authorization.role],
    permissions: [...authorization.permissions],
    source: "persistent_rbac",
  });
}

async function withMobileTowIntakeApi(
  resolveAuthorization: PersistentAuthorizationResolver,
  callback: (context: TowIntakeApiContext) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";

  resetMobileWorkOrderSyncRuntimeForTests();
  resetWorkOrderRuntimeForTests();

  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(registry);
  const adapter = new MemoryCoreSaasAdapter(registry);

  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1",
    attachAuthenticatedActor(),
    createMobileRouter(adapter, { resolveAuthorization }),
  );
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  const service = createMemoryWorkOrderService();
  const repo = getMemoryWorkOrderRepositoryForTests();
  const gestao = {
    tenantId: seed.tenantA.id,
    userId: seed.adminA.id,
    roles: ["manager"],
    permissions: resolvePermissionsForRoles(["manager"]),
    explicitPermissions: true,
  };

  const createOpenWorkOrder = async (): Promise<string> => {
    const os = await service.create(gestao as never, { service_details: { is_vehicle: false }, title: "Reboque pré-entrada mobile" });
    return os.id;
  };

  const createWorkOrderInProgress = async (): Promise<string> => {
    const os = await service.create(gestao as never, { service_details: { is_vehicle: false }, title: "Reboque pré-entrada mobile" });
    let from = os.status;
    for (const status of ["assigned", "accepted", "on_route", "on_site", "in_progress"] as const) {
      const atual = await repo.findById(seed.tenantA.id, os.id);
      assert.ok(atual);
      const feito = await repo.changeStatus({
        tenantId: seed.tenantA.id,
        workOrderId: os.id,
        status,
        expectedStatus: from,
        actorUserId: seed.adminA.id,
        message: "preparo do teste de pré-entrada",
        ...(status === "on_site"
          ? { checkin: verifyCheckin(gestao as never, atual, null, {}, "http_status_route") }
          : {}),
      } as never);
      assert.ok(feito, `o arnês levou a OS a ${status}`);
      from = status;
    }
    return os.id;
  };

  try {
    await callback({ baseUrl, seed, createOpenWorkOrder, createWorkOrderInProgress });
  } finally {
    await closeServer(server);
  }
}

async function postWorkOrderActions(
  baseUrl: string,
  seed: SeedData,
  actions: readonly Record<string, unknown>[],
  role: string,
): Promise<TowIntakePerItem> {
  const token = await signAccessToken({
    user_id: seed.adminA.id,
    tenant_id: seed.tenantA.id,
    email: `${role}-tow@example.com`,
    roles: [role],
  });

  const response = await fetch(`${baseUrl}/api/v1/mobile/sync/work-order-actions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ client_batch_id: randomUUID(), actions }),
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

function towIntakeAction(workOrderId: string, clientActionId: string): Record<string, unknown> {
  return {
    client_action_id: clientActionId,
    type: "work_order.tow_complete_with_intake",
    payload: {
      work_order_id: workOrderId,
      version: "tow_intake_v1",
      drv_number: "DRV-1024",
      vehicle: { plate: "BRA2E19", brand: "Scania", model: "P360", color: "branco" },
      driver: { name: "Guincheiro Teste", document: "11122233344", phone: "11999998888" },
      owner: { name: "Proprietário Teste", document: "55566677788", phone: "11977776666" },
      call: { origin: "Rodovia A", destination: "Pátio Central" },
    },
  };
}

function statusChangeAction(
  workOrderId: string,
  clientActionId: string,
  status: string,
): Record<string, unknown> {
  return {
    client_action_id: clientActionId,
    type: "work_order.status_change",
    payload: { work_order_id: workOrderId, status },
  };
}

test("T-03A-10A: pré-entrada aceita com as duas chaves do guincho e grava serviceDetails.tow_intake_v1", async () => {
  await withMobileTowIntakeApi(
    intakeResolver({
      role: "operator",
      permissions: ["work_orders:status", "mobile:tow:access", "mobile:tow:intake"],
    }),
    async ({ seed, baseUrl, createWorkOrderInProgress }) => {
      const workOrderId = await createWorkOrderInProgress();
      const clientActionId = randomUUID();
      const response = await postWorkOrderActions(
        baseUrl,
        seed,
        [towIntakeAction(workOrderId, clientActionId)],
        "operator",
      );

      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.data.summary.received, 1);
      assert.equal(response.body.data.summary.accepted, 1);
      assert.equal(response.body.data.summary.rejected, 0);
      assert.equal(response.body.data.accepted[0].status, "accepted");
      assert.equal(response.body.data.accepted[0].type, "work_order.tow_complete_with_intake");
      assert.equal(response.body.data.accepted[0].work_order_id, workOrderId);

      const repo = getMemoryWorkOrderRepositoryForTests();
      const saved = await repo.findById(seed.tenantA.id, workOrderId);
      assert.ok(saved);
      assert.equal(saved.status, "completed");
      const stored = saved.serviceDetails?.tow_intake_v1 as
        | undefined
        | {
            readonly source: string;
            readonly client_action_id: string;
            readonly drv_number: string;
            readonly vehicle: { readonly plate: string };
          };
      assert.ok(stored);
      assert.equal(stored.source, "mobile_sync");
      assert.equal(stored.client_action_id, clientActionId);
      assert.equal(stored.drv_number, "DRV-1024");
      assert.equal(stored.vehicle.plate, "BRA2E19");

      assertNoStackTrace(response.body);
    },
  );
});

test("T-03A-10B: sem a liberação nominal a pré-entrada é recusada por item e não grava", async () => {
  await withMobileTowIntakeApi(
    intakeResolver({
      role: "operator",
      permissions: ["work_orders:status", "mobile:tow:access"],
    }),
    async ({ seed, baseUrl, createWorkOrderInProgress }) => {
      const workOrderId = await createWorkOrderInProgress();
      const response = await postWorkOrderActions(
        baseUrl,
        seed,
        [towIntakeAction(workOrderId, randomUUID())],
        "operator",
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.data.summary.received, 1);
      assert.equal(response.body.data.summary.accepted, 0);
      assert.equal(response.body.data.summary.rejected, 1);
      assert.equal(response.body.data.rejected[0].status, "rejected");
      assert.equal(response.body.data.rejected[0].error.code, "FORBIDDEN");
      assert.equal(response.body.data.rejected[0].error.reason, "mobile_tow_intake_required");

      const repo = getMemoryWorkOrderRepositoryForTests();
      const saved = await repo.findById(seed.tenantA.id, workOrderId);
      assert.ok(saved);
      assert.equal(saved.status, "in_progress");
      assert.equal(saved.serviceDetails?.tow_intake_v1, undefined);

      assertNoStackTrace(response.body);
    },
  );
});

test("T-03A-10C: sem o canal do guincho a pré-entrada é recusada por item e não grava", async () => {
  await withMobileTowIntakeApi(
    intakeResolver({
      role: "operator",
      permissions: ["work_orders:status"],
    }),
    async ({ seed, baseUrl, createWorkOrderInProgress }) => {
      const workOrderId = await createWorkOrderInProgress();
      const response = await postWorkOrderActions(
        baseUrl,
        seed,
        [towIntakeAction(workOrderId, randomUUID())],
        "operator",
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.data.summary.received, 1);
      assert.equal(response.body.data.summary.accepted, 0);
      assert.equal(response.body.data.summary.rejected, 1);
      assert.equal(response.body.data.rejected[0].status, "rejected");
      assert.equal(response.body.data.rejected[0].error.code, "FORBIDDEN");
      assert.equal(response.body.data.rejected[0].error.reason, "mobile_tow_access_required");

      const repo = getMemoryWorkOrderRepositoryForTests();
      const saved = await repo.findById(seed.tenantA.id, workOrderId);
      assert.ok(saved);
      assert.equal(saved.status, "in_progress");
      assert.equal(saved.serviceDetails?.tow_intake_v1, undefined);

      assertNoStackTrace(response.body);
    },
  );
});

test("T-03A-12A: ação de status sem as chaves do guincho continua aceita (a guarda é da ação, não da rota)", async () => {
  await withMobileTowIntakeApi(
    intakeResolver({ role: "operator", permissions: ["work_orders:status"] }),
    async ({ seed, baseUrl, createOpenWorkOrder }) => {
      const workOrderId = await createOpenWorkOrder();
      const response = await postWorkOrderActions(
        baseUrl,
        seed,
        [statusChangeAction(workOrderId, randomUUID(), "assigned")],
        "operator",
      );

      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.data.summary.received, 1);
      assert.equal(response.body.data.summary.accepted, 1);
      assert.equal(response.body.data.summary.rejected, 0);
      assert.equal(response.body.data.accepted[0].status, "accepted");
      assert.equal(response.body.data.accepted[0].type, "work_order.status_change");

      const repo = getMemoryWorkOrderRepositoryForTests();
      const saved = await repo.findById(seed.tenantA.id, workOrderId);
      assert.ok(saved);
      assert.equal(saved.status, "assigned");

      assertNoStackTrace(response.body);
    },
  );
});

test("T-03A-12B: manager, operador e despachante de campo concluem ação autorizada sem as chaves do guincho", async () => {
  for (const role of ["manager", "operator", "field_dispatcher"] as const) {
    await withMobileTowIntakeApi(
      intakeResolver({ role, permissions: resolvePermissionsForRoles([role]) }),
      async ({ seed, baseUrl, createOpenWorkOrder }) => {
        const workOrderId = await createOpenWorkOrder();
        const response = await postWorkOrderActions(
          baseUrl,
          seed,
          [statusChangeAction(workOrderId, randomUUID(), "assigned")],
          role,
        );

        assert.equal(response.status, 200, `${role}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.data.summary.accepted, 1, `${role}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.data.summary.rejected, 0, `${role}: ${JSON.stringify(response.body)}`);

        const repo = getMemoryWorkOrderRepositoryForTests();
        const saved = await repo.findById(seed.tenantA.id, workOrderId);
        assert.ok(saved);
        assert.equal(saved.status, "assigned");
      },
    );
  }
});

test("T-03A-12C: lote misto aceita a ação autorizada e recusa a pré-entrada não autorizada, por item", async () => {
  await withMobileTowIntakeApi(
    intakeResolver({
      role: "operator",
      permissions: ["work_orders:status"],
    }),
    async ({ seed, baseUrl, createOpenWorkOrder, createWorkOrderInProgress }) => {
      const authorizedId = await createOpenWorkOrder();
      const unauthorizedId = await createWorkOrderInProgress();

      const response = await postWorkOrderActions(
        baseUrl,
        seed,
        [
          statusChangeAction(authorizedId, randomUUID(), "assigned"),
          towIntakeAction(unauthorizedId, randomUUID()),
        ],
        "operator",
      );

      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.data.summary.received, 2);
      assert.equal(response.body.data.summary.accepted, 1);
      assert.equal(response.body.data.summary.rejected, 1);
      assert.equal(response.body.data.accepted[0].type, "work_order.status_change");
      assert.equal(response.body.data.rejected[0].type, "work_order.tow_complete_with_intake");
      assert.equal(response.body.data.rejected[0].error.reason, "mobile_tow_access_required");

      const repo = getMemoryWorkOrderRepositoryForTests();
      const authorized = await repo.findById(seed.tenantA.id, authorizedId);
      assert.ok(authorized);
      assert.equal(authorized.status, "assigned");

      const unauthorized = await repo.findById(seed.tenantA.id, unauthorizedId);
      assert.ok(unauthorized);
      assert.equal(unauthorized.status, "in_progress");
      assert.equal(unauthorized.serviceDetails?.tow_intake_v1, undefined);

      assertNoStackTrace(response.body);
    },
  );
});
