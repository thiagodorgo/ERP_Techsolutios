import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL;

// B-GRV-LEILAO-VALOR-SEM-PERMISSAO — o dinheiro do leilão só sai para quem pode ver dinheiro. Aqui: o corte, a allowlist
// do resultado em lote e o corpo de quem vê, igual ao de sempre. Rota por rota: b-grv-varredura-dinheiro.test.ts.
// Sessão real, banco e papel sem bypass: leilao-valor-sem-permissao-db.test.ts.

const { withoutAuctionMoney } = await import("../src/modules/auction/auction.money.js");
const { resultDiffersError } = await import("../src/modules/auction/auction-result-compare.js");
const { toRecordResultsDto, toRecordSaleDto } = await import("../src/modules/auction/auction.dto.js");
const { toSettlementViewDto } = await import("../src/modules/auction/auction.settlement.dto.js");
const { toPatiosDashboardSummaryEnvelope } = await import("../src/modules/patios-dashboard/patios-dashboard.controller.js");

const at = new Date("2026-12-20T12:00:00.000Z");
const tenantId = randomUUID();
const processId = randomUUID();
const WINNER = "Arrematante Sintético da Silva";
const attempt = {
  id: randomUUID(), tenantId, processId, roundNumber: 1, outcome: "SOLD" as const, winnerRef: WINNER, saleNoteReference: "123.45",
  soldAmount: "5000.00", debtSnapshotAmount: "5900.00", debtSnapshotAt: at, lotNumber: "L-1", createdAt: at, updatedAt: at,
};
const sold = { attempt, created: true, status: "AUCTIONED" as const };
const edict = {
  id: randomUUID(), tenantId, processId, roundNumber: 1, appraisalAmount: "7000.00", minBidAmount: "3500.00",
  status: "LOTTED" as const, createdAt: at, updatedAt: at,
};
const deserted = {
  attempts: [{ ...attempt, outcome: "DESERTED" as const }], edicts: [edict], strikeCount: 1, maxAttempts: 2,
  status: "ACTIVE_CUSTODY" as const, resalePending: false,
};
const settlement = {
  settlement: {
    id: randomUUID(), tenantId, processId, soldRound: 1, hammerAmount: "5000.00", auctionCostAmount: "250.00", removalStorageClaim: "1500.00",
    ownerBalanceAmount: "3250.00", shortfallAmount: undefined, currency: "BRL", status: "DISTRIBUTED" as const, createdAt: at, updatedAt: at,
  },
  allocations: [{ id: randomUUID(), orderSeq: 1, beneficiaryKind: "AUCTION_COST" as const, amount: "250.00", claimAmount: undefined, createdAt: at }],
};

test("sem acesso a dinheiro a chave some; o resto do corpo fica", () => {
  const cut = withoutAuctionMoney(toSettlementViewDto(settlement as never)) as { data: { settlement: Record<string, unknown>; allocations: Record<string, unknown>[] } };
  const { settlement: full, allocations } = toSettlementViewDto(settlement as never).data;
  const { hammerAmount, auctionCostAmount, removalStorageClaim, ownerBalanceAmount, shortfallAmount, ...kept } = full;
  assert.deepEqual([hammerAmount, auctionCostAmount, removalStorageClaim, ownerBalanceAmount, shortfallAmount], ["5000.00", "250.00", "1500.00", "3250.00", null]);
  assert.deepEqual(cut.data.settlement, kept, "o valor nulo também some: a presença da chave já diria algo");
  const { amount, claimAmount, ...allocation } = allocations[0]!;
  assert.deepEqual([amount, claimAmount], ["250.00", null]);
  assert.deepEqual(cut.data.allocations, [allocation]);

  const sale = (withoutAuctionMoney(toRecordSaleDto(sold)) as { data: { attempt: Record<string, unknown> } }).data.attempt;
  for (const key of ["soldAmount", "debt_snapshot_amount", "saldo_devedor_residual"]) assert.ok(!(key in sale), key);
  assert.equal(sale.saleNoteReference, toRecordSaleDto(sold).data.attempt.saleNoteReference, "referência que parece número não é dinheiro");
  assert.equal(sale.debt_snapshot_at, at.toISOString());
});

test("campo de dinheiro que ninguém listou também some; o que tem permissão própria fica", () => {
  assert.deepEqual(
    withoutAuctionMoney({ total: 3, custodySeq: 98, items: [{ finalHammer: "10.00", valor_pago: 20, custoExtra: "5", claimedAt: null, balance_restricted: true }] }),
    { total: 3, custodySeq: 98, items: [{ claimedAt: null, balance_restricted: true }] },
  );
  const own = { total_sold_amount: "12.34",appraisalAmount: "7000.00", minBidAmount: "3500.00", items: [{ balance: "1.00", balance_snapshot: "2.00" }] };
  assert.deepEqual(withoutAuctionMoney(own), own);
});

test("o aviso de resultado diferente não conta o valor gravado", () => {
  for (const [saved, received] of [["80000.00", "8000.00"], ["80000", "80000.01"], ["80000.00", undefined]] as const) {
    const error = resultDiffersError({ outcome: "SOLD", soldAmount: saved, winnerRef: "a" }, { outcome: "SOLD", soldAmount: received, winnerRef: "b" });
    assert.match(error.message, /Valor gravado: 80000/, "controle: quem vê dinheiro continua lendo o valor");
    const cut = withoutAuctionMoney({ error: { message: error.message, changed: error.changed }, rows: [{ reason: error.message }] });
    assert.doesNotMatch(JSON.stringify(cut), /\d/);
    assert.match(JSON.stringify(cut), /Mudou: valor, arrematante\. Nada foi alterado\./);
  }
});

test("resultado em lote: allowlist para todos, arrematante mascarado e avaliação só com a permissão dela", () => {
  const result = { rows: [{ row: 1, processId, result: sold, created: true }, { row: 2, processId, result: deserted, created: true }, { row: 3, code: "X", reason: "motivo", changed: ["outcome"], extra: tenantId }], appliedCount: 2, failedCount: 1 };
  const body = toRecordResultsDto(result);
  const text = JSON.stringify(body);
  for (const secret of [tenantId, WINNER, "tenantId", "7000.00", "3500.00"]) assert.ok(!text.includes(secret), secret);
  const [sale, desert, refused] = body.data.rows as [{ result: { attempt: Record<string, unknown>; status: string } }, { result: { status: string; attempts: unknown[] } }, unknown];
  assert.equal(sale.result.attempt.soldAmount, "5000.00");
  assert.equal(sale.result.attempt.debtSnapshotAmount, "5900.00");
  assert.equal(sale.result.status, "AUCTIONED");
  assert.equal(desert.result.status, "ACTIVE_CUSTODY");
  assert.equal(desert.result.attempts.length, 1);
  assert.deepEqual(refused, { row: 3, code: "X", reason: "motivo", changed: ["outcome"] });
  assert.match(JSON.stringify(toRecordResultsDto(result, true)), /7000\.00/);
  for (const enabled of [false, true]) {
    const [, view] = toRecordResultsDto(result, false, enabled).data.rows as unknown as [unknown, { result: Record<string, unknown> }];
    assert.equal(view.result.internalConductEnabled, enabled, "a configuração da organização chega à linha do lote");
    assert.equal(view.result.directRecyclingEnabled, false, "e não se confunde com a reciclagem direta");
  }
});

test("painel de pátios: a receita do leilão não existe no corpo de quem não vê dinheiro", () => {
  const auctionRevenue = { currentMonthTotal: "5000.00", grandTotal: "9000.00", byBeneficiary: [{ beneficiaryKind: "AUCTION_COST", totalAmount: "250.00" }] };
  const summary = { occupancy: [], totalProcesses: 1, processesByPhase: {}, overdueNotifications: 0, releaseQueueDepth: 0, openLots: 2, auctionRevenue, deadlineAlerts: [] } as never;
  const { auctionRevenue: shown, ...rest } = toPatiosDashboardSummaryEnvelope(summary, true) as Record<string, unknown>;
  assert.deepEqual(shown, auctionRevenue);
  assert.deepEqual(toPatiosDashboardSummaryEnvelope(summary, false), rest);
});

test("quem vê dinheiro recebe o corpo inteiro; os três perfis, o mesmo corpo sem o dinheiro", async () => {
  const { default: express } = await import("express");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
  const app = express();
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createAuctionRouter(undefined, async () => ({ get: async () => settlement }) as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const read = async (role: string) => {
      const token = await signAccessToken({ user_id: randomUUID(), tenant_id: tenantId, email: "leilao@example.invalid", roles: [role] as never });
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/auction/settlement`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200, role);
      return response.json();
    };
    const full = toSettlementViewDto(settlement as never);
    for (const role of ["manager", "tenant_admin", "legacy_release_operator", "legacy_unit_manager"]) assert.deepEqual(await read(role), full, role);
    for (const role of ["legacy_yard_operator", "legacy_consultation", "legacy_management_consultation"]) assert.deepEqual(await read(role), withoutAuctionMoney(full), role);
  } finally {
    server.close();
  }
});

// Quem só vê o DÉBITO do veículo (charging:read sem quitar, lançar nem auditar: o Operador de pátio de amanhã) não vê o
// dinheiro da venda, em rota nenhuma do leilão. Trocar o portão por charging:read deixa este teste vermelho.
test("quem só vê débito não recebe valor do leilão em rota nenhuma do roteador", async (t) => {
  const { env } = await import("../src/config/env.js");
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const { default: express } = await import("express");
  const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
  const view = { ...deserted, attempts: [attempt] };
  const answers = (values: Record<string, unknown>, otherwise: unknown) => new Proxy({}, {
    get: (_target, name) => name === "then" || typeof name !== "string" ? undefined : async () => values[name] ?? otherwise,
  });
  const auction = answers({ recordSale: sold, defaultAuction: sold, recordResults: { rows: [{ row: 1, processId, result: sold, created: true }], appliedCount: 1, failedCount: 0 } }, view);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createAuctionRouter(async () => auction as never, async () => answers({}, { ...settlement, created: true, phase: "CLAIMED" }) as never, async () => answers({}, {}) as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const act = "impound:read,impound:transition,auction:manage,auction:record_result,auction:reclaim,screen:patios.auctions";
  const process = `/impound-processes/${processId}/auction`;
  const routes = [
    ["GET", process], ["GET", `${process}/settlement`],
    ...["eligibility", "reclassify-scrap", "reclassify-unrecoverable", "prep", "lot", "sale", "close", "default", "reclaim", "deserted", "relot", "withdraw-settled",
      "settlement", "settlement/claim-balance", "settlement/revert-funset"].map((action) => ["POST", `${process}/${action}`]),
    ["POST", `/auction-events/${randomUUID()}/results`],
  ] as const;
  try {
    for (const [method, path] of routes) {
      const read = async (permissions: string) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, {
          method, headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": "manager", "x-permissions": permissions }, ...(method === "POST" ? { body: "{}" } : {}),
        });
        const text = await response.text();
        assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
        return text;
      };
      const money = /"5000\.00"|"5900\.00"|"900\.00"|"250\.00"|"1500\.00"|"3250\.00"/;
      for (const blindTo of [act, `${act},charging:read`]) assert.doesNotMatch(await read(blindTo), money, `${method} ${path} · ${blindTo}`);
      for (const key of ["charging:settle", "charging:create", "audit:read"]) assert.match(await read(`${act},charging:read,${key}`), money, `${method} ${path} · ${key}`);
    }
  } finally {
    server.close();
  }
});

test("o roteador do leilão tem uma saída só: rota nova não escapa do corte", () => {
  const source = readFileSync(new URL("../src/modules/auction/auction.routes.ts", import.meta.url), "utf8");
  const answers = [...source.matchAll(/\bresponse(?:\s*\.\s*\w+\([^()]*\))*?\s*\.\s*(json|jsonp|send|end|write|sendFile|download)\s*\(/g)].map((match) => match[1]);
  assert.deepEqual(answers.sort(), ["json", "send"], "só sendResult e o download binário");
  const download = source.match(/router\.get\("\/auction-pickups\/exports\/:exportJobId",[\s\S]*?\n  \}\)\);/)?.[0];
  assert.ok(download, "a rota de download está declarada");
  assert.match(download, /legacyEventScreen, eventRead, pickupExport,/);
  assert.match(download, /const result = await pickupReportController\.getExport\(request\)/);
  assert.match(download, /const \{ file \} = result;[\s\S]*response\.send\(file\.body\)/);
  assert.match(source, /json\(readsMoney \? body : withoutAuctionMoney\(body\)\)/);
  // Os controladores não recebem o response: nenhuma assinatura deles o conhece.
  for (const file of ["auction.controller.ts", "auction.settlement.controller.ts", "auction-lot-dispatch.controller.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/modules/auction/${file}`, import.meta.url), "utf8"), /\bResponse\b/, file);
  }
});
