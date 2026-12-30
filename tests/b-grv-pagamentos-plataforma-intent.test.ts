import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import {
  ImpoundPaymentService,
  ORGANIZATION_SCOPE_READER,
  type ImpoundProcessScopePort,
} from "../src/modules/impound-payments/impound-payment.service.js";
import { paymentRequestDigest } from "../src/modules/impound-payments/impound-payment.validators.js";
import { ProviderTariffError } from "../src/modules/subscription-billing/providers/provider-tariff.service.js";
import type {
  ImpoundLedgerInputs,
  ImpoundPaymentActorContext,
  PaymentConnectionPort,
} from "../src/modules/impound-payments/impound-payment.types.js";

// B-GRV-PAGAMENTOS-PLATAFORMA · CA-01, CA-02 e CA-04, em memória e sem rede.

const BODY = { payerName: "Pessoa de Teste", payerDocument: "529.982.247-25", methods: ["pix"], clientActionId: "acao-1" };

function setup(options: { yardId?: string; process?: ImpoundProcessScopePort; tariffFailure?: Error } = { yardId: randomUUID() }) {
  const repository = new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => ({
      processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD",
      ...(options.yardId ? { yardId: options.yardId } : {}),
    }),
    settleableDue: async () => ({ dueCents: 10_000, overAccruedUnreconciled: false, currency: "BRL" }),
  });
  const connectionId = randomUUID();
  const resolvedYards: Array<string | undefined> = [];
  const connection: PaymentConnectionPort = {
    resolve: async (tenantId, yardId) => {
      resolvedYards.push(yardId);
      return {
        ok: true, provider: "stripe", methods: ["pix", "credit_card"],
        account: { scope: "organization", connectionId, ownerTenantId: tenantId },
      };
    },
  };
  const ledgerYards: string[] = [];
  const service = new ImpoundPaymentService(repository, connection, { isEnabled: async () => true }, undefined,
    ORGANIZATION_SCOPE_READER, options.process ?? { get: async () => ({ yardId: options.yardId ?? null }) }, {
      async resolve(input) {
        ledgerYards.push(input.yardId);
        const value: ImpoundLedgerInputs = {
          yardId: input.yardId, serviceDueCents: input.serviceDueCents, platformMarginPercentage: null,
          yardAmountCents: input.serviceDueCents, managerAmountCents: 0, yardRecipientRef: "yard:server",
          managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
          tariff: {
            id: "3f0c1b52-6b1e-4c7a-9d53-0a4f5b8f2c11", provider: "stripe", currency: "BRL", paymentMethod: "pix",
            cardRegion: "not_applicable", installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
            calculationRule: "gross_up_minimum_net_v1", effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            createdBy: null, createdAt: new Date("2026-01-01T00:00:00.000Z"),
          },
          chargeBusinessAt: input.at,
        };
        if (options.tariffFailure) {
          Object.defineProperty(value.tariff, "fixedFeeCents", { get() { throw options.tariffFailure; } });
        }
        return { ok: true, value };
      },
    });
  const user: ImpoundPaymentActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] };
  const written = () => ({
    intents: repository.allIntentsForTests().length,
    refs: repository.allRefsForTests().length,
    queue: repository.outboxForTests().length,
    ledgers: repository.outboxForTests().reduce((sum, line) => sum + line.ledgers.length, 0),
  });
  return { repository, service, user, written, ledgerYards, resolvedYards };
}

const NOTHING = { intents: 0, refs: 0, queue: 0, ledgers: 0 };
const ONE = { intents: 1, refs: 1, queue: 1, ledgers: 1 };

test("CA-04 · mesma chave com corpo diferente responde 409 sem mutação", async () => {
  const { repository, service, user, written } = setup();
  const processId = randomUUID();
  const first = await service.create(user, processId, BODY);
  assert.match(first.requestDigest ?? "", /^[0-9a-f]{64}$/);
  const before = structuredClone(repository.allIntentsForTests());

  // O mesmo pedido escrito de outro jeito continua sendo o mesmo pedido.
  assert.equal((await service.create(user, processId.toUpperCase(), { ...BODY, payerDocument: "52998224725", payerName: "  Pessoa  de Teste " })).id, first.id);
  for (const change of [
    { payerName: "Outra Pessoa" }, { payerDocument: "111.444.777-35" }, { methods: ["credit_card"] }, { methods: ["pix", "credit_card"] },
  ]) {
    await assert.rejects(service.create(user, processId, { ...BODY, ...change }), {
      statusCode: 409, reason: "client_action_id_payload_mismatch",
    }, JSON.stringify(change));
  }
  assert.deepEqual(repository.allIntentsForTests(), before);
  assert.deepEqual(written(), ONE);
});

test("CA-04 · a ordem dos meios não muda o pedido", async () => {
  const { service, user } = setup();
  const processId = randomUUID();
  const first = await service.create(user, processId, { ...BODY, methods: ["credit_card", "pix"] });
  assert.equal((await service.create(user, processId, { ...BODY, methods: ["pix", "credit_card"] })).id, first.id);
  const data = { payerName: "Pessoa de Teste", payerDocument: "52998224725" };
  assert.equal(paymentRequestDigest(processId, { ...data, methods: ["pix", "credit_card"] }),
    paymentRequestDigest(processId, { ...data, methods: ["credit_card", "pix"] }));
});

test("CA-04 · intenção antiga sem impressão do pedido recusa o replay", async () => {
  const { repository, service, user, written } = setup();
  const processId = randomUUID();
  const first = await service.create(user, processId, BODY);
  repository.seedIntentForTests({ ...first, requestDigest: undefined });
  await assert.rejects(service.create(user, processId, BODY), { statusCode: 409, reason: "client_action_id_payload_mismatch" });
  assert.deepEqual(written(), ONE);
});

test("CA-04 · vinte pedidos iguais concorrentes geram uma intenção, um livro e uma fila", async () => {
  const { service, user, written } = setup();
  const processId = randomUUID();
  const intents = await Promise.all(Array.from({ length: 20 }, () => service.create(user, processId, BODY)));
  assert.equal(new Set(intents.map(intent => intent.id)).size, 1);
  assert.deepEqual(written(), ONE);
});

test("CA-02 · processo sem pátio responde 422 sem escrita", async () => {
  // Pela leitura do processo e, se ele perder o pátio depois dela, pela leitura sob a trava.
  for (const process of [{ get: async () => ({ yardId: null }) }, { get: async () => ({}) }]) {
    const { service, user, written, ledgerYards, resolvedYards } = setup({ process });
    await assert.rejects(service.create(user, randomUUID(), BODY), { statusCode: 422, reason: "process_yard_missing" });
    assert.deepEqual(written(), NOTHING);
    assert.deepEqual(ledgerYards, []);
    if ("yardId" in await process.get()) assert.deepEqual(resolvedYards, [], "sem pátio não há conta a procurar");
  }
});

test("CA-02 · o livro usa o pátio do processo travado", async () => {
  const yardId = randomUUID();
  const { repository, service, user, ledgerYards, resolvedYards } = setup({ yardId });
  await service.create({ ...user, yardIds: [randomUUID(), yardId] } as ImpoundPaymentActorContext, randomUUID(), BODY);
  assert.deepEqual([...new Set(ledgerYards)], [yardId]);
  assert.deepEqual([...new Set(resolvedYards)], [yardId]);
  assert.equal(repository.outboxForTests()[0]?.ledgers[0]?.yardId, yardId);
});

test("CA-02 · o pátio trocado antes da trava não grava com o pátio antigo", async () => {
  const yardId = randomUUID();
  const { service, user, written } = setup({ yardId, process: { get: async () => ({ yardId: randomUUID() }) } });
  await assert.rejects(service.create(user, randomUUID(), BODY), { statusCode: 409, reason: "yard_changed" });
  assert.deepEqual(written(), NOTHING);
});

test("CA-01 · identidade quebrada no cálculo responde 500 sem escrita", async () => {
  const { service, user, written } = setup({
    yardId: randomUUID(), tariffFailure: new ProviderTariffError("gross_up_identity_broken", "detalhe interno", 500),
  });
  await assert.rejects(service.create(user, randomUUID(), BODY), {
    statusCode: 500, reason: "gross_up_identity_broken", message: "Unexpected error.",
  });
  assert.deepEqual(written(), NOTHING);
});
