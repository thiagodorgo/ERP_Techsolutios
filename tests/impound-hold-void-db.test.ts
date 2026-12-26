import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { RlsPrismaImpoundRepository, setImpoundVoidFailpointForTests } from "../src/modules/impound/impound-prisma.repository.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit, exitAuthorization } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M01-05a exige DATABASE_URL apontando para o PostgreSQL próprio da tarefa.");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATABASE_SUITE_NAME = "T-01 hold retorna à origem persistida; T-02 hold bloqueia saída; void pela rota faz rollback integral após a primeira escrita; T-04 charge ou ISSUED impede void; T-07V1 T-07V2 T-07V3 T-07V4 T-07V5 idempotência por tenant ator corrida; T-08 três tenants dois pátios 404; T-11DB catálogo banco revoga chaves; T-RBAC-HOLD autentica a distribuição nominal";
const isIsolatedDatabaseChild = process.env.M0105A_ISOLATED_DATABASE_CHILD === "1";

type ResponseBody = { readonly data?: Record<string, unknown>; readonly error?: { readonly reason?: string } };

test("T-04 charge ou ISSUED bloqueia antes de chamar a escrita atômica", async () => {
  for (const facts of [{ hasIssuedCharge: true }, { hasSentNotification: true }]) {
    const repository = new InMemoryImpoundRepository();
    const service = new ImpoundService(repository);
    const tenantId = randomUUID();
    const process: ImpoundProcess = {
      id: randomUUID(), tenantId, yardId: randomUUID(), profileId: randomUUID(),
      vehicleUnidentified: false, originAuthority: "Autoridade de teste", status: "ACTIVE_CUSTODY",
      custodySeqHead: 0, createdAt: new Date(), updatedAt: new Date(),
    };
    repository.seedProcessForTests(process);
    repository.seedVoidFinancialFactsForTests(tenantId, process.id, facts);
    repository.voidProcessAtomic = async () => { throw new Error("escrita_atomica_nao_deveria_ser_chamada"); };
    await assert.rejects(
      service.voidProcess({
        tenantId, userId: randomUUID(), roles: ["legacy_unit_manager"],
        permissions: resolvePermissionsForRoles(["legacy_unit_manager"]),
      }, process.id, { reason: "Efeito isolado", client_action_id: randomUUID() }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
        && (error as { reason?: string }).reason === "void_effect_exists",
    );
  }
});

if (!isIsolatedDatabaseChild) {
  test(DATABASE_SUITE_NAME, () => {
    const childEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"),
    );
    const output = execFileSync(
      process.execPath,
      ["--test", "--import", "tsx", "--test-reporter=tap", fileURLToPath(import.meta.url)],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...childEnv,
          CORE_SAAS_PERSISTENCE: "prisma",
          DATABASE_URL: connectionString,
          LOG_LEVEL: "silent",
          M0105A_ISOLATED_DATABASE_CHILD: "1",
        },
        maxBuffer: 10 * 1024 * 1024,
        timeout: 900_000,
      },
    );
    assert.match(output, /# tests 2(?:\r?\n|$)/);
    assert.match(output, /# pass 2(?:\r?\n|$)/);
    assert.match(output, /# fail 0(?:\r?\n|$)/);
  });
}

async function runIsolatedDatabaseSuite(): Promise<void> {
  const migrationSql = readFileSync("prisma/migrations/20261217020000_impound_hold_void_and_revoke_admin_grants/migration.sql", "utf8");
  assert.match(migrationSql, /CREATE UNIQUE INDEX "impound_void_actions_tenant_actor_action_key" ON "impound_void_actions"\("tenant_id", "actor_id", "client_action_id"\);/);
  const clusterAdmin = createPrismaClient(connectionString);
  const source = new URL(connectionString);
  const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
  const databaseName = `${base}_m0105a_${randomUUID().replaceAll("-", "").slice(0, 10)}`.slice(0, 63);
  assert.match(databaseName, /^[a-z0-9_]+$/);
  let server: Server | undefined;
  let databaseCreated = false;
  let adminForCleanup: ReturnType<typeof createPrismaClient> | undefined;
  let runtimeRoleForCleanup: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;

  try {
    await clusterAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    databaseCreated = true;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const targetUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: "pipe",
    });
    const admin = createPrismaClient(targetUrl);
    adminForCleanup = admin;
    const runtimeRole = await createEphemeralRole(admin, targetUrl);
    runtimeRoleForCleanup = runtimeRole;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = runtimeRole.client;

    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);

    const tenantA = { id: randomUUID(), name: `M0105 A ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const tenantB = { id: randomUUID(), name: `M0105 B ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    store.saveTenant(tenantA);
    store.saveTenant(tenantB);
    await admin.tenant.createMany({ data: [
      { id: tenantA.id, name: tenantA.name, slug: `m0105-a-${tenantA.id.slice(0, 8)}` },
      { id: tenantB.id, name: tenantB.name, slug: `m0105-b-${tenantB.id.slice(0, 8)}` },
    ] });

    const users = new Map<string, { readonly id: string; readonly tenantId: string; readonly role: Role }>();
    const addUser = async (tenantId: string, role: Role) => {
      const id = randomUUID();
      const key = `${tenantId}:${role}:${id}`;
      const user = {
        id,
        tenantId,
        name: `Usuário ${role}`,
        email: `${id}@example.invalid`,
        roles: [role] as readonly Role[],
        branchIds: [] as const,
        teams: [] as const,
        status: "active" as const,
        createdAt: new Date(),
      };
      store.saveUser(user);
      await admin.user.create({ data: { id, tenant_id: tenantId, name: user.name, email: user.email } });
      users.set(key, { id, tenantId, role });
      return { key, id, tenantId, role };
    };

    const manager = await addUser(tenantA.id, "manager");
    const unitManager = await addUser(tenantA.id, "legacy_unit_manager");
    const otherActor = await addUser(tenantA.id, "legacy_unit_manager");
    const tenantBActor = await addUser(tenantB.id, "legacy_unit_manager");

    const profileA = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: "Perfil M0105 A", scope: "PUBLIC_AGREEMENT" } });
    const profileB = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: "Perfil M0105 B", scope: "PUBLIC_AGREEMENT" } });
    const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA.id);
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const yardA = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA, name: "Pátio A", address: "Endereço A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA, name: "Pátio B", address: "Endereço B" } });
    const yardC = await admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: branchB, name: "Pátio C", address: "Endereço C" } });

    for (const actor of [manager, unitManager, otherActor]) {
      await admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: actor.id, scope_type: "YARD", yard_id: yardA.id, created_by: actor.id, updated_by: actor.id } });
    }
    await admin.userAccessScope.create({ data: { tenant_id: tenantB.id, user_id: tenantBActor.id, scope_type: "YARD", yard_id: yardC.id, created_by: tenantBActor.id, updated_by: tenantBActor.id } });

    const seedProcess = async (tenantId: string, yardId: string, profileId: string, status: string, tag: string, withSpot = false) => {
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenantId,
        yard_id: yardId,
        profile_id: profileId,
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "CALENDAR",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
        status,
        entered_at: new Date(Date.now() - 60_000),
        origin_authority: `Autoridade ${tag}`,
        vehicle_plate: `M01${tag.padStart(4, "0").slice(-4)}`,
        vehicle_unidentified: false,
      } });
      if (withSpot) {
        const area = await admin.yardArea.create({ data: { tenant_id: tenantId, yard_id: yardId, kind: "BLOCK", name: `Área ${tag}` } });
        await admin.yardSpot.create({ data: { tenant_id: tenantId, area_id: area.id, code: `V-${tag}`, status: "OCCUPIED", current_process_id: process.id } });
      }
      return process;
    };

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headersFor = (actor: { readonly id: string; readonly tenantId: string; readonly role: Role }) => ({
      "content-type": "application/json",
      "x-tenant-id": actor.tenantId,
      "x-user-id": actor.id,
      "x-role": actor.role,
      "x-permissions": resolvePermissionsForRoles([actor.role]).join(","),
    });
    const post = async (actor: { readonly id: string; readonly tenantId: string; readonly role: Role }, path: string, body: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}${path}`, { method: "POST", headers: headersFor(actor), body: JSON.stringify(body) });
      return { response, body: (await response.json()) as ResponseBody };
    };

    const voidIndex = await admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'impound_void_actions_tenant_actor_action_key'
    `;
    assert.deepEqual(voidIndex, [{
      indexdef: "CREATE UNIQUE INDEX impound_void_actions_tenant_actor_action_key ON public.impound_void_actions USING btree (tenant_id, actor_id, client_action_id)",
    }]);

    const sold = await seedProcess(tenantA.id, yardA.id, profileA.id, "AUCTION_CLOSED", "SOLD", true);
    const held = await post(manager, `/api/v1/impound-processes/${sold.id}/hold`, { foundation: "Ordem documentada" });
    assert.equal(held.response.status, 201, JSON.stringify(held.body));
    // B-LEG-M06-05a: o arrematado não tem saída genérica; o portão transacional do bloqueio é provado num processo
    // em custódia, cuja origem admite a saída, para que só a ordem ativa a impeça.
    const custody = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "CUST", true);
    const custodyHeld = await post(manager, `/api/v1/impound-processes/${custody.id}/hold`, { foundation: "Ordem documentada" });
    assert.equal(custodyHeld.response.status, 201, JSON.stringify(custodyHeld.body));
    await assert.rejects(
      new RlsPrismaImpoundRepository(runtimeRole.client).performOtherDestinationExit({
        tenantId: tenantA.id, processId: custody.id, destinationType: "OTHER",
        exitAt: new Date(), reason: "Prova do portão transacional", actorId: manager.id,
        authorization: await exitAuthorization({ tenantId: tenantA.id }, custody.id, admin),
        recordedAt: new Date(),
      }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
        && (error as { reason?: string }).reason === "impound_exit_held",
    );
    const exitBlocked = await post(manager, `/api/v1/impound-processes/${sold.id}/exits`, {
      destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada", ...(await authorizedExit({ tenantId: tenantA.id }, sold.id, admin)),
    });
    assert.equal(exitBlocked.response.status, 409, JSON.stringify(exitBlocked.body));
    assert.equal(exitBlocked.body.error?.reason, "impound_exit_held");
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: sold.id } })).status, "AUCTION_CLOSED");
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenantA.id, process_id: sold.id } }), 0);
    const released = await post(manager, `/api/v1/impound-processes/${sold.id}/hold/release`, {
      reason: "Ordem levantada", document_reference: "OFÍCIO-M0105",
    });
    assert.equal(released.response.status, 200, JSON.stringify(released.body));
    const soldGenericExit = await post(manager, `/api/v1/impound-processes/${sold.id}/exits`, {
      destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada após levantamento", ...(await authorizedExit({ tenantId: tenantA.id }, sold.id, admin)),
    });
    assert.equal(soldGenericExit.response.status, 409, JSON.stringify(soldGenericExit.body));
    assert.equal(soldGenericExit.body.error?.reason, "exit_requires_auction_pickup");
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenantA.id, process_id: sold.id } }), 0);
    const custodyBlocked = await post(manager, `/api/v1/impound-processes/${custody.id}/exits`, {
      destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada", ...(await authorizedExit({ tenantId: tenantA.id }, custody.id, admin)),
    });
    assert.equal(custodyBlocked.response.status, 409, JSON.stringify(custodyBlocked.body));
    assert.equal(custodyBlocked.body.error?.reason, "impound_exit_held");
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenantA.id, process_id: custody.id } }), 0);
    const custodyReleased = await post(manager, `/api/v1/impound-processes/${custody.id}/hold/release`, {
      reason: "Ordem levantada", document_reference: "OFÍCIO-M0105",
    });
    assert.equal(custodyReleased.response.status, 200, JSON.stringify(custodyReleased.body));
    const exitAllowed = await post(manager, `/api/v1/impound-processes/${custody.id}/exits`, {
      destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada após levantamento", ...(await authorizedExit({ tenantId: tenantA.id }, custody.id, admin)),
    });
    assert.equal(exitAllowed.response.status, 201, JSON.stringify(exitAllowed.body));

    const rollbackTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "ROLLBACK");
    const snapshot = async (processId: string) => JSON.stringify(await Promise.all([
      admin.impoundProcess.findUniqueOrThrow({ where: { id: processId }, select: { status: true, voided_at: true, custody_seq_head: true, custody_hash_head: true } }),
      admin.custodyEvent.findMany({ where: { tenant_id: tenantA.id, process_id: processId }, orderBy: { seq: "asc" } }),
      admin.impoundVoidAction.findMany({ where: { tenant_id: tenantA.id, process_id: processId }, orderBy: { created_at: "asc" } }),
      admin.auditLog.findMany({ where: { tenant_id: tenantA.id, entity_id: processId }, orderBy: { created_at: "asc" } }),
    ]));
    const beforeRollback = await snapshot(rollbackTarget.id);
    setImpoundVoidFailpointForTests((phase) => { if (phase === "after_first_write") throw new Error("m0105_failpoint_after_first_write"); });
    const rollback = await post(unitManager, `/api/v1/impound-processes/${rollbackTarget.id}/void`, {
      reason: "Anulação atômica", client_action_id: randomUUID(),
    });
    setImpoundVoidFailpointForTests(undefined);
    assert.equal(rollback.response.status, 400, JSON.stringify(rollback.body));
    assert.equal(await snapshot(rollbackTarget.id), beforeRollback, "erro após a primeira escrita precisa reverter a fotografia inteira");

    for (const effect of ["charge", "notification"] as const) {
      const target = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", effect);
      if (effect === "charge") {
        await admin.processCharge.create({ data: { tenant_id: tenantA.id, process_id: target.id, kind: "ADDITIONAL", quantity: "1", unit_amount: "10.00", total_amount: "10.00" } });
      } else {
        await admin.processNotification.create({ data: { tenant_id: tenantA.id, process_id: target.id, kind: "OWNER_INITIAL", status: "ISSUED", due_at: new Date(), issued_at: new Date(), channel: "POSTAL" } });
      }
      const blocked = await post(unitManager, `/api/v1/impound-processes/${target.id}/void`, {
        reason: `Bloqueio por ${effect}`, client_action_id: randomUUID(),
      });
      assert.equal(blocked.response.status, 409, JSON.stringify(blocked.body));
      assert.equal(blocked.body.error?.reason, "void_effect_exists");
      assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: target.id } })).status, "ACTIVE_CUSTODY");
    }

    const idemTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "IDEM");
    const clientActionId = randomUUID();
    const first = await post(unitManager, `/api/v1/impound-processes/${idemTarget.id}/void`, { reason: "Anulação idempotente", client_action_id: clientActionId });
    const replay = await post(unitManager, `/api/v1/impound-processes/${idemTarget.id}/void`, { reason: "Anulação idempotente", client_action_id: clientActionId });
    assert.equal(first.response.status, 201, JSON.stringify(first.body));
    assert.equal(replay.response.status, 201, JSON.stringify(replay.body));
    assert.equal(first.body.data?.id, replay.body.data?.id);
    const divergent = await post(unitManager, `/api/v1/impound-processes/${idemTarget.id}/void`, { reason: "Outro conteúdo", client_action_id: clientActionId });
    assert.equal(divergent.response.status, 409, JSON.stringify(divergent.body));
    assert.equal(divergent.body.error?.reason, "void_client_action_payload_mismatch");

    const actorTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "ACTOR");
    const actorIndependent = await post(otherActor, `/api/v1/impound-processes/${actorTarget.id}/void`, { reason: "Outro ator", client_action_id: clientActionId });
    assert.equal(actorIndependent.response.status, 201, JSON.stringify(actorIndependent.body));
    const tenantTarget = await seedProcess(tenantB.id, yardC.id, profileB.id, "ACTIVE_CUSTODY", "TENANT");
    const tenantIndependent = await post(tenantBActor, `/api/v1/impound-processes/${tenantTarget.id}/void`, { reason: "Outra organização", client_action_id: clientActionId });
    assert.equal(tenantIndependent.response.status, 201, JSON.stringify(tenantIndependent.body));

    const raceTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "RACE");
    const raceAction = randomUUID();
    const race = await Promise.all([
      post(unitManager, `/api/v1/impound-processes/${raceTarget.id}/void`, { reason: "Corrida idempotente", client_action_id: raceAction }),
      post(unitManager, `/api/v1/impound-processes/${raceTarget.id}/void`, { reason: "Corrida idempotente", client_action_id: raceAction }),
    ]);
    assert.deepEqual(race.map((item) => item.response.status), [201, 201]);
    assert.equal(race[0]!.body.data?.id, race[1]!.body.data?.id);
    assert.equal(await admin.impoundVoidAction.count({ where: { tenant_id: tenantA.id, process_id: raceTarget.id } }), 1);

    const yardBTarget = await seedProcess(tenantA.id, yardB.id, profileA.id, "ACTIVE_CUSTODY", "YARDB");
    const crossTenantTarget = await seedProcess(tenantB.id, yardC.id, profileB.id, "ACTIVE_CUSTODY", "CROSS");
    for (const targetId of [yardBTarget.id, crossTenantTarget.id]) {
      const hidden = await post(unitManager, `/api/v1/impound-processes/${targetId}/void`, { reason: "Tentativa fora do escopo", client_action_id: randomUUID() });
      assert.equal(hidden.response.status, 404, JSON.stringify(hidden.body));
      assert.equal(hidden.body.error?.reason, "not_found");
    }
    const forgedTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "FORGED");
    const forged = await post(unitManager, `/api/v1/impound-processes/${forgedTarget.id}/void`, {
      reason: "Body não decide escopo", client_action_id: randomUUID(), tenant_id: tenantB.id, yard_id: yardB.id,
    });
    assert.equal(forged.response.status, 201, JSON.stringify(forged.body));

    const persistedAdmins = await admin.$queryRaw<Array<{ role_key: string; permission_key: string }>>`
      SELECT r.key AS role_key, p.key AS permission_key
      FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE r.tenant_id IS NULL
        AND r.key IN ('super_admin', 'platform_admin', 'tenant_admin')
        AND p.key IN ('impound:hold', 'impound:void', 'release:revert')
      ORDER BY r.key, p.key
    `;
    assert.deepEqual(persistedAdmins, []);

    for (const role of ["super_admin", "platform_admin", "tenant_admin"] as const) {
      const actor = await addUser(tenantA.id, role);
      await admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: actor.id, scope_type: "YARD", yard_id: yardA.id, created_by: actor.id, updated_by: actor.id } });
      const target = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", role);
      const response = await fetch(`${baseUrl}/api/v1/impound-processes/${target.id}/hold`, {
        method: "POST",
        headers: { ...headersFor(actor), "x-permissions": "impound:hold,impound:void,release:revert" },
        body: JSON.stringify({ foundation: "Grant forjado" }),
      });
      assert.equal(response.status, 403, `${role} não pode recompor impound:hold por claim/grant`);
    }

    const holdAllowed = new Set<Role>([
      "manager",
      "legacy_yard_supervisor",
      "legacy_unit_manager",
      "legacy_unit_authority_manager",
    ]);
    const holdRoles = [
      "super_admin", "tenant_admin", "manager", "technician", "field_dispatcher", "viewer",
      "platform_admin", "operator", "finance", "inventory", "field_technician", "auditor", "support",
      "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator",
      "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager",
      "legacy_unit_authority_manager", "legacy_finance", "legacy_complement_void_impound",
      "legacy_complement_revert_release", "legacy_complement_issue_fiscal_document",
      "legacy_complement_manage_fiscal_documents", "legacy_complement_read_fiscal_documents",
      "legacy_complement_manage_financial_titles", "legacy_complement_manage_users",
      "legacy_complement_notify_presentations", "legacy_complement_transport_authorizations",
      "legacy_complement_management_reports",
    ] as const satisfies readonly Role[];
    for (const role of holdRoles) {
      const actor = await addUser(tenantA.id, role);
      await admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: actor.id, scope_type: "YARD", yard_id: yardA.id, created_by: actor.id, updated_by: actor.id } });
      const target = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", `RBAC-${role}`);
      const result = await post(actor, `/api/v1/impound-processes/${target.id}/hold`, { foundation: `Teste nominal ${role}` });
      assert.equal(result.response.status, holdAllowed.has(role) ? 201 : 403, `${role}: ${JSON.stringify(result.body)}`);
    }

    const mixedAdmin = await addUser(tenantA.id, "super_admin");
    await admin.userAccessScope.create({ data: { tenant_id: tenantA.id, user_id: mixedAdmin.id, scope_type: "YARD", yard_id: yardA.id, created_by: mixedAdmin.id, updated_by: mixedAdmin.id } });
    const mixedTarget = await seedProcess(tenantA.id, yardA.id, profileA.id, "ACTIVE_CUSTODY", "MIXED");
    const mixedResponse = await fetch(`${baseUrl}/api/v1/impound-processes/${mixedTarget.id}/hold`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenantA.id,
        "x-user-id": mixedAdmin.id,
        "x-role": "super_admin,manager",
        "x-permissions": resolvePermissionsForRoles(["super_admin", "manager"]).join(","),
      },
      body: JSON.stringify({ foundation: "Papel misto bloqueado" }),
    });
    assert.equal(mixedResponse.status, 403, "papel misto com admin não recompõe impound:hold");
  } finally {
    setImpoundVoidFailpointForTests(undefined);
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await runtimeRoleForCleanup?.drop();
    await adminForCleanup?.$disconnect();
    if (databaseCreated) await clusterAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await clusterAdmin.$disconnect();
  }
}

if (isIsolatedDatabaseChild) {
  test(DATABASE_SUITE_NAME, runIsolatedDatabaseSuite);
}
