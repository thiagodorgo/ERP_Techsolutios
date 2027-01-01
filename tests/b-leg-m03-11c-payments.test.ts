import assert from "node:assert/strict";
import test from "node:test";

import { parseM03PaymentStatement } from "../src/modules/legacy-import/m03-payment-statement.service.js";

const header = "old_charge_ref,payment_ref,settled_at,currency,gross_cents,recipient_ref,recipient_credit_ref,recipient_credit_cents,split_state,event_kind,event_ref,reverses_credit_ref,position_state,position_version";
const payment = ["old-1", "payment-1", "2026-12-28T21:00:00-03:00", "BRL", "10000", "recipient-1", "credit-1", "6000", "credited", "payment", "", "", "", ""];

function parse(rows: ReadonlyArray<readonly string[]>, version = "m03-statement-v2") {
  return parseM03PaymentStatement(version, "\uFEFF" + [header, ...rows.map(row => row.join(","))].join("\r\n") + "\r\n");
}

test("F11c D-2 conta o bruto uma vez e conserva os créditos por recebedor", () => {
  const second = [...payment];
  second.splice(5, 3, '"recipient,""2"""', "credit-2", "4000");
  const [event] = parse([payment, second, payment]);
  assert.ok(event?.kind === "payment");
  assert.equal(event.grossCents, 10_000n);
  assert.deepEqual(event.credits, [
    { recipientRef: "recipient-1", creditRef: "credit-1", cents: 6_000n },
    { recipientRef: 'recipient,"2"', creditRef: "credit-2", cents: 4_000n },
  ]);
  assert.deepEqual(event.recipientTotals, [
    { recipientRef: "recipient-1", currency: "BRL", cents: 6_000n },
    { recipientRef: 'recipient,"2"', currency: "BRL", cents: 4_000n },
  ]);
  assert.equal(event.holdReason, undefined);
});

test("J1-11C-D2 soma dois créditos distintos e separa moedas no extrato", () => {
  const second = [...payment];
  second.splice(6, 2, "credit-2", "4000");
  const usd = [...payment];
  usd[1] = "payment-2";
  usd[3] = "USD";
  usd[6] = "credit-3";

  const [brlFact, usdFact] = parse([payment, second, usd, second]);
  assert.ok(brlFact?.kind === "payment");
  assert.ok(usdFact?.kind === "payment");
  assert.deepEqual(brlFact.credits, [
    { recipientRef: "recipient-1", creditRef: "credit-1", cents: 6_000n },
    { recipientRef: "recipient-1", creditRef: "credit-2", cents: 4_000n },
  ]);
  assert.deepEqual(brlFact.recipientTotals, [
    { recipientRef: "recipient-1", currency: "BRL", cents: 10_000n },
  ]);
  assert.deepEqual(usdFact.recipientTotals, [
    { recipientRef: "recipient-1", currency: "USD", cents: 6_000n },
  ]);
});

test("F11c D-2 rejeita grupo incoerente e indica excesso para espera", () => {
  const second = [...payment];
  second.splice(5, 3, "recipient-2", "credit-2", "4001");
  const [event] = parse([payment, second]);
  assert.equal(event?.kind === "payment" && event.holdReason, "MONEY_UNEXPLAINED");
  for (const [index, changed] of [[2, "2026-12-29T01:00:00Z"], [3, "USD"], [4, "10001"]] as const) {
    const conflicting = [...second];
    conflicting[index] = changed;
    assert.throws(() => parse([payment, conflicting]), { reason: "statement_payment_group_inconsistent" });
  }
});

test("T-D01-C01 crédito já visto continua na conferência do bruto do pagamento seguinte", () => {
  const repeated = [...payment];
  repeated[1] = "payment-2";
  const additional = [...repeated];
  additional.splice(5, 3, "recipient-2", "credit-2", "5000");
  const [first, second] = parse([payment, repeated, additional, repeated]);
  assert.ok(first?.kind === "payment" && second?.kind === "payment");
  assert.equal(first.holdReason, undefined);
  assert.equal(second.holdReason, "MONEY_UNEXPLAINED");
  assert.deepEqual(second.credits, [{ recipientRef: "recipient-2", creditRef: "credit-2", cents: 5000n }]);
  additional[7] = "4000";
  const valid = parse([payment, repeated, additional, repeated])[1];
  assert.ok(valid?.kind === "payment");
  assert.equal(valid.holdReason, undefined, "a mesma linha repetida não soma crédito duas vezes");
  repeated[4] = "5000";
  const smaller = parse([payment, repeated])[1];
  assert.ok(smaller?.kind === "payment");
  assert.equal(smaller.holdReason, "MONEY_UNEXPLAINED", "até um crédito todo reutilizado precisa caber no bruto");
});

test("F11c moeda ISO rejeita ZZQ e aceita o código ISO de fundos CLF", () => {
  const row = [...payment];
  row[3] = "ZZQ";
  assert.throws(() => parse([row]), { reason: "statement_row_invalid", statusCode: 422 });
  row[3] = "CLF";
  const [event] = parse([row]);
  assert.equal(event?.kind === "payment" && event.currency, "CLF");
});

test("T-11C-04 · crédito da mesma conta sob outro pagamento conta uma vez e rejeita divergências", () => {
  const alternative = [...payment];
  alternative[1] = "payment-2";
  const otherCredit = [...alternative];
  otherCredit.splice(5, 3, "recipient-2", "credit-2", "5000");
  const [first, second] = parse([payment, alternative, otherCredit]);
  assert.ok(first?.kind === "payment" && second?.kind === "payment");
  assert.equal(first.grossCents, 10_000n);
  assert.equal(second.grossCents, 10_000n);
  assert.deepEqual(first.credits, [{ recipientRef: "recipient-1", creditRef: "credit-1", cents: 6000n }]);
  assert.deepEqual(second.credits, [{ recipientRef: "recipient-2", creditRef: "credit-2", cents: 5000n }]);
  assert.deepEqual(second.recipientTotals, [{ recipientRef: "recipient-2", currency: "BRL", cents: 5000n }]);
  assert.equal(second.holdReason, "MONEY_UNEXPLAINED", "6000 reutilizados + 5000 novos excedem o bruto de 10000");
  for (const [index, value] of [[3, "USD"], [5, "recipient-2"], [7, "6001"]] as const) {
    const different = [...alternative];
    different[index] = value;
    assert.throws(() => parse([payment, different]), { reason: "credit_fact_divergent", statusCode: 409 });
  }
  assert.deepEqual(parse([alternative])[0], { ...first, paymentRef: "payment-2" });
});

test("F11c D-4 preserva fatos de correção e posição com centavos e versão exatos", () => {
  const reversal = ["", "", "", "", "", "", "", "-2000", "", "credit_reversal", "fix-1", "credit-1", "", ""];
  const position = ["old-1", "", "", "", "", "", "", "", "", "position", "", "", "reopened", "9007199254740993"];
  const [, correction, reopened] = parse([payment, reversal, position]);
  assert.deepEqual(correction, { kind: "credit_reversal", eventRef: "fix-1", reversesCreditRef: "credit-1", cents: -2_000n });
  assert.deepEqual(reopened, { kind: "position", oldChargeRef: "old-1", state: "reopened", version: 9_007_199_254_740_993n });
});

test("F11c D-4 recusa versão antiga, CSV malformado e crédito sem prova", () => {
  assert.throws(() => parse([payment], "m03-statement-v1"), { reason: "statement_version_unsupported" });
  const malformed = [...payment];
  malformed[5] = 'recipi"ent"';
  assert.throws(() => parse([malformed]), { reason: "statement_csv_invalid" });
  assert.throws(
    () => parseM03PaymentStatement("m03-statement-v2", header + "\n" + payment.join(",") + '\n"field\n'),
    { reason: "statement_csv_invalid" },
  );
  const noCredit = [...payment];
  noCredit[6] = "";
  assert.throws(() => parse([noCredit]), { reason: "statement_row_invalid" });
  const reversal = ["", "", "", "", "", "", "", "2000", "", "credit_reversal", "fix-1", "credit-1", "", ""];
  assert.throws(() => parse([reversal]), { reason: "statement_row_invalid" });
});

test("F11c D-3 crédito sem distribuição conhecida conserva o bruto e crédito divergente conflita", () => {
  const unknown = [...payment];
  unknown[4] = "9007199254740993";
  unknown.splice(5, 4, "", "", "", "unknown");
  const [event] = parse([unknown]);
  assert.ok(event?.kind === "payment");
  assert.equal(event.grossCents, 9_007_199_254_740_993n);
  assert.deepEqual(event.credits, []);
  assert.deepEqual(event.recipientTotals, []);
  assert.deepEqual(event.splitStates, ["unknown"]);

  const differentRecipient = [...payment];
  differentRecipient[5] = "recipient-2";
  assert.throws(() => parse([payment, differentRecipient]), { reason: "credit_fact_divergent", statusCode: 409 });
});
