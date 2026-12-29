import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("T-12 DB: recebedor e auditoria confirmam juntos e falhas revertem ambos", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-12 DB");
  const { prisma: admin } = await import("../src/database/prisma.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const yardId = randomUUID();
  const suffix = randomUUID();
  await admin.$executeRaw`INSERT INTO tenants (id,name,slug) VALUES (${tenantId}::uuid, 'Organização sintética', ${`m05-audit-${suffix}`})`;
  await admin.$executeRaw`INSERT INTO users (id,tenant_id,name,email) VALUES (${userId}::uuid, ${tenantId}::uuid, 'Ator sintético', ${`m05-audit-${suffix}@example.test`})`;
  const branchId = await insertFilialSql(admin, tenantId);
  await admin.$executeRaw`INSERT INTO yards (id,tenant_id,name,address,branch_id) VALUES (${yardId}::uuid, ${tenantId}::uuid, 'Pátio sintético', 'Endereço sintético', ${branchId}::uuid)`;
  const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url));
  try {
    const input = { tenantId, yardId, actorId: userId, displayName: "Recebedor sintético",
      paymentAccountRef: "conta-sintetica", occurredAt: new Date("2026-01-01T00:00:00Z") };
    const repo = new RlsPrismaPayoutRepository(role.client);
    const recipient = await repo.createRecipient(input);
    const audits = await admin.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: recipient.id }, orderBy: { id: "asc" } });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.action, "payout_recipient.create");
    assert.deepEqual(audits[0]?.metadata, { before: null, after: { status: "PENDING_ACCOUNT", account_confirmed: false }, reason: null, outcome: "success" });
    assert.equal(JSON.stringify(audits).includes("conta-sintetica"), false);

    const snapshot = async () => ({
      recipients: await admin.payoutRecipient.findMany({ where: { tenant_id: tenantId, yard_id: yardId }, orderBy: { id: "asc" } }),
      audits: await admin.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    });
    const before = await snapshot();
    const clientWithAuditFailure = {
      $transaction: <T>(work: (tx: unknown) => Promise<T>) => role.client.$transaction(async (tx) => {
        const wrapped = new Proxy(tx, { get(target, key) {
          if (key === "auditLog") return { create: async () => { throw new Error("falha antes da auditoria"); } };
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        } });
        return work(wrapped);
      }),
    };
    await assert.rejects(new RlsPrismaPayoutRepository(clientWithAuditFailure as never).createRecipient(input), /falha antes da auditoria/);
    assert.deepEqual(await snapshot(), before);
    const clientWithCommitFailure = {
      $transaction: <T>(work: (tx: unknown) => Promise<T>) => role.client.$transaction(async (tx) => {
        await work(tx);
        throw new Error("falha depois da auditoria");
      }),
    };
    await assert.rejects(new RlsPrismaPayoutRepository(clientWithCommitFailure as never).createRecipient(input), /falha depois da auditoria/);
    assert.deepEqual(await snapshot(), before);

    const actor = { tenantId, userId };
    const service = new PayoutService(repo, () => new Date(), { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
    await service.confirmRecipientAccount(actor, recipient.id, undefined, undefined, "2026-01-01T00:00:00.000Z");
    const draft1 = await service.createDraftRule(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, scope: "YARD", recipientId: recipient.id, percentage: "10", reason: "senha=segredo-sintetico-criacao" });
    const first = await service.activateDraftRule(actor, draft1.id, { reason: "senha=segredo-sintetico-ativacao" });
    const draft2 = await service.createDraftRule(actor, { effectiveFrom: "2026-01-01T00:00:00.000Z", yardId, scope: "YARD", recipientId: recipient.id, percentage: "12", reason: "troca" });
    const firstAudit = await admin.auditLog.findFirstOrThrow({ where: { tenant_id: tenantId, entity_id: first.id, action: "payout_rule.activate" } });
    assert.deepEqual(firstAudit.metadata, { hasReason: true });
    const draftAudit = await admin.auditLog.findFirstOrThrow({ where: { tenant_id: tenantId, entity_id: draft1.id, action: "payout_rule.create" } });
    assert.deepEqual(draftAudit.metadata, { hasReason: true });
    assert.equal(JSON.stringify([draftAudit, firstAudit]).includes("senha=segredo-sintetico"), false);
    assert.equal((await admin.payoutRule.findUniqueOrThrow({ where: { id: draft1.id } })).reason, "senha=segredo-sintetico-criacao");
    assert.equal((await admin.payoutRule.findUniqueOrThrow({ where: { id: first.id } })).reason, "senha=segredo-sintetico-ativacao");
    const ruleSnapshot = async () => ({
      rules: await admin.payoutRule.findMany({ where: { tenant_id: tenantId, yard_id: yardId }, orderBy: { id: "asc" } }),
      audits: await admin.auditLog.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    });
    const beforeActivation = await ruleSnapshot();
    const activation = { tenantId, draftRuleId: draft2.id, actorId: userId, reason: "troca", now: () => new Date() };
    await assert.rejects(new RlsPrismaPayoutRepository(clientWithAuditFailure as never).activateDraftRule(activation), /falha antes da auditoria/);
    assert.deepEqual(await ruleSnapshot(), beforeActivation);
    await assert.rejects(new RlsPrismaPayoutRepository(clientWithCommitFailure as never).activateDraftRule(activation), /falha depois da auditoria/);
    assert.deepEqual(await ruleSnapshot(), beforeActivation);
  } finally {
    await role.drop();
  }
});
