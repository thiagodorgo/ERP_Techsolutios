import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { createLegacyImportRunRouter } from "../src/modules/legacy-import/legacy-import-run.routes.js";

const sessionTenantId = "5d6df2ab-a958-42a4-95ee-2184382669b2";
const userId = "247b8786-ed50-4857-b6b7-191e91a6959c";
const platformKey = "platform:legacy-import:run";
const organizationKey = "legacy_import:run";

const validBody = { targetYardLegacyId: " ００７ ", dryRun: false, tables: ["patios"] };
const expectedBody = { ...validBody, targetYardLegacyId: "7" };
const invalidBodies: readonly [string, unknown, string][] = [
  ["corpo não é objeto", [], "legacy_import_run_body_invalid"],
  ["alvo ausente", { dryRun: false }, "legacy_import_yard_target_invalid"],
  ["alvo inválido", { ...validBody, targetYardLegacyId: "7.0" }, "legacy_import_yard_target_invalid"],
  ["número que perde precisão", { ...validBody, targetYardLegacyId: Number.MAX_SAFE_INTEGER + 1 }, "legacy_import_yard_target_invalid"],
  ["dryRun não é booleano", { ...validBody, dryRun: "false" }, "legacy_import_dry_run_invalid"],
  ["dryRun ausente", { targetYardLegacyId: 7 }, "legacy_import_dry_run_invalid"],
  ["tabelas repetidas", { ...validBody, tables: ["patios", "patios"] }, "legacy_import_tables_invalid"],
  ["tabelas com tipo inválido", { ...validBody, tables: [7] }, "legacy_import_tables_invalid"],
  ...["tenantId", "actorUserId", "rows", "manifest", "sourceOrganizationMap", "path"].map(
    (field): [string, unknown, string] => [
      `campo fora do contrato: ${field}`, { ...validBody, [field]: "entrada" }, "legacy_import_run_body_invalid",
    ],
  ),
];

const cases: readonly {
  name: string;
  roles: readonly Role[];
  permissions: readonly Permission[];
  status: number;
  authenticated?: boolean;
  tenantId?: string;
  requestBody?: unknown;
  expectedBody?: unknown;
  reason?: string;
}[] = [
  { name: "administrador da plataforma com a chave de plataforma", roles: ["platform_admin"], permissions: [platformKey], status: 200 },
  { name: "sessão do plano de controle da plataforma", roles: ["platform_admin"], permissions: [platformKey], status: 200, tenantId: "platform" },
  { name: "administrador da organização com a chave organizacional", roles: ["tenant_admin"], permissions: [organizationKey], status: 200 },
  { name: "administrador da plataforma sem a chave de plataforma", roles: ["platform_admin"], permissions: [organizationKey], status: 403 },
  { name: "administrador da organização sem a chave organizacional", roles: ["tenant_admin"], permissions: [platformKey], status: 403 },
  { name: "super_admin com a chave de plataforma, sem o papel exigido", roles: ["super_admin"], permissions: [platformKey], status: 403 },
  { name: "gestor com a chave organizacional, sem o papel exigido", roles: ["manager"], permissions: [organizationKey], status: 403 },
  { name: "ator sem papéis com as duas chaves", roles: [], permissions: [platformKey, organizationKey], status: 403 },
  { name: "os dois papéis com apenas a chave organizacional", roles: ["platform_admin", "tenant_admin"], permissions: [organizationKey], status: 200 },
  { name: "cabeçalhos de organização e papel sem sessão autenticada", roles: ["tenant_admin"], permissions: [organizationKey], status: 403, authenticated: false, requestBody: { dryRun: false } },
  {
    name: "prévia sem tabelas e identificador textual acima da precisão numérica",
    roles: ["tenant_admin"], permissions: [organizationKey], status: 200,
    requestBody: { targetYardLegacyId: "9007199254740993", dryRun: true },
    expectedBody: { targetYardLegacyId: "9007199254740993", dryRun: true },
  },
  ...invalidBodies.map(([name, requestBody, reason]) => ({
    name, requestBody, reason, roles: ["tenant_admin"] as const, permissions: [organizationKey] as const, status: 400,
  })),
];

for (const scenario of cases) {
  test(`T-20 HTTP: ${scenario.name}`, async (t) => {
    const tenantId = scenario.tenantId ?? sessionTenantId;
    const calls: { tenantId: string; userId: string; body: unknown }[] = [];
    const authorizationLookups: { tenantId: string; userId: string }[] = [];
    const app = express();
    app.use(express.json());
    const router = createLegacyImportRunRouter((actor, body, response) => {
      calls.push({ tenantId: actor.tenantId, userId: actor.userId, body });
      response.sendStatus(200);
    }, {
      resolveAuthorization: async (input) => {
        authorizationLookups.push(input);
        return { roles: scenario.roles, permissions: scenario.permissions, source: "persistent_rbac" };
      },
    });
    app.use("/api/v1", attachAuthenticatedActor(), router);

    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }));
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-tenant-id": "identificador-da-entrada",
      "x-user-id": userId,
      "x-role": "tenant_admin",
      "x-permissions": organizationKey,
    };
    if (scenario.authenticated !== false) {
      const token = await signAccessToken({
        user_id: userId,
        tenant_id: tenantId,
        email: "fixture@example.invalid",
        roles: [...scenario.roles],
      });
      headers.authorization = `Bearer ${token}`;
    }

    const response = await fetch(`http://127.0.0.1:${port}/api/v1/legacy-import/run`, {
      method: "POST",
      headers,
      body: JSON.stringify(scenario.requestBody ?? validBody),
    });
    const responseText = await response.text();

    assert.deepEqual(
      { status: response.status, calls },
      {
        status: scenario.status,
        calls: scenario.status === 200 ? [{ tenantId, userId, body: scenario.expectedBody ?? expectedBody }] : [],
      },
    );
    if (scenario.reason) assert.equal(JSON.parse(responseText).error.reason, scenario.reason);
    assert.deepEqual(
      authorizationLookups,
      scenario.authenticated !== false && tenantId !== "platform" ? [{ tenantId, userId }] : [],
    );
  });
}
