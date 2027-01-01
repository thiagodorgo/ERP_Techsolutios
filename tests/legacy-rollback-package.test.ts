import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";

import { createPrismaLegacyRollbackService } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { stableRollbackEvent } from "../src/modules/legacy-import/rollback.repository.js";

const scope = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  importBatchId: "00000000-0000-4000-8000-000000000002",
  rollbackId: "00000000-0000-4000-8000-000000000003",
};
const facts = [
  { factRef: "custody_ref", decisionCode: "REENTER_OLD" },
  { factRef: "payment_ref", decisionCode: "KEEP_ERP_CONFIRMED" },
  { factRef: "correction_ref", decisionCode: "FIX_FORWARD_ERP" },
];

function fixture(captured = true, confirmed = false) {
  const entries: { event_type: string; metadata: object }[] = [
    ...["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED", "WRITES_FROZEN"]
      .map((event_type) => ({ event_type, metadata: {} })),
    ...(captured ? [
      { event_type: "EVENTS_CAPTURED", metadata: {
        eventCount: 3, captureRef: "capture_ref", captureDigest: "a".repeat(64), totalCents: 12345, financeRequired: 1,
      } },
      ...facts.map((metadata) => ({ event_type: "REENTRY_PENDING", metadata })),
      ...(confirmed ? [{ event_type: "REENTRY_CONFIRMED", metadata: { ...facts[0], destinationRef: "old_receipt" } }] : []),
    ] : []),
  ];
  const rows = entries.map((entry, index) => ({
    ...entry, tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId,
    phase: "AFTER_OPEN", sequence_no: index + 1, source_occurred_at: new Date("2027-01-01T00:00:00Z"),
    previous_hash: index === 0 ? null : String(index).padStart(64, "0"),
    integrity_sha256: String(index + 1).padStart(64, "0"),
    actor_user_id: "private_actor", reason_note: "private_note",
  }));
  let reads = 0;
  const service = createPrismaLegacyRollbackService({
    async $transaction(run: (tx: unknown) => unknown) {
      return run({
        async $executeRaw() {},
        legacyCutoverEvent: { async findMany(query: unknown) {
          reads += 1;
          assert.deepEqual(query, { where: {
            tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId,
          }, orderBy: { sequence_no: "asc" } });
          return structuredClone(rows);
        } },
      });
    },
  } as never);
  return { rows, service, read: () => service.readState(scope.tenantId, scope.importBatchId, scope.rollbackId), reads: () => reads };
}

test("F2 pacote de reentrada sai pela consulta real com todos os fatos e instruções, sem efeitos", async () => {
  const source = fixture();
  const before = structuredClone(source.rows);
  const result = await source.read();
  const packet = result.reentryPackage;
  assert.ok(packet, "a consulta deve entregar o pacote auditado, não apenas o estado");
  assert.equal(packet.version, "legacy_rollback_reentry@1");
  assert.equal(packet.captureRef, "capture_ref");
  assert.equal(packet.captureDigest, "a".repeat(64));
  assert.equal(packet.totalCents, 12345);
  assert.equal(packet.eventCount, 3);
  assert.equal(packet.confirmedCount, 0);
  assert.equal(packet.ledgerDigest, source.rows.at(-1)!.integrity_sha256);
  assert.deepEqual(packet.facts.map(({ factRef, decision, destinationRef }) => ({ factRef, decision, destinationRef })),
    facts.map(({ factRef, decisionCode }) => ({ factRef, decision: decisionCode, destinationRef: null })));
  assert.match(packet.facts[0]!.instruction, /sistema antigo/);
  assert.match(packet.facts[1]!.instruction, /Não repetir/);
  assert.match(packet.facts[2]!.instruction, /ERP/);
  const { integritySha256, ...unsigned } = packet;
  assert.equal(integritySha256, createHash("sha256").update(stableRollbackEvent(unsigned)).digest("hex"));
  assert.deepEqual(await source.read(), result, "a mesma versão do ledger gera o mesmo pacote");
  assert.deepEqual(source.rows, before, "exportar não grava nem muda qualquer fato");
  assert.equal(source.reads(), 2);
  for (const privateValue of [scope.tenantId, "private_actor", "private_note", "tenant_id", "sourceRef"]) {
    assert.ok(!JSON.stringify(packet).includes(privateValue));
  }
});

test("F2 GET autenticado entrega o pacote do serviço sem registrar nova transição", async (t) => {
  const [{ createLegacyRollbackRouter }, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("../src/modules/legacy-import/rollback.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const source = fixture();
  const before = structuredClone(source.rows);
  const userId = "00000000-0000-4000-8000-000000000004";
  const app = express();
  app.use(attachAuthenticatedActor(), createLegacyRollbackRouter(async () => source.service, {
    async resolveAuthorization() {
      return { roles: ["platform_admin"], permissions: ["legacy_import:read"], source: "persistent_rbac" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const token = await signAccessToken({ user_id: userId, tenant_id: scope.tenantId, email: "fixture@example.invalid", roles: ["platform_admin"] });
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${scope.importBatchId}/rollback/${scope.rollbackId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { data: { reentryPackage?: { eventCount: number } } };
  assert.equal(body.data.reentryPackage?.eventCount, 3);
  assert.deepEqual(source.rows, before);
});

test("F2 pacote só existe depois da captura e preserva o destino confirmado", async () => {
  assert.equal((await fixture(false).read()).reentryPackage, null);
  const pending = (await fixture().read()).reentryPackage;
  const confirmed = (await fixture(true, true).read()).reentryPackage;
  assert.ok(pending);
  assert.ok(confirmed);
  assert.equal(confirmed.confirmedCount, 1);
  assert.equal(confirmed.facts[0].destinationRef, "old_receipt");
  assert.equal(confirmed.eventCount, 3);
  assert.notEqual(confirmed.integritySha256, pending.integritySha256);
  assert.equal(confirmed.captureDigest, pending.captureDigest);
});
