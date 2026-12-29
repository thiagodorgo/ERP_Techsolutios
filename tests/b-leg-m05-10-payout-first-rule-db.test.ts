import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { captureSettled } from "./helpers/pg-barrier.js";

// B-LEG-M05-10 — a corrida da primeira regra no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS.
const url = process.env.DATABASE_URL;
const scopes = { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" as const }]; } };
const effectiveFrom = "2026-01-01T00:00:00.000Z";

if (!url) {
  test("B-LEG-M05-10: a corrida da primeira regra exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("B-LEG-M05-10: primeira regra sob corrida e reenvio", async (t) => {
    const admin = createPrismaClient(url);
    const role = await createEphemeralRole(admin, url);
    const seed = async () => {
      const tenantId = randomUUID(), yardId = randomUUID(), ana = { tenantId, userId: randomUUID() }, bia = { tenantId, userId: randomUUID() };
      await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,'Organização sintética',$2)", tenantId, `repasse-${tenantId}`);
      const fixtureBranchId = await insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address, branch_id) VALUES ($1::uuid,$2::uuid,'Pátio sintético','Endereço sintético', $3::uuid)", yardId, tenantId, fixtureBranchId);
      for (const { userId } of [ana, bia]) {
        await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Pessoa sintética',$3)", userId, tenantId, `${userId}@example.test`);
      }
      const service = new PayoutService(new RlsPrismaPayoutRepository(role.client), () => new Date(), scopes);
      const recipient = await service.createRecipient(ana, { yardId, effectiveFrom, displayName: "Recebedor sintético", paymentAccountRef: "conta-sintetica" });
      await service.confirmRecipientAccount(ana, recipient.id);
      const draft = async (actor: typeof ana, percentage: string) =>
        (await service.createDraftRule(actor, { yardId, scope: "YARD", effectiveFrom, recipientId: recipient.id, percentage, reason: "primeira regra" })).id;
      const rows = () => admin.payoutRule.findMany({ where: { tenant_id: tenantId }, orderBy: { version: "asc" } });
      return { tenantId, yardId, ana, bia, service, draft, rows };
    };
    /** Segura a primeira ativação já dentro da transação, com o rascunho travado e antes da trava de escopo. */
    const pausedService = () => {
      let paused!: () => void, release!: () => void;
      const reached = new Promise<void>((resolve) => (paused = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      const service = new PayoutService(new RlsPrismaPayoutRepository(role.client, { async beforeActivationScopeLock() { paused(); await gate; } }), () => new Date(), scopes);
      return { service, reached, release };
    };

    try {
      await t.test("GR-01 regra ativada por outra pessoa no meio da transação não é arquivada", async () => {
        const h = await seed();
        const mine = await h.draft(h.ana, "12.5"), theirs = await h.draft(h.bia, "30");
        const late = pausedService();
        const waiting = captureSettled(late.service.activateDraftRuleInYard(h.ana, h.yardId, mine, { reason: "primeira regra", expectedActiveRuleId: null }));
        let other;
        try {
          await late.reached;
          other = await h.service.activateDraftRuleInYard(h.bia, h.yardId, theirs, { reason: "primeira regra", expectedActiveRuleId: null });
        } finally { late.release(); }
        const outcome = await waiting;
        assert.equal(outcome.status, "rejected");
        const error = (outcome as unknown as { reason: { statusCode: number; reason: string } }).reason;
        assert.deepEqual([error.statusCode, error.reason], [409, "payout_active_rule_changed"]);

        const rows = await h.rows();
        const active = rows.filter((row) => row.status === "ACTIVE");
        assert.deepEqual(active.map((row) => [row.id, row.percentage?.toFixed(6), row.version, row.effective_to]), [[other.id, "30.000000", 1, null]]);
        assert.equal(rows.find((row) => row.id === mine)?.status, "DRAFT", "o rascunho recusado continua aproveitável");
        assert.equal(await admin.auditLog.count({ where: { tenant_id: h.tenantId, action: "payout_rule.activate" } }), 1);

        const swapped = await h.service.activateDraftRuleInYard(h.ana, h.yardId, mine, { reason: "primeira regra", expectedActiveRuleId: other.id });
        assert.deepEqual([swapped.version, swapped.supersedesRuleId], [2, other.id]);
      });

      await t.test("GR-02 dois envios da mesma ativação criam uma regra só, e os dois recebem a mesma", async () => {
        const h = await seed();
        const mine = await h.draft(h.ana, "12.5");
        const slow = pausedService();
        const input = { reason: "primeira regra", expectedActiveRuleId: null };
        const first = captureSettled(slow.service.activateDraftRuleInYard(h.ana, h.yardId, mine, input));
        await slow.reached;
        const second = captureSettled(h.service.activateDraftRuleInYard(h.ana, h.yardId, mine, input));
        slow.release();
        const outcomes = await Promise.all([first, second]);
        assert.deepEqual(outcomes.map((outcome) => outcome.status), ["fulfilled", "fulfilled"]);
        const [a, b] = outcomes.map((outcome) => (outcome as unknown as { value: { id: string } }).value.id);
        assert.equal(a, b);
        assert.equal((await h.service.activateDraftRuleInYard(h.ana, h.yardId, mine, input)).id, a);
        assert.deepEqual((await h.rows()).map((row) => [row.status, row.version]), [["ARCHIVED", 0], ["ACTIVE", 1]]);
        assert.equal(await admin.auditLog.count({ where: { tenant_id: h.tenantId, action: "payout_rule.activate" } }), 1);

        const stranger = await seed();
        await assert.rejects(stranger.service.activateDraftRule(stranger.ana, mine, input), { statusCode: 404 });
      });
    } finally {
      await role.drop();
      await admin.$disconnect();
    }
  });
}
