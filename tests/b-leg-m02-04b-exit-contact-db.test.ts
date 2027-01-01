import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before, type TestContext } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const INITIAL_PHONE = "11900000001";
const CORRECTED_PHONE = "11900000002";
const RECIPIENT_NAME = "Retirante de teste";

async function seedCompletedExit(db: PrismaClient) {
  const tag = randomUUID();
  const tenant = await db.tenant.create({
    data: { name: "Organização de teste", slug: `exit-contact-${tag}`, modules: ["dashboard", "patios", "tenant_checklist"] },
  });
  const tenantId = tenant.id;
  const actor = await db.user.create({
    data: { tenant_id: tenantId, name: "Gestor de teste", email: `gestor-${tag}@example.invalid`, status: "active" },
  });
  await db.userAccessScope.create({
    data: { tenant_id: tenantId, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id },
  });
  const yard = await db.yard.create({
    data: { tenant_id: tenantId, branch_id: await insertFilialSql(db, tenantId), name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" },
  });
  const [profile] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
    VALUES (${tenantId}::uuid, 'Perfil de teste', 'PUBLIC_AGREEMENT') RETURNING id
  `;
  const frozenAt = new Date();
  const [process] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO impound_processes (
      tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason,
      status, entered_at, frozen_at, custody_seq_head, custody_hash_head
    )
    VALUES (
      ${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade', true, 'Sem placa',
      'RELEASE_IN_PROGRESS', ${frozenAt}, ${frozenAt}, 1, ${"a".repeat(64)}
    ) RETURNING id
  `;
  const area = await db.yardArea.create({
    data: { tenant_id: tenantId, yard_id: yard.id, kind: "SECTION", name: "Seção de teste" },
  });
  const spot = await db.yardSpot.create({
    data: { tenant_id: tenantId, area_id: area.id, code: "T17", status: "OCCUPIED", current_process_id: process.id },
  });
  await db.custodyEvent.create({
    data: {
      tenant_id: tenantId, process_id: process.id, seq: 1, type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL" }, occurred_at: frozenAt, prev_hash: "b".repeat(64), hash: "a".repeat(64),
    },
  });
  const [party] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO parties (tenant_id, kind, display_name, document_type, identity_confidence)
    VALUES (${tenantId}::uuid, 'PERSON', ${RECIPIENT_NAME}, 'NONE', 'PROVISIONAL') RETURNING id
  `;
  const release = await db.impoundRelease.create({
    data: {
      tenant_id: tenantId, process_id: process.id, kind: "STANDARD", status: "AUTHORIZED",
      authority_approved_by: actor.id, authority_approved_at: frozenAt, created_at: frozenAt,
      recipient_party_id: party.id, recipient_name: RECIPIENT_NAME, recipient_phone: INITIAL_PHONE,
      recipient_street: "Rua de teste", recipient_number: "10", recipient_city: "São Paulo", recipient_state: "SP",
    },
  });
  await db.releaseRequirementCheck.create({
    data: { tenant_id: tenantId, release_id: release.id, code: "YARD_EXIT_INSPECTION", label: "Vistoria de saída", required: true, satisfied: false },
  });
  await db.processCharge.create({
    data: { tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", quantity: 1, unit_amount: 10, total_amount: 10, settled_at: frozenAt },
  });

  const template = await db.checklistTemplate.create({
    data: { tenant_id: tenantId, name: "Saída de teste", type: "custom", status: "published", version: 1, schema: {}, published_at: frozenAt },
  });
  const component = await db.checklistTemplateComponent.create({
    data: {
      tenant_id: tenantId, template_id: template.id, component_key: "vi_assinatura_responsavel", type: "signature",
      label: "Assinatura de quem retira", required: true, order_index: 0, config: { signatureRole: "responsible" },
      validation_rules: {}, visibility_rules: {},
    },
  });
  const run = await db.checklistRun.create({
    data: {
      tenant_id: tenantId, template_id: template.id, template_version: 1, related_entity_type: "impound_process",
      related_entity_id: process.id, role: "custody_exit", status: "completed",
      started_at: frozenAt, started_by: actor.id,
    },
  });
  await db.impoundProcessChecklistLink.create({
    data: { tenant_id: tenantId, process_id: process.id, checklist_run_id: run.id, link_source: "AUTO", created_by: actor.id },
  });
  const attachment = await db.checklistAttachment.create({
    data: {
      tenant_id: tenantId, run_id: run.id, component_id: component.id,
      file_url: `storage://assinatura-${tag}.png`, file_name: "assinatura.png", mime_type: "image/png", metadata: {},
    },
  });
  const metadata = { recipientPartyId: party.id, recipientVersion: 0 };
  await db.checklistRunAnswer.create({
    data: {
      tenant_id: tenantId, run_id: run.id, component_id: component.id, metadata,
      value: { status: "signed", role: "responsible", name: RECIPIENT_NAME, attachmentId: attachment.id },
    },
  });
  return { tenantId, actor, processId: process.id, releaseId: release.id, partyId: party.id, runId: run.id, spotId: spot.id };
}

const globals = globalThis as { prisma?: PrismaClient };
let admin: PrismaClient;
let runtimeRole: EphemeralRole;

before(async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "Defina DATABASE_URL para o PostgreSQL descartável.");
  process.env.NODE_ENV = "test";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.LOG_LEVEL ??= "silent";

  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const adminUrl = process.env.ADMIN_DATABASE_URL ?? url;
  admin = createPrismaClient(adminUrl);
  runtimeRole = await createEphemeralRole(admin, adminUrl, createPrismaClient);
  // O módulo Prisma guarda o primeiro cliente importado durante todos os testes deste arquivo.
  globals.prisma = runtimeRole.client;
});

after(async () => {
  try {
    await runtimeRole?.drop();
  } finally {
    delete globals.prisma;
    await admin?.$disconnect();
  }
});

async function startExitFixture(t: TestContext) {
  let authorizationOwner: { tenant_id: string; user_id: string } | undefined;
  let server: Server | undefined;
  t.after(async () => {
    try {
      if (server) await closeServer(server);
    } finally {
      if (authorizationOwner) {
        await admin.$transaction([
          admin.userPermissionGrant.deleteMany({ where: authorizationOwner }),
          admin.userRoleAssignment.deleteMany({ where: authorizationOwner }),
        ]);
      }
    }
  });
  const ctx = await seedCompletedExit(admin);
  const owner = { tenant_id: ctx.tenantId, user_id: ctx.actor.id };
  authorizationOwner = owner;

  // O papel é compartilhado. As permissões deste cenário pertencem só ao ator sintético.
  const tenantAdmin = await ensureSharedGlobalRole(admin, { key: "tenant_admin" });
  const permissions = await Promise.all(
    ["impound:read", "release:process", "impound:transition"].map((key) => ensurePermission(admin, key)),
  );
  await admin.$transaction([
    admin.userRoleAssignment.create({ data: { ...owner, role_id: tenantAdmin.id } }),
    admin.userPermissionGrant.createMany({
      data: permissions.map(({ id }) => ({
        ...owner,
        permission_id: id,
        effect: "allow",
        reason: "Ações da liberação no teste sintético",
        created_by: ctx.actor.id,
        updated_by: ctx.actor.id,
      })),
    }),
  ]);

  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, { RlsPrismaReleaseRepository }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/release/release-prisma.repository.js"),
    ]);
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtimeRole.client), runtimeRole.client);
  server = createApp(core).listen(0, "127.0.0.1");
  const baseUrl = await getBaseUrl(server);

  const token = await signAccessToken({
    user_id: ctx.actor.id, tenant_id: ctx.tenantId, email: ctx.actor.email, roles: ["tenant_admin"],
  });
  const path = `/api/v1/impound-processes/${ctx.processId}/release`;
  const request = (suffix: string, body?: Record<string, unknown>) =>
    requestJson(baseUrl, path + suffix, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, body });
  const repo = new RlsPrismaReleaseRepository(runtimeRole.client);
  const readRecipientVersion = () => repo.readRecipientVersion(ctx.tenantId, ctx.processId, ctx.releaseId);
  const countRecipientChanges = () => admin.custodyEvent.count({
    where: { tenant_id: ctx.tenantId, process_id: ctx.processId, type: "RELEASE_RECIPIENT_CHANGED" },
  });
  const readRecipient = () => admin.impoundRelease.findUniqueOrThrow({
    where: { id: ctx.releaseId },
    select: {
      recipient_party_id: true, recipient_name: true, recipient_document: true, recipient_phone: true,
      recipient_street: true, recipient_number: true, recipient_city: true, recipient_state: true,
    },
  });
  const readProof = async () => {
    const where = { tenant_id: ctx.tenantId, run_id: ctx.runId };
    const signature = await admin.checklistRunAnswer.findMany({ where, orderBy: { id: "asc" } });
    const acknowledgement = await admin.checklistAcknowledgement.findMany({ where, orderBy: { id: "asc" } });
    return { signature, acknowledgement };
  };
  const readReleaseVersion = async (expectedSatisfied = true) => {
    const current = await request("");
    assert.equal(current.status, 200, JSON.stringify(current.body));
    const checks = current.body.checks as { code: string; required: boolean; satisfied: boolean }[];
    const exit = checks.find((check) => check.code === "YARD_EXIT_INSPECTION");
    assert.equal(exit?.required, true, "o consume depende da vistoria de saída");
    assert.equal(exit.satisfied, expectedSatisfied, "o requisito é derivado da prova existente");
    const release = current.body.data as { id?: string; version?: string };
    assert.equal(release.id, ctx.releaseId);
    assert.equal(typeof release.version, "string");
    assert.ok(release.version);
    return release.version;
  };

  const snapshot = () => Promise.all([
    admin.impoundProcess.findUniqueOrThrow({ where: { id: ctx.processId } }),
    admin.impoundRelease.findUniqueOrThrow({ where: { id: ctx.releaseId } }),
    admin.custodyEvent.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId }, orderBy: { seq: "asc" } }),
    admin.processCharge.findMany({ where: { tenant_id: ctx.tenantId, process_id: ctx.processId }, orderBy: { id: "asc" } }),
    admin.yardSpot.findUniqueOrThrow({ where: { id: ctx.spotId } }),
    readProof(),
  ]);

  const acknowledge = () => admin.checklistAcknowledgement.create({
    data: {
      tenant_id: ctx.tenantId,
      run_id: ctx.runId,
      acknowledged_by: ctx.actor.id,
      message: "Ciente",
      metadata: { recipientPartyId: ctx.partyId, recipientVersion: 0 },
    },
  });

  return {
    admin, ctx, baseUrl, request, readRecipientVersion, countRecipientChanges,
    readRecipient, readProof, readReleaseVersion, snapshot, acknowledge,
  };
}


test("T-04W-2 DB: acesso efetivo do Operador fica restrito às vistorias de seu pátio", async (t) => {
  const { ctx, baseUrl } = await startExitFixture(t);
  const process = await admin.impoundProcess.findUniqueOrThrow({
    where: { id: ctx.processId }, select: { yard_id: true },
  });
  assert.ok(process.yard_id);
  const yard = await admin.yard.findUniqueOrThrow({ where: { id: process.yard_id } });
  const otherYard = await admin.yard.create({
    data: { tenant_id: ctx.tenantId, branch_id: yard.branch_id, name: "Outro pátio", address: "Rua de teste", timezone: "America/Sao_Paulo" },
  });
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  type RoleKey = "legacy_yard_operator" | "field_technician" | "legacy_consultation";
  // Papel da organização com as permissões do catálogo: em banco só migrado o papel global não traz todas elas.
  const roleIds = new Map<RoleKey, string>();
  const roleFor = async (key: RoleKey) => {
    const known = roleIds.get(key);
    if (known) return known;
    const role = await admin.role.create({ data: { tenant_id: ctx.tenantId, key, name: `Papel ${key}`, scope: "tenant" } });
    for (const permissionKey of new Set(ROLE_PERMISSIONS[key])) {
      const permission = await ensurePermission(admin, permissionKey);
      await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    roleIds.set(key, role.id);
    return role.id;
  };
  const sessionFor = async (key: RoleKey, yardId: string) => {
    const user = await admin.user.create({
      data: { tenant_id: ctx.tenantId, name: "Pessoa de teste", email: `${randomUUID()}@example.invalid`, status: "active" },
    });
    await admin.userRoleAssignment.create({ data: {
      tenant_id: ctx.tenantId, user_id: user.id, role_id: await roleFor(key),
    } });
    await admin.userAccessScope.create({ data: {
      tenant_id: ctx.tenantId, user_id: user.id, scope_type: "YARD", yard_id: yardId,
      created_by: ctx.actor.id, updated_by: ctx.actor.id,
    } });
    return signAccessToken({ user_id: user.id, tenant_id: ctx.tenantId, email: user.email, roles: [key] });
  };
  const own = await sessionFor("legacy_yard_operator", yard.id);
  const other = await sessionFor("legacy_yard_operator", otherYard.id);
  const tow = await sessionFor("field_technician", yard.id);
  const consultation = await sessionFor("legacy_consultation", yard.id);
  const base = `/api/v1/impound-processes/${ctx.processId}`;
  const post = (path: string, token: string, body: Record<string, unknown> = {}) =>
    requestJson(baseUrl, path, { method: "POST", headers: { authorization: `Bearer ${token}` }, body });

  const ownExit = await post(base + "/yard-exit-checklist", own);
  assert.equal(ownExit.status, 409, JSON.stringify(ownExit.body));
  assert.equal(ownExit.body.error?.reason, "yard_checklist_already_active");
  const otherExit = await post(base + "/yard-exit-checklist", other);
  assert.equal(otherExit.status, 404, JSON.stringify(otherExit.body));
  assert.equal(otherExit.body.error?.reason, "process_not_found");
  for (const token of [tow, consultation]) {
    const denied = await post(base + "/yard-exit-checklist", token);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.error?.reason, "permission_required");
  }
  const exitRuns = () => admin.checklistRun.count({ where: { tenant_id: ctx.tenantId, role: "custody_exit" } });
  const before = await exitRuns();
  const genericExit = await post(base + "/checklist-runs", tow, { phase: "exit" });
  assert.equal(genericExit.status, 422, JSON.stringify(genericExit.body));
  assert.equal(genericExit.body.error?.reason, "yard_exit_route_required");
  assert.equal(await exitRuns(), before, "a recusa não cria vistoria de saída");
  // D-DONO-0101: o Operador também executa a vistoria de chegada, só no próprio pátio. A custódia da fixture
  // não tem tipo de veículo: a recusa 422 prova que ele passou pela permissão e pelo alcance.
  const ownEntry = await post(base + "/checklist-runs", own, { phase: "entry" });
  assert.equal(ownEntry.status, 422, JSON.stringify(ownEntry.body));
  assert.equal(ownEntry.body.error?.reason, "yard_checklist_vehicle_type_required");
  const otherEntry = await post(base + "/checklist-runs", other, { phase: "entry" });
  assert.equal(otherEntry.status, 404, JSON.stringify(otherEntry.body));
  assert.equal(otherEntry.body.error?.reason, "process_not_found");
  const consultationEntry = await post(base + "/checklist-runs", consultation, { phase: "entry" });
  assert.equal(consultationEntry.status, 403, JSON.stringify(consultationEntry.body));
  assert.equal(consultationEntry.body.error?.reason, "permission_required");
  const generic = await post("/api/v1/mobile/checklist-runs", own);
  assert.equal(generic.status, 403, JSON.stringify(generic.body));
});

test("T-17/T-22 troca de nome pela rota invalida a prova anterior e o consume não grava", async (t) => {
  const { request, readRecipient, readProof, readReleaseVersion, readRecipientVersion, snapshot, acknowledge } =
    await startExitFixture(t);
  await acknowledge();
  const proofBeforeChange = await readProof();
  const versionBeforeChange = await readRecipientVersion();
  const changed = await request("/recipient", {
    expected_version: await readReleaseVersion(),
    recipient_name: "Outro retirante",
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  const recipient = await readRecipient();
  assert.equal(recipient.recipient_name, "Outro retirante");
  assert.equal(recipient.recipient_party_id, null);
  assert.ok(await readRecipientVersion() > versionBeforeChange);
  assert.deepEqual(await readProof(), proofBeforeChange);

  const expectedVersion = await readReleaseVersion(false);
  const beforeConsume = await snapshot();
  const rejected = await request("/consume", { expected_version: expectedVersion });
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error?.reason, "yard_exit_signature_recipient_changed");
  assert.deepEqual(await snapshot(), beforeConsume);
});

test("T-22 corrigir só o telefone preserva a assinatura e a ciência no consume", async (t) => {
  const {
    admin, ctx, request, readRecipientVersion, countRecipientChanges,
    readRecipient, readProof, readReleaseVersion, snapshot, acknowledge,
  } = await startExitFixture(t);

  await t.test("T-17 consume recusa saída final sem ciência e preserva o estado", async () => {
    const expectedVersion = await readReleaseVersion(false);
    const beforeConsume = await snapshot();
    const rejected = await request("/consume", { expected_version: expectedVersion });
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
    assert.equal(rejected.body.error?.reason, "yard_exit_acknowledgement_pending");
    assert.deepEqual(await snapshot(), beforeConsume);
  });
  await acknowledge();

  const before = await readRecipient();
  assert.equal(before.recipient_party_id, ctx.partyId);
  assert.equal(before.recipient_phone, INITIAL_PHONE);
  const version = await readRecipientVersion();
  const changes = await countRecipientChanges();
  assert.equal(version, 0);
  assert.equal(changes, 0);
  const proof = await readProof();
  assert.equal(proof.signature.length, 1);
  assert.equal(proof.acknowledgement.length, 1);
  await t.test("T-17 consume recusa vistoria anterior à liberação sem deixar efeito", async () => {
    const where = { tenant_id_id: { tenant_id: ctx.tenantId, id: ctx.runId } };
    const run = await admin.checklistRun.findUniqueOrThrow({ where, select: { started_at: true } });
    const expectedVersion = await readReleaseVersion();
    await admin.checklistRun.update({ where, data: { started_at: new Date(run.started_at.getTime() - 1_000) } });
    try {
      const beforeConsume = await snapshot();
      const rejected = await request("/consume", { expected_version: expectedVersion });
      assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
      assert.equal(rejected.body.error?.reason, "yard_exit_not_bound_to_release");
      assert.deepEqual(await snapshot(), beforeConsume);
    } finally {
      await admin.checklistRun.update({ where, data: run });
    }
  });

  const corrected = await request("/recipient", {
    expected_version: await readReleaseVersion(),
    recipient_phone: CORRECTED_PHONE,
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.deepEqual(await readRecipient(), { ...before, recipient_phone: CORRECTED_PHONE });
  assert.equal(await readRecipientVersion(), version, "telefone não muda a versão da prova do retirante");
  assert.equal(await countRecipientChanges(), changes, "telefone não registra troca na cadeia de custódia");
  assert.deepEqual(await readProof(), proof);

  const consumed = await request("/consume", { expected_version: await readReleaseVersion() });
  assert.equal(consumed.status, 200, JSON.stringify(consumed.body));
  assert.equal((consumed.body.data as { status: string }).status, "COMPLETED");
  const released = await admin.impoundProcess.findUniqueOrThrow({ where: { id: ctx.processId }, select: { status: true } });
  assert.equal(released.status, "RELEASED");
});

test("T-22 voltar ao primeiro retirante pela rota não recupera a prova antiga", async (t) => {
  const {
    admin, ctx, request, readRecipient, readRecipientVersion, countRecipientChanges,
    readProof, readReleaseVersion, snapshot, acknowledge,
  } = await startExitFixture(t);
  await acknowledge();
  const originalProof = await readProof();
  const secondRecipient = await admin.party.create({
    data: {
      tenant_id: ctx.tenantId,
      kind: "PERSON",
      display_name: "Segundo retirante",
      document_type: "NONE",
      identity_confidence: "PROVISIONAL",
    },
  });

  let version = await readRecipientVersion();
  for (const [partyId, previouslySatisfied] of [[secondRecipient.id, true], [ctx.partyId, false]] as const) {
    const changed = await request("/recipient", {
      expected_version: await readReleaseVersion(previouslySatisfied),
      recipient_party_id: partyId,
      recipient_authorization: "Autorização sintética para a retirada",
      recipient_phone: INITIAL_PHONE,
      recipient_street: "Rua de teste",
      recipient_number: "10",
      recipient_city: "São Paulo",
      recipient_state: "SP",
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await readRecipient()).recipient_party_id, partyId);
    const updatedVersion = await readRecipientVersion();
    assert.ok(updatedVersion > version);
    version = updatedVersion;
  }
  assert.equal(await countRecipientChanges(), 2);
  assert.deepEqual(await readProof(), originalProof);

  const expectedVersion = await readReleaseVersion(false);
  const beforeConsume = await snapshot();
  const rejected = await request("/consume", { expected_version: expectedVersion });
  assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error?.reason, "yard_exit_signature_recipient_changed");
  assert.deepEqual(await snapshot(), beforeConsume);
});
