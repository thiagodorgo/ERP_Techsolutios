import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { LegacyCloseoutChecklistInput } from "../src/modules/legacy-import/closeout.types.js";
import {
  evaluateFollowupDay, FOLLOWUP_CHECKS, readFollowupCounts, readFollowupRequest, reviewCloseout, runFollowup,
  type FollowupCode, type FollowupCounts,
} from "../scripts/legacy-import/post-cutover-followup.js";

let folder = "";
before(async () => { folder = await mkdtemp(join(tmpdir(), "erp-semana-")); });
after(async () => { await rm(folder, { recursive: true, force: true }); });

const now = new Date("2027-01-12T20:00:00.000Z");
const request = {
  tenantId: "11111111-1111-4111-8111-111111111111", approvedHead: "b".repeat(40), cutoverReceiptSha256: "a".repeat(64),
  openedAt: "2027-01-05T12:00:00.000Z", businessDayUtc: "2027-01-06", accepted: [] as object[],
};
const read = (change: object = {}) => readFollowupRequest({ ...request, ...change }, now);
const counts = (change: Partial<Record<FollowupCode, number>> = {}) =>
  ({ ...Object.fromEntries(Object.keys(FOLLOWUP_CHECKS).map((code) => [code, 0])), ...change }) as FollowupCounts;
const owner = { code: "payout_failed", count: 2, responsibleRef: "resp-financeiro", deadlineUtc: "2027-01-08" };

test("dia sem pendência gera o recibo com as cinco áreas aprovadas", () => {
  const { lines, receipt } = evaluateFollowupDay(read(), counts());
  assert.deepEqual(lines, []);
  assert.deepEqual(receipt?.domains, { receipts: "passed", transfers: "passed", fiscal: "passed", photos: "passed", queues: "passed" });
});

test("cada pendência vira linha com motivo e, sem responsável, o dia fica sem recibo", () => {
  for (const code of Object.keys(FOLLOWUP_CHECKS) as FollowupCode[]) {
    const { lines, receipt } = evaluateFollowupDay(read(), counts({ [code]: 1 }));
    assert.equal(receipt, null, code);
    assert.deepEqual(lines.map((line) => [line.code, line.count, line.accepted, line.reason.length > 20]), [[code, 1, false, true]]);
  }
});

test("pendência assumida segue no relatório; se crescer além do assumido, volta a bloquear", () => {
  const accepted = read({ accepted: [owner] });
  const day = evaluateFollowupDay(accepted, counts({ payout_failed: 2 }));
  assert.equal(day.receipt?.domains.transfers, "accepted_pending");
  assert.equal(day.receipt?.domains.receipts, "passed");
  assert.deepEqual([day.lines[0]?.responsibleRef, day.lines[0]?.deadlineUtc], ["resp-financeiro", "2027-01-08"]);
  assert.equal(evaluateFollowupDay(accepted, counts({ payout_failed: 3 })).receipt, null);
  assert.equal(evaluateFollowupDay(accepted, counts({ payout_waiting: 1 })).receipt, null);
});

test("medida incompleta ou inválida não vira zero", () => {
  const { payout_failed: _missing, ...partial } = counts();
  for (const wrong of [partial, { ...counts(), payout_failed: -1 }, { ...counts(), payout_failed: undefined }, { ...counts(), outra: 0 }]) {
    assert.throws(() => evaluateFollowupDay(read(), wrong as never), /followup_measurement_invalid/);
  }
});

test("dia anterior à abertura, futuro ou inexistente e aceite sem dono, sem prazo ou repetido são recusados", () => {
  for (const change of [
    { businessDayUtc: "2027-01-05" }, { businessDayUtc: "2027-01-13" }, { businessDayUtc: "2027-02-30" }, { extra: 1 }, { tenantId: "x" },
    { accepted: [{ ...owner, responsibleRef: " " }] }, { accepted: [{ ...owner, deadlineUtc: "2027-01-05" }] }, { accepted: [{ ...owner, count: 0 }] },
    { accepted: [{ ...owner, code: "outra" }] }, { accepted: [owner, owner] },
  ]) assert.throws(() => read(change), /followup_request_invalid/, JSON.stringify(change));
});

test("toda contagem filtra a organização pedida e só lê", async () => {
  const wheres: Record<string, unknown>[] = [];
  const tx = new Proxy({}, { get: () => new Proxy({}, { get: (_target, method) => {
    assert.equal(method, "count");
    return async ({ where }: { where: Record<string, unknown> }) => { wheres.push(where); return 0; };
  } }) });
  assert.deepEqual(await readFollowupCounts(tx as never, request.tenantId, now), counts());
  assert.equal(wheres.length, Object.keys(FOLLOWUP_CHECKS).length);
  assert.ok(wheres.every((where) => where.tenant_id === request.tenantId));
});

test("o comando mede até o fim do dia, só grava com --record e só quando o dia fecha", async () => {
  const input = join(folder, "dia.json");
  await writeFile(input, JSON.stringify(request));
  const env = { DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/copia" };
  const cuts: string[] = [];
  const measure = (value: FollowupCounts) => async (_url: URL, tenantId: string, until: Date) => {
    assert.equal(tenantId, request.tenantId);
    cuts.push(until.toISOString());
    return value;
  };
  assert.deepEqual(await runFollowup([input], env, now, measure(counts())), { ready: true, recorded: false, lines: [] });
  assert.deepEqual(cuts, ["2027-01-06T23:59:59.999Z"]);
  const output = join(folder, "recibo.json");
  const blocked = await runFollowup(["--record", input, output], env, now, measure(counts({ billing_queue: 1 })));
  assert.deepEqual([blocked.ready, (await readdir(folder)).length], [false, 1]);
  await runFollowup(["--record", input, output], env, now, measure(counts()));
  assert.equal(JSON.parse(await readFile(output, "utf8")).businessDayUtc, "2027-01-06");
  await assert.rejects(runFollowup([input], { ...env, NODE_ENV: "production" }, now, measure(counts())), /evidence_production_forbidden/);
  await assert.rejects(runFollowup([input], { DATABASE_URL: "postgresql://u:p@banco.exemplo.com/erp" }, now, measure(counts())), /evidence_database_not_disposable/);
  await assert.rejects(runFollowup(["--close", input], env, now, measure(counts())), /followup_usage/);
});

test("a conferência da semana diz o que falta e não encerra nada", async () => {
  const { evidence, receipt } = JSON.parse(await readFile(new URL("./fixtures/legacy-closeout-public-receipt.json", import.meta.url), "utf8")) as
    { evidence: LegacyCloseoutChecklistInput; receipt: { closedAt: string } };
  const at = new Date(receipt.closedAt);
  assert.equal(reviewCloseout(evidence, at).ready, true);
  const late = reviewCloseout({ ...evidence, businessDayReceipts: evidence.businessDayReceipts.slice(1), finalConfirmations: [] }, at);
  assert.deepEqual([late.ready, late.blockedBy], [false, ["followup_days", "final_confirmation"]]);
  assert.throws(() => reviewCloseout({ ...evidence, batchId: "x" }, at), /closeout_batch_id_invalid/);
  assert.throws(() => reviewCloseout(null, at), /closeout_/);
  assert.throws(() => reviewCloseout({}, at), /closeout_/);
});
