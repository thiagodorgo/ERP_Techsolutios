import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ChargeService, createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { ENTRY_CORRECTED_NOTICE, entryCorrectedNotice } from "../src/modules/impound/impound-billing-entry.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { IMPOUND_TRANSITIONS } from "../src/modules/impound/impound.transitions.js";
import { OPEN_PROCESS_STATUSES, type ImpoundActorContext, type ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

// B-CORRECAO-DEPOIS-DA-SAIDA — depois da saída, corrigir a data de entrada só corrige o registro: nada é cobrado nem
// devolvido, nem agora nem depois. Remoção R$ 200,00, diária R$ 50,00, entrada 14/06 15:00, congelado em 22/06 10:00 de São
// Paulo: 7 voltas de 24 horas (14 a 20), 200 + 7 × 50 = 550. Todo valor foi contado à mão.
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const ENTRY = at("2026-06-14T15:00");
const FROZEN = at("2026-06-22T10:00");
// Por extenso de propósito: a lista do código não é a prova dela mesma.
const EXITED = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"] as const satisfies readonly ImpoundStatus[];

async function custody(status: ImpoundStatus, options: { paid?: boolean; entered?: boolean } = {}) {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  const [tenantId, profileId, catalogId] = [randomUUID(), randomUUID(), randomUUID()];
  const who: ChargeActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "charging:read", "charging:create", "charging:settle"] };
  const impound = getMemoryImpoundRepositoryForTests();
  const repo = getMemoryChargeRepositoryForTests();
  const { id: processId } = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: ENTRY, actorId: undefined,
  });
  repo.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: catalogId });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: catalogId, name: "Diária", billingMode: "DAILY", unitPrice: 50, currency: "BRL", origin: "test", status: "active",
  });
  const accountId = (await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  })).id;
  await setProcessYardAccount(tenantId, processId, accountId);
  const current = async () => (await impound.findProcessById(tenantId, processId))!;
  const put = async (patch: object) => impound.seedProcessForTests({ ...(await current()), ...patch } as never);
  const charge = createMemoryChargeService();
  if (options.entered === false) {
    // A forma da passagem importada do sistema antigo: encerrada, sem data de entrada, sem congelamento e sem cobrança.
    await put({ status, enteredAt: undefined, frozenAt: undefined });
  } else {
    await put({ status: "RELEASE_IN_PROGRESS", enteredAt: ENTRY, frozenAt: FROZEN });
    await repo.createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: ENTRY });
    await charge.accrueProcess(tenantId, processId, FROZEN);
    if (options.paid) await charge.settle(who, processId, { client_action_id: randomUUID(), amount: "550.00", account_id: accountId, payment_method: "pix" });
    await put({ status });
  }
  const requester: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const service = createMemoryImpoundService();
  await service.grantLateEntry({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] }, { requester_user_id: requester.userId, reason: "Documento recebido depois" });
  const reasonOr = (run: Promise<unknown>) => run.catch((error: { reason?: string }) => { if (!error.reason) throw error; return error.reason; });
  return {
    current, put, charge, accountId, who,
    pay: (amount: string) => charge.settle(who, processId, { client_action_id: randomUUID(), amount, account_id: accountId, payment_method: "pix" }),
    correct: (value: string) => service.update(requester, processId, { entered_at: at(value).toISOString(), entry_date_reason: "Correção documental" }),
    correctColor: (color: string) => service.update(requester, processId, { vehicle_color: color }),
    sweep: () => charge.accrueProcess(tenantId, processId, new Date()),
    events: () => impound.listEvents(tenantId, processId),
    dates: async () => (await repo.listCharges({ tenantId, processId })).filter((line) => line.kind === "DAILY").map((line) => line.refDate).sort(),
    due: async () => (await charge.getSettleableDueCents(tenantId, processId))!.dueCents,
    // Tudo o que é dinheiro: livro linha a linha, devido, prévia e extrato até uma data à frente.
    money: async () => JSON.stringify([
      await repo.listCharges({ tenantId, processId }), (await charge.getSettleableDueCents(tenantId, processId))?.dueCents ?? null,
      await reasonOr(charge.getSettlementPreview(who, processId)), await charge.getStatement(who, processId, FROZEN, "2026-07-30"),
    ]),
  };
}

/** Conta quantas vezes o acerto das diárias foi chamado enquanto `run` rodava. */
async function countingReconcile(run: () => Promise<unknown>): Promise<number> {
  const prototype = ChargeService.prototype as { reconcileDailyAccrual: (...args: never[]) => Promise<number> };
  const original = prototype.reconcileDailyAccrual;
  let calls = 0;
  prototype.reconcileDailyAccrual = function (this: unknown, ...args: never[]) {
    calls += 1;
    return original.apply(this, args);
  };
  try {
    await run();
  } finally {
    prototype.reconcileDailyAccrual = original;
  }
  return calls;
}

test("depois da saida: mais cedo ou mais tarde, o livro nao muda", async (t) => {
  for (const status of EXITED) for (const paid of [true, false]) for (const [label, date] of [
    ["mais cedo", "2026-06-12T00:00"], ["mais tarde", "2026-06-17T15:00"], ["só a hora", "2026-06-14T08:00"],
  ] as const) {
    await t.test(`${status}, ${paid ? "pago" : "em aberto"}, ${label}`, async () => {
      const w = await custody(status, { paid });
      const [money, events] = [await w.money(), (await w.events()).length];
      assert.equal(await w.due(), paid ? 0 : 55_000);
      const calls = await countingReconcile(async () => { await w.correct(date); });
      const process = await w.current();
      assert.equal(process.enteredAt?.toISOString(), at(date).toISOString(), "a data do registro muda");
      assert.deepEqual([process.billingEntryLockedAt instanceof Date, process.billingEnteredAt?.toISOString()], [true, ENTRY.toISOString()]);
      const trail = await w.events();
      assert.equal(trail.length, events + 1, "na trilha entra só o evento da correção");
      const { chargingEffect, previousEnteredAt } = trail.at(-1)!.payload as Record<string, unknown>;
      assert.deepEqual([chargingEffect, previousEnteredAt], ["none", ENTRY.toISOString()]);
      await w.sweep();
      assert.equal(await w.money(), money, "livro, devido, prévia e extrato iguais, também depois da varredura");
      assert.equal(calls, 0, "o acerto das diárias nem é chamado");
      // Segunda correção: a data da cobrança continua a da saída.
      const again = await countingReconcile(async () => { await w.correct("2026-06-10T00:00"); await w.sweep(); });
      assert.deepEqual([again, await w.money(), (await w.current()).billingEnteredAt?.toISOString()], [0, money, ENTRY.toISOString()]);
    });
  }

  await t.test("encerrada sem data de entrada: informar a data não cria diária nenhuma", async () => {
    const w = await custody("CLOSED", { entered: false });
    await w.correct("2026-06-01T10:00");
    await w.sweep();
    assert.deepEqual(await w.dates(), []);
    const process = await w.current();
    assert.deepEqual([process.billingEntryLockedAt instanceof Date, process.billingEnteredAt], [true, undefined], "presa sem data");
  });

  await t.test("correção que não mexe na data não prende nada", async () => {
    const w = await custody("RELEASED");
    await w.correctColor("Azul");
    assert.equal((await w.current()).billingEntryLockedAt, undefined);
  });
});

test("no patio a correcao continua mexendo na cobranca", async (t) => {
  const inYard = [...OPEN_PROCESS_STATUSES].filter((status) => status !== "IN_REMOVAL");
  assert.equal(inYard.length, 10);
  for (const status of inYard) {
    await t.test(status, async () => {
      // 12/06 15:00: 9 voltas, 200 + 9 × 50. 17/06 15:00: 4 voltas (17 a 20), 200 + 4 × 50.
      for (const [date, cents] of [["2026-06-12T15:00", 65_000], ["2026-06-17T15:00", 40_000]] as const) {
        const w = await custody(status);
        const calls = await countingReconcile(() => w.correct(date));
        assert.deepEqual([await w.due(), calls], [cents, 1], date);
        const process = await w.current();
        assert.deepEqual([process.billingEntryLockedAt, process.billingEnteredAt], [undefined, undefined], "a data da cobrança não fica presa");
        assert.equal("chargingEffect" in ((await w.events()).filter((event) => event.type === "ADJUSTMENT" && (event.payload as { reason?: string }).reason === "entry_date_corrected").at(-1)!.payload as object), false);
      }
    });
  }
});

test("passagem reaberta sem soltar a data: a correcao seguinte solta e acerta a cobranca", async () => {
  // 10/06 15:00: 11 voltas, 200 + 11 × 50. 18/06 15:00: 3 voltas, 200 + 3 × 50. O mesmo de quem nunca foi preso.
  for (const [date, cents] of [["2026-06-10T15:00", 75_000], ["2026-06-18T15:00", 35_000]] as const) {
    const w = await custody("AUCTION_CLOSED");
    await w.correct("2026-06-12T15:00");
    assert.equal(await w.due(), 55_000);
    await w.put({ status: "RELEASE_IN_PROGRESS" });
    await w.correct(date);
    const process = await w.current();
    assert.deepEqual([await w.due(), process.billingEntryLockedAt, process.billingEnteredAt], [cents, undefined, undefined], date);
  }
});

test("recibo pago depois da correcao avisa que a entrada mudou e o valor nao", async () => {
  const stored = async (corrected: boolean) => {
    const w = await custody("RELEASED_BY_COURT");
    if (corrected) await w.correct("2026-06-12T15:00");
    const paid = await w.pay("550.00");
    assert.equal(paid.kind, "settlement");
    const { processId, settlementId } = (paid as { receipt: { processId: string; settlementId: string } }).receipt;
    return (await w.charge.getSettlementReceipt(w.who, processId, settlementId)) as { entryNotice?: string };
  };
  assert.equal((await stored(true)).entryNotice, ENTRY_CORRECTED_NOTICE);
  assert.equal("entryNotice" in (await stored(false)), false, "sem correção o recibo é gravado como sempre");
  // Corrigida e devolvida à data original: não há o que avisar.
  assert.equal(entryCorrectedNotice({ enteredAt: ENTRY, billingEntryLockedAt: FROZEN, billingEnteredAt: ENTRY }), undefined);
});

test("comprovante da saida vigente mostra a data corrigida e conserva os valores da liberacao", async () => {
  const { createMemoryReleaseService, getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const passage = await custody("ACTIVE_CUSTODY", { paid: true });
  const { id: processId, tenantId } = await passage.current();
  const repo = getMemoryReleaseRepositoryForTests();
  const chargeBasis = { expectedDailyCount: 7, enteredAt: ENTRY, frozenAt: FROZEN };
  const { release } = await repo.startReleaseAtomic({
    tenantId, processId, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [],
    recipientName: "Pessoa que retira", recipientPhone: "11987654321", recipientStreet: "Rua Um",
    chargeBasis, occurredAt: FROZEN,
  });
  await repo.approve({ tenantId, releaseId: release.id, authorityReference: "AUT-TESTE" });
  await repo.consumeReleaseAtomic({
    tenantId, processId, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS",
    settledTotal: "550.00", overAccruedDailyIds: [], eventPayload: {}, chargeBasis, occurredAt: FROZEN,
  });

  const service = createMemoryReleaseService();
  const actor = { tenantId, userId: passage.who.userId!, permissions: ["release:process"] };
  const before = await service.getTerm(actor, processId);
  assert.equal(before.vehicle.enteredDate, "14/06/2026");
  assert.equal(before.charges.observation, "");
  assert.equal(before.amount.receivedTotal, "550.00");
  assert.equal(before.charges.total, "550.00");

  await passage.correct("2026-06-13T15:00");
  const corrected = await service.getTerm(actor, processId);
  assert.equal(corrected.vehicle.enteredDate, "13/06/2026");
  assert.deepEqual(corrected.amount, before.amount);
  assert.deepEqual(corrected.charges, { ...before.charges, observation: ENTRY_CORRECTED_NOTICE });
});

// ── Toda via que REABRE a passagem encerrada tem de soltar a data presa no mesmo ato ─────────────────────────────────────
// Medido no código: a correção do resultado do leilão reabre a venda encerrada e solta a data presa (abaixo), e o estorno da quitação de saída indevida (RELEASED → ACTIVE_CUSTODY
// com a vaga) esvazia frozen_at, billing_entry_locked_at e billing_entered_at na mesma escrita e em seguida lança as
// diárias devidas; provado no banco em b-leg-m03-08a-reversal-db ("estorno após saída indevida…"). As demais escritas abaixo põem a passagem numa situação aberta (ou decidida na hora),
// e cada uma exige, sob a trava, uma origem aberta. Escrita nova aqui: se ela parte de passagem encerrada, esvazie
// billing_entry_locked_at e billing_entered_at na MESMA transação, acerte as diárias a partir da data presa e prove no banco.
const REOPENING_WRITES: Readonly<Record<string, number>> = {
  "src/modules/auction/auction-prisma.repository.ts → ACTIVE_CUSTODY": 3, // LOTTED (retomado/deserto) e AUCTIONED sem pagamento (P01-T1/T4)
  "src/modules/auction/auction-prisma.repository.ts → AUCTIONED": 1, // LOTTED
  "src/modules/auction/auction-prisma.repository.ts → AUCTION_ELIGIBLE": 1, // ACTIVE_CUSTODY
  "src/modules/auction/auction-prisma.repository.ts → AUCTION_PREP": 1, // AUCTION_ELIGIBLE
  "src/modules/auction/auction-prisma.repository.ts → DIRECT_RECYCLING": 2, // AUCTION_ELIGIBLE; ACTIVE_CUSTODY
  "src/modules/auction/auction-prisma.repository.ts → LOTTED": 2, // lote; entrega L5 sob trava a partir de custódia aberta
  "src/modules/auction/auction-prisma.repository.ts → decision.to": 1, // AUCTION_CLOSED → TRANSFERRED_OUT (retirada)
  "src/modules/auction/auction-result-difference-prisma.repository.ts → AUCTIONED": 1, // LOTTED ou ACTIVE_CUSTODY, conferidas sob a trava
  "src/modules/auction/auction-result-difference-prisma.repository.ts → LOTTED": 1, // AUCTIONED ou AUCTION_CLOSED (venda corrigida para sem lance): solta a data presa e acerta as diárias (leilao-correcao-resultado)
  "src/modules/auction/auction-settled-withdrawal-prisma.ts → ACTIVE_CUSTODY": 1, // ELIGIBLE/PREP (quitado)
  "src/modules/charging/charge-prisma.repository.ts → ACTIVE_CUSTODY": 1, // RELEASED (estorno de saída indevida; solta a data presa)
  "src/modules/impound/impound-prisma.repository.ts → active.origin_status": 1, // JUDICIAL_HOLD → a origem, aberta
  "src/modules/impound/impound-prisma.repository.ts → input.to": 1, // máquina de estados (tabela abaixo)
  "src/modules/impound/impound-prisma.repository.ts → nextStatus": 1, // origem bloqueável (aberta) → JUDICIAL_HOLD
  "src/modules/impound/legacy-sale-regularization.service.ts → target.toStatus": 1, // AUCTION_CLOSED importada: desfazer solta a data presa e mantém frozen_at; encerrar vai a CLOSED (b-leg-m06-08g-regularizar-db)
  "src/modules/release/release-prisma.repository.ts → ACTIVE_CUSTODY": 2, // RELEASE_IN_PROGRESS; RELEASED_FOR_REPAIR
  "src/modules/release/release-prisma.repository.ts → RELEASED_FOR_REPAIR": 1, // ACTIVE_CUSTODY
  "src/modules/release/release-prisma.repository.ts → RELEASE_IN_PROGRESS": 1, // ACTIVE_CUSTODY
};

/** Escritas de situação em impound_processes que não são um encerramento por extenso. */
function reopeningWrites(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const found: string[] = [];
  for (const match of code.matchAll(/impoundProcess\s*\.\s*(?:update|updateMany|updateManyAndReturn|upsert)\s*\(/g)) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < code.length) depth += { "(": 1, ")": -1 }[code[end++]!] ?? 0;
    const call = code.slice(match.index, end);
    const data = call.slice(call.search(/\bdata\s*:/));
    const target = /\bstatus\s*:\s*([^,}\n]+)/.exec(data)?.[1]?.trim() ?? (/\bstatus\s*[,}]/.test(data) ? "status" : undefined);
    if (target) found.push(target.replaceAll('"', ""));
  }
  for (const match of code.matchAll(/UPDATE\s+"?impound_processes"?[^`;]*?\bSET\b[^`;]*?\bstatus"?\s*=\s*([^\s,`;]+)/gi)) found.push(match[1]!.replaceAll("'", ""));
  return found.filter((target) => !(EXITED as readonly string[]).includes(target));
}

test("nenhuma via reabre passagem encerrada sem soltar a data da cobranca", () => {
  const edges = EXITED.flatMap((from) => IMPOUND_TRANSITIONS[from].filter((to) => OPEN_PROCESS_STATUSES.has(to)).map((to) => `${from} → ${to}`));
  assert.deepEqual(edges, [], "a máquina de estados não tem volta de passagem encerrada");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const found: Record<string, number> = {};
  for (const folder of ["src", "scripts"]) {
    for (const entry of readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })) {
      if (!/\.(?:ts|mts|mjs)$/.test(entry)) continue;
      const file = `${folder}/${entry.split(path.sep).join("/")}`;
      for (const target of reopeningWrites(readFileSync(path.join(root, file), "utf8"))) {
        found[`${file} → ${target}`] = (found[`${file} → ${target}`] ?? 0) + 1;
      }
    }
  }
  assert.deepEqual(found, REOPENING_WRITES, "via nova de situação: leia o comentário acima de REOPENING_WRITES");
  // O leitor enxerga as formas em que uma via nova nasceria.
  assert.deepEqual(reopeningWrites('await tx.impoundProcess.update({ where: { id }, data: { frozen_at: null, status: "ACTIVE_CUSTODY" } })'), ["ACTIVE_CUSTODY"]);
  assert.deepEqual(reopeningWrites("tx.impoundProcess.updateMany({ where: { status: 'RELEASED' }, data: { status } })"), ["status"]);
  assert.deepEqual(reopeningWrites("$executeRaw`UPDATE impound_processes SET frozen_at = NULL, status = 'LOTTED' WHERE id = 1`"), ["LOTTED"]);
  assert.deepEqual(reopeningWrites('tx.impoundProcess.update({ where: { id }, data: { status: "RELEASED" } })'), []);
});
