import { recipientForStart } from "./helpers/f22-regression-fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { IMPOUND_STATUSES, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";

// B-GRV-DESCONTO-PARCIAL, fatia F1 — corrigida a entrada com a liberação aberta, nenhum dia devido fica sem diária.
// Tudo pelo produto: iniciar a liberação, corrigir a entrada (motivo e autorização), prévia, quitar e consumar. Remoção
// R$ 200,00 e diária R$ 50,00. O processo é congelado em 22/06/2026 10:00 de São Paulo, então o relógio da máquina não entra
// na conta. Todo valor foi contado à mão no calendário: as voltas de 24 horas entre a entrada e o congelamento.
const at = (local: string): Date => new Date(`${local}:00-03:00`);
const FROZEN = at("2026-06-22T10:00");
const june = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `2026-06-${String(from + i).padStart(2, "0")}`);

type Options = { readonly model?: "ROLLING_24H" | "CALENDAR" | "DATE_BASED"; readonly cap?: "SIX_MONTHS" | "THIRTY_DAYS_LEGACY"; readonly frozen?: boolean; readonly legacy?: boolean };

async function open(entry: string, options: Options = {}) {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const catalogId = randomUUID();
  const who: ChargeActorContext = {
    tenantId, userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
  };
  const impound = getMemoryImpoundRepositoryForTests();
  const repo = getMemoryChargeRepositoryForTests();
  const enteredAt = at(entry);
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: enteredAt, actorId: undefined,
  });
  const processId = process.id;
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: enteredAt, actorId: undefined },
    });
  }
  repo.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: options.model ?? "ROLLING_24H", cap: options.cap ?? "SIX_MONTHS", dailyServiceCatalogId: catalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: catalogId, name: "Diária", billingMode: "DAILY", unitPrice: 50, currency: "BRL", origin: "test", status: "active",
  });
  const accountId = (await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  })).id;
  await setProcessYardAccount(tenantId, processId, accountId);
  await repo.createManualCharge({
    tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: enteredAt,
  });

  const charge = createMemoryChargeService();
  const release = createMemoryReleaseService();
  const impoundService = createMemoryImpoundService();
  const requester: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requester.userId, reason: "Documento recebido após conferência" });
  const current = async () => (await impound.findProcessById(tenantId, processId))!;
  const lines = (): Promise<readonly ProcessCharge[]> => repo.listCharges({ tenantId, processId });

  if (options.frozen !== false) {
    // Congelado em 22/06 10:00. A liberação de memória grava o congelamento de agora (a do banco preserva o que já existe),
    // então ele é reposto depois de iniciar.
    impound.seedProcessForTests({ ...(await current()), frozenAt: FROZEN });
    await release.start(who as never, processId, recipientForStart);
    // Telefone e rua de quem retira: a saída passa a exigi-los (#1061).
    await release.setRecipient(who as never, processId, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
    impound.seedProcessForTests({ ...(await current()), frozenAt: FROZEN });
    await release.approve(who as never, processId, { authority_reference: "AUT", ...(await attachReleaseDocument(who, processId)) });
  } else {
    await charge.accrueProcess(tenantId, processId, FROZEN);
  }
  const w = {
    tenantId, processId, tariffId: tariff.id, current, lines, charge, repo,
    dates: async () => (await lines()).filter((line) => line.kind === "DAILY").map((line) => line.refDate!).sort(),
    correct: (value: string) => impoundService.update(requester, processId, { entered_at: at(value).toISOString(), entry_date_reason: "Correção documental" }),
    due: async () => (await charge.getSettleableDueCents(tenantId, processId))!.dueCents,
    preview: async () => (await charge.getSettlementPreview(who, processId)).amount,
    pay: (amount: string) => charge.settle(who, processId, { client_action_id: randomUUID(), amount, account_id: accountId, payment_method: "pix" }),
    adjust: async (date: string) => charge.createManual(who, processId, {
      kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00", description: "Dispensa autorizada",
      adjustment_of_charge_id: (await lines()).find((line) => line.kind === "DAILY" && line.refDate === date)!.id,
    }),
    consume: async () => (await release.consume(who as never, processId)).release.status,
    setStatus: async (status: string) => impound.seedProcessForTests({ ...(await current()), status } as never),
    dropTariff: () => getMemoryTariffRepositoryForTests().update({ tenantId, tariffId: tariff.id, isActive: false, status: "inactive" } as never),
  };
  return w;
}

async function reasonOf(run: () => Promise<unknown>): Promise<{ status?: number; reason?: string; message?: string }> {
  try {
    await run();
  } catch (error) {
    const { statusCode, reason, message } = error as { statusCode?: number; reason?: string; message?: string };
    if (reason === undefined) throw error;
    return { status: statusCode, reason, message };
  }
  return { status: 200 };
}

test("entrada: nenhum dia devido fica sem diaria", async (t) => {
  type Case = { readonly label: string; readonly from: string; readonly to: string; readonly options?: Options; readonly cents: number; readonly dates?: readonly string[]; readonly count: number };
  const cases: readonly Case[] = [
    // 12/06 00:00 a 22/06 10:00: 10 voltas (12 a 21). 200 + 10 × 50.
    { label: "caso 21: 14/06 15:00 → 12/06 00:00", from: "2026-06-14T15:00", to: "2026-06-12T00:00", cents: 70_000, dates: june(12, 21), count: 10 },
    // 12/06 15:00 a 22/06 10:00: 9 voltas (12 a 20). 200 + 9 × 50.
    { label: "caso 22: 14/06 15:00 → 12/06 15:00, hora mantida", from: "2026-06-14T15:00", to: "2026-06-12T15:00", cents: 65_000, dates: june(12, 20), count: 9 },
    // 14/06 08:00 a 22/06 10:00: 8 voltas (14 a 21). 200 + 8 × 50.
    { label: "caso 23: 14/06 15:00 → 14/06 08:00, só a hora", from: "2026-06-14T15:00", to: "2026-06-14T08:00", cents: 60_000, dates: june(14, 21), count: 8 },
    // O caso mais comum: a hora digitada errada. 18/06 09:00 a 22/06 10:00: 4 voltas (18 a 21). 200 + 4 × 50.
    { label: "mesmo dia, hora mais cedo: 18/06 15:00 → 18/06 09:00", from: "2026-06-18T15:00", to: "2026-06-18T09:00", cents: 40_000, dates: june(18, 21), count: 4 },
    // Para mais tarde e hora mais cedo: 16/06 08:00 a 22/06 10:00, 6 voltas (16 a 21). 200 + 6 × 50.
    { label: "mais tarde, com hora mais cedo: 14/06 15:00 → 16/06 08:00", from: "2026-06-14T15:00", to: "2026-06-16T08:00", cents: 50_000, dates: [...june(14, 15), ...june(16, 21)], count: 8 },
    // Dia civil: datas de 12 a 22, 11 diárias. 200 + 11 × 50.
    { label: "dia civil: 14/06 15:00 → 12/06 00:00", from: "2026-06-14T15:00", to: "2026-06-12T00:00", options: { model: "CALENDAR" }, cents: 75_000, dates: june(12, 22), count: 11 },
    // Por data: de 12 a 22, 10 dias de diferença. 200 + 10 × 50.
    { label: "por data: 14/06 15:00 → 12/06 00:00", from: "2026-06-14T15:00", to: "2026-06-12T00:00", options: { model: "DATE_BASED" }, cents: 70_000, dates: june(12, 21), count: 10 },
    // Teto de 30, entrada 01/04 → 03/04: devidos 03/04 a 02/05. 200 + 30 × 50. As duas estornadas continuam no livro.
    { label: "teto 30: 01/04 → 03/04", from: "2026-04-01T09:00", to: "2026-04-03T09:00", options: { cap: "THIRTY_DAYS_LEGACY" }, cents: 170_000, count: 32 },
  ];
  for (const item of cases) {
    await t.test(item.label, async () => {
      const w = await open(item.from, item.options);
      await w.correct(item.to);
      assert.equal(await w.due(), item.cents, "valor devido, em centavos");
      const amount = (item.cents / 100).toFixed(2);
      assert.equal(await w.preview(), amount, "a prévia cobra tudo o que a saída exige");
      const dates = await w.dates();
      assert.equal(dates.length, item.count);
      if (item.dates) assert.deepEqual(dates, item.dates);
      // Repetir não grava nada: nem a mesma correção, nem a varredura.
      const before = (await w.lines()).length;
      await w.correct(item.to);
      await w.charge.accrueProcess(w.tenantId, w.processId, new Date());
      assert.equal((await w.lines()).length, before, "repetir não grava nada");
      await w.pay(amount);
      assert.equal(await w.consume(), "COMPLETED", "o veículo sai");
    });
  }

  await t.test("correção que estorna diária já paga não lança outra no lugar", async () => {
    const w = await open("2026-04-01T09:00", { cap: "THIRTY_DAYS_LEGACY" });
    await w.pay("1700.00");
    await w.correct("2026-04-03T09:00");
    assert.equal((await w.dates()).length, 30);
    assert.equal(await w.due(), 0);
  });

  await t.test("diária paga que já estava dispensada não impede o lançamento do dia que falta", async () => {
    // Teto 30, 01/04 dispensada, 29 pagas (1650). Entrada 02/04: devidos 02/04 a 01/05; falta só 01/05.
    const w = await open("2026-04-01T09:00", { cap: "THIRTY_DAYS_LEGACY" });
    await w.adjust("2026-04-01");
    await w.pay("1650.00");
    await w.correct("2026-04-02T09:00");
    assert.equal(await w.due(), 5_000);
    assert.equal((await w.dates()).at(-1), "2026-05-01");
  });
});

test("entrada: sem como lancar a diaria, a correcao e recusada inteira", async (t) => {
  await t.test("sem tarifa: 422 com motivo em português, e nada muda", async () => {
    const w = await open("2026-06-14T15:00");
    await w.dropTariff();
    const before = { process: await w.current(), lines: await w.lines() };
    for (const value of ["2026-06-12T00:00", "2026-06-14T08:00"]) {
      const refused = await reasonOf(() => w.correct(value));
      assert.deepEqual([refused.status, refused.reason], [422, "entry_correction_daily_unpostable"], value);
      assert.match(refused.message ?? "", /A correção não foi salva.*tarifa/);
      assert.deepEqual({ process: await w.current(), lines: await w.lines() }, before, "a entrada, o livro e a trilha ficam como estavam");
    }
    // Quando não falta dia nenhum, a tarifa não é necessária: 14/06 15:00 → 15/06 15:00 só estorna o dia 14.
    await w.correct("2026-06-15T15:00");
    assert.equal(await w.due(), 50_000, "15 a 20: 6 diárias e a remoção");
  });

  await t.test("sem congelamento, a correção segue: a varredura lança depois", async () => {
    const w = await open("2026-06-14T15:00", { frozen: false });
    await w.dropTariff();
    await w.correct("2026-06-12T00:00");
    assert.equal((await w.current()).enteredAt?.toISOString(), at("2026-06-12T00:00").toISOString());
  });

  await t.test("sistema antigo em conferência: a correção passa e nada é lançado", async () => {
    const w = await open("2026-06-14T15:00");
    const before = (await w.dates()).length;
    w.repo.setLegacyConferenceForTests(w.tenantId, w.processId, { legacyMapped: true, latest: null });
    await w.correct("2026-06-12T00:00");
    assert.equal((await w.current()).enteredAt?.toISOString(), at("2026-06-12T00:00").toISOString());
    assert.equal((await w.dates()).length, before);
  });
});

// Quem já saiu também guarda o congelamento: o conserto acima é só da liberação ABERTA. As situações estão por extenso; as
// demais entram pela lista do sistema, para situação nova não nascer lançando. Passagem ENCERRADA só corrige o registro
// (tests/b-correcao-depois-da-saida.test.ts); as congeladas e ainda abertas seguem estornando os dias que sobram.
const CLOSED_EXITS = ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "AUCTION_CLOSED", "CLOSED", "CANCELLED"] as const;
const STILL_OPEN = ["DIRECT_RECYCLING", "AUCTIONED"] as const;
const EXITS = [...CLOSED_EXITS, ...STILL_OPEN] as const;

test("saida: so a liberacao aberta ganha o lancamento novo", async (t) => {
  assert.deepEqual(EXITS.filter((status) => !(IMPOUND_STATUSES as readonly string[]).includes(status)), []);
  const others = IMPOUND_STATUSES.filter((status) => !["IN_REMOVAL", "RELEASE_IN_PROGRESS", ...EXITS].includes(status));
  for (const status of [...EXITS, ...others]) {
    await t.test(`${status}: só a hora, 14/06 15:00 → 14/06 08:00, não cria diária nem evento de cobrança`, async () => {
      const w = await open("2026-06-14T15:00");
      await w.setStatus(status);
      const before = { dates: await w.dates(), due: await w.due(), seq: (await w.current()).custodySeqHead };
      assert.deepEqual(before.dates, june(14, 20));
      await w.correct("2026-06-14T08:00");
      assert.deepEqual(await w.dates(), before.dates);
      assert.equal(await w.due(), before.due);
      assert.equal((await w.current()).custodySeqHead, before.seq + 1, "na trilha entra só o evento da correção");
    });
    await t.test(`${status}: teto cheio, 01/04 → 03/04, ${(CLOSED_EXITS as readonly string[]).includes(status) ? "não mexe no livro" : "estorna os dois dias e não lança o fim do teto"}`, async () => {
      const w = await open("2026-04-01T09:00", { cap: "THIRTY_DAYS_LEGACY" });
      await w.setStatus(status);
      const lines = (await w.lines()).length;
      await w.correct("2026-04-03T09:00");
      assert.equal((await w.dates()).length, 30);
      assert.equal((await w.lines()).length - lines, (CLOSED_EXITS as readonly string[]).includes(status) ? 0 : 2, "estornos");
    });
    await t.test(`${status}: sem tarifa, a correção passa como antes`, async () => {
      const w = await open("2026-06-14T15:00");
      await w.setStatus(status);
      await w.dropTariff();
      await w.correct("2026-06-14T08:00");
      assert.equal((await w.current()).enteredAt?.toISOString(), at("2026-06-14T08:00").toISOString());
    });
  }

  await t.test("veículo pago e liberado de verdade: só a hora não cria cobrança", async () => {
    const w = await open("2026-06-14T15:00");
    await w.pay("550.00");
    assert.equal(await w.consume(), "COMPLETED");
    assert.equal((await w.current()).status, "RELEASED");
    await w.correct("2026-06-14T08:00");
    assert.deepEqual([await w.due(), await w.dates()], [0, june(14, 20)]);
  });

  await t.test("veículo liberado no teto, com o dia retirado já dispensado: não cria cobrança", async () => {
    const w = await open("2026-04-01T09:00", { cap: "THIRTY_DAYS_LEGACY" });
    await w.adjust("2026-04-01");
    await w.pay("1650.00");
    assert.equal(await w.consume(), "COMPLETED");
    await w.correct("2026-04-02T09:00");
    assert.deepEqual([await w.due(), (await w.dates()).length], [0, 30]);
  });

  // B-CORRECAO-DEPOIS-DA-SAIDA — decisão do dono: depois da saída, a correção só corrige o registro.
  await t.test("dia anterior em veículo liberado não lança dia nenhum", async () => {
    const w = await open("2026-06-14T15:00");
    await w.pay("550.00");
    await w.consume();
    await w.correct("2026-06-12T00:00");
    assert.deepEqual([await w.due(), await w.dates()], [0, june(14, 20)]);
  });
});
