import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryPurchaseOrderRepository } from "../src/modules/purchase-orders/purchase-order.repository.js";
import { PurchaseOrderService } from "../src/modules/purchase-orders/purchase-order.service.js";
import { InMemoryPurchaseQuoteRepository } from "../src/modules/purchase-quotes/purchase-quote.repository.js";
import { PurchaseQuoteService } from "../src/modules/purchase-quotes/purchase-quote.service.js";

// Quem não vê o valor da compra (`costsVisible: false`) não apaga, não zera e não troca o valor já gravado no rascunho.
// Repositórios em memória; o mesmo comportamento sob PostgreSQL está em `b-custo-compra-alcance-db.test.ts`.
type Item = { id: string; description: string; quantity: string; unit_value: string };
type Rascunho = { id: string; title: string; items: readonly Item[] };
type Servico = {
  create(actor: never, body: Record<string, unknown>): Promise<Rascunho>;
  update(actor: never, id: string, body: Record<string, unknown>): Promise<Rascunho>;
  get(actor: never, id: string): Promise<Rascunho>;
};

const pessoa = (tenantId: string) => ({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] }) as never;

function mundo(tipo: "pedido" | "cotação") {
  const tenantId = randomUUID();
  const amplo = pessoa(tenantId);
  const restrito = pessoa(tenantId);
  const deps = {
    resolveSupplier: async (_actor: unknown, id: string) => ({ id, name: "Fornecedor" }),
    accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    resolveApprovals: async () => { throw new Error("sem aprovação neste teste"); },
    resolveCostsVisible: async (actor: { userId: string }) => actor.userId !== (restrito as { userId: string }).userId,
  } as never;
  const servico = (tipo === "pedido"
    ? new PurchaseOrderService(new InMemoryPurchaseOrderRepository(), deps)
    : new PurchaseQuoteService(new InMemoryPurchaseQuoteRepository(), deps)) as unknown as Servico;
  const criar = () => servico.create(amplo, {
    supplier_id: randomUUID(),
    ...(tipo === "pedido" ? { yard_id: randomUUID() } : {}),
    title: "Rascunho",
    items: [{ description: "Pneu", quantity: "1", unit_value: "913.37" }, { description: "Pneu", quantity: "2", unit_value: "457.19" }],
  });
  return { servico, amplo, restrito, criar };
}

const recusa = (status: number, reason: string) => (error: unknown) => {
  const e = error as { statusCode?: number; reason?: string; message: string };
  assert.deepEqual([e.statusCode, e.reason], [status, reason]);
  assert.ok(!/913|457/.test(e.message), "a recusa não expõe o valor");
  return true;
};
const resumo = (r: Rascunho) => r.items.map((i) => [i.description, i.quantity, i.unit_value]);

for (const tipo of ["pedido", "cotação"] as const) {
  test(`N8 ${tipo}: remoção ambígua sem id recusa sem gravar`, async () => {
    const { servico, amplo, restrito, criar } = mundo(tipo);
    const antes = await criar();
    await assert.rejects(servico.update(restrito, antes.id, { title: "Não gravar", items: [{ description: "Pneu", quantity: "2" }] }), recusa(409, "purchase_item_ambiguous"));
    assert.deepEqual(await servico.get(amplo, antes.id), antes);
  });
  const primeiro = { description: "Pneu", quantity: "1" };
  const segundo = { description: "Pneu", quantity: "2" };
  const fluido = { description: "Fluido", quantity: "1", unit_value: "10.10" };

  for (const { caso, items } of [
    { caso: "reordenar", items: [segundo, primeiro] },
    { caso: "inserir antes", items: [fluido, primeiro, segundo] },
  ]) {
    test(`N9 ${tipo}: ${caso} com itens ambíguos sem id recusa sem gravar`, async () => {
      const { servico, amplo, restrito, criar } = mundo(tipo);
      const antes = await criar();
      const resultado = await servico.update(restrito, antes.id, { title: "Não gravar", items })
        .then((depois) => ({ aceito: resumo(depois) }), recusa(409, "purchase_item_ambiguous"));
      assert.equal(resultado, true, `atualização aceita: ${JSON.stringify(resultado)}`);
      assert.deepEqual(await servico.get(amplo, antes.id), antes);
    });
  }

  test(`N8 ${tipo}: id preserva o valor correto`, async () => {
    const { servico, restrito, criar } = mundo(tipo);
    const antes = await criar();
    const depois = await servico.update(restrito, antes.id, { items: [{ id: antes.items[1]!.id, description: "Pneu", quantity: "2" }] });
    assert.equal(depois.items[0]!.unit_value, "457.19");
  });
  test(`N9 ${tipo}: itens ambíguos exigem id mesmo com a lista intacta ou parcialmente identificada`, async () => {
    const { servico, amplo, restrito, criar } = mundo(tipo);
    const antes = await criar();
    for (const items of [[primeiro, segundo], [{ ...primeiro, id: antes.items[0]!.id }, segundo]]) {
      await assert.rejects(servico.update(restrito, antes.id, { items }), recusa(409, "purchase_item_ambiguous"));
      assert.deepEqual(await servico.get(amplo, antes.id), antes);
    }
    const depois = await servico.update(restrito, antes.id, {
      items: [{ ...segundo, id: antes.items[1]!.id }, { ...primeiro, id: antes.items[0]!.id }],
    });
    assert.deepEqual(depois.items.map(i => i.unit_value), ["457.19", "913.37"]);
  });
  test(`N8 ${tipo}: preços iguais permitem remoção sem id`, async () => {
    const { servico, amplo, restrito } = mundo(tipo);
    const antes = await servico.create(amplo, { supplier_id: randomUUID(), title: "Iguais", items: [{ description: "Pneu", quantity: "1", unit_value: "10.00" }, { description: "Pneu", quantity: "2", unit_value: "10.00" }] });
    const depois = await servico.update(restrito, antes.id, { items: [{ description: "Pneu", quantity: "2" }] });
    assert.equal(depois.items[0]!.unit_value, "10.00");
  });
}
