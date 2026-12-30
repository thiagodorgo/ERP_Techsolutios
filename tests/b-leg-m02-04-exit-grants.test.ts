// Saída do veículo no pátio: quem abre a vistoria de saída.
// D-DONO-1812-PERMISSOES-LEGADO (decisoes-dono.md:1997-2000): o perfil antigo nasce com o que fazia e o
// administrador da organização cobre o papel ausente. O guincheiro não abria a saída e segue sem a chave.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import express from "express";
import { Client } from "pg";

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
const readMigration = (name: string): string =>
  readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MIGRATION = "20270116140000_grant_yard_exit_checklist_admin_supervisor";
const connectionString = process.env.DATABASE_URL?.trim();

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

test("as migrações concedem a saída exatamente aos perfis do catálogo", () => {
  const sql = readMigration(MIGRATION);
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
  const executable = sql.replace(/^\s*--[^\n]*$/gm, "");
  const list = executable.match(/r\.tenant_id IS NULL\s+AND r\.key IN \(([^)]*)\)/);
  assert.ok(list, "só papéis globais, enumerados");
  assert.match(executable, new RegExp(`AND p\\.key = '${EXIT}'`));
  assert.match(executable, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  const granted = [...list[1]!.matchAll(/'([^']+)'/g)].map(([, role]) => role);
  assert.match(readMigration("20270114020000_grant_yard_exit_checklist_web"), /r\.key = 'legacy_yard_operator'/);
  assert.deepEqual([...granted, "legacy_yard_operator"].sort(), HOLDERS);
});

test("(-db) a migração grava os dois perfis globais, não toca papel próprio e pode repetir", {
  skip: connectionString ? false : "DATABASE_URL do PostgreSQL de teste é necessária",
}, async () => {
  const db = new Client({ connectionString, statement_timeout: 15_000 });
  await db.connect();
  try {
    // Tabelas temporárias da sessão: a migração real roda sem tocar o catálogo compartilhado.
    await db.query(`
      SET search_path TO pg_temp;
      CREATE TEMP TABLE roles (LIKE public.roles INCLUDING ALL);
      CREATE TEMP TABLE permissions (LIKE public.permissions INCLUDING ALL);
      CREATE TEMP TABLE role_permissions (LIKE public.role_permissions INCLUDING ALL);
    `);
    await db.query(`
      INSERT INTO roles (key, name, scope)
      SELECT key, key, 'tenant' FROM unnest($1::text[]) AS seed(key)
    `, [[...DEFAULT_ROLES]]);
    await db.query("INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'tenant_admin', 'Próprio', 'tenant')", [randomUUID()]);
    const read = async () => (await db.query(`
      SELECT r.key AS role, r.tenant_id AS "tenantId", p.key AS permission
      FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      ORDER BY r.key COLLATE "C"
    `)).rows;
    const expected = HOLDERS.map((role) => ({ role, tenantId: null, permission: EXIT }));
    await db.query(readMigration("20270114020000_grant_yard_exit_checklist_web"));
    for (let run = 0; run < 2; run += 1) {
      await db.query(readMigration(MIGRATION));
      assert.deepEqual(await read(), expected);
    }
  } finally {
    await db.end();
  }
});
