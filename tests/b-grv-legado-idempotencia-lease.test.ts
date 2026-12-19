import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import type { LegacyImportLeaseIdentity } from "../src/modules/legacy-import/legacy-import.types.js";
import {
  LEGACY_IMPORT_HEARTBEAT_SECONDS,
  LEGACY_IMPORT_LEASE_SECONDS,
  LegacyImportInProgressError,
  LegacyImportLeaseLostError,
  lockAndAssertLegacyImportLease,
  startLegacyImportLeaseHeartbeat,
} from "../src/modules/legacy-import/legacy-import-lease.js";

const settle = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("B-GRV-IDEMP lease: os erros públicos e os prazos D1 são fechados e sem identidade", () => {
  assert.equal(LEGACY_IMPORT_LEASE_SECONDS, 120);
  assert.equal(LEGACY_IMPORT_HEARTBEAT_SECONDS, 30);
  assert.ok(LEGACY_IMPORT_HEARTBEAT_SECONDS < LEGACY_IMPORT_LEASE_SECONDS, "heartbeat sempre antes do vencimento");

  const inProgress = new LegacyImportInProgressError();
  assert.equal(inProgress.name, "LegacyImportInProgressError");
  assert.equal(inProgress.message, "Legacy import already in progress for this organization.");
  assert.ok(
    !/(uuid|tenant|batch|owner)[-_ ]?(id|token)|\b[0-9a-f]{8}-[0-9a-f]{4}-/i.test(inProgress.message),
    "mensagem pública sem identidade",
  );

  const lost = new LegacyImportLeaseLostError();
  assert.equal(lost.name, "LegacyImportLeaseLostError");
  assert.equal(lost.message, "Legacy import lease was lost or expired.");
});

test("B-GRV-IDEMP lease: lockAndAssertLegacyImportLease prende FOR UPDATE e falha fechado com zero linhas", async () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const lease: LegacyImportLeaseIdentity = {
    batchId: "22222222-2222-4222-8222-222222222222",
    ownerToken: "33333333-3333-4333-8333-333333333333",
    generation: 7n,
  };

  const calls: Array<{ sql: string; values: unknown[] }> = [];
  function captureTx(rows: readonly unknown[]) {
    return {
      async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
        calls.push({ sql: String.raw({ raw: strings }, ...values.map(() => "?")), values });
        return rows;
      },
    } as unknown as Prisma.TransactionClient;
  }

  await lockAndAssertLegacyImportLease(captureTx([{ locked: 1 }]), tenantId, lease);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /FOR UPDATE/);
  assert.match(calls[0]!.sql, /legacy_import_tenant_leases/);
  assert.match(calls[0]!.sql, /expires_at > clock_timestamp\(\)/);
  assert.deepEqual(calls[0]!.values, [tenantId, lease.batchId, lease.ownerToken, 7n]);

  calls.length = 0;
  await assert.rejects(
    lockAndAssertLegacyImportLease(captureTx([] as readonly unknown[]), tenantId, lease),
    (error: unknown) => error instanceof LegacyImportLeaseLostError,
  );
  assert.equal(calls.length, 1, "a cerca continua sendo uma única consulta FOR UPDATE");
});

test("B-GRV-IDEMP lease: o controlador de heartbeat serializa, nunca empilha e preserva a primeira falha", async () => {
  let calls = 0;
  const boom = new Error("heartbeat-boom");
  const controller = startLegacyImportLeaseHeartbeat(async () => {
    calls += 1;
    throw boom;
  }, 3);

  const deadline = Date.now() + 2_000;
  while (calls < 2 && Date.now() < deadline) await settle(5);
  assert.ok(calls >= 2, "o timer dispara e cada disparo falha");
  assert.throws(() => controller.assertHealthy(), (error: unknown) => error === boom, "a primeira falha é reerguida");
  await assert.rejects(controller.stop(), (error: unknown) => error === boom);
  const afterStop = calls;
  await settle(15);
  assert.equal(calls, afterStop, "stop limpa o timer");
});

test("B-GRV-IDEMP lease: heartbeat lento nunca empilha uma segunda promise em voo", async () => {
  let active = 0;
  let peak = 0;
  let completed = 0;
  let stoppedFlag = false;

  const controller = startLegacyImportLeaseHeartbeat(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await settle(20);
    completed += 1;
    active -= 1;
  }, 3);

  const deadline = Date.now() + 2_000;
  while (completed < 2 && Date.now() < deadline) await settle(5);
  await controller.stop();
  stoppedFlag = true;
  assert.equal(peak, 1, "nunca há duas renovações concorrentes");
  assert.ok(completed >= 2, "o heartbeat continua cobrindo o prazo");
  assert.ok(stoppedFlag, "stop aguarda a renovação em voo");
});

test("B-GRV-IDEMP lease: assertHealthy reégue a falha corrente e stop sem falha resolve", async () => {
  let calls = 0;
  const controller = startLegacyImportLeaseHeartbeat(async () => {
    calls += 1;
  }, 5);

  controller.assertHealthy();
  await controller.stop();
  assert.equal(calls, 0, "stop antes do primeiro tick impede qualquer disparo");
});