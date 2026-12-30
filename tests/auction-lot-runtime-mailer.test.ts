import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { env } from "../src/config/env.js";
import { EmailDeliveryError } from "../src/infra/email/transactional-email.js";
import { getMemoryAuctionLotDispatchRepositoryForTests } from "../src/modules/auction/auction-lot-dispatch.repository.js";
import { buildLotMail, createAuctionLotMailerFromEnv, DisabledAuctionLotMailer } from "../src/modules/auction/auction-lot-mailer.js";
import { TlsAuctionLotSmtpTransport, type SmtpOutgoingMail } from "../src/modules/auction/auction-lot-smtp-mailer.js";
import { createDefaultAuctionLotDispatchService, resetAuctionLotDispatchRuntimeForTests } from "../src/modules/auction/auction.runtime.js";

const configured = {
  AUCTION_LOT_EMAIL_PROVIDER: "smtp" as const,
  AUCTION_LOT_SMTP_HOST: "smtp.example.invalid",
  AUCTION_LOT_SMTP_PORT: 587,
  AUCTION_LOT_SMTP_USERNAME: "synthetic-user",
  AUCTION_LOT_SMTP_PASSWORD: "synthetic-password",
  AUCTION_LOT_SMTP_TIMEOUT_MS: 1000,
};

function configure(t: TestContext, overrides: Partial<typeof configured> = {}) {
  const previous = Object.fromEntries(Object.keys(configured).map((key) => [key, env[key as keyof typeof configured]]));
  Object.assign(env, configured, overrides);
  resetAuctionLotDispatchRuntimeForTests();
  t.after(() => {
    Object.assign(env, previous);
    resetAuctionLotDispatchRuntimeForTests();
  });
}

const actor = { tenantId: randomUUID(), userId: randomUUID() };
const eventId = randomUUID();
const dispatchId = randomUUID();

test("L4 runtime: configuração SMTP completa libera a tentativa e usa transporte dublado", async (t) => {
  configure(t);
  const repository = getMemoryAuctionLotDispatchRepositoryForTests();
  const now = new Date("2026-12-28T12:00:00.000Z");
  t.mock.method(repository, "findDispatch", async (tenant: string, event: string, dispatch: string) => {
    assert.deepEqual([tenant, event, dispatch], [actor.tenantId, eventId, dispatchId]);
    return {
      id: dispatchId, tenantId: actor.tenantId, eventId, eventBranchId: null, branchId: null,
      auctioneerId: randomUUID(), recipientEmail: "recipient@example.invalid", vehicleYardIds: [],
      status: "READY", artifactRef: "synthetic-artifact", version: 1, itemCount: 1,
      createdAt: now, updatedAt: now,
    };
  });
  const attempt = t.mock.method(repository, "createSendAttempt", async (_input: Parameters<typeof repository.createSendAttempt>[0]) => ({ attemptId: randomUUID(), attemptNo: 1 }));
  const sent: SmtpOutgoingMail[] = [];
  t.mock.method(TlsAuctionLotSmtpTransport.prototype, "send", async (mail: SmtpOutgoingMail) => {
    sent.push(mail);
    return { messageId: "synthetic-receipt" };
  });

  const service = await createDefaultAuctionLotDispatchService();
  const result = await service.send(actor, eventId, dispatchId);
  assert.equal(attempt.mock.callCount(), 1);
  assert.equal(attempt.mock.calls[0].arguments[0].tenantId, actor.tenantId);
  assert.deepEqual(await createAuctionLotMailerFromEnv().send(result.mail), { messageId: "synthetic-receipt" });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].recipients, ["recipient@example.invalid"]);
  assert.deepEqual(result.mail.attachments, []);
});

test("L4 runtime: padrão desligado mantém recusa com motivo e zero tentativas", async (t) => {
  configure(t);
  Object.assign(env, { AUCTION_LOT_EMAIL_PROVIDER: "disabled" });
  const repository = getMemoryAuctionLotDispatchRepositoryForTests();
  const lookup = t.mock.method(repository, "findDispatch");
  const attempt = t.mock.method(repository, "createSendAttempt");
  const service = await createDefaultAuctionLotDispatchService();
  await assert.rejects(service.send(actor, eventId, dispatchId), { statusCode: 503, reason: "lot_mail_provider_unavailable" });
  assert.ok(createAuctionLotMailerFromEnv() instanceof DisabledAuctionLotMailer);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(attempt.mock.callCount(), 0);
});

for (const key of ["AUCTION_LOT_SMTP_HOST", "AUCTION_LOT_SMTP_USERNAME", "AUCTION_LOT_SMTP_PASSWORD"] as const) {
  test(`L4 runtime: falta de ${key} mantém serviço e consumidor fechados`, async (t) => {
    configure(t, { [key]: "" });
    const transport = t.mock.method(TlsAuctionLotSmtpTransport.prototype, "send", async () => ({ messageId: "unexpected" }));
    const repository = getMemoryAuctionLotDispatchRepositoryForTests();
    const attempt = t.mock.method(repository, "createSendAttempt");
    const service = await createDefaultAuctionLotDispatchService();
    await assert.rejects(service.send(actor, eventId, dispatchId), { statusCode: 503, reason: "lot_mail_provider_unavailable" });
    const mailer = createAuctionLotMailerFromEnv();
    assert.ok(mailer instanceof DisabledAuctionLotMailer);
    await assert.rejects(mailer.send(buildLotMail({
      from: "sender@example.invalid", to: "recipient@example.invalid", cc: [], subject: "Lote", text: "Lote sintético",
    })), (error: unknown) => error instanceof EmailDeliveryError && error.failureClass === "config");
    assert.equal(transport.mock.callCount(), 0);
    assert.equal(attempt.mock.callCount(), 0);
  });
}
