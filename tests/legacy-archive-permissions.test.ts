import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { FakeLegacyArchiveRepository, TENANT_A, USER_FINANCE, memoryApprovalService } from "./legacy-archive-test-support.js";

test("B-LEG-M14-03 P1: matriz ativa coincide com a decisão do dono", () => {
  assert.ok(ROLE_PERMISSIONS.manager.includes("legacy_archive:read_financial"));
  assert.ok(ROLE_PERMISSIONS.operator.includes("legacy_archive:read_yard"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("legacy_archive:export"));
  assert.ok(ROLE_PERMISSIONS.auditor.includes("legacy_archive:read_people"));
  assert.equal(ROLE_PERMISSIONS.inventory.includes("legacy_archive:read" as never), false);
  assert.equal(ROLE_PERMISSIONS.field_technician.includes("legacy_archive:read" as never), false);
  assert.equal(ROLE_PERMISSIONS.support.includes("legacy_archive:read" as never), false);
});

test("B-LEG-M14-03 P2: identidade de plataforma é recusada antes do repositório", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["platform_admin"], permissions: ROLE_PERMISSIONS.platform_admin, explicitPermissions: false };
  await assert.rejects(
    service.list(actor, { screen: "yard", sourceTable: "status_veiculos", limit: 50 }),
    (error: unknown) => error instanceof LegacyArchiveError && error.reason === "platform_identity_forbidden",
  );
  assert.deepEqual(repository.calls, []);
});

test("B-LEG-M14-03 P3: fonte financeira exige chave financeira além da leitura geral", async () => {
  const service = new LegacyArchiveService(new FakeLegacyArchiveRepository(), async () => memoryApprovalService());
  const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["operator"], permissions: ROLE_PERMISSIONS.operator, explicitPermissions: false };
  await assert.rejects(
    service.list(actor, { screen: "yard", sourceTable: "conta_corrente", limit: 50 }),
    (error: unknown) => error instanceof LegacyArchiveError && error.reason === "financial_permission_required",
  );
});

test("B-LEG-M14-03 P3b: tabelas de dinheiro do pátio exigem chave financeira além da leitura geral", async () => {
  const service = new LegacyArchiveService(new FakeLegacyArchiveRepository(), async () => memoryApprovalService());
  const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["operator"], permissions: ROLE_PERMISSIONS.operator, explicitPermissions: false };
  for (const sourceTable of ["itens_planilha", "itens_planilha_setor_antiga"] as const) {
    await assert.rejects(
      service.list(actor, { screen: "yard", sourceTable, limit: 50 }),
      (error: unknown) => error instanceof LegacyArchiveError && error.reason === "financial_permission_required",
    );
  }
});

test("B-LEG-M05-05 T-14: quatro origens M05 negam leitura sem chave financeira antes de consultar", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor: AuthenticatedActor = {
    tenantId: TENANT_A, userId: USER_FINANCE, roles: ["manager"],
    permissions: ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_people"], explicitPermissions: true,
  };
  for (const sourceTable of ["patios", "patio_split", "itens_planilha_setor_split", "pessoas"] as const) {
    await assert.rejects(
      service.list(actor, { screen: sourceTable === "pessoas" ? "people" : "yard", sourceTable, limit: 50 }),
      (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 403 && error.reason === "financial_permission_required",
    );
  }
  assert.deepEqual(repository.calls, []);
});

test("B-LEG-M14-03 P4: portal da autoridade recusa 403 antes de qualquer serviço", async () => {
  const { createAuthorityPortalRouter } = await import("../src/modules/authority/authority-portal.routes.js");
  let resolved = false;
  const app = express();
  app.use("/portal/v1/authority", createAuthorityPortalRouter(
    async () => { resolved = true; throw new Error("não deveria resolver"); },
    async () => { resolved = true; throw new Error("não deveria resolver"); },
    async () => { resolved = true; throw new Error("não deveria resolver"); },
  ));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority/legacy-archive/records/example`);
    assert.equal(response.status, 403);
    assert.equal(resolved, false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
