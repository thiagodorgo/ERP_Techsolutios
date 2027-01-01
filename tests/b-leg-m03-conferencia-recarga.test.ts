import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { buildAccrualParams, computeDuePeriods } from "../src/modules/charging/charge.accrual.js";
import { legacyAccrualFields } from "../src/modules/charging/charge.repository.js";
import type { AccrualContext } from "../src/modules/charging/charge.types.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import {
  decideBatchItem, projectReviewEvidence, readBatchSettledAmount, verifiedBatchThrough,
} from "../src/modules/release/legacy-billed-period-evidence.js";
import { registerLegacyCheckInTx } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { dropsLegacyPaidDays, foldLegacyReceiptProofs, largerLegacyReceipt, legacyReceiptFloor } from "../src/modules/release/legacy-receipt-proof.js";
import { readLegacyAuctionFacts, readLegacyChargeBasisTx } from "../src/modules/release/release-legacy-billed-period.js";
import { changedReceipt, conferenceReload, positiveReceipt, threeDayReceipt, zeroReceipt } from "./helpers/conference-reload-fixture.js";

const context: AccrualContext = {
  tenantId: "tenant", processId: "process", enteredAt: new Date("2026-06-10T17:30:00Z"), timezone: "America/Sao_Paulo",
  scope: "PUBLIC_AGREEMENT", model: "CALENDAR", cap: "SIX_MONTHS", suspensions: [],
};
const now = new Date("2026-06-20T18:00:00Z");

function setup() {
  type Summary = { id: string; payload: Record<string, unknown>; integrity_sha256: string };
  let summary: Summary;
  let input: ReturnType<typeof conferenceReload>;
  let packageHash: string;
  type Version = Pick<Summary, "payload" | "integrity_sha256"> & { seq: bigint; import_batch_id: string };
  const versions: Version[] = [];
  const decision = { id: "check", checkedBy: "manager", checkedAt: now, status: "confirmed", versionSeen: null as bigint | null };
  const review = { previousAmount: null as string | null, summaryUpdates: 0, markers: 0, holds: 0 };
  const storedDecision = () => ({
    id: "check", evidence_version_seen: decision.versionSeen,
    impound_process_id: context.processId, status: decision.status, checked_at: decision.checkedAt, created_at: decision.checkedAt,
    legacy_billed_through: null, other_charges: "none",
  });
  const proofRows = () => [{ ...summary, seq: null }, ...versions].map((row) => ({
    process_id: context.processId, seen: decision.versionSeen, seq: row.seq, receipt: row.payload.batchReceipt ?? null,
  }));
  const proof = () => foldLegacyReceiptProofs(proofRows()).get(context.processId)!;
  const transaction = {
    $queryRaw: async (sql: TemplateStringsArray | Prisma.Sql) => ("sql" in sql ? sql.sql : sql.join("?")).includes("conferencia_evidencia")
      ? proofRows()
      : [{ id: context.processId, status: "ACTIVE_CUSTODY", entered_at: context.enteredAt, yard_id: null, profile_id: "profile" }],
    $executeRaw: async (sql: TemplateStringsArray, amount: string) => {
      const statement = sql.join("?");
      if (statement.includes("set_config")) return 1;
      assert.match(statement, /UPDATE legacy_billed_period_checks/);
      if (review.previousAmount !== null && statement.includes("previous_evidence_settled_amount IS NULL")) return 0;
      review.previousAmount = amount;
      review.markers++;
      return 1;
    },
    legacyImportBatch: { findFirst: async () => ({ id: "batch" }) },
    legacyImportIssue: {
      findFirst: async () => review.holds ? { reason: "conferencia_fonte_incompleta:prova_ausente_ou_invalida:contas" } : null,
      create: async () => { review.holds++; },
    },
    legacyRecordMap: { count: async () => 1, findMany: async () => [{ source_key: "1", target_id: context.processId }] },
    historicalLink: { findMany: async () => [], count: async () => 0 },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION" }] },
    impoundRelease: { count: async () => 0 },
    legacyBilledPeriodCheck: {
      findFirst: async () => storedDecision(),
      findMany: async () => [storedDecision()],
    },
    historicalRecordVersion: {
      create: async ({ data }: { data: Omit<Version, "seq"> }) => { versions.push({ ...data, seq: BigInt(versions.length + 1) }); },
    },
    impoundProcess: { findMany: async () => [{ id: context.processId, status: "ACTIVE_CUSTODY" }] },
    historicalRecord: {
      findFirst: async () => summary,
      findMany: async () => [{ source_key: "1", payload: input.vehicles[0], branch_id: null, import_batch: { source_snapshot: packageHash } }],
      findUnique: async () => summary,
      upsert: async ({ create }: { create: Omit<Summary, "id"> }) => (summary = { ...create, id: "summary" }),
      updateMany: async ({ where, data }: { where: Partial<Summary>; data: Partial<Summary> }) => {
        if (where.integrity_sha256 !== summary.integrity_sha256) return { count: 0 };
        review.summaryUpdates++;
        summary = { ...summary, ...data };
        return { count: 1 };
      },
    },
  };
  const client = { $transaction: (run: (tx: typeof transaction) => Promise<void>) => run(transaction) };
  const repo = new PrismaLegacyImportRepository(client as unknown as PrismaClient);

  return {
    load: async (reload: Parameters<typeof conferenceReload>[2], hashChar = "a") => {
      packageHash = hashChar.repeat(64);
      input = conferenceReload("1", packageHash, reload);
      await repo.projectM03ConferenceEvidence(context.tenantId, {
        sourceSystem: "patio_legacy", importBatchId: `batch-${hashChar}`, sources: input.sources,
      });
    },
    current: () => summary,
    versions,
    proof,
    /** Registro individual até a porta da prova: passar por ela chega à leitura da conta, que este dublê não tem. */
    register: async (through: string | null, options: { hash?: string; note: string | null }) => {
      const error = await registerLegacyCheckInTx(transaction as unknown as Parameters<typeof registerLegacyCheckInTx>[0], {
        status: "confirmed", legacyBilledThrough: through, prepaid: false, otherCharges: { answer: "none", newItems: [], existingChargeIds: [] },
        note: options.note, expectedCheckId: "check", evidenceHash: options.hash, tenantId: context.tenantId, processId: context.processId, now,
        actor: { tenantId: context.tenantId, userId: "00000000-0000-4000-8000-000000000001", roles: [], permissions: ["legacy_archive:read_financial"] },
      }).then(() => null, (reason: unknown) => reason);
      return (error as { reason?: string }).reason ?? "passou";
    },
    dueDays: async (reader: "daily" | "auction" = "daily") => {
      const tx = transaction as unknown as Parameters<typeof readLegacyChargeBasisTx>[0];
      const basis = reader === "daily"
        ? await readLegacyChargeBasisTx(tx, context.tenantId, context.processId)
        : (await readLegacyAuctionFacts(tx, context.tenantId, [context.processId], true)).get(context.processId)!.basis;
      const fields = legacyAccrualFields(basis, [], context.timezone);
      return computeDuePeriods(buildAccrualParams({ ...context, ...fields }, now)).map(({ refDate }) => refDate);
    },
    decide: (hash = summary.integrity_sha256) => {
      const evidence = projectReviewEvidence(summary.integrity_sha256, summary.payload);
      assert.ok(evidence);
      const billedThrough = verifiedBatchThrough(summary.payload, context, now);
      return decideBatchItem({
        ...evidence, loadComplete: evidence.signals.length > 0 || summary.payload.batchNothingBilled === true,
        receivedInFull: billedThrough !== null, billedThrough, settledAmount: readBatchSettledAmount(summary.payload),
        largerReceipt: largerLegacyReceipt(proof()),
      }, { processId: context.processId, evidenceHash: hash });
    },
    decision,
    review,
  };
}

function assertStale(result: ReturnType<ReturnType<typeof setup>["decide"]>) {
  assert.ok(!result.accepted);
  assert.equal(result.reason, "legacy_billed_period_evidence_changed");
}

test("recarga: positivo para positivo troca o hash e o valor; carga idêntica não escreve", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  const opened = flow.current();
  await flow.load(changedReceipt, "b");
  assertStale(flow.decide(opened.integrity_sha256));
  assert.equal(readBatchSettledAmount(flow.current().payload), "61.80");
  assert.equal(flow.decide().accepted, true);
  const snapshot = flow.current();
  await flow.load(changedReceipt, "b");
  assert.deepEqual(flow.current(), snapshot);
  assert.deepEqual(flow.review, { previousAmount: "61.75", summaryUpdates: 1, markers: 1, holds: 0 });
});

test("recarga: positivo para zero explícito derruba o aceite antigo e conserva a decisão", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  const original = { ...flow.decision };
  const oldHash = flow.current().integrity_sha256;
  assert.equal(flow.decide().accepted, true);
  const reloadError = await flow.load(zeroReceipt, "b").then(() => undefined, (error: unknown) => error);
  const stale = flow.decide(oldHash);
  const diagnostic = JSON.stringify({
    error: reloadError instanceof Error ? reloadError.message : reloadError,
    settledAmount: readBatchSettledAmount(flow.current().payload),
    hashChanged: flow.current().integrity_sha256 !== oldHash,
    oldDecisionAccepted: stale.accepted,
  });
  assert.ok(!stale.accepted, diagnostic);
  assert.equal(reloadError, undefined, diagnostic);
  assertStale(stale);
  assert.equal(readBatchSettledAmount(flow.current().payload), "0.00");
  assert.equal(flow.decide().accepted, false, "título quitado em zero exige conferência individual");
  assert.deepEqual(flow.decision, original);
  assert.equal(flow.review.previousAmount, "61.75");
});

test("recarga: linha do título ausente na carga completa invalida o recebimento e conserva os demais sinais", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  const oldHash = flow.current().integrity_sha256;
  await flow.load("no-title", "b");
  assertStale(flow.decide(oldHash));
  assert.equal(readBatchSettledAmount(flow.current().payload), undefined);
  assert.deepEqual(flow.current().payload.signals, ["paid_date"]);
  const current = flow.decide();
  assert.ok(!current.accepted);
  assert.equal(current.reason, "legacy_billed_period_larger_proof");
  assert.equal(flow.review.previousAmount, "61.75");
  await flow.load(changedReceipt, "c");
  const restored = flow.decide();
  assert.ok(restored.accepted);
  assert.equal(restored.settledAmount, "61.80");
  assert.equal(flow.review.previousAmount, "61.75");
});

test("recarga: positivo para linhas financeiras ausentes na carga completa exige conferência individual", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  const oldHash = flow.current().integrity_sha256;
  await flow.load("no-rows", "b");
  assertStale(flow.decide(oldHash));
  const current = flow.decide();
  assert.ok(!current.accepted, "a carga anterior provava pagamento: ninguém confirma nada cobrado em lote");
  assert.equal(current.reason, "legacy_billed_period_larger_proof");
  assert.equal(flow.review.previousAmount, "61.75");
});

test("recarga: zero para positivo refaz o resumo e conserva o zero anterior", async () => {
  const flow = setup();
  await flow.load(zeroReceipt);
  const oldHash = flow.current().integrity_sha256;
  assert.equal(flow.decide().accepted, false);
  await flow.load(positiveReceipt, "b");
  assertStale(flow.decide(oldHash));
  const current = flow.decide();
  assert.ok(current.accepted);
  assert.equal(current.verdict, "billed_and_received");
  assert.equal(current.settledAmount, "61.75");
  await flow.load(changedReceipt, "c");
  assert.equal(flow.review.previousAmount, "0.00");
  assert.equal(flow.review.markers, 1);
});

test("recarga: zero para positivo também reconhece o formato anterior do resumo sem cobrança", async () => {
  const flow = setup();
  await flow.load("no-rows");
  const oldHash = flow.current().integrity_sha256;
  const original = flow.decide();
  assert.ok(original.accepted);
  assert.equal(original.verdict, "nothing_billed");
  assert.equal(original.settledAmount, "0.00");
  await flow.load(positiveReceipt, "b");
  assertStale(flow.decide(oldHash));
  const current = flow.decide();
  assert.ok(current.accepted);
  assert.equal(current.settledAmount, "61.75");
  assert.equal(flow.review.previousAmount, "0.00");
});

test("recarga: recibo conciliado em zero invalida o aceite de nada cobrado", async () => {
  const flow = setup();
  await flow.load("no-rows");
  const oldHash = flow.current().integrity_sha256;
  const original = flow.decide();
  assert.ok(original.accepted);
  assert.equal(original.verdict, "nothing_billed");

  await flow.load(zeroReceipt, "b");
  assertStale(flow.decide(oldHash));
  assert.equal(readBatchSettledAmount(flow.current().payload), "0.00");
  assert.ok(!flow.decide().accepted, "o título quitado em zero exige uma decisão individual");
  assert.equal(flow.review.previousAmount, "0.00");

  await flow.load("no-rows", "c");
  const restored = flow.decide();
  assert.ok(restored.accepted);
  assert.equal(restored.verdict, "nothing_billed");
  assert.equal(flow.review.markers, 1);
});

test("recarga: carga parcial registra a pendência e preserva a evidência anterior", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  const snapshot = structuredClone(flow.current());
  await flow.load("partial", "b");
  await flow.load("partial", "b");
  assert.deepEqual(flow.current(), snapshot);
  const current = flow.decide(snapshot.integrity_sha256);
  assert.ok(current.accepted);
  assert.equal(current.settledAmount, "61.75");
  assert.deepEqual(flow.review, { previousAmount: null, summaryUpdates: 0, markers: 0, holds: 1 });
});

test("CA-13 recarga: zero para positivo não devolve as diárias comprovadamente pagas; repetir não tem segundo efeito", async () => {
  const flow = setup();
  const decision = { ...flow.decision };
  await flow.load("no-rows");
  const before = await flow.dueDays();
  assert.deepEqual(before.slice(0, 5), ["2026-06-10", "2026-06-11", "2026-06-12", "2026-06-13", "2026-06-14"]);

  await flow.load(positiveReceipt, "b");
  assert.equal(readBatchSettledAmount(flow.current().payload), "61.75");
  assert.deepEqual(await flow.dueDays(), before.slice(5), "os cinco dias pagos no antigo não podem voltar a ser devidos");
  assert.deepEqual(flow.decision, decision);

  const after = flow.current();
  await flow.load(positiveReceipt, "b");
  assert.deepEqual(flow.current(), after, "a mesma recarga repetida não escreve");
  assert.deepEqual(flow.review, { previousAmount: "0.00", summaryUpdates: 1, markers: 1, holds: 0 });
  assert.deepEqual(await flow.dueDays(), before.slice(5));
});

test("CA-13 recarga parcial: três de cinco diárias quitadas saem da base, as duas restantes continuam devidas", async () => {
  const flow = setup();
  await flow.load("no-rows");
  const before = await flow.dueDays();

  await flow.load(threeDayReceipt, "b");
  assert.equal(readBatchSettledAmount(flow.current().payload), "37.05");
  assert.deepEqual(await flow.dueDays(), before.slice(3), "três dias pagos saem da base");
  assert.deepEqual((await flow.dueDays()).slice(0, 2), ["2026-06-13", "2026-06-14"]);

  await flow.load("partial", "c");
  assert.deepEqual(await flow.dueDays(), before.slice(3), "carga parcial preserva os dias comprovados");
});

test("CA-13 J3-01: recibo positivo menor que R$ 1 retira cinco períodos pagos", async () => {
  const flow = setup();
  await flow.load("no-rows");
  await flow.load({ unit: "0.19", total: "0.95" }, "b");
  const current = flow.decide();
  assert.ok(current.accepted);
  assert.equal(current.settledAmount, "0.95");
  const through = flow.current().payload.batchReceipt as { billedThrough: string };
  assert.equal(through.billedThrough, "2026-06-14");
  const overlap = (await flow.dueDays()).filter((day) => day <= through.billedThrough);
  assert.deepEqual(overlap, [], JSON.stringify({ settledAmount: current.settledAmount, through, overlap }));
});

test("CA-13 J3-02: recibo com o mesmo total e dois dias pagos a mais atualiza a cobertura", async () => {
  const flow = setup();
  await flow.load("no-rows");
  await flow.load({ unit: "20.00", total: "60.00", dailyCount: 3, paidOn: "2026-06-13" }, "b");
  const prior = flow.current();
  const firstDue = (await flow.dueDays())[0];
  assert.equal(firstDue, "2026-06-13");
  const next = { unit: "12.00", total: "60.00" };
  const independent = setup();
  await independent.load(next, "c");
  const proof = independent.current().payload.batchReceipt as { billedThrough: string };
  assert.equal(proof.billedThrough, "2026-06-14");
  const reloadError = await flow.load(next, "c").then(() => null, (error: Error) => error.message);
  const snapshot = flow.current();
  await flow.load(next, "c");
  assert.deepEqual(flow.current(), snapshot, "a mesma recarga repetida não tem segundo efeito");
  const overlap = (await flow.dueDays()).filter((day) => day <= proof.billedThrough);
  const actual = { reloadError, updatedHash: prior.integrity_sha256 !== flow.current().integrity_sha256, overlap };
  assert.deepEqual(actual, { reloadError: null, updatedHash: true, overlap: [] });
});

test("G1: recarga com menos dias não devolve os dias já pagos, na diária e no extrato do leilão", async () => {
  const flow = setup();
  await flow.load("no-rows");
  const before = await flow.dueDays();
  await flow.load(positiveReceipt, "b");
  await flow.load(threeDayReceipt, "c");
  assert.equal(readBatchSettledAmount(flow.current().payload), "37.05", "o resumo vigente é o da última carga");
  assert.deepEqual(await flow.dueDays(), before.slice(5), "13 e 14/06 já foram pagos");
  assert.deepEqual(await flow.dueDays("auction"), before.slice(5), "o leilão usa o mesmo piso");
  await flow.load("no-rows", "d");
  assert.deepEqual(await flow.dueDays(), before.slice(5), "a carga sem linhas também não apaga a prova");
  assert.equal(flow.review.previousAmount, "0.00", "a conferência fica marcada para revisão");
});

test("G1: menos dias com o mesmo total não derruba a carga nem reduz os dias pagos", async () => {
  const flow = setup();
  await flow.load({ unit: "12.00", total: "60.00" });
  const due = await flow.dueDays();
  await flow.load({ unit: "20.00", total: "60.00", dailyCount: 3, paidOn: "2026-06-13" }, "b");
  assert.deepEqual(await flow.dueDays(), due);
  assert.equal(flow.review.previousAmount, "60.00");
});

test("G2: cada troca guarda resumo, conteúdo e lote anteriores; carga idêntica não cria versão", async () => {
  const flow = setup();
  const seen: { payload: unknown; integrity_sha256: string; import_batch_id: string }[] = [];
  for (const [reload, batch] of [["no-rows", "a"], [positiveReceipt, "b"], [threeDayReceipt, "c"], ["no-title", "d"], [zeroReceipt, "e"]] as const) {
    await flow.load(reload, batch);
    const { payload, integrity_sha256 } = structuredClone(flow.current());
    assert.deepEqual(flow.versions.map((row) => ({ payload: row.payload, integrity_sha256: row.integrity_sha256, import_batch_id: row.import_batch_id })), seen);
    seen.push({ payload, integrity_sha256, import_batch_id: `batch-${batch}` });
    await flow.load(reload, batch);
    assert.equal(flow.versions.length, seen.length - 1, "a repetição não escreve");
  }
});

test("G1: o lote recusa a carga menor e a pessoa só reconhece menos dias com o resumo atual e o motivo", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  await flow.load(threeDayReceipt, "b");
  const refused = flow.decide();
  assert.ok(!refused.accepted);
  assert.equal(refused.reason, "legacy_billed_period_larger_proof");
  assert.deepEqual(largerLegacyReceipt(flow.proof()), { settledAmount: "61.75", billedThrough: "2026-06-14" });

  const hash = flow.current().integrity_sha256;
  assert.equal(await flow.register("2026-06-12", { note: "Confere com o recibo" }), "legacy_billed_period_larger_proof");
  assert.equal(await flow.register(null, { note: "Confere com o recibo" }), "legacy_billed_period_larger_proof");
  assert.equal(await flow.register("2026-06-12", { hash, note: "Confere com o recibo" }), "passou");
  assert.equal(await flow.register("2026-06-14", { note: "Confere com o recibo" }), "passou", "manter os dias comprovados não pede dispensa");

  // Registrada a decisão sobre a versão 1, só o resumo vigente vale; uma carga menor DEPOIS dela volta a segurar os dias.
  flow.decision.versionSeen = 1n;
  assert.equal(legacyReceiptFloor(flow.proof()), "2026-06-12");
  assert.equal(largerLegacyReceipt(flow.proof()), null);
  await flow.load("no-rows", "c");
  assert.equal(legacyReceiptFloor(flow.proof()), "2026-06-12");
  assert.equal(dropsLegacyPaidDays(flow.proof(), null), true);
});

test("G1: mesmos dias com valor menor vai para a conferência; mais prova não vira diferença", async () => {
  const flow = setup();
  await flow.load(positiveReceipt);
  await flow.load(changedReceipt, "b");
  assert.equal(largerLegacyReceipt(flow.proof()), null);
  assert.equal(flow.decide().accepted, true);
  await flow.load(positiveReceipt, "c");
  assert.equal(largerLegacyReceipt(flow.proof())?.settledAmount, "61.80");
  assert.equal(flow.decide().accepted, false);
  assert.equal(dropsLegacyPaidDays(flow.proof(), "2026-06-14"), false);
});
