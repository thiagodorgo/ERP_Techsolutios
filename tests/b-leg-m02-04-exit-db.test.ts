import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import {
  ImpoundChecklistLinkService,
  yardSyncClientRunKey,
} from "../src/modules/impound/impound.checklist-link.service.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

if (!connectionString) {
  test("B-LEG-M02-04 exit DB requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {
  let admin: any;
  let runtime: any;
  let role: EphemeralRole;
  let checklistRepo: any;
  let linkRepo: any;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const { RlsPrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
    const { RlsPrismaImpoundChecklistLinkRepository } = await import("../src/modules/impound/impound.checklist-link-prisma.repository.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    checklistRepo = new RlsPrismaChecklistRepository(runtime);
    linkRepo = new RlsPrismaImpoundChecklistLinkRepository(runtime);
  });

  after(async () => {
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  test("T-08 comparação e ciência isolam três tenants e filial UOP sob RLS FORCE", async () => {
    const [a, b, c] = await Promise.all([seedYard(admin), seedYard(admin), seedYard(admin)]);
    const currentA = await checklistRepo.getCurrentYardExitRun({ tenantId: a.tenantId, processId: a.processId });
    assert.equal(currentA?.run.id, a.runId);
    assert.equal(await checklistRepo.getCurrentYardExitRun({ tenantId: a.tenantId, processId: b.processId }), null);
    assert.equal(await checklistRepo.getCurrentYardExitRun({ tenantId: b.tenantId, processId: c.processId }), null);

    const { withTenantRls } = await import("../src/database/rls.js");
    const visible = await withTenantRls(runtime, a.tenantId, (tx: any) => tx.$queryRaw`
      SELECT id FROM checklist_runs WHERE id IN (${a.runId}::uuid, ${b.runId}::uuid, ${c.runId}::uuid)
    `);
    assert.deepEqual(visible.map((row: any) => row.id), [a.runId]);
    const catalog = await admin.$queryRaw`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class WHERE relname IN ('checklist_runs','impound_process_checklist_links')
      ORDER BY relname
    `;
    assert.equal(catalog.length, 2);
    assert.ok(catalog.every((row: any) => row.relrowsecurity && row.relforcerowsecurity));
  });

  test("T-09 replay após restart é idempotente e falha entre run e link reverte ambos", async () => {
    const ctx = await seedYard(admin, false);
    const template = await checklistRepo.getTemplate(ctx.tenantId, ctx.templateId);
    assert.ok(template);
    const clientRunKey = `yard:${ctx.userId}:${randomUUID()}`;
    const create = () => checklistRepo.createRun({
      tenantId: ctx.tenantId,
      checklistId: ctx.templateId,
      relatedEntityType: "impound_process",
      relatedEntityId: ctx.processId,
      clientRunKey,
      answers: [],
      actorUserId: ctx.userId,
      role: "custody_exit",
      afterRunInserted: (run: any, _created: boolean, transaction: any) => linkRepo.createLinkInTransaction(transaction, {
        tenantId: ctx.tenantId,
        processId: ctx.processId,
        checklistRunId: run.id,
        linkSource: "AUTO",
        createdBy: ctx.userId,
      }),
    }, template);
    const first = await create();
    const replay = await create();
    assert.equal(first.run.id, replay.run.id);
    assert.equal(replay.created, false);

    const failingKey = `yard:${ctx.userId}:${randomUUID()}`;
    await assert.rejects(() => checklistRepo.createRun({
      tenantId: ctx.tenantId,
      checklistId: ctx.templateId,
      relatedEntityType: "impound_process",
      relatedEntityId: ctx.processId,
      clientRunKey: failingKey,
      answers: [],
      actorUserId: ctx.userId,
      role: "custody_exit",
      afterRunInserted: async (run: any, _created: boolean, transaction: any) => {
        await linkRepo.createLinkInTransaction(transaction, {
          tenantId: ctx.tenantId,
          processId: ctx.processId,
          checklistRunId: run.id,
          linkSource: "AUTO",
          createdBy: ctx.userId,
        });
        throw new Error("falha_injetada_depois_do_link");
      },
    }, template), /falha_injetada_depois_do_link/);
    const [counts] = await admin.$queryRaw`
      SELECT
        count(*) FILTER (WHERE cr.client_run_key = ${failingKey})::int AS runs,
        count(pcl.id)::int AS links
      FROM checklist_runs cr
      LEFT JOIN impound_process_checklist_links pcl
        ON pcl.tenant_id = cr.tenant_id AND pcl.checklist_run_id = cr.id
      WHERE cr.tenant_id = ${ctx.tenantId}::uuid AND cr.client_run_key = ${failingKey}
    `;
    assert.deepEqual(counts, { runs: 0, links: 0 });
  });

  test("M-09 falha do vínculo no sync reverte run + vínculo (caminho do SERVIÇO)", async () => {
    const ctx = await seedYardForSync(admin);
    const clientActionId = randomUUID();

    const { RlsPrismaImpoundChecklistLinkRepository } = await import("../src/modules/impound/impound.checklist-link-prisma.repository.js");
    const failingLinks = new RlsPrismaImpoundChecklistLinkRepository(runtime) as any;
    failingLinks.createLinkInTransaction = async () => {
      throw new Error("falha_injetada_link_no_sync");
    };
    failingLinks.createLink = async () => {
      throw new Error("falha_injetada_link_no_sync");
    };

    const service = new ImpoundChecklistLinkService(
      failingLinks,
      async () => new ChecklistService(checklistRepo),
    );

    const actor = {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      roles: ["manager"],
      permissions: ["impound:yard_checklist_create", "impound:yard_exit_checklist_execute", "checklist_runs:create"],
    };

    await assert.rejects(
      () => service.createYardChecklistRunFromSync(actor, {
        processId: ctx.processId,
        phase: "exit",
        clientActionId,
      }),
      /falha_injetada_link_no_sync/,
    );

    const runKey = yardSyncClientRunKey(ctx.userId, clientActionId);
    const [counts] = await admin.$queryRaw`
      SELECT
        count(*) FILTER (WHERE cr.client_run_key = ${runKey})::int AS runs,
        count(pcl.id)::int AS links
      FROM checklist_runs cr
      LEFT JOIN impound_process_checklist_links pcl
        ON pcl.tenant_id = cr.tenant_id AND pcl.checklist_run_id = cr.id
      WHERE cr.tenant_id = ${ctx.tenantId}::uuid
        AND cr.client_run_key = ${runKey}
    `;
    assert.deepEqual(counts, { runs: 0, links: 0 });
  });
}

async function seedYardForSync(admin: any) {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await admin.tenant.create({ data: { name: `M09 ${suffix}`, slug: `m09-${suffix}`, modules: ["impound", "tenant_checklist"] } });
  const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `gestor-${suffix}@example.test`, status: "active" } });
  const [profile] = await admin.$queryRaw`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id
  `;
  const [vehicleType] = await admin.$queryRaw`
    INSERT INTO vehicle_types (tenant_id, name, category) VALUES (${tenant.id}::uuid, ${`Veiculo ${suffix}`}, 'CAR') RETURNING id
  `;
  const [process] = await admin.$queryRaw`
    INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
    VALUES (${tenant.id}::uuid, ${profile.id}::uuid, ${vehicleType.id}::uuid, 'Autoridade', true, 'Sem placa', 'ACTIVE_CUSTODY', now()) RETURNING id
  `;
  const [template] = await admin.$queryRaw`
    INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at)
    VALUES (${tenant.id}::uuid, 'Saida M09', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id
  `;
  await admin.$executeRaw`
    INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active)
    VALUES (${tenant.id}::uuid, ${template.id}::uuid, 'CAR', 'custody_exit', true)
  `;
  return { tenantId: tenant.id, userId: user.id, processId: process.id, templateId: template.id };
}

async function seedYard(admin: any, withRun = true) {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await admin.tenant.create({ data: { name: `Exit ${suffix}`, slug: `exit-${suffix}`, modules: ["impound", "tenant_checklist"] } });
  const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `gestor-${suffix}@example.test`, status: "active" } });
  const [profile] = await admin.$queryRaw`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id
  `;
  const [process] = await admin.$queryRaw`
    INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at)
    VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Sem placa', 'ACTIVE_CUSTODY', now()) RETURNING id
  `;
  const [template] = await admin.$queryRaw`
    INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at)
    VALUES (${tenant.id}::uuid, 'Saída', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id
  `;
  let runId: string | undefined;
  if (withRun) {
    const [run] = await admin.$queryRaw`
      INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, started_by)
      VALUES (${tenant.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${process.id}::text, 'custody_exit', 'completed', ${user.id}::uuid) RETURNING id
    `;
    await admin.$executeRaw`
      INSERT INTO impound_process_checklist_links (tenant_id, process_id, checklist_run_id, link_source, created_by)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, ${run.id}::uuid, 'AUTO', ${user.id}::uuid)
    `;
    runId = run.id;
  }
  return { tenantId: tenant.id, userId: user.id, processId: process.id, templateId: template.id, runId };
}
