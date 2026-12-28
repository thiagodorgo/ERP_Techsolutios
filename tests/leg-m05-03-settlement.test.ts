import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { LegacyObligationConfirmationPort } from "../src/modules/payouts/payout-legacy-confirmation.port.js";
import type {
  LegacyChargePosition,
  LegacyObligationPaymentConfirmation,
  NewObligationPaymentConfirmation,
  PayoutObligationPaymentConfirmation,
  PayoutObligationReceipt,
  PayoutObligationReceiptReader,
} from "../src/modules/payouts/payout-obligation.types.js";
import { persistPayoutObligationReceipt } from "../src/modules/payouts/payout-settlement.service.js";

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
  async function confirm(
    payment: PayoutObligationPaymentConfirmation,
    legacyChargePosition?: LegacyChargePosition,
  ) {
    return persistPayoutObligationReceipt(
      { payment, legacyChargePosition },
      {
        receipts: {
          ...reader,
          async lockObligation(scope) {
            assert.deepEqual(scope, obligation);
            return true;
          },
          async save(decision) {
            receipts.push(decision.receipt);
          },
        },
        legacyConfirmation: legacyConfirmationDouble,
      },
    );
  }
  return { confirm, receipts, legacyLookups };
}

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
