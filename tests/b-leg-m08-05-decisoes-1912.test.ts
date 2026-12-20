import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { toNotificationLetterDto } from "../src/modules/impound/impound.notification-dispatch.dto.js";
import type { NotificationLetter } from "../src/modules/impound/impound.notification-dispatch.types.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { NotificationActorContext } from "../src/modules/impound/impound.notifications.types.js";
import {
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { toPortalDashboardDto } from "../src/modules/authority/authority-portal.dto.js";

const DAY = 86_400_000;

function actor(tenantId: string, userId = randomUUID()): NotificationActorContext {
  return { tenantId, userId, roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify"] };
}

async function issuedOwner(channel: "POSTAL" | "SNE" | "PHONE_MESSAGE", arNumber?: string) {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const enteredAt = new Date(Date.now() - 100 * DAY);
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId: randomUUID(),
    originAuthority: "Autoridade Sintética",
    unidentifiedReason: "Teste das decisões de 19/12",
    completedAt: enteredAt,
    actorId: userId,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: userId },
  });
  const due = await getMemoryNotificationRepositoryForTests().markDue({
    tenantId,
    processId: process.id,
    kind: "OWNER_INITIAL",
    dueAt: new Date(Date.now() - DAY),
    occurredAt: new Date(Date.now() - DAY),
    actorId: userId,
  });
  assert.ok(due.notification);
  const service = createMemoryNotificationService();
  await service.issue(actor(tenantId, userId), process.id, due.notification.id, {
    channel,
    issued_at: new Date(Date.now() - 70 * DAY).toISOString(),
    recipient_label: "Destinatário sintético",
    ar_number: arNumber,
  });
  return { tenantId, userId, processId: process.id, notificationId: due.notification.id, service };
}

test("T-1912-01 carta declara envio manual e não cria contrato de fornecedor", () => {
  const letter: NotificationLetter = {
    deliveryMode: "MANUAL",
    source: "preview",
    restricted: false,
    recipient: { label: "Proprietário", hasAddress: false, name: null, address: null, documentType: null, documentNumber: null, phone: null },
    buyer: null,
    issuer: { organizationName: null, branchCity: null, branchAddress: null, branchPhone: null, branchEmail: null, footer: { address: "", phone: "", email: "" } },
    marks: { primaryLogoAvailable: false },
  };
  const dto = toNotificationLetterDto(letter);
  assert.equal(dto.data.deliveryMode, "MANUAL");
});

test("T-1912-02 portal da autoridade não oferece notificações em DTO, rota ou bundle", async () => {
  assert.equal("notifications" in toPortalDashboardDto([]), false);
  for (const file of [
    "src/modules/authority/authority-portal.routes.ts",
    "src/modules/authority/authority-portal.dto.ts",
    "portals/authority-portal/src/api.ts",
    "portals/authority-portal/src/main.ts",
  ]) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /["'`]\/[^"'`]*(?:notifications|dispatches|ar-number)[^"'`]*["'`]/i, file);
  }
});

test("T-1912-03 PHONE_MESSAGE exige data, grava autor e rejeita AR", async () => {
  const ctx = await issuedOwner("PHONE_MESSAGE");
  const [row] = await ctx.service.dispatchService!.list(actor(ctx.tenantId, ctx.userId), ctx.processId, ctx.notificationId);
  assert.equal(row?.channel, "PHONE_MESSAGE");
  assert.equal(row?.createdBy, ctx.userId);
  assert.ok(row?.sentAt);
  await assert.rejects(() => issuedOwner("PHONE_MESSAGE", "AR123"), (error: unknown) => {
    const value = error as { statusCode?: number; reason?: string };
    return value.statusCode === 400 && value.reason === "ar_not_allowed";
  });
});

test("T-1912-04 contato telefônico não produz data jurídica de entrega/tentativa", async () => {
  const ctx = await issuedOwner("PHONE_MESSAGE");
  const summary = await ctx.service.dispatchService!.getOwnerArSummary(ctx.tenantId, ctx.processId);
  assert.equal(summary.source, "none");
  assert.equal(summary.deliveryOrAttemptAt, undefined);
});

test("T-1912-05 prazo jurídico usa returned_at de AR postal/SNE e nunca sent_at", async () => {
  const ctx = await issuedOwner("SNE", "SNE123");
  const [row] = await ctx.service.dispatchService!.list(actor(ctx.tenantId, ctx.userId), ctx.processId, ctx.notificationId);
  assert.ok(row);
  const returnedAt = new Date(row.sentAt.getTime() + 10 * DAY);
  await ctx.service.dispatchService!.recordReturn(
    actor(ctx.tenantId, ctx.userId),
    ctx.processId,
    ctx.notificationId,
    row.id,
    { returned_at: returnedAt.toISOString(), result: "REFUSED" },
  );
  const summary = await ctx.service.dispatchService!.getOwnerArSummary(ctx.tenantId, ctx.processId);
  assert.equal(summary.deliveryOrAttemptAt?.toISOString(), returnedAt.toISOString());
  assert.notEqual(summary.deliveryOrAttemptAt?.toISOString(), row.sentAt.toISOString());
});
