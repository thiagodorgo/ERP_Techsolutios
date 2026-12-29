import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import express from "express";

import { M03_SCREEN_PERMISSIONS } from "../src/modules/charging/m03-access.contract.js";
import { createImpoundPaymentRouter, IMPOUND_PAYMENT_PERMISSIONS } from "../src/modules/impound-payments/impound-payment.routes.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } from "../src/modules/impound-payments/impound-payment.service.js";
import type { ImpoundLedgerInputsPort, PaymentMethod } from "../src/modules/impound-payments/impound-payment.types.js";
import { PrismaPatioChargeRepository } from "../src/modules/impound-payments/patio-charge.prisma.js";
import { InMemoryPatioChargeRepository, leaseOf } from "../src/modules/impound-payments/patio-charge.repository.js";

const now = new Date("2026-12-27T12:00:00Z");
const payer = { payerName: "Pagador Sintético", payerDocument: "52998224725" };
const done = {
  providerChargeId: "cs_test_boleto",
  payUrl: "https://checkout.example.test/session",
  pixCopyPaste: "pix-sintetico",
  boletoLine: "linha-sintetica",
  boletoUrl: "https://boleto.example.test/guia",
};

function scenario(provider: "stripe" | "asaas", methods: readonly PaymentMethod[], ledgerInputs?: ImpoundLedgerInputsPort) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const yardId = randomUUID();
  const repo = new InMemoryImpoundPaymentRepository({
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD", yardId }),
    findYardAccount: async () => ({ currency: "BRL", isActive: true, status: "active" }),
    settleableDue: async () => ({ dueCents: 1000, currency: "BRL", overAccruedUnreconciled: false }),
  });
  const service = new ImpoundPaymentService(repo, {
    resolve: async (ownerTenantId) => ({
      ok: true, provider, methods,
      account: { scope: "organization", connectionId: randomUUID(), ownerTenantId },
    }),
  }, { isEnabled: async () => true }, () => now, ORGANIZATION_SCOPE_READER, { get: async () => ({}) }, ledgerInputs);
  const actor = { tenantId, userId, roles: [], permissions: [] };
  return {
    repo, service, actor, processId,
    create: (chosen: readonly string[]) => service.create(actor, processId, { ...payer, methods: chosen }),
  };
}

test("T-18 intenção Stripe nasce só com boleto", async () => {
  const { create, repo } = scenario("stripe", ["pix", "credit_card", "boleto"], {
    resolve: async ({ yardId, serviceDueCents, method, at }) => {
      assert.equal(method, "boleto");
      return {
        ok: true,
        value: {
          yardId, serviceDueCents, platformMarginPercentage: "0",
          yardAmountCents: 800, managerAmountCents: 200,
          yardRecipientRef: "yard-test", managerRecipientRef: "manager-test", platformRecipientRef: "PLATFORM_MARGIN",
          tariff: {
            id: randomUUID(), provider: "stripe", currency: "BRL", paymentMethod: "boleto", cardRegion: "not_applicable",
            installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0, calculationRule: "gross_up_minimum_net_v1",
            effectiveFrom: at, createdAt: at, createdBy: null,
          },
          chargeBusinessAt: at,
        },
      };
    },
  });
  const intent = await create(["boleto"]);
  assert.deepEqual(intent.methods, ["boleto"]);
  assert.equal(intent.status, "pending");
  const outbox = repo.outboxForTests();
  assert.deepEqual(outbox.map((row) => ({
    intentId: row.intentId,
    methods: row.ledgers.map((ledger) => ledger.tariff.paymentMethod),
  })), [{ intentId: intent.id, methods: ["boleto"] }]);
});

test("T-18 conexão com Pix, crédito e débito continua válida sem boleto", async () => {
  const { create } = scenario("asaas", ["pix", "credit_card", "debit_card"]);
  assert.deepEqual((await create(["pix"])).methods, ["pix"]);
});

test("T-18 meio desconhecido não grava intenção nem fila", async () => {
  const { create, repo } = scenario("stripe", ["pix", "credit_card"]);
  await assert.rejects(create(["unknown"]), { statusCode: 422, reason: "methods_invalid" });
  assert.deepEqual(repo.allIntentsForTests(), []);
  assert.deepEqual(repo.outboxForTests(), []);
});

test("markDone em memória preserva os quatro campos devolvidos pelo provedor", async () => {
  const repo = new InMemoryPatioChargeRepository();
  const { ledgerId } = repo.add({
    tenantId: randomUUID(), intentId: randomUUID(), ledgerId: randomUUID(),
    provider: "stripe", method: "boleto", amountCents: 1000, dueDate: "2026-12-28",
    externalReference: "pcl_test", ...payer,
  }, now);
  const row = await repo.claimNext(now, 60_000);
  assert.ok(row);
  const received = { ...done };
  assert.equal(await repo.markDone(row, leaseOf(row), received), true);
  received.boletoLine = "valor alterado depois da gravação";
  assert.deepEqual(repo.done, [{ ledgerId, done }]);
});

test("markDone Prisma atribui cada um dos quatro campos ao UPDATE da intenção", async () => {
  const { actor } = scenario("stripe", ["pix", "credit_card"]);
  const writes: Record<string, unknown> = {};
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql[0]?.includes("UPDATE impound_payment_intents")) {
        sql.forEach((fragment, index) => {
          const column = /\b(pay_url|pix_copy_paste|boleto_line|boleto_url)\s*=\s*$/.exec(fragment)?.[1];
          if (column) writes[column] = values[index];
        });
      }
      return 1;
    },
  };
  const client = {
    $transaction: async (work: (executor: typeof tx) => Promise<boolean>) => work(tx),
  } as unknown as PrismaClient;
  const repo = new PrismaPatioChargeRepository(client);
  const row = {
    id: randomUUID(), tenantId: actor.tenantId, ledgerId: randomUUID(),
    kind: "patio_charge_create", status: "LEASED", reference: "patio:test",
    attempts: 1, leaseUntil: now, nextAttemptAt: now, lastErrorCode: null,
  } as const;
  assert.equal(await repo.markDone(row, leaseOf(row), done), true);
  assert.deepEqual(writes, {
    pay_url: done.payUrl, pix_copy_paste: done.pixCopyPaste,
    boleto_line: done.boletoLine, boleto_url: done.boletoUrl,
  });
});

test("GET vivo e histórico guardam linha e URL de boleto com as permissões do link", async () => {
  const { repo, service, create, actor, processId } = scenario("stripe", ["pix", "credit_card"]);
  const intent = await create(["pix"]);
  const linkOnly = { ...intent, methods: ["boleto"] as const, payUrl: done.payUrl };
  repo.seedIntentForTests({ ...linkOnly, ...done });

  const app = express();
  app.use(createImpoundPaymentRouter(async () => service));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const read = IMPOUND_PAYMENT_PERMISSIONS.read;
    const screen = M03_SCREEN_PERMISSIONS.onlinePayment;
    for (const suffix of ["online-payment", "online-payments"]) {
      const get = (permissions: string) => fetch(base + "/impound-processes/" + processId + "/" + suffix, {
        headers: { "x-tenant-id": actor.tenantId, "x-user-id": actor.userId, "x-role": "tenant_admin", "x-permissions": permissions },
      });
      for (const permissions of [screen, read]) {
        const denied = await get(permissions);
        const payload = await denied.text();
        assert.equal(denied.status, 403, payload);
        assert.ok(!payload.includes(done.boletoLine));
        assert.ok(!payload.includes(done.boletoUrl));
      }
      const allowed = await get(read + "," + screen);
      assert.equal(allowed.status, 200);
      const { data } = await allowed.json();
      const dto = suffix === "online-payment" ? data.intent : data[0];
      assert.equal(dto.payUrl, done.payUrl);
      assert.equal(dto.boletoLine, done.boletoLine);
      assert.equal(dto.boletoUrl, done.boletoUrl);

      repo.seedIntentForTests(linkOnly);
      const { data: absent } = await (await get(read + "," + screen)).json();
      const absentDto = suffix === "online-payment" ? absent.intent : absent[0];
      assert.equal(absentDto.payUrl, done.payUrl);
      assert.equal(absentDto.boletoLine, null);
      assert.equal(absentDto.boletoUrl, null);
      repo.seedIntentForTests({ ...linkOnly, ...done });
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
