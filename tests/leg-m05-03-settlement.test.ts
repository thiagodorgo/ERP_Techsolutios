import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { PrismaPayoutObligationRepository } from "../src/modules/payouts/payout-obligation-prisma.repository.js";
import { PrismaPayoutSettlementRepository } from "../src/modules/payouts/payout-settlement-prisma.repository.js";
import type { LegacyObligationConfirmationPort } from "../src/modules/payouts/payout-legacy-confirmation.port.js";
import type {
  LegacyChargePosition,
  LegacyObligationPaymentConfirmation,
  NewObligationPaymentConfirmation,
  PayoutObligationPaymentConfirmation,
  PayoutObligationReceipt,
  PayoutObligationReceiptReader,
} from "../src/modules/payouts/payout-obligation.types.js";
import {
  newPayoutDisposition,
  persistPayoutObligationReceipt,
  settleConfirmedPayoutCredits,
  type PayoutCreditBinding,
  type PayoutCreditStore,
} from "../src/modules/payouts/payout-settlement.service.js";

const obligation = {
  tenantId: "tenant-fixture",
  yardId: "yard-fixture",
  obligationKey: "tenant-fixture:acervo:titulo-42:parcela-1",
};
const facts = {
  currency: "BRL",
  accumulatedCents: 10_000,
  state: "PAID",
  confirmedAt: "2026-12-28T12:00:00Z",
  recipientCredits: [],
} as const;
const newPayment: NewObligationPaymentConfirmation = {
  ...obligation,
  ...facts,
  channel: "NEW",
  paymentRef: "new-payment-7",
  expectedCents: 10_000,
  evidenceRef: "fixture-requery-7",
};
const legacyPayment: LegacyObligationPaymentConfirmation = {
  ...obligation,
  channel: "LEGACY",
  paymentRef: "old-payment-3",
  expectedCents: 10_000,
};
const legacyCredit = {
  recipientRef: "partner-fixture",
  creditRef: "old-credit-1",
  creditedCents: 6_000,
  creditedAt: facts.confirmedAt,
};
const finalPosition = {
  state: "FINAL_WITHOUT_PARTNER_CREDIT",
  obligationKey: obligation.obligationKey,
  evidenceRef: "fixture-closing-statement",
} as const;

function settlementFixture(options: { withLegacyEvidence?: boolean; credited?: boolean } = {}) {
  const receipts: PayoutObligationReceipt[] = [];
  const legacyLookups: string[] = [];
  // Double de fixture: fornece fatos sintéticos, sem extrato ou assinatura de produção.
  const legacyConfirmationDouble: LegacyObligationConfirmationPort = {
    async findBySource(source) {
      assert.deepEqual(source, { ...obligation, paymentRef: legacyPayment.paymentRef });
      legacyLookups.push(source.paymentRef);
      if (options.withLegacyEvidence === false) return undefined;
      return {
        ...obligation,
        ...facts,
        confirmedAt: "2026-12-28T11:59:00Z",
        paymentRef: legacyPayment.paymentRef,
        evidenceRef: "fixture-imported-statement",
        recipientCredits: options.credited ? [legacyCredit] : [],
      };
    },
  };
  const reader: PayoutObligationReceiptReader = {
    async findBySource(source) {
      return receipts.find((receipt) =>
        receipt.tenantId === source.tenantId &&
        receipt.channel === source.channel &&
        receipt.paymentRef === source.paymentRef);
    },
    async findPrimary(tenantId, obligationKey) {
      return receipts.find((receipt) =>
        receipt.tenantId === tenantId &&
        receipt.obligationKey === obligationKey &&
        receipt.kind === "PRIMARY");
    },
  };
  const context = {
    receipts: {
      ...reader,
      async lockObligation(scope: typeof obligation) {
        assert.deepEqual(scope, obligation);
        return true;
      },
      async save(decision: Parameters<Parameters<typeof persistPayoutObligationReceipt>[1]["receipts"]["save"]>[0]) {
        receipts.push(decision.receipt);
      },
    },
    legacyConfirmation: legacyConfirmationDouble,
  };
  async function confirm(
    payment: PayoutObligationPaymentConfirmation,
    legacyChargePosition?: LegacyChargePosition,
  ) {
    return persistPayoutObligationReceipt(
      { payment, legacyChargePosition },
      context,
    );
  }
  return { confirm, receipts, legacyLookups, context };
}

const binding: PayoutCreditBinding = {
  ...obligation, processId: "fixture-process", intentId: "fixture-intent", provider: "stripe",
  paymentRef: newPayment.paymentRef, account: { scope: "organization", connectionId: "fixture-connection" },
};
test("T-07/M54 · a trava da obrigação é a mesma em processos diferentes e antecede a trava da linha", async () => {
  const calls: unknown[][] = [];
  const tx = {
    async $executeRaw(_sql: TemplateStringsArray, key: string) {
      calls.push(["obligation", key]);
      return 1;
    },
    async $queryRaw(_sql: TemplateStringsArray, tenantId: string, processId: string) {
      calls.push(["process", tenantId, processId]);
      return [{ tenant_id: tenantId, status: "OPEN", yard_id: obligation.yardId }];
    },
  } as unknown as Prisma.TransactionClient;

  for (const processId of ["process-old", "process-new"]) {
    assert.equal(await new PrismaPayoutObligationRepository(tx, processId).lockObligation(obligation), true);
  }
  const key = `legacy_obligation:${obligation.tenantId}:${obligation.obligationKey}`;
  assert.deepEqual(calls, [
    ["obligation", key], ["process", obligation.tenantId, "process-old"],
    ["obligation", key], ["process", obligation.tenantId, "process-new"],
  ]);
});

test("T-PLAT-04: o esperado da baixa é o total do livro (com tarifa); o repasse conserva o bruto sem margem interna", async () => {
  const money = (value: string) => ({ toFixed: () => value });
  const tx = {
    payoutCharge: { async findFirst() {
      return {
        gross_amount: money("102.50"),
        intent: {
          currency: "BRL", provider: "stripe", payment_connection_id: "fixture-connection",
          payment_group_id: null, payment_group_connection_id: null,
          payment_ledgers: [{ amount_cents: 10_500 }],
        },
        allocations: [
          { id: "residual", kind: "RESIDUAL", recipient_id: "manager", payment_account_ref: "external", amount: money("7.00"), status: "SENT" },
          { id: "margin", kind: "PLATFORM_MARGIN", recipient_id: "platform", payment_account_ref: null, amount: money("2.50"), status: "CALCULATED" },
        ],
      };
    } },
  } as unknown as Prisma.TransactionClient;
  const charge = await new PrismaPayoutSettlementRepository(tx).readCharge(binding);
  assert.equal(charge?.grossCents, 10_500);
  assert.deepEqual(charge?.allocations, [
    { id: "residual", recipientRef: "manager", accountRef: "external", amountCents: 700, status: "SENT" },
  ]);
});

test("T-PLAT-04b: sem livro de cobrança, o esperado cai no bruto do repasse (sem tarifa)", async () => {
  const money = (value: string) => ({ toFixed: () => value });
  const tx = {
    payoutCharge: { async findFirst() {
      return {
        gross_amount: money("102.50"),
        intent: { currency: "BRL", provider: "stripe", payment_connection_id: "fixture-connection",
          payment_group_id: null, payment_group_connection_id: null, payment_ledgers: [] },
        allocations: [],
      };
    } },
  } as unknown as Prisma.TransactionClient;
  const charge = await new PrismaPayoutSettlementRepository(tx).readCharge(binding);
  assert.equal(charge?.grossCents, 10_250);
});

const firstCredit = { ...legacyCredit, creditRef: "credit-one", accountRef: "account-one" };
const secondCredit = {
  ...firstCredit, recipientRef: "other-partner", creditRef: "credit-two", accountRef: "account-two", creditedCents: 4000,
};

function creditFixture() {
  const fixture = settlementFixture();
  const parts = [firstCredit, secondCredit].map((credit, index) => ({
    id: String(index), recipientRef: credit.recipientRef, accountRef: credit.accountRef,
    amountCents: credit.creditedCents, status: "SENT",
  }));
  const recorded = new Map<string, typeof firstCredit>();
  const credits: PayoutCreditStore = {
    async readCharge() {
      return { account: binding.account, provider: binding.provider, currency: "BRL", grossCents: 10000, allocations: parts };
    },
    async hasRecordedCredit(_tenantId, id, credit) {
      if (id === null) return [...recorded.values()].some(saved => saved.creditRef === credit.creditRef);
      const saved = recorded.get(id);
      return saved?.creditRef === credit.creditRef && saved.creditedAt === credit.creditedAt;
    },
    async insertCredit(creditBinding, id, credit) {
      assert.deepEqual(creditBinding, binding);
      assert.equal(recorded.has(id), false);
      recorded.set(id, credit);
      parts.find(part => part.id === id)!.status = "SETTLED";
    },
  };
  const apply = (
    payment: Parameters<typeof settleConfirmedPayoutCredits>[1],
    source = binding,
    position: LegacyChargePosition = finalPosition,
    mode: "validate" | "record" = "record",
  ) => settleConfirmedPayoutCredits(source, payment, position, {
    ...fixture.context, credits, receipts: {
      ...fixture.context.receipts,
      async lockObligation({ tenantId, yardId, obligationKey }) {
        return fixture.context.receipts.lockObligation({ tenantId, yardId, obligationKey });
      },
    },
  }, mode);
  return { ...fixture, parts, recorded, apply };
}

test("G2 · validação completa antes da baixa não registra recibo nem crédito", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  const validate = (facts: typeof payment, source = binding) =>
    fixture.apply(facts, source, finalPosition, "validate");
  assert.equal((await validate(payment)).status, "NEW_RECEIPT");
  for (const facts of [
    { ...payment, currency: "USD" },
    { ...payment, expectedCents: 9900 },
    { ...payment, accumulatedCents: 9900 },
    { ...payment, tenantId: "other-organization" },
    { ...payment, recipientCredits: [{ ...firstCredit, recipientRef: "other-recipient" }] },
    { ...payment, recipientCredits: [{ ...firstCredit, accountRef: "other-recipient-account" }] },
  ]) {
    assert.equal((await validate(facts)).status, "REVIEW");
  }
  assert.equal((await validate(payment, {
    ...binding, account: { scope: "organization", connectionId: "other-connection" },
  })).status, "REVIEW");
  assert.deepEqual(fixture.receipts, []);
  assert.equal(fixture.recorded.size, 0);
  assert.deepEqual(fixture.parts.map(part => part.status), ["SENT", "SENT"]);
});

test("T-01/T-03 somente o crédito comprovado liquida sua parte e replay não recalcula", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  assert.equal((await fixture.apply(payment)).status, "NEW_RECEIPT");
  assert.equal((await fixture.apply(payment)).status, "REPLAY");
  assert.deepEqual(fixture.parts.map(part => part.status), ["SETTLED", "SENT"]);
  assert.deepEqual([...fixture.recorded], [["0", firstCredit]]);
  assert.equal((await fixture.apply({ ...payment, recipientCredits: [secondCredit] })).status, "REPLAY");
  assert.deepEqual(fixture.parts.map(part => part.status), ["SETTLED", "SETTLED"]);
  assert.deepEqual([...fixture.recorded], [["0", firstCredit], ["1", secondCredit]]);
});

test("T-03 F1 · referência já liquidada em uma parte não comprova crédito em outra", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  assert.equal((await fixture.apply(payment)).status, "NEW_RECEIPT");

  const conflicting = { ...payment, recipientCredits: [{ ...secondCredit, creditRef: firstCredit.creditRef }] };
  const before = [...fixture.recorded];
  for (const mode of ["validate", "record"] as const) {
    assert.deepEqual(await fixture.apply(conflicting, binding, finalPosition, mode),
      { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" }, mode);
    assert.deepEqual([...fixture.recorded], before, mode);
    assert.deepEqual(fixture.parts.map(part => part.status), ["SETTLED", "SENT"], mode);
  }
  assert.equal((await fixture.apply({ ...payment, recipientCredits: [secondCredit] })).status, "REPLAY");
  assert.deepEqual(fixture.parts.map(part => part.status), ["SETTLED", "SETTLED"]);
});

test("T-04/T-05 parcial não liquida e excedente não altera os valores congelados", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  for (const amount of [4000, 10000, undefined]) {
    // @ts-expect-error Simula o valor ausente no retorno externo.
    assert.equal((await fixture.apply({ ...payment, state: "PARTIALLY_PAID", accumulatedCents: amount })).status, "REVIEW");
  }
  assert.deepEqual(fixture.receipts, []);
  assert.equal(fixture.recorded.size, 0);
  const overpaid = { ...payment, accumulatedCents: 12000 };
  assert.equal((await fixture.apply(overpaid)).status, "NEW_RECEIPT");
  assert.equal((await fixture.apply(overpaid)).status, "REPLAY");
  assert.deepEqual([...fixture.recorded.values()].map(credit => credit.creditedCents), [6000]);
});

test("T-06 organização, conexão ou recebedor incompatível rejeita a confirmação inteira", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  assert.equal((await fixture.apply({ ...payment, tenantId: "another-tenant" })).status, "REVIEW");
  assert.equal((await fixture.apply(payment, {
    ...binding, account: { scope: "organization", connectionId: "another-connection" },
  })).status, "REVIEW");
  for (const invalid of [
    { ...secondCredit, recipientRef: "another-recipient" },
    { ...secondCredit, accountRef: "another-account" },
  ]) {
    assert.equal((await fixture.apply({ ...payment, recipientCredits: [firstCredit, invalid] })).status, "REVIEW");
  }
  assert.deepEqual(fixture.receipts, []);
  assert.equal(fixture.recorded.size, 0);
});

test("T-07 retenção e cobrança duplicada não dão baixa de repasse", async () => {
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  const held = creditFixture();
  assert.equal((await held.apply(payment, binding, { state: "UNKNOWN" })).status, "NEW_RECEIPT");
  assert.equal(held.recorded.size, 0);

  const duplicate = creditFixture();
  await duplicate.confirm(legacyPayment);
  const result = await duplicate.apply(payment);
  assert.equal(result.status, "NEW_RECEIPT");
  assert.equal(result.receipt.kind, "DUPLICATE_HELD");
  assert.equal(duplicate.recorded.size, 0);
});

test("T-07 antiga e nova em ambas as ordens geram uma PRIMARY e uma DUPLICATE_HELD com um caso", async () => {
  for (const [first, second] of [[legacyPayment, newPayment], [newPayment, legacyPayment]] as const) {
    const fixture = settlementFixture();
    const firstResult = await fixture.confirm(first);
    const secondResult = await fixture.confirm(second);
    assert.strictEqual(firstResult.status, "NEW_RECEIPT");
    assert.strictEqual(secondResult.status, "NEW_RECEIPT");
    assert.strictEqual(firstResult.receipt.kind, "PRIMARY");
    assert.strictEqual(secondResult.receipt.kind, "DUPLICATE_HELD");
    assert.strictEqual(secondResult.receipt.refundCase.status, "OPEN");
    assert.strictEqual(secondResult.payout, "NO_NEW_PAYOUT");
    assert.deepEqual(fixture.receipts.map(({ kind }) => kind), ["PRIMARY", "DUPLICATE_HELD"]);
    assert.deepEqual(fixture.legacyLookups, [legacyPayment.paymentRef]);
  }
});

test("T-07 novo primeiro retém enquanto a posição antiga estiver desconhecida, pagável ou em compensação", async () => {
  const positions = [
    undefined,
    { state: "UNKNOWN" },
    { state: "PAYABLE" },
    { state: "CLEARING" },
    { ...finalPosition, evidenceRef: " " },
    { ...finalPosition, obligationKey: "other-obligation" },
  ] as const;
  for (const position of positions) {
    const result = await settlementFixture().confirm(newPayment, position);
    assert.strictEqual(result.status, "NEW_RECEIPT");
    assert.strictEqual(result.receipt.kind, "PRIMARY");
    assert.strictEqual(result.payout, "HELD");
  }
});

test("T-07 novo primeiro só fica liberável com posição final sem crédito ou ausência comprovada", async () => {
  for (const position of [finalPosition, { ...finalPosition, state: "NO_LEGACY_CHARGE" }] as const) {
    const result = await settlementFixture().confirm(newPayment, position);
    assert.strictEqual(result.status, "NEW_RECEIPT");
    assert.strictEqual(result.receipt.kind, "PRIMARY");
    assert.strictEqual(result.payout, "RELEASABLE");
  }
  const result = await settlementFixture().confirm(newPayment, {
    ...finalPosition,
    state: "FINAL_WITH_PARTNER_CREDIT",
  });
  assert.strictEqual(result.status, "NEW_RECEIPT");
  assert.strictEqual(result.payout, "HELD");
});

test("T-08 replay conserva recibo e caso sem segunda decisão de repasse", async () => {
  const fixture = settlementFixture({ credited: true });
  const primary = await fixture.confirm(newPayment);
  const duplicate = await fixture.confirm(legacyPayment);
  assert.strictEqual(primary.status, "NEW_RECEIPT");
  assert.strictEqual(duplicate.status, "NEW_RECEIPT");
  assert.strictEqual(duplicate.receipt.kind, "DUPLICATE_HELD");
  assert.strictEqual(duplicate.receipt.refundCase.status, "RECOVERY_REQUIRED");
  assert.deepEqual(duplicate.receipt.recipientCredits, [legacyCredit]);
  assert.deepEqual(await fixture.confirm(newPayment, finalPosition), {
    status: "REPLAY",
    receipt: primary.receipt,
  });
  assert.deepEqual(await fixture.confirm(legacyPayment), {
    status: "REPLAY",
    receipt: duplicate.receipt,
  });
  assert.deepEqual(fixture.receipts, [primary.receipt, duplicate.receipt]);
  assert.deepEqual(await fixture.confirm({ ...newPayment, accumulatedCents: 10_001 }), {
    status: "REVIEW",
    reason: "CONFLICTING_EVIDENCE",
  });
  assert.deepEqual(fixture.legacyLookups, [legacyPayment.paymentRef]);
});

test("T-08 chave ausente ou de baixa e confirmação sem proveniência ficam em conferência", async () => {
  const fixture = settlementFixture({ withLegacyEvidence: false });
  for (const obligationKey of [undefined, " ", "stripe05b:v1:tenant:ledger:settlement", " stripe05b:ledger"]) {
    assert.deepEqual(await fixture.confirm({ ...newPayment, obligationKey }), {
      status: "REVIEW",
      reason: "INVALID_OBLIGATION_KEY",
    });
  }
  assert.deepEqual(await fixture.confirm(legacyPayment), {
    status: "REVIEW",
    reason: "UNVERIFIED_PAYMENT",
  });
  assert.deepEqual(await fixture.confirm({ ...newPayment, evidenceRef: "" }), {
    status: "REVIEW",
    reason: "UNVERIFIED_PAYMENT",
  });
  assert.deepEqual(await fixture.confirm({ ...newPayment, state: "PARTIALLY_PAID" }), {
    status: "REVIEW",
    reason: "UNVERIFIED_PAYMENT",
  });
  assert.deepEqual(fixture.receipts, []);
});

// G-01: o parser plpgsql (expr_until_then) corta a condição de IF/ELSIF no primeiro THEN em
// profundidade zero de parênteses; um CASE sem parênteses dentro da condição faz o corpo do
// ramo começar no meio da expressão e o CREATE FUNCTION falha — como a migração é um
// BEGIN/COMMIT único, o deploy inteiro aborta. Varredura estática: a condição começa após
// IF/ELSIF (exceto "END IF") e termina no primeiro THEN em profundidade 0; ";" em
// profundidade 0 encerra sem violação (IF de SQL, que não tem condição plpgsql). Qualquer
// CASE em profundidade 0 nesse trecho é violação.
function casosSemParentesesEmCondicoes(sql: string): string[] {
  const pattern = /--[^\n]*|'(?:[^']|'')*'|\$\$|[A-Za-z_][A-Za-z0-9_]*|[();]/g;
  const tokens: { text: string; line: number }[] = [];
  let line = 1;
  let scanned = 0;
  for (let match = pattern.exec(sql); match !== null; match = pattern.exec(sql)) {
    for (let i = scanned; i < match.index; i += 1) if (sql[i] === "\n") line += 1;
    scanned = match.index + match[0].length;
    if (/^[A-Za-z();]/.test(match[0])) tokens.push({ text: match[0], line });
  }
  const violations: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const keyword = tokens[i].text.toUpperCase();
    if (keyword !== "IF" && keyword !== "ELSIF") continue;
    if (keyword === "IF" && tokens[i - 1]?.text.toUpperCase() === "END") continue;
    let depth = 0;
    let caseLine: number | undefined;
    for (let j = i + 1; j < tokens.length; j += 1) {
      const { text } = tokens[j];
      if (text === "(") { depth += 1; continue; }
      if (text === ")") { depth -= 1; continue; }
      if (depth > 0) continue;
      const word = text.toUpperCase();
      if (word === "THEN") break;
      if (text === ";") { caseLine = undefined; break; }
      if (word === "CASE" && caseLine === undefined) caseLine = tokens[j].line;
    }
    if (caseLine !== undefined) {
      violations.push(`${keyword} na linha ${tokens[i].line}: CASE sem parênteses na linha ${caseLine}`);
    }
  }
  return violations;
}

test("T-23 estático · G-01: nenhuma condição de IF/ELSIF da migração embute CASE sem parênteses", async () => {
  const sql = await readFile(
    new URL("../prisma/migrations/20270110074000_m05_03_receipt/migration.sql", import.meta.url),
    "utf8",
  );
  assert.deepEqual(casosSemParentesesEmCondicoes(sql), []);
});

test("CA-03F1 replay novo exige evidência válida inclusive nos créditos posteriores", async () => {
  const { confirm, receipts } = settlementFixture();
  assert.equal((await confirm(newPayment)).status, "NEW_RECEIPT");
  for (const payment of [
    { ...newPayment, evidenceRef: " " },
    { ...newPayment, recipientCredits: [{ ...legacyCredit, creditedCents: 0 }] },
    { ...newPayment, recipientCredits: [{ ...legacyCredit, creditRef: "" }] },
  ]) {
    assert.deepEqual(await confirm(payment), { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" });
  }
  assert.equal((await confirm(newPayment)).status, "REPLAY");
  assert.equal(receipts.length, 1);
});

test("M-REPLAY-RECIBO cada fato do recibo é conferido na repetição, um por vez", async () => {
  const { confirm, receipts } = settlementFixture();
  assert.equal((await confirm(newPayment)).status, "NEW_RECEIPT");
  const saved = structuredClone(receipts);
  const changes: Record<string, Partial<NewObligationPaymentConfirmation>> = {
    "valor esperado": { expectedCents: 9_999 },
    moeda: { currency: "USD" },
    "valor acumulado": { accumulatedCents: 10_001 },
    "data da confirmação": { confirmedAt: "2026-12-28T12:00:01Z" },
    "situação": { state: "PARTIALLY_PAID" },
    prova: { evidenceRef: "" },
  };
  for (const [label, change] of Object.entries(changes)) {
    assert.deepEqual(await confirm({ ...newPayment, ...change }), { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" }, label);
    assert.deepEqual(receipts, saved, label);
  }
  // O mesmo instante escrito em outro fuso é o mesmo fato.
  assert.equal((await confirm({ ...newPayment, confirmedAt: "2026-12-28T09:00:00-03:00" })).status, "REPLAY");
});

test("M-REPLAY-CREDITO a repetição confere cada crédito, inclusive o já baixado, e não muda nada quando um diverge", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit, secondCredit] };
  assert.equal((await fixture.apply(payment)).status, "NEW_RECEIPT");
  assert.equal((await fixture.apply(payment)).status, "REPLAY");
  const recorded = structuredClone(fixture.recorded);
  const changes: Record<string, Partial<typeof firstCredit>> = {
    recebedor: { recipientRef: "intruder" },
    conta: { accountRef: "intruder-account" },
    "conta ausente": { accountRef: " " },
    valor: { creditedCents: 3_999 },
    "referência do crédito": { creditRef: "credit-three" },
    "referência ausente": { creditRef: "" },
    "referência repetida": { creditRef: firstCredit.creditRef },
    "data do crédito": { creditedAt: "2026-12-28T12:00:09Z" },
    "data sem fuso": { creditedAt: "2026-12-28T12:00:00" },
  };
  for (const [label, change] of Object.entries(changes)) {
    for (const credits of [[firstCredit, { ...secondCredit, ...change }], [{ ...secondCredit, ...change }, firstCredit]]) {
      assert.equal((await fixture.apply({ ...payment, recipientCredits: credits })).status, "REVIEW", label);
    }
    assert.deepEqual(fixture.recorded, recorded, label);
  }
  assert.equal((await fixture.apply({ ...payment, recipientCredits: [firstCredit, firstCredit] })).status, "REVIEW", "crédito repetido");
  assert.equal(fixture.receipts.length, 1);
});

test("M-REPLAY-RETIDO crédito novo na repetição só baixa depois da posição final; parte que não foi enviada nunca baixa", async () => {
  const fixture = creditFixture();
  const payment = { ...newPayment, recipientCredits: [firstCredit] };
  assert.equal((await fixture.apply(payment, binding, { state: "UNKNOWN" })).status, "NEW_RECEIPT");
  assert.equal((await fixture.apply(payment, binding, { state: "CLEARING" })).status, "REPLAY");
  assert.equal(fixture.recorded.size, 0, "a posição antiga desconhecida segue retendo na repetição");
  assert.equal((await fixture.apply(payment)).status, "REPLAY");
  assert.deepEqual([...fixture.recorded.keys()], ["0"]);

  fixture.parts[1]!.status = "CALCULATED";
  assert.equal((await fixture.apply({ ...payment, recipientCredits: [firstCredit, secondCredit] })).status, "REVIEW");
  assert.deepEqual([...fixture.recorded.keys()], ["0"]);
});

test("M-REPLAY-DOBRO na primeira confirmação, a mesma referência ou a mesma parte duas vezes não baixa nada", async () => {
  for (const [label, credits] of [
    ["mesma referência em duas partes", [firstCredit, { ...secondCredit, creditRef: firstCredit.creditRef }]],
    ["duas referências na mesma parte", [firstCredit, { ...firstCredit, creditRef: "credit-three" }]],
  ] as const) {
    const fixture = creditFixture();
    assert.equal((await fixture.apply({ ...newPayment, recipientCredits: credits })).status, "REVIEW", label);
    assert.deepEqual([fixture.recorded.size, fixture.receipts.length], [0, 0], label);
  }
});

test("M-POSICAO-DESCONHECIDA só posição final com prova libera; desconhecida ou em compensação retém mesmo com chave e referência", () => {
  assert.equal(newPayoutDisposition(newPayment.obligationKey, finalPosition), "RELEASABLE");
  for (const state of ["UNKNOWN", "CLEARING", "FINAL_WITH_PARTNER_CREDIT"]) {
    assert.equal(newPayoutDisposition(newPayment.obligationKey, { ...finalPosition, state } as never), "HELD", state);
  }
  assert.equal(newPayoutDisposition(newPayment.obligationKey, undefined), "HELD");
});
