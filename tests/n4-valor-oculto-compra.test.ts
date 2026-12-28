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
    items: [{ description: "Pastilha", quantity: "1", unit_value: "913.37" }, { description: "Disco", quantity: "2", unit_value: "457.19" }],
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
  test(`N4 ${tipo}: valor diferente do gravado é 403 e nada muda, com ou sem o id do item`, async () => {
    const { servico, restrito, amplo, criar } = mundo(tipo);
    const r = await criar();
    const [a, b] = r.items;
    const tentativas = [
      [{ id: a!.id, description: "Pastilha", quantity: "9", unit_value: "0" }, { id: b!.id, description: "Disco", quantity: "2" }],
      [{ description: "Pastilha", quantity: "9", unit_value: "0" }],
      // Trocar a descrição do item identificado não o transforma em item novo.
      [{ id: a!.id, description: "Outra", quantity: "1", unit_value: "1.00" }],
      // Item que mudou de posição continua sendo o mesmo item.
      [{ description: "Disco", quantity: "2", unit_value: "0" }],
    ];
    for (const items of tentativas) {
      await assert.rejects(servico.update(restrito, r.id, { title: "Não grava", items }), recusa(403, "hidden_unit_value_forbidden"));
      assert.deepEqual(await servico.get(amplo, r.id), r, "nada gravado");
    }
  });

  test(`N4 ${tipo}: item existente mantém o valor; quantidade, descrição, inclusão e remoção seguem`, async () => {
    const { servico, restrito, criar } = mundo(tipo);
    const r = await criar();
    const [a, b] = r.items;
    const depois = await servico.update(restrito, r.id, {
      items: [
        { id: b!.id, description: "Disco ventilado", quantity: "4" },
        { id: a!.id, description: "Pastilha", quantity: "3", unit_value: null },
        { description: "Fluido", quantity: "1", unit_value: "10.10" },
      ],
    });
    assert.deepEqual(resumo(depois), [["Disco ventilado", "4.000", "457.19"], ["Pastilha", "3.000", "913.37"], ["Fluido", "1.000", "10.10"]]);
    // Sem id: posição e descrição; depois, a descrição. O valor igual ao gravado é aceito.
    const menor = await servico.update(restrito, r.id, { items: [{ description: "Pastilha", quantity: "5", unit_value: "913.37" }] });
    assert.deepEqual(resumo(menor), [["Pastilha", "5.000", "913.37"]]);
  });

  test(`N4 ${tipo}: item novo exige valor; id que não está no rascunho, ou repetido, é 409`, async () => {
    const { servico, restrito, amplo, criar } = mundo(tipo);
    const r = await criar();
    const a = r.items[0]!;
    await assert.rejects(servico.update(restrito, r.id, { items: [{ description: "Fluido", quantity: "1" }] }), recusa(422, "money_must_be_string"));
    const item = { description: "Pastilha", quantity: "1", unit_value: "0" };
    await assert.rejects(servico.update(restrito, r.id, { items: [{ ...item, id: randomUUID() }] }), recusa(409, "item_not_in_draft"));
    await assert.rejects(servico.update(restrito, r.id, { items: [{ id: a.id, description: "Pastilha", quantity: "1" }, { ...item, id: a.id }] }), recusa(409, "item_not_in_draft"));
    assert.deepEqual(await servico.get(amplo, r.id), r, "nada gravado");
  });

  test(`N4 ${tipo}: quem vê a empresa inteira continua alterando o valor`, async () => {
    const { servico, amplo, criar } = mundo(tipo);
    const r = await criar();
    const depois = await servico.update(amplo, r.id, { items: [{ id: r.items[0]!.id, description: "Pastilha", quantity: "1", unit_value: "0" }] });
    assert.deepEqual(resumo(depois), [["Pastilha", "1.000", "0.00"]]);
  });
}
