import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createPrismaLegacyRollbackSources } from "../src/modules/legacy-import/rollback-authority-prisma.js";
import { createPrismaLegacyRollbackService } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

test("volta depois da abertura com papéis, marca de gestor e fatos lidos do banco", { timeout: 300_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const batchId = randomUUID();
  const t0 = new Date(Date.now() - 60_000).toISOString();
  const platformTenant = await db.tenant.upsert({ where: { slug: "platform" }, update: {}, create: { name: "Plataforma", slug: "platform" } });
  for (const id of [tenantId, otherTenantId]) await db.tenant.create({ data: { id, name: "Organização de ensaio", slug: id } });

  const operatorRole = await ensureSharedGlobalRole(db, { key: "super_admin", name: "super_admin" });
  const financeRole = await ensureSharedGlobalRole(db, { key: "finance", name: "finance" });
  const managerRole = await ensureSharedGlobalRole(db, { key: "manager", name: "manager" });
  const key = "platform:legacy-import:run";
  const permission = await db.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
  await db.rolePermission.upsert({
    where: { role_id_permission_id: { role_id: operatorRole.id, permission_id: permission.id } },
    update: {}, create: { role_id: operatorRole.id, permission_id: permission.id },
  });
  const person = async (roleId: string) => {
    const user = await db.user.create({ data: {
      tenant_id: tenantId, name: "Pessoa de ensaio", email: `${randomUUID()}@example.invalid`, status: "active",
    } });
    const identityId = randomUUID();
    await db.authIdentity.create({ data: { id: identityId } });
    await db.authIdentityLink.create({ data: { tenant_id: tenantId, user_id: user.id, identity_id: identityId, attached_via: "backfill" } });
    await db.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: roleId } });
    return { userId: user.id, identityId };
  };
  const platform = await person(operatorRole.id);
  const manager = await person(managerRole.id);
  const finance = await person(financeRole.id);
  const group = await db.economicGroup.create({ data: { name: `Grupo ${randomUUID()}` } });
  await db.economicGroupMember.create({ data: { tenant_id: tenantId, group_id: group.id, valid_from: new Date("2020-01-01T00:00:00Z") } });
  await db.$executeRaw`
    INSERT INTO economic_group_managers (tenant_id, group_id, identity_id)
    VALUES (${platformTenant.id}::uuid, ${group.id}::uuid, ${manager.identityId}::uuid)
  `;
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, phase, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, 'synthetic-batch', ${"a".repeat(64)}, ${"b".repeat(64)}, ${"c".repeat(40)},
              'v1', 'v2', true, ${t0}, 'AFTER_OPEN', 'OPEN', 2)
    `;
  });
  const entry = async (tenant: string, createdAt: Date) => {
    const account = await db.financialAccount.create({ data: { tenant_id: tenant, name: `Conta ${randomUUID()}` } });
    await db.financialEntry.create({ data: {
      tenant_id: tenant, account_id: account.id, direction: "in", amount: "12.34", payment_method: "cash", competencia: createdAt.toISOString().slice(0, 7), created_at: createdAt,
    } });
  };
  await entry(tenantId, new Date(t0));
  await entry(tenantId, new Date(Date.parse(t0) - 1));
  await entry(otherTenantId, new Date(t0));

  let clock = () => new Date();
  const sources = createPrismaLegacyRollbackSources({ maxWorkSeconds: 60, now: () => clock() });
  const service = createPrismaLegacyRollbackService(db, sources.revalidate, sources.reopening, sources.afterOpen, sources.intake);
  const as = (userId: string, clientActionId: string) => ({ actorUserId: userId, clientActionId, reasonCode: "fixture", reasonNote: "" });

  assert.equal(await service.readCurrent(tenantId, manager.userId), null);
  assert.deepEqual((await service.readCurrent(tenantId, platform.userId))?.actions, ["REQUEST"]);
  const { rollbackId } = await service.requestRollback(tenantId, batchId, "AFTER_OPEN", as(platform.userId, "request"));
  const stamp = (kind: "PLATFORM_APPROVED" | "GROUP_APPROVED" | "FINANCE_APPROVED", userId: string, id: string) =>
    service.approveRollback(tenantId, batchId, rollbackId, kind, as(userId, id));
  const refused = { reason: "legacy_rollback_not_approved" };
  await assert.rejects(stamp("PLATFORM_APPROVED", manager.userId, "platform_0"), refused);
  await stamp("PLATFORM_APPROVED", platform.userId, "platform_1");
  await assert.rejects(stamp("GROUP_APPROVED", finance.userId, "group_0"), refused);
  assert.deepEqual((await service.readCurrent(tenantId, manager.userId))?.actions, ["APPROVE_GROUP"]);
  await stamp("GROUP_APPROVED", manager.userId, "group_1");

  const act = (eventType: "WRITES_FROZEN" | "EVENTS_CAPTURED", id: string) =>
    service.executeAfterOpen(tenantId, batchId, rollbackId, { eventType }, as(platform.userId, id));
  const revoke = (at: Date | null) => db.economicGroupManager.updateMany({ where: { identity_id: manager.identityId }, data: { revoked_at: at } });
  await revoke(new Date());
  await assert.rejects(act("WRITES_FROZEN", "freeze"), refused);
  await revoke(null);
  await act("WRITES_FROZEN", "freeze");
  await assert.rejects(act("EVENTS_CAPTURED", "capture"), { reason: "legacy_rollback_drain_pending" });
  clock = () => new Date(Date.now() + 61_000);
  await assert.rejects(act("EVENTS_CAPTURED", "capture"), { reason: "legacy_rollback_finance_pending" });
  assert.deepEqual((await service.readCurrent(tenantId, finance.userId))?.actions, ["APPROVE_FINANCE"]);
  await assert.rejects(stamp("FINANCE_APPROVED", manager.userId, "finance_0"), refused);
  await stamp("FINANCE_APPROVED", finance.userId, "finance_1");
  await assert.rejects(stamp("FINANCE_APPROVED", finance.userId, "finance_2"), { reason: "legacy_rollback_invalid_transition" });
  await act("EVENTS_CAPTURED", "capture");

  // Só o lançamento desta organização, gravado a partir de T0.
  const captured = await service.readCurrent(tenantId, platform.userId);
  assert.deepEqual([captured?.state.captured, captured?.actions], [1, ["CONFIRM_DESTINATION"]]);
  const factRef = captured?.events.find((event) => event.factRef !== null)?.factRef;
  assert.ok(factRef);
  const confirm = (destinationRef: string, id: string) => service.executeAfterOpen(
    tenantId, batchId, rollbackId, { eventType: "REENTRY_CONFIRMED", factRef, destinationRef }, as(platform.userId, id));
  await assert.rejects(confirm("other", "confirm_0"), refused);
  await confirm(factRef, "confirm_1");
  await assert.rejects(service.executeAfterOpen(tenantId, batchId, rollbackId, { eventType: "FINALIZED" }, as(platform.userId, "finalize")),
    { reason: "legacy_rollback_reconciliation_pending" });
});
