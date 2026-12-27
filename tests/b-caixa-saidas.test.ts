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

test("T-DEST-01 aceita destino que chega a 200 caracteres após normalizar os espaços", () => {
  const prefix = "A".repeat(198);
  const destination = `${prefix}    B`;
  const normalized = `${prefix} B`;

  for (const fields of [
    { kind: "expense", description: "Material", receipt },
    { kind: "withdrawal", responsible_name: "Pessoa" },
  ]) {
    const result = parseCashOut({ ...fields, amount: "12.34", destination, client_action_id: action });
    assert.equal(result.destination, normalized);
  }
});

test("rejeita destino normalizado acima de 200 ou abaixo de 3 caracteres", () => {
  const base = { kind: "withdrawal", amount: "12.34", responsible_name: "Pessoa", client_action_id: action };
  for (const destination of [`${"A".repeat(199)}    B`, "  AB  "]) {
    assert.throws(() => parseCashOut({ ...base, destination }), { reason: "cash_out_invalid" });
  }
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

test("limite acumula pedidos mesmo quando valor individual e inferior", () => {
  assert.equal(needsCashOutApproval(2000, 4000, 5000), true);
});

 test("o insert financeiro recebe o pedido de saida", async () => {
  const { PrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
  let captured: Record<string, unknown> | undefined;
  const client = { $queryRaw: async () => [{ insufficient: false }], financialEntry: { create: async ({ data }: { data: Record<string, unknown> }) => { captured = data; throw new Error("capturado"); } } };
  const repository = new PrismaFinancialEntryRepository(client as never);
  await assert.rejects(repository.create({ tenantId: action, accountId: action, direction: "out", amount: 1, currency: "BRL", paymentMethod: "cash", occurredAt: new Date(), competencia: "2026-12", reserved: { cashSessionId: action }, cashOutRequestId: receipt } as never));
  assert.equal(captured?.cash_out_request_id, receipt);
});
