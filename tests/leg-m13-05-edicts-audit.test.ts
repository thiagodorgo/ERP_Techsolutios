// B-LEG-M13-05a · pendência da conferência do PR #914 — o /print do ERP é uma exportação e
// registra usuário no envelope da auditoria, filtros allowlisted, formato e quantidade.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL ??= "postgresql://auditoria-falsa:x@127.0.0.1:9/nenhum";

type CapturedAudit = {
  tenant_id: string;
  actor_user_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
};

test("T-ED-AUD-01 /print audita usuário, filtros, formato e quantidade sem dado sensível", async (t) => {
  const captured: CapturedAudit[] = [];
  const fakeTx = {
    $executeRaw: async () => 1,
    auditLog: {
      create: async ({ data }: { data: CapturedAudit }) => {
        captured.push(data);
        return { id: randomUUID(), ...data, created_at: new Date() };
      },
    },
  };
  const previousPrisma = (globalThis as { prisma?: unknown }).prisma;
  (globalThis as { prisma?: unknown }).prisma = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(fakeTx),
  };

  const [{ env }, { NotificationEdictController }, edicts] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/reports/notification-edict.controller.js"),
    import("../src/modules/reports/notification-edict.service.js"),
  ]);
  const previousMode = env.CORE_SAAS_PERSISTENCE;
  edicts.resetNotificationEdictRuntimeForTests();
  const service = new edicts.NotificationEdictService(
    edicts.getMemoryNotificationEdictRepositoryForTests(),
    undefined,
    async () => "America/Sao_Paulo",
  );

  const tenantId = "11111111-1111-4111-8111-111111111111";
  const userId = "33333333-3333-4333-8333-333333333333";
  const branchId = "44444444-4444-4444-8444-444444444444";
  const sensitiveProcessId = "55555555-5555-4555-8555-555555555555";
  const sensitiveOwner = "SENTINELA-PROPRIETARIO-AUDITORIA";
  edicts.getMemoryNotificationEdictRepositoryForTests().setVivo(tenantId, [{
    processId: sensitiveProcessId,
    drv: "DRV-AUD-1",
    ownerName: sensitiveOwner,
    creditorName: "Credor",
    plate: "AUD1T23",
    chassis: "CHASSI-AUD",
    brand: "Marca",
    model: "Modelo",
    color: "Prata",
    dueAt: new Date("2026-11-15T12:00:00.000Z"),
    status: "DUE",
    channel: "EDICT",
    branchId,
  }]);

  t.after(() => {
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = previousMode;
    (globalThis as { prisma?: unknown }).prisma = previousPrisma;
    edicts.resetNotificationEdictRuntimeForTests();
  });

  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
  const controller = new NotificationEdictController(async () => service);
  const request = {
    query: { month: "2026-11", status: "DUE", branch_id: branchId },
    tenantContext: {
      tenantId,
      userId,
      tenantRole: "manager",
      roles: ["manager"],
      permissions: ["reports:read", "reports:export", "impound:notice_edict"],
    },
    ip: "127.0.0.1",
    header: () => undefined,
  } as unknown as Request;
  const result = await controller.printNotificationEdicts(request);
  assert.equal(result.status, 200);
  assert.equal(result.file.rowCount, 1);

  const rows = captured.filter((row) => row.action === "reports.notification_edict.exported");
  assert.equal(rows.length, 1, "uma auditoria por documento exportado");
  const row = rows[0]!;
  assert.equal(row.tenant_id, tenantId);
  assert.equal(row.actor_user_id, userId, "usuário vem do contexto autenticado");
  assert.equal(row.entity, "notification_edict_report");
  assert.equal(row.entity_id, null);
  const envelope = new Set(["actorType", "actorEmail", "outcome", "severity", "correlationId", "requestId", "ipAddress", "userAgent", "resourceType", "resourceId"]);
  const customKeys = Object.keys(row.metadata).filter((key) => !envelope.has(key)).sort();
  assert.deepEqual(customKeys, ["filters", "format", "quantity"]);
  assert.deepEqual(row.metadata.filters, { month: "2026-11", status: "DUE", branchId });
  assert.equal(row.metadata.format, "html");
  assert.equal(row.metadata.quantity, 1);
  const encoded = JSON.stringify(row.metadata);
  assert.equal(encoded.includes(sensitiveProcessId), false);
  assert.equal(encoded.includes(sensitiveOwner), false);
  assert.equal(encoded.includes("AUD1T23"), false);
  assert.equal(encoded.includes(tenantId), false, "tenant fica no envelope da linha, nunca no metadata");
});
