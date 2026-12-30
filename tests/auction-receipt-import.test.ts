import { NotificationDispatchService } from "../src/modules/impound/impound.notification-dispatch.service.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests, resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

test("AR em massa aplica uma vez, reconhece repetição e guarda o que não casa com motivo", async () => {
  resetImpoundRuntimeForTests(); resetNotificationRuntimeForTests();
  const tenantId = randomUUID(), processId = randomUUID(), userId = randomUUID();
  const now = new Date(), sentAt = new Date(now.getTime() - 10 * 86_400_000), returnedAt = new Date(now.getTime() - 8 * 86_400_000);
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ id: processId, tenantId, profileId: randomUUID(), vehicleUnidentified: false, vehiclePlate: "ABC1D23", originAuthority: "Autoridade municipal", status: "ACTIVE_CUSTODY", enteredAt: new Date(now.getTime() - 90 * 86_400_000), custodySeqHead: 0, createdAt: now, updatedAt: now });
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const notifications = getMemoryNotificationRepositoryForTests();
  const marked = await notifications.markDue({ tenantId, processId, kind: "OWNER_INITIAL", dueAt: sentAt, occurredAt: sentAt });
  const notificationId = marked.notification!.id;
  await notifications.issue({ tenantId, processId, notificationId, channel: "POSTAL", issuedAt: sentAt, occurredAt: sentAt, actorId: userId, firstDispatch: { arNumber: "AR-SINTETICO-1", recipientLabel: "Destinatário sintético", createdBy: userId } });
  const app = express(); app.use(express.json()); app.use("/api/v1", createAuctionRouter());
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-receipt-imports`;
  const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": "impound:notify,impound:read" };
  const rows = [
    { plate: "ABC1D23", ar_number: "AR-SINTETICO-1", returned_at: returnedAt.toISOString(), result: "DELIVERED" },
    { plate: "XYZ9K88", ar_number: "AR-NAO-LOCALIZADO", returned_at: returnedAt.toISOString(), result: "DELIVERED" },
  ];
  const actionId = randomUUID();
  const call = async (id: string, input = rows) => {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ client_action_id: id, rows: input }) });
    const text = await response.text();
    const body = response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) as { data?: { id: string; interrupted?: boolean; rows: { status: string; reason: string | null }[] }; error?: { reason: string } } : {};
    return { status: response.status, body };
  };
  try {
    const originalReturn = NotificationDispatchService.prototype.recordReturn;
    NotificationDispatchService.prototype.recordReturn = async function () { throw new Error("falha sintetica antes de gravar o retorno"); };
    let interrupted: Awaited<ReturnType<typeof call>>;
    try { interrupted = await call(actionId); }
    finally { NotificationDispatchService.prototype.recordReturn = originalReturn; }
    assert.equal(interrupted.status, 200);
    assert.equal(interrupted.body.data?.interrupted, true);
    assert.deepEqual(interrupted.body.data?.rows.map((row) => [row.status, row.reason]), [["WAITING", "receipt_pending"], ["WAITING", "receipt_pending"]]);
    const first = await call(actionId);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.data?.rows.map((row) => [row.status, row.reason]), [["APPLIED", null], ["WAITING", "receipt_not_matched"]]);
    const before = (await getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId)).length;
    const replay = await call(actionId);
    assert.deepEqual(replay.body, first.body);
    assert.equal((await getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId)).length, before);
    const repeated = await call(randomUUID());
    assert.equal(repeated.body.data?.rows[0].status, "REPLAYED");
    const differs = await call(randomUUID(), [{ ...rows[0], result: "REFUSED" }]);
    assert.equal(differs.body.data?.rows[0].reason, "receipt_return_differs");
    const changed = await call(actionId, [{ ...rows[0], result: "REFUSED" }]);
    assert.equal(changed.status, 409);
    const invalidDate = await call(randomUUID(), [{ ...rows[0], returned_at: "2026-02-31T12:00:00Z" }]);
    assert.equal(invalidDate.body.data?.rows[0].reason, "receipt_input_invalid");
    const [dispatch] = await createMemoryNotificationService().dispatchService!.list({ tenantId, userId }, processId, notificationId);
    assert.equal(dispatch.result, "DELIVERED");
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
