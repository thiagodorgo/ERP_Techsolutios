// Saída do veículo no pátio: quem abre a vistoria de saída.
// D-DONO-1812-PERMISSOES-LEGADO (decisoes-dono.md:1997-2000): o perfil antigo nasce com o que fazia e o
// administrador da organização cobre o papel ausente. O guincheiro não abria a saída e segue sem a chave.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { createMemoryChecklistService, resetChecklistRuntimeForTests } from "../src/modules/checklists/checklist.service.js";
import { DEFAULT_ROLES, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  getMemoryImpoundChecklistLinkRepositoryForTests,
  resetImpoundChecklistLinkRuntimeForTests,
} from "../src/modules/impound/impound.checklist-link.service.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const EXIT = "impound:yard_exit_checklist_execute";
const HOLDERS = ["legacy_yard_operator", "legacy_yard_supervisor", "tenant_admin"];

test("a permissão da saída fica com operador, supervisor e administrador da organização", () => {
  assert.deepEqual(DEFAULT_ROLES.filter((role) => ROLE_PERMISSIONS[role].includes(EXIT)).sort(), HOLDERS);
});

test("supervisor e administrador da organização abrem a saída com as permissões do próprio perfil; guincheiro não", async (t) => {
  for (const [role, status] of [
    ["tenant_admin", 201], ["legacy_yard_supervisor", 201], ["field_technician", 403],
  ] as const) {
    resetImpoundChecklistLinkRuntimeForTests();
    resetChecklistRuntimeForTests();
    const tenantId = randomUUID();
    const setup = {
      tenantId, userId: randomUUID(), roles: ["manager"] as const,
      permissions: ["impound:read", "impound:yard_checklist_create", "checklist_runs:read"] as const,
    };
    const checklists = createMemoryChecklistService();
    const links = getMemoryImpoundChecklistLinkRepositoryForTests();
    const draft = await checklists.createTemplate(setup, {
      name: "Vistoria", type: "custom", schema: { vehicleInspectionType: "CAR" },
      components: [{ componentKey: "estado", type: "single_choice", label: "Estado", required: false,
        config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} }],
    });
    const template = await checklists.publishTemplate(setup, draft.id, undefined, regraSemEfeito());
    const processId = randomUUID();
    links.registerYardProcessForTests(tenantId, processId, "CAR", { hasServiceOrder: false });
    links.registerYardTemplateForTests(tenantId, "CAR", "custody_exit", template.id);
    links.registerYardExitRecipientForTests(tenantId, processId, randomUUID(), {
      releaseId: randomUUID(), releaseCreatedAt: new Date(0),
    });
    const app = express();
    app.use(express.json(), attachAuthenticatedActor(), createImpoundRouter());
    const server = app.listen(0, "127.0.0.1");
    t.after(() => closeServer(server));
    const response = await fetch(`${await getBaseUrl(server)}/impound-processes/${processId}/yard-exit-checklist`, {
      method: "POST",
      headers: { "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": role },
    });
    assert.equal(response.status, status, `${role}: ${await response.text()}`);
  }
});
