import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { recordVehicleMarginReversalInTx } from "../src/modules/impound-payments/vehicle-margin-adjustment.prisma.js";
import { recordVehicleMarginInTx } from "../src/modules/impound-payments/vehicle-margin-ledger.prisma.js";

import { acceptsVehicleRefundRoute, decideVehicleMarginAdjustment, dispatchVehicleMarginReturn, planVehicleMarginReturn, type VehicleMarginReturnClaim, type VehicleMarginReturnStore } from "../src/modules/impound-payments/vehicle-margin-adjustment.service.js";

const origin = { serviceCents: 101, marginCents: 25 };
const none = {
  appliedMovementIds: new Set<string>(),
  returnedServiceCents: 0,
  returnedMarginCents: 0,
  openDisputeId: null,
};

test("T-10 · devolução parcial acumulada fecha os centavos da margem original", () => {
  const partial = decideVehicleMarginAdjustment(origin, none, {
    kind: "refund", route: "external", movementId: "re_exemplo1", returnedServiceCents: 50,
  });
  assert.equal(partial.kind, "adjust");
  assert.equal(partial.returnedMarginCents, 12);
  const prior = { ...none, returnedServiceCents: 50, returnedMarginCents: 12, appliedMovementIds: new Set(["re_exemplo1"]) };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "external", movementId: "re_exemplo1", returnedServiceCents: 50,
  }), { kind: "replay" });
  const rest = decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "external", movementId: "re_exemplo2", returnedServiceCents: 51,
  });
  assert.equal(rest.kind, "adjust");
  assert.equal(rest.returnedMarginCents, 13);
});

test("T-10 · litígio reserva, vitória solta e perda separa a tarifa da empresa", () => {
  assert.deepEqual(decideVehicleMarginAdjustment(origin, none, {
    kind: "dispute_open", disputeId: "dp_exemplo",
  }), { kind: "reserve", disputeId: "dp_exemplo", marginCents: 25 });
  const prior = { ...none, openDisputeId: "dp_exemplo" };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_won", disputeId: "dp_exemplo",
  }), { kind: "release", disputeId: "dp_exemplo" });
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_lost", disputeId: "dp_exemplo", movementId: "txn_exemplo", returnedServiceCents: 101, unrecoverableFeeCents: 18,
  }), {
    kind: "adjust", economicId: "txn_exemplo", returnedServiceCents: 101, returnedMarginCents: 25,
    separateCompanyFeeCents: 18, resolvedDisputeId: "dp_exemplo",
  });
});

test("T-10 · margem já devolvida pelo provedor não abre uma segunda devolução", () => {
  const returned = { economicId: "re_exemplo", marginCents: 50, evidence: "ch_Exemplo" };
  assert.equal(planVehicleMarginReturn({ ...returned, mode: "provider_refund_confirmed", feeAlreadyReturnedCents: 50 }), null);
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "provider_refund_confirmed", feeAlreadyReturnedCents: 47 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 3, channel: "separate_fee" });
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "external_confirmed", feeAlreadyReturnedCents: 0 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 50, channel: "separate_fee" });
  assert.deepEqual(planVehicleMarginReturn({ ...returned, mode: "provider_refund", feeAlreadyReturnedCents: 0 }),
    { economicId: "re_exemplo", evidence: "ch_Exemplo", amountCents: 50, channel: "provider_refund" });
});

test("T-10 · perda e estorno do mesmo movimento conservam a devolução já registrada", () => {
  const prior = { ...none, openDisputeId: "dp_exemplo", returnedServiceCents: 50,
    returnedMarginCents: 12, appliedMovementIds: new Set(["txn_exemplo"]) };
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "dispute_lost", disputeId: "dp_exemplo", movementId: "txn_exemplo", returnedServiceCents: 50,
    unrecoverableFeeCents: 18,
  }), {
    kind: "adjust", economicId: "txn_exemplo", returnedServiceCents: 0, returnedMarginCents: 0,
    separateCompanyFeeCents: 18, resolvedDisputeId: "dp_exemplo",
  });
  assert.deepEqual(decideVehicleMarginAdjustment(origin, prior, {
    kind: "refund", route: "provider", movementId: "re_excedente", returnedServiceCents: 52,
  }), { kind: "review" });
});

test("T-10 · devolução separada fica OFF e consulta uma tentativa incerta sem enviar de novo", async () => {
  const input = { tenantId: "org", receiptId: "rec", economicId: "re_exemplo" };
  const claim = { ...input, accountId: "acct_Exemplo", environment: "test", channel: "separate_fee",
    amountCents: 50, evidence: "comprovante_exemplo", providerFeeId: "fee_Exemplo" } as const;
  const states: string[] = [];
  const keys: string[] = [];
  const store: VehicleMarginReturnStore = {
    claim: async () => ({ ...claim, action: states.length ? "find" : "create" }),
    async finish(_claim, outcome) { states.push(outcome.state); },
  };
  const provider = {
    async create(request: VehicleMarginReturnClaim & { idempotencyKey: string }) {
      keys.push(request.idempotencyKey);
      throw new Error("tempo esgotado");
    },
    async find(request: VehicleMarginReturnClaim & { idempotencyKey: string }) {
      keys.push(request.idempotencyKey);
      return { id: "fr_Exemplo", accountId: request.accountId, environment: request.environment, feeId: request.providerFeeId,
        economicId: request.economicId, amountCents: request.amountCents, currency: "brl" };
    },
  };
  assert.equal(await dispatchVehicleMarginReturn(store, null, input), "idle");
  assert.deepEqual(keys, []);
  assert.equal(await dispatchVehicleMarginReturn(store, provider, input), "uncertain");
  assert.equal(await dispatchVehicleMarginReturn(store, provider, input), "sent");
  assert.deepEqual(states, ["uncertain", "sent"]);
  assert.deepEqual(keys, ["vehicle-margin:rec:re_exemplo", "vehicle-margin:rec:re_exemplo"]);
});

test("T-10 · a base parcialmente aplicada conserva a proporção congelada na guia", () => {
  const applied = { serviceCents: 2, marginCents: 1 };
  const frozen = { serviceCents: 3, marginCents: 1 };
  const partial = decideVehicleMarginAdjustment(applied, none, {
    kind: "refund", route: "provider", movementId: "re_primeiro", returnedServiceCents: 1,
  }, frozen);
  assert.equal(partial.kind, "adjust");
  assert.equal(partial.returnedMarginCents, 0);
});

test("T-10 · boleto exige devolução externa comprovada", () => {
  const request = { kind: "refund", movementId: "re_exemplo", returnedServiceCents: 100 } as const;
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "provider" }), false);
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "external" }), false);
  assert.equal(acceptsVehicleRefundRoute("boleto", { ...request, route: "external", externalProof: "comprovante",
    feeReturn: { evidence: "comprovante", feeAlreadyReturnedCents: 0 } }), true);
  assert.equal(acceptsVehicleRefundRoute("pix", { ...request, route: "external", externalProof: "comprovante",
    feeReturn: { evidence: "comprovante", feeAlreadyReturnedCents: 0 } }), true);
});

const ledgerContext = { tenantId: "empresa", intentId: "guia", receiptId: "recibo", postingMonth: "2027-01" };
const captured = {
  service_cents: 10000n, margin_cents: 250n, fee_cents: 100n, paid_at: new Date("2027-01-03"),
  attempt_id: "guia", charge_id: "ch_Exemplo", yard_id: "patio", rate_id: "taxa", rate_version: 1, rate_percent: "2.500000",
};

const partitions = [
  { parts: [10000], marginShares: [250n], remainder: 0n },
  { parts: [4000, 6000], marginShares: [100n, 150n], remainder: 0n },
  { parts: [3999, 6001], marginShares: [99n, 150n], remainder: 1n },
  { parts: [3333, 3333, 3334], marginShares: [83n, 83n, 83n], remainder: 1n },
  { parts: [1429, 1429, 1429, 1429, 1429, 1429, 1426], marginShares: [35n, 35n, 35n, 35n, 35n, 35n, 35n], remainder: 5n },
];
for (const { parts, marginShares, remainder } of partitions) {
  test(`CA-8/10 · integralização em ${parts.length} ato(s) fecha D, M, F e bruto (${parts.join("/")})`, async () => {
    for (const order of [parts.map((_, index) => index), parts.map((_, index) => index).reverse()]) {
      type Row = { act: number; service: bigint; margin: bigint; fee: bigint; gross: bigint; reversal: boolean };
      const rows: Row[] = [];
      const tx = {
        async $queryRaw(parts: TemplateStringsArray, ...values: unknown[]) {
          const sql = parts.join("?");
          if (!sql.includes("sum(base_cents)")) return [captured];
          const act = values.find(value => typeof value === "number") as number | undefined;
          const originals = rows.filter(row => !row.reversal && (!sql.includes("installment <") || row.act < act!));
          return [{
            service: originals.reduce((sum, row) => sum + row.service, 0n),
            margin: originals.reduce((sum, row) => sum + row.margin, 0n),
            already_recorded: originals.some(row => row.act === act),
          }];
        },
        async $executeRaw(_parts: TemplateStringsArray, ...values: unknown[]) {
          const [, , , act, , , service, , , , margin, fee, gross] = values as
            [string, string, string, number, Date, string, bigint, string, number, string, bigint, bigint, bigint];
          if (!rows.some(row => row.act === act && !row.reversal)) rows.push({ act, service, margin, fee, gross, reversal: false });
          return 1;
        },
      } as unknown as Prisma.TransactionClient;
      let applied = 0n;
      for (const index of order) {
        const payment = { ...ledgerContext, installment: index + 1, appliedCents: parts[index]! };
        await recordVehicleMarginInTx(tx, payment);
        await recordVehicleMarginInTx(tx, payment);
        applied += BigInt(payment.appliedCents);
        const row = rows.find(row => row.act === payment.installment && !row.reversal)!;
        assert.equal(row.fee, applied === captured.service_cents ? 100n : 0n, "tarifa só no fechamento");
        if (parts.length > 1 && index === order[0]) {
          rows.push({ act: row.act, service: -100n, margin: -3n, fee: 0n, gross: -103n, reversal: true });
        }
      }
      const sum = (rows: Row[], field: "service" | "margin" | "fee" | "gross") => rows.reduce((total, row) => total + row[field], 0n);
      const originals = rows.filter(row => !row.reversal);
      assert.equal(originals.length, parts.length);
      const expectedMargins = order.map((index, position) =>
        marginShares[index]! + (position === order.length - 1 ? remainder : 0n));
      assert.deepEqual(originals.map(row => row.margin), expectedMargins, "residual da margem só no fechamento");
      assert.deepEqual([sum(originals, "service"), sum(originals, "margin"), sum(originals, "fee"), sum(originals, "gross")],
        [10000n, 250n, 100n, 10350n]);
      if (parts.length > 1) assert.deepEqual([sum(rows, "service"), sum(rows, "margin"), sum(rows, "fee"), sum(rows, "gross")],
        [9900n, 247n, 100n, 10247n]);
    }
  });
}

const loss = { kind: "dispute_lost", disputeId: "dp_Exemplo", movementId: "txn_Exemplo",
  returnedServiceCents: 10000, unrecoverableFeeCents: 1800 } as const;
const opening = { kind: "dispute_open", disputeId: loss.disputeId } as const;
const reversalContext = { ...ledgerContext, occurredAt: new Date("2027-01-03T12:00:00Z") };

function disputeTransaction(legacyDebit?: { kind: "refund" | "dispute_debit"; movementId: string; margin: bigint }) {
  type Event = { id: string; originId: string; phase: string; details: unknown; observedAt: Date };
  type Obligation = { amount: bigint; state: string; providerReturned: bigint | null; proof: string | null };
  const events: Event[] = [];
  const ledger: { margin: bigint; occurredAt: Date }[] = [];
  const orders = new Map<string, Obligation>();

  const tx = {
    async $queryRaw(parts: TemplateStringsArray, ...values: unknown[]) {
      const sql = parts.join("?");
      if (sql.includes("ORDER BY installment")) return [{ id: "original", service: 10000n, margin: 250n }];
      if (sql.includes("SELECT a.service_cents")) return [{ service: 10000n, margin: 250n, method: "credit" }];
      if (sql.includes("JOIN impound_payment_money_events debit")) {
        const kindFilter = /debit\.kind\s*(?:=\s*('\w+')|IN\s*\(([^)]+)\))/i.exec(sql);
        assert.ok(kindFilter, "consulta restringe a espécie do débito confirmado");
        const acceptedKinds = kindFilter[1] ?? kindFilter[2]!;
        return legacyDebit && values.includes(legacyDebit.movementId) && acceptedKinds.includes(`'${legacyDebit.kind}'`)
          ? [{ margin: legacyDebit.margin }] : [];
      }
      if (sql.includes("WITH adjustments")) return [{ moves: [], base: 0n, margin: 0n, observed: 0n }];
      if (sql.includes("FROM vehicle_margin_dispute_events")) return events;
      if (sql.includes("GROUP BY adjustment_of_entry_id")) return [];
      if (sql.includes("FROM vehicle_margin_return_requests")) {
        const order = orders.get(values[2] as string);
        return order ? [order] : [];
      }
      throw new Error("Consulta fora do cenário: " + sql);
    },
    async $executeRaw(parts: TemplateStringsArray, ...values: unknown[]) {
      const sql = parts.join("?");
      if (sql.includes("INSERT INTO vehicle_margin_ledger_entries")) {
        ledger.push({ occurredAt: values[0] as Date, margin: values[3] as bigint });
      } else if (sql.includes("INSERT INTO vehicle_margin_dispute_events")) {
        const [_, originId, id] = values as [string, string, string];
        const phase = sql.includes("'loss_pending'") ? "loss_pending" : sql.includes("'loss_evidence'") ? "loss_evidence" : values[3] as string;
        const details = values.at(-1);
        const observedAt = values.find(value => value instanceof Date) as Date;
        if (!events.some(event => event.id === id && event.originId === originId && event.phase === phase)) {
          events.push({ id, originId, phase, observedAt, details: typeof details === "string" ? JSON.parse(details) : null });
        }
      } else if (sql.includes("INSERT INTO vehicle_margin_return_requests")) {
        const economicId = values[2] as string;
        if (legacyDebit && orders.has(economicId)) return 0;
        assert.ok(!orders.has(economicId), "uma obrigação por movimento");
        orders.set(economicId, {
          amount: BigInt(values[3] as number), state: values[6] as string,
          providerReturned: values[7] === null ? null : BigInt(values[7] as number), proof: values[8] as string | null,
        });
      } else if (sql.includes("UPDATE vehicle_margin_return_requests")) {
        const order = orders.get(values[5] as string);
        assert.equal(order?.state, "awaiting_evidence");
        orders.set(values[5] as string, { amount: order!.amount, providerReturned: BigInt(values[0] as number),
          proof: values[1] as string, state: values[2] as string });
      } else {
        throw new Error("Escrita fora do cenário: " + sql);
      }
      return 1;
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, events, ledger, orders };
}

test("CA-10 · perda abate 250 c com obrigação durável e a prova tardia completa a mesma ordem", async () => {
  const { tx, ledger, orders } = disputeTransaction();
  await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: opening });
  assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: loss }), "adjust");
  assert.deepEqual(ledger.map(row => row.margin), [-250n]);
  assert.deepEqual([...orders.values()], [{ amount: 250n, state: "awaiting_evidence", providerReturned: null, proof: null }]);
  const confirmed = { ...loss, feeReturn: { evidence: "prova_tardia", feeAlreadyReturnedCents: 0 } };
  assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: { ...confirmed, movementId: "txn_Discrepante" } }), "review");
  assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: confirmed }), "completed");
  assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: confirmed }), "replay");
  assert.deepEqual([...orders.values()], [{ amount: 250n, state: "ready", providerReturned: 0n, proof: "prova_tardia" }]);
  assert.equal(ledger.length, 1);
});

test("CA-9/10 · perda primeiro e prova antes da abertura são concluídas pela própria abertura", async () => {
  for (const proofFirst of [false, true]) {
    const { tx, events, ledger, orders } = disputeTransaction();
    const occurredAt = new Date("2027-01-04T12:00:00Z");
    const confirmed = { ...loss, feeReturn: { evidence: "prova_previa", feeAlreadyReturnedCents: 250 } };
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, occurredAt, request: proofFirst ? confirmed : loss }), "await_open");
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, occurredAt, request: confirmed }), "await_open");
    assert.deepEqual(events.map(event => event.phase), ["loss_pending", "loss_evidence"]);
    assert.equal(ledger.length, 0);
    assert.equal(orders.size, 0);
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: opening }), "adjust");
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: opening }), "replay");
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, occurredAt, request: confirmed }), "replay");
    assert.deepEqual(ledger, [{ margin: -250n, occurredAt }]);
    assert.deepEqual([...orders.values()], [{ amount: 250n, state: "satisfied", providerReturned: 250n, proof: "prova_previa" }]);
  }
});

for (const kind of ["dispute_debit", "refund"] as const) {
  test(`CA-10 · prova tardia regulariza uma vez a perda legada com débito ${kind}`, async () => {
    const { tx, events, ledger, orders } = disputeTransaction({ kind, movementId: loss.movementId, margin: 250n });
    events.push({ id: loss.disputeId, originId: "original", phase: "lost", details: null, observedAt: reversalContext.occurredAt });
    ledger.push({ margin: -250n, occurredAt: reversalContext.occurredAt });
    const proven = { ...loss, feeReturn: { evidence: "prova_legada", feeAlreadyReturnedCents: 12 } };
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: proven }), "completed");
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: { ...proven, movementId: "txn_Outro" } }), "review");
    assert.equal(orders.size, 1);
    assert.equal(await recordVehicleMarginReversalInTx(tx, { ...reversalContext, request: proven }), "replay");
    assert.deepEqual([...orders.values()], [{ amount: 250n, state: "ready", providerReturned: 12n, proof: "prova_legada" }]);
    assert.equal(ledger.length, 1);
  });
}
