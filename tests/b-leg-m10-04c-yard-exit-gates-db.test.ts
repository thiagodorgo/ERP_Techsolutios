import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M10-04c (servidor) no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS: a saída do veículo percorrida pelas ROTAS, com
// sessão viva. Cada trava (vistoria, documento, liberação, cobrança) recusa com o motivo, sem efeito nenhum, e só o percurso
// completo tira o veículo do pátio.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const connectionString = process.env.DATABASE_URL;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpK8AAAAABJRU5ErkJggg==", "base64");

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };
type Actor = { readonly token: string; readonly userId: string; readonly tenantId: string };

if (!connectionString) {
  test("B-LEG-M10-04c travas da saída no PostgreSQL requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const storage = mkdtempSync(path.join(tmpdir(), "gates-saida-"));
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let signAccessToken: typeof import("../src/modules/auth/services/jwt.service.js").signAccessToken;
  let permissions: readonly string[] = [];
  const tenants: string[] = [];

  before(async () => {
    Object.assign(process.env, {
      NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma",
      CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storage,
    });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString, createPrismaClient);
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, catalog, jwt] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/auth/services/jwt.service.js"),
    ]);
    signAccessToken = jwt.signAccessToken;
    permissions = [...catalog.ROLE_PERMISSIONS.tenant_admin];
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
  });

  after(async () => {
    if (server) await closeServer(server);
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    await role?.drop();
    for (const tenantId of tenants) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        // A trilha de custódia é só-inserção (gatilho): a limpeza roda em modo réplica, só nesta transação.
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await sweepTenant(tx as never, tenantId, []);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
    rmSync(storage, { recursive: true, force: true });
  });

  function request(actor: Actor, method: string, route: string, body?: Json | FormData): Promise<Response> {
    const form = body instanceof FormData;
    return fetch(`${baseUrl}/api/v1/${route}`, {
      method,
      redirect: "manual",
      headers: { authorization: `Bearer ${actor.token}`, ...(form ? {} : { "content-type": "application/json" }) },
      ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
    });
  }

  async function call(actor: Actor, method: string, route: string, body?: Json | FormData): Promise<Reply> {
    const response = await request(actor, method, route, body);
    return { status: response.status, body: (await response.json()) as Json };
  }
  const ok = async (reply: Promise<Reply>): Promise<Json> => {
    const { status, body } = await reply;
    assert.ok(status === 200 || status === 201, `${status} ${JSON.stringify(body)}`);
    return body.data;
  };
  const refused = async (reply: Promise<Reply>, status: number, code: string, reason: string): Promise<void> => {
    const got = await reply;
    assert.deepEqual([got.status, got.body.error?.code, got.body.error?.reason], [status, code, reason], JSON.stringify(got.body));
  };

  function assertNoPrivateMarkers(payload: string, markers: Record<string, string>, context: string): void {
    for (const [label, marker] of Object.entries(markers)) {
      assert.ok(!payload.includes(marker), `${context}: expôs ${label} da fixture`);
    }
  }

  async function publicError(
    response: Response,
    status: number,
    markers: Record<string, string>,
    context: string,
  ): Promise<Json> {
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, context);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/, context);
    assert.equal(response.headers.get("content-disposition"), null, context);
    assert.equal(response.headers.get("location"), null, context);
    assert.ok(!bytes.includes(PNG), `${context}: expôs os bytes da assinatura`);
    assertNoPrivateMarkers(bytes.toString("utf8"), markers, context);
    response.headers.forEach((value) => assertNoPrivateMarkers(value, markers, context));
    const body = JSON.parse(bytes.toString("utf8")) as Json;
    assertKeys(body, ["error"], context);
    assertKeys(body.error, ["code", "reason", "message"], `${context}.error`);
    return body.error;
  }

  function assertKeys(value: object, keys: readonly string[], context: string): void {
    assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), context);
  }

  /** Organização com pátio, tarifa de diária, modelo comum à entrada e à saída e veículo em custódia com remoção em aberto. */
  async function seed() {
    const tag = randomUUID().slice(0, 8);
    const { id: tenant_id } = await admin.tenant.create({ data: { name: `Saida ${tag}`, slug: `gates-saida-${tag}`, modules: [...TODOS_OS_MODULOS] } });
    tenants.push(tenant_id);
    const account = await admin.financialAccount.create({ data: { tenant_id, name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: 0, status: "active", is_active: true } });
    const branch = await admin.branch.create({ data: { tenant_id, name: "Filial", code: "F1" } });
    const yard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Pátio", address: "Rua Exemplo, 1", city_ibge_code: "3550308", financial_account_id: account.id } });
    const service = await admin.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
    const table = await admin.priceTable.create({ data: { tenant_id, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id, price_table_id: table.id, service_catalog_id: service.id, name: "Diária", billing_mode: "DAILY", unit_price: "50.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    const requirements = [{ code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true }];
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id, release_requirements: requirements } });
    const vehicleType = await admin.vehicleType.create({ data: { tenant_id, name: `Carro ${tag}`, category: "CAR" } });

    const user = await admin.user.create({ data: { tenant_id, name: "Operação", email: `op-${tag}@gates-saida.test`, status: "active" } });
    const roleRow = await admin.role.create({ data: { tenant_id, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    const ids: string[] = [];
    for (const key of permissions) ids.push((await ensurePermission(admin as never, key)).id);
    await admin.rolePermission.createMany({ data: ids.map((permission_id) => ({ role_id: roleRow.id, permission_id })), skipDuplicates: true });
    const signIn = async (who: { id: string; email: string }, scope: "legacy" | "organization" | { readonly yardId: string }): Promise<Actor> => {
      await admin.userRoleAssignment.create({ data: { tenant_id, user_id: who.id, role_id: roleRow.id } });
      if (scope !== "legacy") {
        await admin.userAccessScope.create({ data: {
          tenant_id, user_id: who.id, created_by: who.id, updated_by: who.id,
          ...(scope === "organization" ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: scope.yardId }),
        } });
      }
      const session = await admin.authSession.create({ data: { tenant_id, user_id: who.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
      return { tenantId: tenant_id, userId: who.id, token: await signAccessToken({ user_id: who.id, tenant_id, email: who.email, roles: ["tenant_admin"], session_id: session.id }) };
    };
    const actor = await signIn(user, "organization");
    const legacyBranch = await signIn(await admin.user.create({ data: {
      tenant_id, branch_id: branch.id, name: "Operação da filial", email: `filial-${tag}@gates-saida.test`, status: "active",
    } }), "legacy");
    // Mesma filial, mesmo perfil e as mesmas chaves: só o pátio muda.
    const otherYard = await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name: "Outro pátio", address: "Rua Exemplo, 2", city_ibge_code: "3550308", financial_account_id: account.id } });
    const scoped = async (name: string, yardId: string) => signIn(await admin.user.create({ data: { tenant_id, name, email: `${name}-${tag}@gates-saida.test`, status: "active" } }), { yardId });
    const sameYard = await scoped("mesmopatio", yard.id);
    const elsewhere = await scoped("outropatio", otherYard.id);
    const withoutRelease = await scoped("semliberacao", yard.id);
    await admin.userPermissionGrant.create({
      data: {
        tenant_id,
        user_id: withoutRelease.userId,
        permission_id: (await ensurePermission(admin as never, "release:process")).id,
        effect: "deny",
        reason: "T04C-13-DB: mesmo pátio sem a chave de emissão",
        created_by: user.id,
        updated_by: user.id,
      },
    });

    const [template] = await admin.$queryRaw<Json[]>`
      INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at)
      VALUES (${tenant_id}::uuid, 'Vistoria de saída', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id`;
    const [component] = await admin.$queryRaw<Json[]>`
      INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules)
      VALUES (${tenant_id}::uuid, ${template!.id}::uuid, 'vi_assinatura_responsavel', 'signature', 'Assinatura de quem retira', false, 0, '{"signatureRole":"responsible"}'::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id`;
    const [condition] = await admin.$queryRaw<Json[]>`
      INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules)
      VALUES (${tenant_id}::uuid, ${template!.id}::uuid, 'estado', 'single_choice', 'Estado', false, 1, '{"options":["S","N"]}'::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active)
      VALUES (${tenant_id}::uuid, ${template!.id}::uuid, 'CAR', 'custody_exit', true),
             (${tenant_id}::uuid, ${template!.id}::uuid, 'CAR', 'custody_yard', true)`;
    const party = await admin.$queryRaw<Json[]>`
      INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
      VALUES (${tenant_id}::uuid, 'PERSON', 'Quem Retira', 'NONE', 'PROVISIONAL') RETURNING id`;

    const process = await admin.impoundProcess.create({ data: {
      owner_name: "Pessoa proprietária",
      vehicle_model: "Modelo sintético",
      vehicle_color: "Prata",
      tenant_id, profile_id: profile.id, yard_id: yard.id, vehicle_type_id: vehicleType.id, origin_authority: "Autoridade",
      vehicle_plate: `G${tag.slice(0, 6).toUpperCase()}`, status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 2 * 3_600_000),
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
      regime_release_requirements: requirements, regime_daily_service_catalog_id: service.id,
    } });
    await admin.processCharge.create({ data: { tenant_id, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: "290.00", total_amount: "290.00", currency: "BRL" } });
    return {
      tenantId: tenant_id, actor, sameYard, elsewhere, withoutRelease, legacyBranch, processId: process.id,
      accountId: account.id, partyId: party[0]!.id as string, componentId: component!.id as string,
      conditionId: condition!.id as string,
    };
  }

  /** Tudo o que uma recusa não pode mexer. */
  async function snapshot(processId: string): Promise<Json> {
    const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId }, select: { status: true } });
    const release = await admin.impoundRelease.findFirstOrThrow({ where: { process_id: processId }, select: { status: true, released_at: true, authority_approved_at: true } });
    const charges = await admin.processCharge.findMany({ where: { process_id: processId }, orderBy: { id: "asc" }, select: { id: true, settled_at: true } });
    const events = await admin.custodyEvent.count({ where: { process_id: processId } });
    return { process, release, charges, events };
  }

  /** Pátio alheio da mesma organização recebe, em cada porta da saída, o mesmo 404 de um identificador inexistente, sem efeito. */
  async function assertYardScope<T>(
    own: Awaited<ReturnType<typeof seed>>, otherOrganization: Actor, runId: string, entryRunId: string, attachmentId: string, stamp: Json, divergence: Json,
    writeEffects: () => Promise<T>,
  ): Promise<void> {
    const doors = (processId: string, run: string): ReadonlyArray<readonly [string, string, Json?]> => [
      ["GET", `impound-processes/${processId}/checklist-runs`],
      ["POST", `impound-processes/${processId}/checklist-runs`, { phase: "entry" }],
      ["POST", `impound-processes/${processId}/yard-exit-checklist`, {}],
      ["GET", `impound-processes/${processId}/yard-checklist-comparison`],
      ["GET", `impound-processes/${processId}/charges/statement`],
      ["GET", `impound-processes/${processId}/exit-documents/transport-authorization`],
      ["GET", `impound-processes/${processId}/exit-documents/prints`],
      ["POST", `impound-processes/${processId}/exit-documents/transport-authorization/prints`, {}],
      ["GET", `impound-processes/${processId}/release`],
      ["GET", `mobile/checklist-runs/${run}/comparison`],
      ["GET", `mobile/checklist-runs/${run}/attachments/${attachmentId}/download`],
      ["POST", `mobile/checklist-runs/${run}/divergence`, divergence],
      ["POST", `mobile/checklist-runs/${run}/acknowledgement`, { message: "Ciente", observation: divergence.observation, metadata: stamp }],
    ];
    const effects = async () => ({
      ...(await snapshot(own.processId)),
      prints: await admin.processDocumentPrint.count({ where: { tenant_id: own.tenantId } }),
      acknowledgements: await admin.checklistAcknowledgement.count({ where: { tenant_id: own.tenantId } }),
      linkedRuns: await admin.impoundProcessChecklistLink.count({ where: { tenant_id: own.tenantId, process_id: own.processId } }),
      processRuns: await admin.checklistRun.count({ where: { tenant_id: own.tenantId, related_entity_type: "impound_process", related_entity_id: own.processId } }),
      run: await admin.checklistRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } }),
    });
    const { file_url: signaturePath } = await admin.checklistAttachment.findUniqueOrThrow({
      where: { id: attachmentId },
      select: { file_url: true },
    });
    const downloadMarkers = {
      "organização": own.tenantId,
      "caminho interno da assinatura": signaturePath,
      "credencial": own.elsewhere.token,
      "credencial de outra organização": otherOrganization.token,
      "assinatura em base64": PNG.toString("base64"),
    };
    const before_ = await effects();
    const unknown = doors(randomUUID(), randomUUID());
    const readers = [own.sameYard, own.actor, own.legacyBranch];
    for (const [index, [method, route, body]] of doors(own.processId, runId).entries()) {
      const checklistWrite = method === "POST" && route.startsWith("mobile/checklist-runs/");
      const download = route.endsWith("/download");
      const beforeWrite = checklistWrite || download ? await writeEffects() : undefined;
      const denied = await publicError(await request(own.elsewhere, method, route, body), 404, downloadMarkers, route);
      if (checklistWrite) assert.deepEqual(await writeEffects(), beforeWrite, `${route}: recusa do pátio`);
      const missing = await publicError(await request(own.elsewhere, method, unknown[index]![1], body), 404, downloadMarkers, route);
      assert.deepEqual(denied, missing, `${method} ${route}: alheio e inexistente têm de ser iguais`);
      const foreign = await publicError(await request(otherOrganization, method, route, body), 404, downloadMarkers, route);
      assert.deepEqual(foreign, missing, `${method} ${route}: outra organização e inexistente têm de ser iguais`);
      if (download) {
        const entryDownload = (id: string) => `mobile/checklist-runs/${entryRunId}/attachments/${id}/download`;
        const differentRun = await publicError(await request(own.sameYard, "GET", entryDownload(attachmentId)), 404, downloadMarkers, route);
        const missingAttachment = await publicError(await request(own.sameYard, "GET", entryDownload(randomUUID())), 404, downloadMarkers, route);
        assert.deepEqual(differentRun, missingAttachment, "Anexo de outra vistoria tem a mesma resposta que anexo inexistente.");
      }
      if (checklistWrite || download) assert.deepEqual(await writeEffects(), beforeWrite, `${route}: recusa sem efeito`);

      if (method === "GET") {
        for (const reader of readers) {
          const allowed = await request(reader, method, route);
          assert.equal(allowed.status, 200, `controle ${route}`);
          const bytes = await allowed.arrayBuffer();
          if (route.endsWith("/download")) {
            assert.deepEqual(Buffer.from(bytes), PNG, "controle: os bytes sintéticos existem e são legíveis");
          }
        }
      }
    }
    assert.deepEqual(await effects(), before_, "pátio alheio não pode deixar efeito");
  }

  test("T04C-13-DB: saída pelas rotas: cada trava recusa com o motivo, sem efeito, e o percurso completo libera o veículo", { timeout: 600_000 }, async (t) => {
    const own = await seed();
    const stranger = await seed();
    const { actor, processId, sameYard: writer } = own;
    const { getDefaultJobQueue } = await import("../src/infra/jobs/job.queue.js");
    const queue = getDefaultJobQueue();
    const enqueue = queue.enqueue.bind(queue);
    const enqueuedIds: string[] = [];
    t.mock.method(queue, "enqueue", async (...args: Parameters<typeof queue.enqueue>) => {
      const job = await enqueue(...args);
      if (job.tenantId === own.tenantId) enqueuedIds.push(job.id);
      return job;
    });
    const release = `impound-processes/${processId}/release`;
    const consume = async (who: Actor = actor): Promise<Reply> => {
      const current = await call(actor, "GET", release);
      return call(who, "POST", `${release}/consume`, { expected_version: current.body.data.version });
    };
    const trava = async (code: string, reason: string): Promise<void> => {
      const before_ = await snapshot(processId);
      await refused(consume(), 409, code, reason);
      assert.deepEqual(await snapshot(processId), before_, `${reason}: a recusa não pode deixar efeito`);
    };
    const comparison = () => ok(call(actor, "GET", `impound-processes/${processId}/yard-checklist-comparison`));

    await ok(call(actor, "POST", `${release}/start`, { ...recipientForStart, recipient_party_id: own.partyId, recipient_authorization: "Autorização escrita do proprietário" }));
    const started = await ok(call(actor, "GET", release));

    // 1. VISTORIA — sem vistoria, aberta, assinada sem ciência: o veículo não sai em nenhum dos três estados.
    await trava("RELEASE_GUARD_FAILED", "yard_exit_inspection_pending");
    assert.equal((await comparison()).exitProofStatus, "missing_exit");

    const entry = await ok(call(actor, "POST", `impound-processes/${processId}/checklist-runs`, { phase: "entry" }));
    const entryRoute = `mobile/checklist-runs/${entry.id}`;
    await ok(call(actor, "PATCH", entryRoute, { answers: [{ componentId: own.conditionId, value: "S" }] }));
    await ok(call(actor, "POST", `${entryRoute}/complete`, {}));

    await trava("RELEASE_GUARD_FAILED", "yard_exit_inspection_pending");
    const beforeExit = await snapshot(processId);
    await refused(call(actor, "POST", `impound-processes/${processId}/checklist-runs`, { phase: "exit" }), 422, "YARD_EXIT_ROUTE_REQUIRED", "yard_exit_route_required");
    assert.deepEqual(await snapshot(processId), beforeExit);
    assert.equal(await admin.checklistRun.count({ where: { tenant_id: own.tenantId, related_entity_id: processId, role: "custody_exit" } }), 0);
    const run = await ok(call(actor, "POST", `impound-processes/${processId}/yard-exit-checklist`, {}));
    const runRoute = `mobile/checklist-runs/${run.id}`;
    const runWhere = { tenant_id: own.tenantId, run_id: run.id };
    const orderBy = { id: "asc" } as const;
    const writeEffects = async () => {
      const [custody, persistedRun, acknowledgements, attachments, audit, outbox, jobs] = await Promise.all([
        snapshot(processId),
        admin.checklistRun.findUniqueOrThrow({ where: { id: run.id, tenant_id: own.tenantId } }),
        admin.checklistAcknowledgement.findMany({ where: runWhere, orderBy }),
        admin.checklistAttachment.findMany({ where: runWhere, orderBy }),
        admin.auditLog.findMany({ where: { tenant_id: own.tenantId, entity: "checklist_run", entity_id: run.id }, orderBy }),
        admin.impoundOutboxEvent.findMany({ where: { tenant_id: own.tenantId, process_id: processId }, orderBy }),
        Promise.all(enqueuedIds.map(async (id) => {
          const job = await queue.getJob(id);
          assert.ok(job, `job ${id} deve existir no Redis`);
          return job;
        })),
      ]);
      return { custody, run: persistedRun, acknowledgements, attachments, audit, outbox, jobs };
    };
    const refusedWrite = async (action: string, body: Json, status: number, code: string, reason: string) => {
      const beforeWrite = await writeEffects();
      await refused(call(writer, "POST", `${runRoute}/${action}`, body), status, code, reason);
      assert.deepEqual(await writeEffects(), beforeWrite, `${action}: ${reason} sem efeito`);
    };
    type Effects = Awaited<ReturnType<typeof writeEffects>>;
    const assertWriteEvent = (beforeWrite: Effects, afterWrite: Effects, name: string, reference: Json) => {
      assert.deepEqual(afterWrite.custody, beforeWrite.custody);
      assert.deepEqual(afterWrite.outbox, beforeWrite.outbox);
      const audit = afterWrite.audit.filter(({ id }) => !beforeWrite.audit.some((old) => old.id === id));
      assert.equal(audit.length, 1, name);
      const [record] = audit;
      assert.equal(record!.action, name);
      assert.equal(record!.actor_user_id, writer.userId);
      for (const [key, value] of Object.entries(reference)) assert.equal((record!.metadata as Json)[key], value);

      const jobs = afterWrite.jobs.slice(beforeWrite.jobs.length);
      assert.deepEqual(jobs.map(({ name }) => name), ["audit-log-fanout", "notification-dispatch"]);
      const [auditJob, notificationJob] = jobs;
      const auditEvent = auditJob!.payload.event as Json;
      assert.equal(auditEvent.name, "audit_log.created");
      assert.equal(auditEvent.payload.auditLogId, record!.id);
      const event = notificationJob!.payload.event as Json;
      assert.equal(event.name, name);
      assert.equal(event.tenantId, own.tenantId);
      assert.equal(event.actorId, writer.userId);
      assert.deepEqual(event.payload, { runId: run.id, templateId: afterWrite.run.template_id, status: afterWrite.run.status, ...reference });
    };
    await trava("RELEASE_GUARD_FAILED", "yard_exit_inspection_pending");
    const observation = "Avaria na lateral";
    await refused(call(actor, "POST", `${runRoute}/complete`, {}), 422, "DIVERGENCE_OBSERVATION_REQUIRED", "divergence_observation_required");
    await refused(call(actor, "POST", `${runRoute}/complete`, { observation }), 422, "YARD_EXIT_RECIPIENT_SIGNATURE_REQUIRED", "yard_exit_recipient_signature_required");

    const recipient = await comparison();
    const stamp = { recipientPartyId: recipient.recipientPartyId, recipientVersion: recipient.recipientVersion };
    const form = new FormData();
    form.set("componentId", own.componentId);
    form.set("metadata", JSON.stringify({ signatureRole: "responsible", signerName: "Quem Retira", signatureStatus: "signed" }));
    form.set("file", new Blob([PNG], { type: "image/png" }), "assinatura.png");
    const attachment = await ok(call(actor, "POST", `${runRoute}/attachments`, form));
    await ok(call(actor, "PATCH", runRoute, {
      answers: [
        { componentId: own.conditionId, value: "N" },
        { componentId: own.componentId, value: { status: "signed", role: "responsible", name: "Quem Retira", attachmentId: attachment.id }, metadata: stamp },
      ],
    }));
    const divergence = { observation, componentId: own.conditionId, fileUrl: "https://storage.example/avaria.jpg" };
    const acknowledgement = { message: "Ciente", observation, metadata: stamp };
    await refusedWrite("acknowledgement", acknowledgement, 409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required");
    await refusedWrite("divergence", { ...divergence, observation: " " }, 400, "BAD_REQUEST", "invalid_request");

    // A porta de divergência faz a transição e registra a evidência antes de disponibilizar a ciência.
    const beforeDivergence = await writeEffects();
    assert.equal(beforeDivergence.run.status, "in_progress");
    const reported = await call(writer, "POST", `${runRoute}/divergence`, divergence);
    assert.equal(reported.status, 200, JSON.stringify(reported.body));
    const pending = reported.body.data;
    assert.equal(pending.run.status, "pending_acknowledgement");
    const afterDivergence = await writeEffects();
    assert.equal(afterDivergence.run.status, "pending_acknowledgement");
    assert.equal(afterDivergence.run.completed_at, null);
    assert.equal(afterDivergence.run.completed_by, null);
    assert.deepEqual(afterDivergence.acknowledgements, beforeDivergence.acknowledgements);
    const added = afterDivergence.attachments.filter(({ id }) => !beforeDivergence.attachments.some((old) => old.id === id));
    assert.equal(added.length, 1);
    const [evidence] = added;
    assert.equal(evidence!.component_id, own.conditionId);
    assert.equal(evidence!.file_url, divergence.fileUrl);
    assert.deepEqual(evidence!.metadata, { divergence: true });
    assert.equal(pending.attachments.find((item: Json) => item.id === evidence!.id)?.runId, run.id);
    assertWriteEvent(beforeDivergence, afterDivergence, "checklist_run.divergence_reported", { attachmentId: evidence!.id });
    await trava("RELEASE_GUARD_FAILED", "yard_exit_inspection_pending");
    const pendingProof = await comparison();
    assert.equal(pendingProof.exitProofStatus, "not_final", "sem a ciência a vistoria não é final");
    assert.deepEqual(pendingProof.differences, [{ componentKey: "estado", label: "Estado", entryValue: "S", exitValue: "N" }]);

    await assertYardScope(own, stranger.actor, run.id, entry.id, attachment.id, stamp, divergence, writeEffects);
    await trava("RELEASE_GUARD_FAILED", "yard_exit_inspection_pending");

    await refusedWrite("divergence", divergence, 409, "CHECKLIST_RUN_LOCKED", "checklist_run_locked");
    await refusedWrite("acknowledgement", { message: "Ciente", metadata: stamp }, 422, "DIVERGENCE_OBSERVATION_REQUIRED", "divergence_observation_required");
    await refusedWrite("acknowledgement", { ...acknowledgement, metadata: { ...stamp, recipientVersion: stamp.recipientVersion + 1 } }, 409, "YARD_EXIT_RECIPIENT_CHANGED", "yard_exit_recipient_changed");

    const beforeAcknowledgement = await writeEffects();
    assert.deepEqual(beforeAcknowledgement.acknowledgements, []);
    const closed = await call(writer, "POST", `${runRoute}/acknowledgement`, acknowledgement);
    assert.equal(closed.status, 201, JSON.stringify(closed.body));
    assert.equal(closed.body.data.run.run.status, "completed_with_divergence");
    const afterAcknowledgement = await writeEffects();
    assert.equal(afterAcknowledgement.run.status, "completed_with_divergence");
    assert.equal(afterAcknowledgement.run.completed_by, writer.userId);
    assert.ok(afterAcknowledgement.run.completed_at);
    assert.deepEqual(afterAcknowledgement.attachments, beforeAcknowledgement.attachments);
    assert.deepEqual(afterAcknowledgement.acknowledgements.map((row) => ({
      id: row.id, runId: row.run_id, userId: row.acknowledged_by,
      message: row.message, observation: row.observation, metadata: row.metadata,
    })), [{
      id: closed.body.data.acknowledgement.id, runId: run.id, userId: writer.userId,
      message: acknowledgement.message, observation, metadata: stamp,
    }]);
    assertWriteEvent(beforeAcknowledgement, afterAcknowledgement, "checklist_run.acknowledgement_created", {
      acknowledgementId: closed.body.data.acknowledgement.id,
    });
    await refusedWrite("acknowledgement", acknowledgement, 409, "ACKNOWLEDGEMENT_NOT_REQUIRED", "acknowledgement_not_required");
    assert.equal((await comparison()).exitProofStatus, "satisfied");

    // 2. DOCUMENTO — a vistoria passou; sem o documento que autoriza, a saída não é autorizada e não sai.
    await trava("IMPOUND_GUARD_FAILED", "release_authority_missing");
    const wrong = await attachReleaseDocument({ tenantId: own.tenantId }, processId, admin, "crlv");
    for (const document_id of [randomUUID(), wrong.document_id]) {
      const before_ = await snapshot(processId);
      await refused(call(actor, "POST", `${release}/approve`, { authority_reference: "AUT-1", document_id }), 422, "RELEASE_INVALID", "release_document_required");
      assert.deepEqual(await snapshot(processId), before_, "documento recusado não autoriza");
    }
    await trava("IMPOUND_GUARD_FAILED", "release_authority_missing");
    const approvalDocument = await attachReleaseDocument({ tenantId: own.tenantId }, processId, admin);
    const rawMetadataMarker = `metadado-interno-sintetico-${randomUUID()}`;
    const { file_url: approvalPath } = await admin.attachment.update({
      where: { id: approvalDocument.document_id },
      data: { metadata: { documentType: "oficio", rawMetadataMarker } },
      select: { file_url: true },
    });
    await ok(call(actor, "POST", `${release}/approve`, { authority_reference: "AUT-1", ...approvalDocument }));

    // 3. COBRANÇA — autorizada, com a remoção em aberto: a diária lançada dentro da tentativa também é desfeita.
    await trava("RELEASE_GUARD_FAILED", "release_debts_unsettled");
    const preview = await ok(call(actor, "GET", `impound-processes/${processId}/charges/settlement-preview`));
    await ok(call(actor, "POST", `impound-processes/${processId}/charges/settle`, { client_action_id: randomUUID(), amount: preview.amount, account_id: own.accountId, payment_method: "pix" }));

    // Outra organização não alcança a liberação, nem com tudo pronto.
    const ready = await snapshot(processId);
    await refused(consume(stranger.actor), 404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found");
    assert.deepEqual(await snapshot(processId), ready);

    // 4. LIBERAÇÃO — com tudo certo, o documento de transporte sai e o veículo é liberado uma única vez.
    const documents = `impound-processes/${processId}/exit-documents`;
    const transport = `${documents}/transport-authorization`;
    const documentMarkers = {
      "organização": own.tenantId,
      "caminho interno do ofício": approvalPath,
      "metadado bruto do ofício": rawMetadataMarker,
      "credencial sem a chave": own.withoutRelease.token,
      "credencial autorizada": own.sameYard.token,
      "assinatura em base64": PNG.toString("base64"),
    };
    const beforePrint = await admin.processDocumentPrint.count({ where: { process_id: processId } });
    for (const [method, route, body] of [["GET", transport], ["POST", `${transport}/prints`, {}]] as const) {
      const context = `T04C-13-DB ${method} ${route}`;
      const error = await publicError(await request(own.withoutRelease, method, route, body), 403, documentMarkers, context);
      assert.deepEqual(error, {
        code: "FORBIDDEN",
        reason: "permission_required",
        message: "One of these permissions is required: release:process.",
      }, context);
    }
    assert.equal(await admin.processDocumentPrint.count({ where: { process_id: processId } }), beforePrint);

    // Allowlist exit_documents@2026-12-12.b-leg-m08-06b, publicada em API_CONTRACTS.md.
    const issued = await call(own.sameYard, "GET", transport);
    assert.equal(issued.status, 200, "controle GET com release:process");
    assertKeys(issued.body, ["data"], "resposta de emissão");
    const doc = issued.body.data;
    assert.deepEqual(Object.keys(doc), ["documentType", "documentTypeLabel", "issuedAt", "personalData", "process", "party", "release", "print"]);
    assert.equal(doc.documentType, "TRANSPORT_AUTHORIZATION");
    assert.equal(doc.process.id, processId);
    assert.equal(doc.personalData, false);
    assert.equal(doc.party, null);
    assert.equal(doc.release, null);
    assertKeys(doc.process, [
      "id", "status", "statusLabel", "vehiclePlate", "vehicleUnidentified", "unidentifiedReason", "vehicleChassis",
      "vehicleRenavam", "vehicleBrand", "vehicleModel", "vehicleColor", "vehicleYear", "vehicleCategory",
      "originAuthority", "authorityCaseNumber", "incidentReportNumber", "legalBasis", "yardId", "enteredAt",
    ], "documento.process");
    assert.deepEqual(Object.keys(doc.print), ["issuer", "letterhead", "yard", "vehicleTypeName", "issuedDateLong", "ombudsman"]);
    assertKeys(doc.print.issuer, ["legalName", "document"], "documento.print.issuer");
    assertKeys(doc.print.letterhead, ["branchId", "hasLogo", "address", "phone", "email"], "documento.print.letterhead");
    assertKeys(doc.print.yard, ["name", "street", "number", "neighborhood", "city", "state", "timezone"], "documento.print.yard");
    assertKeys(doc.print.ombudsman, ["phone", "email"], "documento.print.ombudsman");
    assertNoPrivateMarkers(JSON.stringify(issued.body), documentMarkers, "resposta de emissão");

    const printed = await call(own.sameYard, "POST", `${transport}/prints`, {});
    assert.equal(printed.status, 201, "controle POST com release:process");
    assertKeys(printed.body, ["data"], "resposta de impressão");
    assertKeys(printed.body.data, [
      "id", "processId", "documentType", "documentTypeLabel", "partyId", "partyRole", "partyRoleLabel",
      "partyRoleId", "withPersonalData", "printedBy", "printedAt",
    ], "registro público de impressão");
    assert.equal(printed.body.data.processId, processId);
    assert.equal(printed.body.data.documentType, doc.documentType);
    assert.equal(printed.body.data.printedBy, own.sameYard.userId);
    assert.deepEqual([
      printed.body.data.partyId, printed.body.data.partyRole, printed.body.data.partyRoleLabel,
      printed.body.data.partyRoleId, printed.body.data.withPersonalData,
    ], [null, null, null, null, false]);
    assertNoPrivateMarkers(JSON.stringify(printed.body), documentMarkers, "resposta de impressão");
    assert.equal(await admin.processDocumentPrint.count({ where: { process_id: processId } }), beforePrint + 1);

    // O mesmo ator que recebeu 403 tem sessão e alcance válidos para a rota de leitura.
    const listed = await call(own.withoutRelease, "GET", `${documents}/prints`);
    assert.equal(listed.status, 200, "controle de sessão e alcance com impound:read");
    // O vagão de documentos de saída do trem versiona o termo: a lista acrescenta term (documento e
    // versão) por item e snapshotPrintIds no meta; documentId é o documento, não a linha da versão.
    // O termo é conferido contra o documento versionado
    // no banco (impound_process_documents), não copiado da própria resposta.
    const termDoc = await admin.impoundProcessDocument.findFirstOrThrow({
      where: { tenant_id: own.tenantId, process_id: processId, document_type: "TRANSPORT_AUTHORIZATION" },
      orderBy: { version: "desc" },
    });
    assert.deepEqual(listed.body, {
      data: [{ ...printed.body.data, term: { documentId: termDoc.document_id, version: termDoc.version } }],
      meta: { limit: 20, nextBefore: null, snapshotPrintIds: [printed.body.data.id] },
    });
    const done = await ok(consume());
    assert.equal(done.id, started.id);
    assert.equal(done.status, "COMPLETED");
    const out = await snapshot(processId);
    assert.equal(out.process.status, "RELEASED");
    assert.ok(out.charges.length > 0 && out.charges.every((charge: Json) => charge.settled_at !== null), "nada fica em aberto");
    assert.equal(await admin.custodyEvent.count({ where: { process_id: processId, type: "RELEASE" } }), 1);
    assert.equal((await call(actor, "POST", `${release}/consume`, { expected_version: started.version })).status, 404);
    assert.equal(await admin.custodyEvent.count({ where: { process_id: processId, type: "RELEASE" } }), 1);
  });
}
