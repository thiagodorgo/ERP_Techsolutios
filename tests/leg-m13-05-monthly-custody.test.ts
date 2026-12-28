import assert from "node:assert/strict";
import test from "node:test";
import { resolveMonthlyCustody } from "../src/modules/reports/monthly-authority.custody.js";
import type {
  MonthlyCustodyEvent,
  MonthlyCustodyInput,
  MonthlyCustodyScope,
  MonthlyCustodyTransfer,
} from "../src/modules/reports/monthly-authority.custody.types.js";
import { civilMonthRangeUtc } from "../src/modules/reports/report.validators.js";

const nov = civilMonthRangeUtc("2026-11", "America/Sao_Paulo");
const dec = civilMonthRangeUtc("2026-12", "America/Sao_Paulo");
const at = (monthDay: string) => new Date(`2026-${monthDay}T12:00:00.000-03:00`);
const entry = at("11-01");
const allYards = { allowedYardIds: ["A", "B", "C"] };
const yard = (yardId: string) => ({ ...allYards, yardId });

function process(overrides: Partial<MonthlyCustodyInput> = {}): MonthlyCustodyInput {
  return { enteredAt: entry, yardId: "A", events: [], transfers: [], exits: [], ...overrides };
}

function release(seq: number, date: Date): MonthlyCustodyEvent {
  return { type: "RELEASE", seq, at: date };
}

function status(seq: number, date: Date, from: string, to: string, reason?: string): MonthlyCustodyEvent {
  return { type: "STATUS_CHANGE", seq, at: date, from, to, reason };
}

function reopen(seq: number, date: Date): MonthlyCustodyEvent {
  return status(seq, date, "RELEASED", "ACTIVE_CUSTODY", "settlement_reversal");
}

function totals(month: typeof nov, input: MonthlyCustodyInput, scope: MonthlyCustodyScope = allYards) {
  const result = resolveMonthlyCustody(input, month, scope);
  return [Number(result.recolhido), Number(result.liberado), Number(result.inYardId !== null)];
}

function months(input: MonthlyCustodyInput, scope: MonthlyCustodyScope = allYards) {
  return [totals(nov, input, scope), totals(dec, input, scope)];
}

const received: MonthlyCustodyTransfer = {
  id: "1", status: "RECEIVED", fromYardId: "A", toYardId: "B", closedAt: at("12-02"),
};

test("T-MO-15 P1 · reabertura no mês anula a liberação", () => {
  const input = process({ events: [release(1, at("11-05")), reopen(2, at("11-10"))] });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 0, 1]]);
  assert.equal(resolveMonthlyCustody(input, nov, allYards).exit, null);
});

test("T-MO-15 P2 · reabertura no mês seguinte conserva novembro", () => {
  const input = process({ events: [release(1, at("11-28")), reopen(2, at("12-02"))] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 1]]);
});

test("T-MO-15 P3 · nova liberação em dezembro", () => {
  const input = process({ events: [release(3, at("12-20")), release(1, at("11-28")), reopen(2, at("12-02"))] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 1, 0]]);
});

test("T-MO-15 P4 · duas liberações em novembro, coluna 7 em 20/11", () => {
  const input = process({ events: [release(1, at("11-05")), reopen(2, at("11-10")), release(3, at("11-20"))] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, nov, allYards).exit, { at: at("11-20"), yardId: "A" });
});

test("T-MO-15 P5 · estorno financeiro fora do pátio mantém a saída", () => {
  const input = process({ events: [release(1, at("11-28"))] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: at("11-28"), yardId: "A" });
});

test("T-MO-15 P6 · troca recebida depois da virada, alcance só de A", () => {
  const input = process({ yardId: "B", transfers: [received] });
  assert.deepEqual(months(input, yard("B")), [[0, 0, 0], [0, 0, 1]]);
  assert.deepEqual(months(input, yard("A")), [[1, 0, 1], [0, 0, 0]]);
  assert.deepEqual(months(input, { allowedYardIds: ["A"] }), [[1, 0, 1], [0, 0, 0]]);
  const december = resolveMonthlyCustody(input, dec, { allowedYardIds: ["A"] });
  assert.equal(december.inYardId, null);
  assert.ok(december.coverage.includes("yard_fact_out_of_scope"));
});

test("T-MO-15 P7 · cancelamento da troca conserva o pátio A", () => {
  const input = process({ transfers: [{ ...received, status: "CANCELLED" }] });
  assert.deepEqual(months(input, yard("A")), [[1, 0, 1], [0, 0, 1]]);
  assert.deepEqual(months(input, yard("B")), [[0, 0, 0], [0, 0, 0]]);
});

test("T-MO-15 P8 · reparo temporário e retorno no mesmo processo", () => {
  const input = process({ events: [
    status(1, at("11-25"), "ACTIVE_CUSTODY", "RELEASED_FOR_REPAIR", "released_for_repair"),
    status(2, at("12-03"), "RELEASED_FOR_REPAIR", "ACTIVE_CUSTODY", "returned_from_repair"),
  ] });
  assert.deepEqual(months(input), [[1, 0, 0], [0, 0, 1]]);
  assert.equal(resolveMonthlyCustody(input, nov, allYards).exit, null);
});

test("T-MO-15 P9 · RELEASE no início de dezembro", () => {
  const input = process({ events: [release(1, new Date("2026-12-01T03:00:00.000Z"))] });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 1, 0]]);
});

test("T-MO-15 P9 · ProcessExit efetivo no início de dezembro", () => {
  const exitAt = new Date("2026-12-01T03:00:00.000Z");
  const input = process({ exits: [{ kind: "JUDICIAL", at: exitAt }] });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 1, 0]]);
  assert.equal(resolveMonthlyCustody(input, nov, allYards).exit, null);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: exitAt, yardId: "A" });
});

test("T-MO-15 P10 · RELEASE no último milissegundo de novembro", () => {
  const input = process({ events: [release(1, new Date("2026-12-01T02:59:59.999Z"))] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 0]]);
});

test("T-MO-15 P11 · anulação só afeta cortes posteriores à ocorrência", () => {
  assert.deepEqual(months(process({ voidedAt: at("12-02") })), [[1, 0, 1], [0, 0, 0]]);
  assert.deepEqual(months(process({ voidedAt: at("11-15") })), [[0, 0, 0], [0, 0, 0]]);
});

test("T-MO-15 item 4 · apresentação posterior a RELEASE não constitui retorno", () => {
  const input = process({ events: [
    release(1, at("11-25")),
    { type: "PRESENTATION", seq: 2, at: at("12-03") },
  ] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: at("11-25"), yardId: "A" });
});

test("T-MO-15 item 4 · classificação antiga de reciclagem sem prova de saída", () => {
  const input = process({ legacyRecyclingAt: at("12-02") });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 0, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, nov, allYards).coverage, []);
  const december = resolveMonthlyCustody(input, dec, allYards);
  assert.equal(december.exit, null);
  assert.deepEqual(december.coverage, ["legacy_recycling_exit_unverified"]);
});

test("T-MO-15 item 4 · reciclagem nativa classificada por evento datado", () => {
  const input = process({ events: [
    status(1, at("12-02"), "AUCTION_ELIGIBLE", "DIRECT_RECYCLING", "two_strikes_scrap"),
  ] });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 1, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: at("12-02"), yardId: "A" });
});

test("T-MO-15 E3 · sequência desempata liberação e estorno no mesmo instante", () => {
  const date = at("11-10");
  const input = process({ events: [release(3, date), reopen(2, date), release(1, date)] });
  assert.deepEqual(months(input), [[1, 1, 0], [0, 0, 0]]);
});

test("T-MO-15 E3 · saída física em B sobrevive a estorno e fica vazia para alcance só de A", () => {
  const date = at("12-05");
  const input = process({
    yardId: "B",
    events: [release(1, at("11-05")), reopen(2, at("11-10"))],
    transfers: [received],
    exits: [{ kind: "OTHER_DESTINATION", at: date }],
  });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 1, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: date, yardId: "B" });
  const onlyA = resolveMonthlyCustody(input, dec, { allowedYardIds: ["A"] });
  assert.deepEqual(onlyA.entry, { at: entry, yardId: "A" });
  assert.equal(onlyA.exit, null);
  assert.equal(onlyA.liberado, false);
  assert.ok(onlyA.coverage.includes("yard_fact_out_of_scope"));
});

for (const [offsetMs, expectedYard] of [[-1, "A"], [0, "B"], [1, "B"]] as const) {
  test(`T-MO-15 J1-1 · saída judicial a ${offsetMs} ms do recebimento pertence a ${expectedYard}`, () => {
    const exitAt = new Date(received.closedAt.getTime() + offsetMs);
    const input = process({ yardId: "B", transfers: [received], exits: [{ kind: "JUDICIAL", at: exitAt }] });

    assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: exitAt, yardId: expectedYard });
    assert.equal(resolveMonthlyCustody(input, dec, yard("A")).liberado, expectedYard === "A");
    assert.equal(resolveMonthlyCustody(input, dec, yard("B")).liberado, expectedYard === "B");
  });
}

test("T-MO-15 E3 · trânsito conserva a origem e troca antiga informa cobertura parcial", () => {
  const inTransit = process({ transfers: [{ ...received, status: "IN_TRANSIT", closedAt: null }] });
  assert.deepEqual(months(inTransit, yard("A")), [[1, 0, 1], [0, 0, 1]]);
  const legacyTransfer = process({ events: [{ type: "YARD_TRANSFER", seq: 1, at: at("11-29") }] });
  assert.deepEqual(resolveMonthlyCustody(legacyTransfer, nov, allYards).coverage, ["legacy_yard_transfer"]);
  const modernTransfer = process({ events: [{ type: "YARD_TRANSFER", seq: 1, at: at("11-29"), phase: "started" }] });
  assert.deepEqual(resolveMonthlyCustody(modernTransfer, nov, allYards).coverage, []);
});

test("T-MO-15 E3 · cadeia de trocas e corte exclusivo no recebimento", () => {
  const aToB = { ...received, closedAt: nov.toExclusive };
  const bToC = { ...received, id: "2", fromYardId: "B", toYardId: "C", closedAt: at("12-20") };
  const input = process({ yardId: "C", transfers: [bToC, aToB] });
  assert.deepEqual(months(input, yard("A")), [[1, 0, 1], [0, 0, 0]]);
  assert.deepEqual(months(input, yard("C")), [[0, 0, 0], [0, 0, 1]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).entry, { at: entry, yardId: "A" });
});

test("T-MO-15 E3 · leiloado e encerrado contam até a retirada", () => {
  const events = [
    status(1, at("11-10"), "LOTTED", "AUCTIONED"),
    status(2, at("11-20"), "AUCTIONED", "AUCTION_CLOSED"),
  ];
  assert.deepEqual(months(process({ events })), [[1, 0, 1], [0, 0, 1]]);
  const exitAt = at("12-10");
  const input = process({ events, exits: [{ kind: "AUCTION_PICKUP", at: exitAt }] });
  assert.deepEqual(months(input), [[1, 0, 1], [0, 1, 0]]);
  assert.deepEqual(resolveMonthlyCustody(input, dec, allYards).exit, { at: exitAt, yardId: "A" });
});

test("T-MO-15 E3 · revogação pós-saída conserva a ficha antiga e conta a nova", () => {
  const oldProcess = process({ events: [release(1, at("11-28"))] });
  const newProcess = process({ enteredAt: at("12-02") });
  assert.deepEqual(months(oldProcess), [[1, 1, 0], [0, 0, 0]]);
  assert.deepEqual(months(newProcess), [[0, 0, 0], [1, 0, 1]]);
});
