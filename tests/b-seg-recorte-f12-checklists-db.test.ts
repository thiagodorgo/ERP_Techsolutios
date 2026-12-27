import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const databaseUrl = process.env.DATABASE_URL;
const checklistPermissions = [
  "checklist_runs:read", "checklist_runs:update", "checklist_runs:complete",
  "checklist_runs:reopen", "checklist_runs:acknowledge", "impound:yard_checklist_create",
  "impound:update",
] as const;

test("T-F12-DB — app Prisma, sessão JWT e portas da vistoria de custódia", {
  skip: databaseUrl ? false : "PostgreSQL de teste necessário",
}, async (t) => {
  const admin = createPrismaClient(databaseUrl!);
  t.after(() => admin.$disconnect());
  const role = await createEphemeralRole(admin, databaseUrl!, createPrismaClient);
  let server: Server | undefined;
  try {
    const tag = randomUUID();
    const one = async (sql: string, ...args: unknown[]) => {
      const [row] = await admin.$queryRawUnsafe<{ id: string }[]>(sql, ...args);
      return row!.id;
    };
    const tenant = await one(
      "INSERT INTO tenants (name,slug,modules) VALUES ($1,$1,ARRAY['patios','tenant_checklist']) RETURNING id::text",
      `f12-${tag}`,
    );
    const profile = await one(
      "INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,'Custódia','PUBLIC_AGREEMENT') RETURNING id::text",
      tenant,
    );
    const branch = await one(
      "INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,'Filial','F12') RETURNING id::text",
      tenant,
    );
    const template = await one(
      "INSERT INTO checklist_templates (tenant_id,name,type,status,schema) VALUES ($1::uuid,'Vistoria','custom','published','{}') RETURNING id::text",
      tenant,
    );
    const component = await one(
      "INSERT INTO checklist_template_components (tenant_id,template_id,component_key,type,label,order_index,config,validation_rules,visibility_rules) VALUES ($1::uuid,$2::uuid,'nota','observation','Nota',0,'{}','{}','{}') RETURNING id::text",
      tenant, template,
    );
    const seedYard = async (name: string) => {
      const yard = await one(
        "INSERT INTO yards (tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3,'Endereço de teste') RETURNING id::text",
        tenant, branch, name,
      );
      const process = await one(
        "INSERT INTO impound_processes (tenant_id,profile_id,yard_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at) VALUES ($1::uuid,$2::uuid,$3::uuid,'Autoridade',true,'Teste','ACTIVE_CUSTODY',now()) RETURNING id::text",
        tenant, profile, yard,
      );
      return { yard, process };
    };
    const a = await seedYard("Pátio A");
    const b = await seedYard("Pátio B");
    const permissionIds = await Promise.all(checklistPermissions.map(async key => (await ensurePermission(admin, key)).id));
    const seedRole = async (key: "manager" | "field_technician") => {
      const id = await one(
        "INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1::uuid,$2,$2,'TENANT') RETURNING id::text",
        tenant, key,
      );
      for (const permission of permissionIds) {
        await admin.$executeRaw`INSERT INTO role_permissions (role_id,permission_id) VALUES (${id}::uuid,${permission}::uuid)`;
      }
      return id;
    };
    const manager = await seedRole("manager");
    const technician = await seedRole("field_technician");
    const seedUser = async (userRole: string, yard: string | null) => {
      const email = `f12-${randomUUID()}@example.invalid`;
      const user = await one(
        "INSERT INTO users (tenant_id,name,email,status) VALUES ($1::uuid,'Pessoa de teste',$2,'active') RETURNING id::text",
        tenant, email,
      );
      await admin.$executeRaw`INSERT INTO user_role_assignments (tenant_id,user_id,role_id) VALUES (${tenant}::uuid,${user}::uuid,${userRole}::uuid)`;
      if (yard) {
        await admin.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES (${tenant}::uuid,${user}::uuid,'YARD',${yard}::uuid,${user}::uuid,${user}::uuid)`;
      } else {
        await admin.$executeRaw`INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES (${tenant}::uuid,${user}::uuid,'ORGANIZATION',${user}::uuid,${user}::uuid)`;
      }
      return { user, email };
    };
    const operator = await seedUser(manager, a.yard);
    const field = await seedUser(technician, a.yard);
    const organization = await seedUser(manager, null);

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ||= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ||= "15m";
    const [{ createApp }, { signAccessToken }, { createCoreSaasService }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/core-saas-runtime.js"),
    ]);
    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => server!.once("listening", resolve).once("error", reject));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

    const request = async (
      user: typeof operator,
      key: "manager" | "field_technician",
      method: string,
      path: string,
      body?: unknown,
    ) => {
      const token = await signAccessToken({ user_id: user.user, tenant_id: tenant, email: user.email, roles: [key] });
      const response = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const runPath = (run: string, suffix = "") => `/mobile/checklist-runs/${run}${suffix}`;
    const attachment = randomUUID();
    const reads = [
      { method: "GET", suffix: "/comparison", body: undefined },
      { method: "GET", suffix: `/attachments/${attachment}/download`, body: undefined },
    ];
    const writes = [
      { method: "PATCH", suffix: "", body: { answers: [{ componentId: component, value: "Ajuste" }] } },
      { method: "POST", suffix: "/attachments", body: { componentId: component, fileUrl: "https://example.invalid/avaria.jpg" } },
      { method: "POST", suffix: "/markers", body: { componentId: component, x: 0.4, y: 0.5, markerType: "risco" } },
      { method: "POST", suffix: "/complete", body: { hasDivergence: false } },
      { method: "POST", suffix: "/reopen", body: { reason: "Corrigir observação" } },
      { method: "POST", suffix: "/divergence", body: { componentId: component, observation: "Avaria", fileUrl: "https://example.invalid/avaria.jpg" } },
      { method: "POST", suffix: "/acknowledgement", body: { message: "Ciente" } },
    ];
    const snapshot = () => Promise.all([
      admin.checklistRun.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.checklistRunAnswer.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.checklistMarker.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.checklistAttachment.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.checklistAcknowledgement.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.impoundProcessChecklistLink.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.checklistReopenAction.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.cloudUsageEvent.findMany({ where: { tenant_id: tenant }, orderBy: { id: "asc" } }),
      admin.auditLog.findMany({ where: { tenant_id: tenant, entity: "checklist_run" }, orderBy: { id: "asc" } }),
    ]);

    // Alcance só por filial ou só por UOP (o processo carrega a dimensão; o pátio não é concedido).
    for (const column of ["branch_id", "uop_id"] as const) {
      await t.test(`alcance por ${column}`, async () => {
        const unit = await one(
          "INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$2) RETURNING id::text",
          tenant, `F12-${column}`,
        );
        await admin.$executeRawUnsafe(`UPDATE impound_processes SET ${column}=$1::uuid WHERE id=$2::uuid`, unit, a.process);
        const person = await seedUser(technician, null);
        await admin.$executeRaw`UPDATE user_access_scopes SET scope_type='BRANCH', branch_id=${unit}::uuid WHERE user_id=${person.user}::uuid`;
        const seedRun = (process: string) => one(
          "INSERT INTO checklist_runs (tenant_id,template_id,template_version,related_entity_type,related_entity_id,role,started_by) VALUES ($1::uuid,$2::uuid,1,'impound_process',$3,'custody_yard',$4::uuid) RETURNING id::text",
          tenant, template, process, person.user,
        );
        const own = await seedRun(a.process);
        const outside = await seedRun(b.process);
        const call = (run: string, gate: { method: string; suffix: string; body: unknown }) =>
          request(person, "field_technician", gate.method, runPath(run, gate.suffix), gate.body);
        const before = await snapshot();
        for (const gate of [...reads, ...writes]) {
          const denied = await call(outside, gate);
          assert.equal(denied.status, 404, `${gate.method} ${gate.suffix} ${JSON.stringify(denied.body)}`);
          assert.equal(denied.body.error.reason, "checklist_run_not_found");
        }
        assert.deepEqual(await snapshot(), before);
        const comparison = await call(own, reads[0]!);
        assert.equal(comparison.status, 200, JSON.stringify(comparison.body));
        for (const suffix of ["", "/markers", "/attachments", "/complete"]) {
          const gate = writes.find((entry) => entry.suffix === suffix)!;
          const allowed = await call(own, gate);
          assert.ok(allowed.status === 200 || allowed.status === 201, `${suffix} ${JSON.stringify(allowed.body)}`);
        }
      });
    }

    for (const phase of ["custody_yard", "custody_exit"] as const) {
      for (const [user, key] of [[operator, "manager"], [field, "field_technician"]] as const) {
        await t.test(`${phase} / ${key}`, async () => {
          const seedRun = (process: string) => one(
            "INSERT INTO checklist_runs (tenant_id,template_id,template_version,related_entity_type,related_entity_id,role,started_by) VALUES ($1::uuid,$2::uuid,1,'impound_process',$3,$4,$5::uuid) RETURNING id::text",
            tenant, template, process, phase, user.user,
          );
          const own = await seedRun(a.process);
          const outside = await seedRun(b.process);
          const missing = randomUUID();
          const clientActionId = randomUUID();
          await admin.checklistRunAnswer.create({
            data: { tenant_id: tenant, run_id: outside, component_id: component, value: "Original", metadata: { sync_client_action_id: clientActionId } },
          });
          const before = await snapshot();
          for (const gate of [...reads, ...writes]) {
            const denied = await request(user, key, gate.method, runPath(outside, gate.suffix), gate.body);
            const absent = await request(user, key, gate.method, runPath(missing, gate.suffix), gate.body);
            assert.equal(denied.status, 404, JSON.stringify(denied.body));
            assert.deepEqual(denied, absent, `${gate.method} ${gate.suffix}`);
            assert.equal(denied.body.error.reason, "checklist_run_not_found");
          }
          const sync = (runId: string) => request(user, key, "POST", "/mobile/sync/checklist-actions", {
            actions: [{
              client_action_id: clientActionId, type: "checklist.item_answer", local_created_at: new Date().toISOString(),
              payload: { run_id: runId, component_id: component, value: "Original" },
            }],
          });
          const denied = await sync(outside);
          const absent = await sync(missing);
          assert.equal(denied.status, 200);
          assert.equal(denied.body.data.rejected[0]?.error?.reason, "checklist_run_not_found");
          assert.deepEqual(denied.body.data.rejected[0].error, absent.body.data.rejected[0].error);
          const linkPath = `/impound-processes/${a.process}/link-checklist-run`;
          const linkDenied = await request(user, key, "POST", linkPath, { checklistRunId: outside });
          assert.equal(linkDenied.status, 404);
          assert.deepEqual(linkDenied, await request(user, key, "POST", linkPath, { checklistRunId: missing }));
          assert.deepEqual(await snapshot(), before);
          assert.equal((await request(user, key, "GET", runPath(own, "/comparison"))).status, 200);
          assert.equal((await request(organization, "manager", "GET", runPath(outside, "/comparison"))).status, 200);
          assert.equal((await request(user, key, "PATCH", runPath(own), writes[0]!.body)).status, 200);
        });
      }
    }
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await role.drop();
  }
});
