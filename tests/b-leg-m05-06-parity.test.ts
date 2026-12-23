import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { toProcessNotificationListDto } from "../src/modules/impound/impound.notifications.dto.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import { NOTIFICATION_STATUSES, type NotificationActorContext, type ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";

const DAY = 86_400_000;
const ORG_WIDE: UserAccessScopeReader = {
  async listByUserForTenant() {
    return [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null, jurisdiction_profile_id: null }];
  },
};

function actor(tenantId: string): NotificationActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:notify"] };
}

async function processFor(tenantId: string, enteredAt: Date): Promise<string> {
  const profileId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade sintética",
    unidentifiedReason: "Teste de paridade",
    completedAt: enteredAt,
    occurredAt: enteredAt,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt },
  });
  getMemoryNotificationRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30 });
  return process.id;
}

test("T-19 · consulta 020 preserva dueAt/issuedAt por registro e 021 mantém as quatro situações fixas", () => {
  const tenantId = randomUUID();
  const processId = randomUUID();
  const base = new Date("2026-12-01T12:00:00.000Z");
  const rows: ProcessNotification[] = NOTIFICATION_STATUSES.map((status, index) => ({
    id: randomUUID(),
    tenantId,
    processId,
    kind: "OWNER_INITIAL",
    status,
    dueAt: new Date(base.getTime() + index * DAY),
    issuedAt: status === "ISSUED" ? new Date(base.getTime() + 9 * DAY) : undefined,
    createdAt: new Date(base.getTime() + (20 + index) * DAY),
    updatedAt: new Date(base.getTime() + (20 + index) * DAY),
  }));

  const dto = toProcessNotificationListDto(rows).items;
  assert.deepEqual(dto.map((item) => item.status), ["DUE", "ISSUED", "WAIVED", "FAILED"], "021 não aceita situação livre");
  assert.deepEqual(dto.map((item) => item.dueAt), rows.map((item) => item.dueAt.toISOString()), "020 expõe o marco da linha, não createdAt");
  assert.equal(dto[1]!.issuedAt, rows[1]!.issuedAt!.toISOString(), "a data do fato permanece ligada à linha ISSUED correta");
  assert.notEqual(dto[0]!.dueAt, dto[0]!.createdAt, "prazo e registro são instantes distintos");
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.status_notificacao.payloadFields, ["sn_id", "sn_empresa", "sn_descricao", "sn_apagado"], "o acervo conserva a fonte rastreável de 021");
});

test("T-14 · regressão integrada 017/018: fila → registro com datas → saída da fila e trilha", async () => {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  const tenantId = randomUUID();
  const enteredAt = new Date(Date.now() - 20 * DAY);
  const processId = await processFor(tenantId, enteredAt);
  const who = actor(tenantId);
  const service = createMemoryNotificationService(ORG_WIDE);

  const before = await service.listToNotify(who, { page: "1", pageSize: "25" });
  assert.equal(before.items.some((item) => item.vehicle.processId === processId && item.kind === "OWNER_INITIAL"), true, "a fila contém o marco OWNER_INITIAL sem registro");

  const fact = new Date(Date.now() - 5 * DAY);
  const registered = await service.registerPerformed(who, processId, { channel: "POSTAL", issued_at: fact.toISOString(), ar_number: "AR020021" });
  assert.equal(registered.status, "ISSUED");
  assert.equal(registered.issuedAt?.toISOString(), fact.toISOString(), "issuedAt é a data do fato");
  assert.notEqual(registered.createdAt.toISOString(), registered.issuedAt?.toISOString(), "createdAt é a data do registro");

  const after = await service.listToNotify(who, { page: "1", pageSize: "25" });
  assert.equal(after.items.some((item) => item.vehicle.processId === processId && item.kind === "OWNER_INITIAL"), false, "ISSUED sai da fila");
  const trail = await service.list(who, processId);
  assert.equal(trail.length, 1);
  assert.equal(trail[0]!.id, registered.id);
  assert.equal(trail[0]!.dueAt.getTime(), enteredAt.getTime() + 10 * DAY, "020 preserva a data do marco normativo");
});
