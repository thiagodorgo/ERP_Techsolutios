import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";

// B-LEG-M04-02c (§6.3, suíte de MEMÓRIA) — o histórico de alterações gravado JUNTO com a alteração
// (§3.8): T-C1 (PATCH grava uma linha `updated` só com os campos que mudaram; PATCH idêntico não
// grava; partyName/description só como {changed:true}; status entra quando o PATCH de valor recalcula
// a situação), T-C2 (DELETE grava `deleted` com o estado do momento; o excluído continua consultável),
// T-C3 (cancelar grava `status_changed`; pedir a situação que já está não grava) e a metade de
// memória do T-C8 (lançar N parcelas grava N linhas `launched`; o lançamento simples com chave grava
// 1/1; replay não grava nada). A prova de atomicidade (falha no histórico desfaz a alteração) e o
// drill da migração estão nas suítes -db irmãs.

const TITLE_KEYS = [
  "financial_titles:read",
  "financial_titles:create",
  "financial_titles:update",
  "financial_titles:delete",
  "customers:read",
  "customers:create",
  "suppliers:read",
  "suppliers:create",
] as const satisfies readonly Permission[];

test("T-C1 (memória): PATCH de valor e vencimento grava UMA linha updated só com esses campos; PATCH idêntico não grava", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const title = await service.create(actor, baseBody({ account_id: await seedMemoryTitleAccount(actor.tenantId), amount: "100.00", due_date: "2027-03-10" }));

    // O POST simples grava `launched` com amount e dueDate (sem vínculo de lançamento).
    const launched = await historyOf(title.id);
    assert.equal(launched.length, 1, "a criação grava UMA linha launched");
    assert.equal(launched[0]!.kind, "launched");
    assert.deepEqual(launched[0]!.changes, { amount: 100, dueDate: title.dueDate.toISOString() });
    assert.equal(launched[0]!.actor.userId, actor.userId, "o ator vem da sessão");

    const patched = await service.update(actor, title.id, { amount: "150.00", due_date: "2027-04-10" });
    const afterPatch = await historyOf(title.id);
    assert.equal(afterPatch.length, 2, "PATCH que mudou algo grava UMA linha");
    const updated = afterPatch[0]!;
    assert.equal(updated.kind, "updated");
    assert.deepEqual(Object.keys(updated.changes).sort(), ["amount", "dueDate"], "só os campos que mudaram");
    assert.deepEqual(updated.changes.amount, { from: 100, to: 150 });
    assert.deepEqual(updated.changes.dueDate, { from: title.dueDate.toISOString(), to: patched.dueDate.toISOString() });
    assert.equal(updated.actor.userId, actor.userId);
    assert.ok(updated.occurredAt instanceof Date);

    // PATCH idêntico ao estado → nenhuma linha nova (§3.8).
    await service.update(actor, title.id, { amount: "150.00", due_date: "2027-04-10" });
    assert.equal((await historyOf(title.id)).length, 2, "PATCH que não muda nada não grava linha");
  });
});

test("T-C1 (memória): partyName e description entram SÓ como {changed:true} — texto livre nunca vai para o histórico", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const title = await service.create(actor, baseBody({ account_id: await seedMemoryTitleAccount(actor.tenantId) }));
    await service.update(actor, title.id, { party_name: "Outro nome", description: "nova descrição" });
    const rows = await historyOf(title.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.kind, "updated");
    assert.deepEqual(rows[0]!.changes, {
      partyName: { changed: true },
      description: { changed: true },
    }, "nome de pessoa e descrição não aparecem com from/to (M22)");

    // document ausente (null) → valor: par {from,to} com null de origem.
    await service.update(actor, title.id, { document: "123" });
    const afterDocument = await historyOf(title.id);
    assert.deepEqual(afterDocument[0]!.changes, { document: { from: null, to: "123" } });
  });
});

test("T-C1 (memória): PATCH de valor que recalcula a situação traz status nos changes; liquidação NÃO grava aqui", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const title = await service.create(actor, baseBody({ account_id: await seedMemoryTitleAccount(actor.tenantId), amount: "100.00" }));
    await service.applyPayment(actor, title.id, 40);
    assert.equal((await historyOf(title.id)).length, 1, "liquidação não grava em financial_title_changes (§3.8)");

    const raised = await service.update(actor, title.id, { amount: "200.00" });
    assert.equal(raised.status, "partially_paid");
    const afterRaise = await historyOf(title.id);
    assert.equal(afterRaise.length, 2);
    assert.deepEqual(Object.keys(afterRaise[0]!.changes), ["amount"], "status inalterado não entra nos changes");

    const settled = await service.update(actor, title.id, { amount: "40.00" });
    assert.equal(settled.status, "paid", "o PATCH de valor recalcula a situação");
    const afterSettle = await historyOf(title.id);
    assert.equal(afterSettle[0]!.kind, "updated");
    assert.deepEqual(afterSettle[0]!.changes, {
      amount: { from: 200, to: 40 },
      status: { from: "partially_paid", to: "paid" },
    });
  });
});

test("T-C2 (memória): DELETE grava deleted com {status, amount} do momento; o excluído continua consultável no histórico", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const title = await service.create(actor, baseBody({ account_id: await seedMemoryTitleAccount(actor.tenantId), amount: "100.00" }));
    await service.delete(actor, title.id);
    const rows = await historyOf(title.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.kind, "deleted");
    assert.deepEqual(rows[0]!.changes, { status: "open", amount: 100 });
    assert.equal(rows[0]!.actor.userId, actor.userId);

    const history = await service.listHistory(actor, title.id, {});
    assert.equal(history.items.length, 2, "GET …/history do título excluído responde (PAR/par-financeiro.csv:6)");
    assert.equal(history.items[0]!.kind, "deleted");
  });
});

test("T-C3 (memória): cancelar grava status_changed {open → cancelled}; pedir a situação que já está não grava", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const title = await service.create(actor, baseBody({ account_id: await seedMemoryTitleAccount(actor.tenantId) }));
    const cancelled = await service.changeStatus(actor, title.id, { status: "cancelled" });
    assert.equal(cancelled.status, "cancelled");
    const rows = await historyOf(title.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.kind, "status_changed");
    assert.deepEqual(rows[0]!.changes, { status: { from: "open", to: "cancelled" } });
    assert.equal(rows[0]!.actor.userId, actor.userId);

    // Pedir a situação que já está → 200 e NENHUMA linha nova (§3.8: só grava o que mudou).
    const again = await service.changeStatus(actor, title.id, { status: "cancelled" });
    assert.equal(again.status, "cancelled");
    assert.equal((await historyOf(title.id)).length, 2, "transição sem mudança não grava linha");
  });
});

test("T-C8 (memória): lançar N parcelas grava N linhas launched; o simples com chave grava 1/1; replay não grava", async () => {
  await withMemory(async ({ service, actor, historyOf }) => {
    const result = await service.createInstallments(actor, {
      account_id: await seedMemoryTitleAccount(actor.tenantId),
      direction: "receivable",
      party_type: "customer",
      party_name: "Cliente parcelado",
      document: "1001",
      issue_date: "2027-01-10",
      total_amount: "1000.00",
      installments: { count: 3, first_due_date: "2027-01-31" },
      client_action_id: randomUUID(),
    });
    assert.equal(result.replayed, false);
    assert.equal(result.titles.length, 3);
    for (const title of result.titles) {
      const rows = await historyOf(title.id);
      assert.equal(rows.length, 1, `uma linha launched por parcela (${title.installmentNumber})`);
      assert.equal(rows[0]!.kind, "launched");
      assert.deepEqual(rows[0]!.changes, {
        launchId: result.launch.id,
        installmentNumber: title.installmentNumber,
        installmentTotal: title.installmentTotal,
        amount: title.amount,
        dueDate: title.dueDate.toISOString(),
      });
    }

    // §3.5 — POST /financial-titles COM chave: lançamento 1/1 também grava launched.
    const clientActionId = randomUUID();
    const accountId = await seedMemoryTitleAccount(actor.tenantId);
    const simple = await service.createTitle(actor, baseBody({ account_id: accountId, amount: "250.00", client_action_id: clientActionId }));
    assert.equal(simple.replayed, false);
    const simpleRows = await historyOf(simple.title.id);
    assert.equal(simpleRows.length, 1);
    assert.equal(simpleRows[0]!.kind, "launched");
    assert.deepEqual(simpleRows[0]!.changes, {
      launchId: simpleRows[0]!.changes.launchId,
      installmentNumber: 1,
      installmentTotal: 1,
      amount: 250,
      dueDate: simple.title.dueDate.toISOString(),
    });

    // Replay da mesma chave com o mesmo pedido → 200 e NENHUMA linha nova.
    const replay = await service.createTitle(actor, baseBody({ account_id: accountId, amount: "250.00", client_action_id: clientActionId }));
    assert.equal(replay.replayed, true);
    assert.equal((await historyOf(simple.title.id)).length, 1, "replay não grava histórico");
  });
});

// ---------- harness de memória (molde de tests/leg-m04-02b-installments.test.ts) ----------

type HistoryItem = {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: Date;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly actor: { readonly userId: string | null; readonly name: string | null };
};

type MemoryContext = {
  readonly service: import("../src/modules/financial-titles/index.js").FinancialTitleService;
  readonly actor: { tenantId: string; userId: string; roles: ["finance"]; permissions: Permission[] };
  readonly tenantId: string;
  historyOf(titleId: string): Promise<HistoryItem[]>;
};

async function withMemory(work: (context: MemoryContext) => Promise<void>): Promise<void> {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";

  const [titles, classifications, documentTypes] = await Promise.all([
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/registry/financial-classifications/index.js"),
    import("../src/modules/document-types/document-types.service.js"),
  ]);

  titles.resetFinancialTitleRuntimeForTests();
  classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
  classifications.getMemoryCostCenterRepositoryForTests().reset?.();
  documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();

  const tenantId = randomUUID();
  const service = titles.createMemoryFinancialTitleService();
  const context: MemoryContext = {
    service,
    tenantId,
    actor: { tenantId, userId: randomUUID(), roles: ["finance"], permissions: [...TITLE_KEYS] },
    async historyOf(titleId: string) {
      return titles.getMemoryFinancialTitleChangeRepositoryForTests().listByTitle(tenantId, titleId, 100) as Promise<HistoryItem[]>;
    },
  };

  try {
    await work(context);
  } finally {
    titles.resetFinancialTitleRuntimeForTests();
    classifications.getMemoryFinancialCategoryRepositoryForTests().reset?.();
    documentTypes.getMemoryDocumentTypeRepositoryForTests().reset?.();
  }
}

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    direction: "receivable",
    party_type: "customer",
    party_name: "Cliente histórico",
    issue_date: "2027-01-10",
    amount: "100.00",
    due_date: "2027-03-10",
    ...overrides,
  };
}
