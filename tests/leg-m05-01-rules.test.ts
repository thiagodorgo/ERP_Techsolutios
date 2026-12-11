import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  InMemoryPayoutRepository,
  PayoutService,
} from "../src/modules/payouts/index.js";

const actor = (tenantId: string) => ({ tenantId, userId: randomUUID() });

test("T-01: DRAFT confirmado por pátio preserva zero ACTIVE e ausência continua ausente", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(
    repository,
    () => new Date("2026-12-11T12:00:00.000Z"),
  );
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const user = actor(tenantId);

  const recipient = await service.createRecipient(user, {
    yardId,
    displayName: "Pátio sintético",
    paymentAccountRef: "acct_synthetic_01",
  });
  const draft = await service.createDraftRule(user, {
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "0",
    reason: "Cadastro inicial sintético",
  });

  assert.equal(draft.status, "DRAFT");
  assert.equal(
    await service.getActiveRule(user, { yardId, scope: "YARD" }),
    null,
  );
  await assert.rejects(
    service.activateDraftRule(user, draft.id, {
      reason: "não pode ativar antes da confirmação",
    }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "reason" in error &&
      (error as { reason?: unknown }).reason === "recipient_not_eligible",
  );

  await service.confirmRecipientAccount(user, recipient.id);
  const active = await service.activateDraftRule(user, draft.id, {
    reason: "Percentual confirmado pelo cliente",
  });
  assert.equal(active.status, "ACTIVE");
  assert.equal(active.percentage, "0.000000");
  assert.equal(active.version, 1);
  assert.equal(
    (await service.getActiveRule(user, { yardId, scope: "YARD" }))?.id,
    active.id,
  );
  assert.equal(
    await service.getActiveRule(user, { yardId: randomUUID(), scope: "YARD" }),
    null,
    "ausência de regra não pode ser convertida em zero",
  );
});

test("T-08: campos mortos do legado não ativam nem importam regra operacional", async () => {
  const repository = new InMemoryPayoutRepository();
  const service = new PayoutService(repository);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const user = actor(tenantId);
  const recipient = await service.createRecipient(user, {
    yardId,
    displayName: "Recebedor sintético",
  });

  const draft = await service.createDraftRule(user, {
    yardId,
    scope: "YARD",
    recipientId: recipient.id,
    percentage: "12.5",
    reason: "Candidato fictício para conferência",
    patio_split: { ps_perc: "99" },
    ips_perc: "88",
  } as never);

  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.percentage, "12.500000");
  assert.equal(
    await service.getActiveRule(user, { yardId, scope: "YARD" }),
    null,
  );
  assert.equal(
    repository.listRules(tenantId).length,
    1,
    "não nasce regra paralela a partir dos campos mortos",
  );
});
