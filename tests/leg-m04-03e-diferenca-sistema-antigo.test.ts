// D-DONO-3012: a conta que o sistema antigo quitou por valor menor entra quitada, e a diferença fica registrada sem
// virar cobrança, dinheiro recebido nem desconto dado aqui. Modo memória e rotas; o banco está em legacy-import-m04-money-db.
// Todos os dados daqui são sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialAbatementRepositoryForTests, resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/index.js";
import { InMemoryFinancialAbatementRepository } from "../src/modules/financial-entries/financial-abatement.repository.js";
import { toFinancialTitleDto } from "../src/modules/financial-titles/financial-title.dto.js";
import { PrismaFinancialTitleRepository } from "../src/modules/financial-titles/financial-title-prisma.repository.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import { createDefaultFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow.js";
import { applyLegacyM04Finance, type M04ResolvedMoney } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

async function world() {
  resetFinancialEntryRuntimeForTests(); resetFinancialAccountRuntimeForTests(); resetFinancialTitleRuntimeForTests();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantId = core.createTenant({ name: "Organização sintética", modules: ["finance"] }).id;
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const userId = randomUUID();
  await grantOrganizationScope(tenantId, userId);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, {
      method, headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "finance" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: JSON.parse(await response.text()) };
  };
  const created = await call("POST", "/financial-accounts", { name: "Conta sintética" });
  if (created.status !== 201) { server.close(); throw new Error(JSON.stringify(created.body)); }
  const account = created.body.data as { id: string };
  return { tenantId, userId, call, account, close: () => new Promise((resolve) => server.close(resolve)) };
}

const facts = (tenantId: string, accountId: string, settlement: Partial<NonNullable<M04ResolvedMoney["settlement"]>> = {}): M04ResolvedMoney => ({
  tenantId, origin: legacyM04RowOrigin("contas", randomUUID(), "legacy"), actorUserId: randomUUID(), sourceSnapshot: "s", transformerVersion: "1",
  projection: { direction: "receivable", cents: 10000n, accountSourceKey: "3", partySourceKey: "7", issueDate: "2026-12-05", dueDate: "2026-12-20" },
  account: { id: accountId, currency: "BRL" }, party: { id: randomUUID(), name: "Contraparte sintética" },
  settlement: { cents: 6000n, differenceCents: 4000n, paidOn: "2026-12-10", paymentMethod: "pix", ...settlement },
});

test("a quitada a menor: saldo zero, caixa igual ao pago, diferença à parte, sem estorno nem mudança de valor", async () => {
  const { tenantId, call, account, close } = await world();
  try {
    const uow = await createDefaultFinancialUnitOfWork();
    const money = facts(tenantId, account.id);
    const done = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, money, undefined));
    assert.equal(done.kind, "applied", JSON.stringify(done));
    const { titleId, entryId } = done as { titleId: string; entryId: string };
    const abatements = getMemoryFinancialAbatementRepositoryForTests();
    const recorded = await abatements.findActiveByTitle(tenantId, titleId);
    assert.deepEqual([recorded?.origin, recorded?.amount, recorded?.createdBy, recorded?.settlementEntryId], ["legacy", 40, undefined, entryId]);

    const again = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, money, titleId, entryId));
    assert.deepEqual(again, { kind: "replayed", titleId, entryId });
    assert.equal(abatements.snapshotTenantForUow(tenantId).length, 1);
    // Outra diferença, ou nenhuma, para a mesma baixa não é a mesma carga.
    const other = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, {
      ...money, settlement: { ...money.settlement!, differenceCents: undefined },
    }, titleId, entryId));
    assert.deepEqual(other, { kind: "hold", motive: "caixa_ja_efetivado" });

    const state = async () => {
      const { data } = (await call("GET", `/financial-titles/${titleId}`)).body;
      return [data.status, data.amount, data.paidAmount, data.abatementAmount, data.legacyDifferenceAmount, data.openBalanceCents];
    };
    assert.deepEqual(await state(), ["paid", 100, 60, 0, 40, 0]);
    const listed = (await call("GET", "/financial-titles")).body.items.find((item: { id: string }) => item.id === titleId);
    assert.deepEqual([listed.abatementAmount, listed.legacyDifferenceAmount], [0, 40]);
    const settlements = (await call("GET", "/financial-settlements?view=received")).body;
    const [line] = settlements.items;
    assert.deepEqual([line.amountCents, line.legacyDifferenceCents, "abatementCents" in line, line.authorMissing, settlements.aggregate.amountCents], [6000, 4000, false, true, 6000]);
    assert.equal((await call("GET", `/financial-accounts/${account.id}/balance`)).body.data.in, 60);

    // Repetir a situação é aceito e devolve o título: a resposta separa a diferença igual à consulta.
    const repeated = await call("PATCH", `/financial-titles/${titleId}/status`, { status: "paid" });
    assert.equal(repeated.status, 200);
    assert.deepEqual([repeated.body.data.abatementAmount, repeated.body.data.legacyDifferenceAmount], [0, 40]);

    const reversed = await call("POST", `/financial-entries/${entryId}/reverse`, { reason: "Tentativa sintética" });
    assert.deepEqual([reversed.status, reversed.body.reason ?? reversed.body.error?.reason], [422, "legacy_difference_immutable"]);
    for (const [method, path, body] of [
      ["PATCH", `/financial-titles/${titleId}`, { amount: 60 }], ["DELETE", `/financial-titles/${titleId}`], ["DELETE", `/financial-entries/${entryId}`],
      ["POST", `/financial-titles/${titleId}/pay`, { amount: 40, account_id: account.id, payment_method: "pix", client_action_id: randomUUID() }],
    ] as const) assert.equal((await call(method, path, body)).status, 422, `${method} ${path}`);
    assert.deepEqual(await state(), ["paid", 100, 60, 0, 40, 0], "nada reabriu a diferença");
  } finally { await close(); }
});

test("no banco, toda leitura ou mudança que devolve o título separa a diferença igual à consulta por id", async () => {
  const day = new Date("2026-12-20T00:00:00Z");
  for (const [origin, expected] of [["legacy", [0, 40]], ["standard", [40, undefined]]] as const) {
    const record = {
      id: "titulo", tenant_id: "org", direction: "receivable", party_type: "customer", party_name: "Contraparte sintética", amount: 100, currency: "BRL",
      issue_date: day, due_date: day, competencia: "2026-12", status: "paid", paid_amount: 60, abatement_amount: 40, created_at: day, updated_at: day,
    };
    const asked: unknown[] = [];
    const repository = new PrismaFinancialTitleRepository({
      financialTitle: { findFirst: async () => record, findMany: async () => [record], updateManyAndReturn: async () => [record] },
      financialTitleAbatement: { findMany: async ({ where }: { where: { tenant_id: string; title_id: { in: string[] }; origin: string } }) => {
        asked.push(where.tenant_id);
        return where.origin === origin ? where.title_id.in.map((title_id) => ({ title_id })) : [];
      } },
    } as never);
    const outputs = {
      consulta: await repository.findById("org", "titulo"),
      situacao: await repository.changeStatus({ tenantId: "org", financialTitleId: "titulo", fromStatus: "paid", status: "paid" }),
      ordem: await repository.findActiveByWorkOrder("org", "os", "receivable"),
      origem: await repository.findActiveBySource("org", "fonte", "f", "receivable"),
      lancamento: (await repository.listByLaunch("org", "l"))[0],
      repeticao: await repository.findFirstByClientActionId("org", "u", "a"),
    };
    for (const [name, title] of Object.entries(outputs)) {
      const dto = toFinancialTitleDto(title!) as { abatementAmount: number; legacyDifferenceAmount?: number };
      assert.deepEqual([name, dto.abatementAmount, dto.legacyDifferenceAmount], [name, ...expected]);
    }
    assert.deepEqual(asked, Object.keys(outputs).map(() => "org"));
  }
});

test("o abatimento comum não muda: nenhuma rota grava a origem do sistema antigo, e o estorno continua devolvendo o saldo", async () => {
  const { tenantId, userId, call, account, close } = await world();
  try {
    const title = (await call("POST", "/financial-titles", { account_id: account.id, direction: "receivable", party_type: "customer", party_name: "Cliente sintético", amount: 100, issue_date: "2026-12-01", due_date: "2026-12-20" })).body.data;
    const paid = await call("POST", `/financial-titles/${title.id}/pay`, {
      amount: 60, abatement_amount: 40, abatement_reason: "Acordo sintético", account_id: account.id, payment_method: "pix", client_action_id: randomUUID(),
      origin: "legacy", abatement_origin: "legacy", abatementOrigin: "legacy",
    });
    assert.equal(paid.status, 201);
    const recorded = await getMemoryFinancialAbatementRepositoryForTests().findActiveByTitle(tenantId, title.id);
    assert.deepEqual([recorded?.origin, recorded?.createdBy], ["standard", userId]);
    const { data } = (await call("GET", `/financial-titles/${title.id}`)).body;
    assert.deepEqual([data.abatementAmount, "legacyDifferenceAmount" in data], [40, false]);
    const [line] = (await call("GET", "/financial-settlements?view=received")).body.items;
    assert.deepEqual([line.abatementCents, "legacyDifferenceCents" in line, "authorMissing" in line], [4000, false, false]);
    const entryId = (await call("GET", "/financial-settlements?view=received")).body.items[0].entryId;
    assert.equal((await call("POST", `/financial-entries/${entryId}/reverse`, {})).status < 300, true);
    const reopened = (await call("GET", `/financial-titles/${title.id}`)).body.data;
    assert.deepEqual([reopened.status, reopened.openBalanceCents], ["open", 10000]);
  } finally { await close(); }
});

test("a diferença que não fecha com a conta não entra, e só a carga informa a origem", async () => {
  const { tenantId, account, close } = await world();
  try {
    const uow = await createDefaultFinancialUnitOfWork();
    for (const differenceCents of [3999n, 4001n, -4000n]) {
      assert.deepEqual(await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, facts(tenantId, account.id, { differenceCents }), undefined)), { kind: "hold", motive: "valor_invalido" });
    }
  } finally { await close(); }
  const files = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts")).map((file) => "src/" + file.replaceAll("\\", "/"));
  const writers = files.filter((file) => /abatementOrigin: "legacy"/.test(readFileSync(new URL("../" + file, import.meta.url), "utf8")));
  assert.deepEqual(writers, ["src/modules/legacy-import/importers/m04.import.ts"]);
});

test("autor vazio só passa na origem do sistema antigo, e essa origem não desfaz abatimento", async () => {
  const repository = new InMemoryFinancialAbatementRepository();
  const row = { tenantId: "t", titleId: "a", settlementEntryId: "e", amount: 1, reason: "Sintético" };
  await assert.rejects(repository.create(row), /author_check/);
  await assert.rejects(repository.create({ ...row, origin: "legacy", reversesAbatementId: "x" }), /origin_check/);
  assert.equal((await repository.create({ ...row, origin: "legacy" })).createdBy, undefined);
  assert.equal((await repository.create({ ...row, createdBy: "u" })).origin, "standard");
});
