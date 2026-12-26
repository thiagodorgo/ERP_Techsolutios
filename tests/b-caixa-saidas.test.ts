import { strict as assert } from "node:assert";
import test from "node:test";
import { parseCashOut, normalizeDestinationKey, needsCashOutApproval, assertCashOutDrawerLimit } from "../src/modules/financial-cash-sessions/cash-out.js";

const action = "9a1a2a3a-1111-4111-8111-111111111111";
const receipt = "9a1a2a3a-2222-4222-8222-222222222222";

test("valida despesa, comprovante e valor em centavos", () => {
  assert.deepEqual(parseCashOut({ kind: "expense", amount: "12.34", destination: "  Mercado  ", description: "Material", client_action_id: action, receipt }), {
    kind: "expense", amountCents: 1234, destination: "Mercado", description: "Material", clientActionId: action, receipt,
  });
  assert.throws(() => parseCashOut({ kind: "expense", amount: "12.34", destination: "Mercado", description: "Material", client_action_id: action }));
  assert.throws(() => parseCashOut({ kind: "expense", amount: "0.001", destination: "Mercado", description: "Material", client_action_id: action, receipt }));
});

test("retirada exige responsável e aceita ausência de foto", () => {
  assert.equal(parseCashOut({ kind: "withdrawal", amount: "0.01", destination: "Banco", responsible_name: "Pessoa", client_action_id: action }).amountCents, 1);
  assert.throws(() => parseCashOut({ kind: "withdrawal", amount: "1", destination: "Banco", client_action_id: action }));
  assert.throws(() => parseCashOut({ kind: "withdrawal", amount: 0, destination: "Banco", responsible_name: "Pessoa", client_action_id: action }));
});

test("rejeita campos invalidos sem arredondar valores", () => {
  const base = { kind: "expense", amount: "12.34", destination: "Mercado", description: "Material", client_action_id: action, receipt };
  for (const patch of [
    { amount: "1.005" }, { amount: -1 }, { amount: "" }, { amount: "10000000000" },
    { destination: "ab" }, { description: "ab" }, { client_action_id: "invalido" },
    { receipt: "invalido" }, { kind: "unknown" },
  ]) assert.throws(() => parseCashOut({ ...base, ...patch }));
});

test("normaliza grafia do destino para a soma diaria", () => {
  assert.equal(normalizeDestinationKey("  MERCADO   Central  "), "mercado central");
});

test("soma anterior do destino determina necessidade de aprovacao", () => {
  assert.equal(needsCashOutApproval(2000, 3000, 5000), false);
  assert.equal(needsCashOutApproval(2000, 4000, 5000), true);
});

test("gaveta aceita saldo exato e rejeita valor maior", () => {
  assert.doesNotThrow(() => assertCashOutDrawerLimit(5000, 5000));
  assert.throws(() => assertCashOutDrawerLimit(5001, 5000), (error: unknown) => error instanceof Error && (error as { reason?: string }).reason === "cash_out_insufficient_drawer");
});

test("normaliza destino com espacos e quebras de linha", () => {
  assert.equal(normalizeDestinationKey("  Depósito\t\nCENTRAL "), "depósito central");
});

test("limite de gaveta rejeita excesso com saldo negativo", () => {
  assert.throws(() => assertCashOutDrawerLimit(1, -1), (error: unknown) => error instanceof Error && (error as { reason?: string }).reason === "cash_out_insufficient_drawer");
});
