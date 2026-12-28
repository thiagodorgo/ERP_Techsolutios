import assert from "node:assert/strict";
import test from "node:test";

import { runPatioRecoveryTick, type PatioRecoveryTickDeps } from "../src/modules/impound-payments/impound-payment.recovery-tick.js";
import {
  RECOVERY_LEASE_MS, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_SCAN_COMPLETE, RECOVERY_SCAN_READ, RECOVERY_SCAN_START, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS, recoveryCandidate, recoverySchedule,
  type RecoveryClaim, type RecoveryOutcome, type RecoveryScan,
} from "../src/modules/impound-payments/impound-payment.recovery.js";
import { ProviderRateLimitedError, ProviderTimeoutError } from "../src/modules/subscription-billing/providers/http/billing-errors.js";
import type { PatioProviderEvent } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { createBillingPollPendingJobHandler } from "../src/modules/subscription-billing/subscription-billing.jobs.js";
import * as jobs from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import { InMemoryOutboxRepository } from "../src/modules/subscription-billing/outbox/outbox.repository.js";
import { InMemoryStatementChargeRepository } from "../src/modules/subscription-billing/charges/charges.repository.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";

const start = new Date("2027-02-02T12:00:00Z");
const minute = 60_000;

function candidate(tenantId: string, intentId: string): Extract<RecoveryClaim, { kind: "A" }> {
  return {
    kind: "A", tenantId, intentId, yardId: "yard", resourceId: "pi_example",
    externalReference: "patio:" + intentId, paymentConnectionId: "connection",
    paymentGroupId: null, paymentGroupConnectionId: null, token: "claim",
    leaseUntil: new Date(+start + 120_000), attempts: 0,
    createdAt: new Date(+start - 20 * minute), expiresAt: new Date(+start + 60 * minute),
    watchUntil: new Date(+start + RECOVERY_WINDOW_MS), scan: null,
  };
}

function event(claim: RecoveryClaim, eventId: string, offset: number): PatioProviderEvent {
  return {
    eventId, occurredAt: new Date(+start + offset).toISOString(), kind: "charge.captured",
    externalReference: claim.externalReference, chargeId: claim.resourceId,
    providerIntentId: claim.resourceId, providerChargeId: "ch_example",
  };
}

function fixture(claims: readonly RecoveryClaim[]) {
  let now = start;
  const rows = claims.map(claim => ({ claim, attempts: claim.attempts, scan: claim.scan, due: start as Date | null, leaseUntil: null as Date | null, token: null as string | null }));
  let generation = 0;
  const finishes: Array<[string, RecoveryOutcome]> = [];
  const visits: string[] = [];
  const deps: PatioRecoveryTickDeps = {
    now: () => now,
    repo: {
      async rearm(tenantId) { visits.push(tenantId); return 0; },
      async claimNext(tenantId) {
        const row = rows.find(item => item.claim.tenantId === tenantId &&
          (!item.leaseUntil || item.leaseUntil <= now) && item.due && item.due <= now);
        if (!row) return null;
        row.leaseUntil = new Date(+now + RECOVERY_LEASE_MS);
        row.token = String(++generation);
        return { ...row.claim, token: row.token, attempts: row.attempts, scan: row.scan, leaseUntil: row.leaseUntil };
      },
      async checkpointPage(claim, scan: RecoveryScan, after) {
        const row = rows.find(item => item.claim.intentId === claim.intentId)!;
        if (row.token !== claim.token || !row.leaseUntil || row.leaseUntil <= now) return false;
        assert.equal(row.scan?.cursor ?? null, after);
        if (after === null && scan.cursor === RECOVERY_SCAN_START && scan.through >= claim.watchUntil) row.attempts = 0;
        row.scan = scan;
        return true;
      },
      async finish(claim, outcome) {
        const row = rows.find(item => item.claim.intentId === claim.intentId)!;
        if (row.token !== claim.token || !row.leaseUntil || row.leaseUntil <= now) return false;
        if (outcome.kind === "page" && outcome.after !== undefined) {
          assert.equal(row.scan?.cursor ?? null, outcome.after);
        }
        finishes.push([claim.intentId, outcome]);
        row.leaseUntil = null;
        if (outcome.kind !== "release") {
          const schedule = recoverySchedule(outcome, claim.attempts, now, claim.watchUntil);
          row.attempts = schedule.attempts;
          row.scan = schedule.scan;
          row.due = schedule.nextCheckAt;
        }
        return true;
      },
    },
    async listEvents() { return { events: [] }; },
    async ingest({ externalEventId }) { return { kind: "created", externalEventId }; },
    async reconcile() { return "settled"; },
    async readIntent() { return { status: "pending", feeConfirmed: false }; },
  };
  return { deps, visits, rows, finishes, setTime: (at: Date) => { now = at; } };
}

test("T-REC-TICK-MEM · decisão interrompida retoma os eventos das duas páginas já lidas", async () => {
  const a = candidate("org-a", "a");
  const f = fixture([a]);
  const old = event(a, "evt_old", -4_000);
  const first = event(a, "evt_first", -3_000);
  const last = event(a, "evt_last", -2_000);
  const received = new Set<string>();
  const applied: string[] = [];
  const requests: Array<{ cursor?: string; through: Date }> = [];
  let interrupt = true;
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents(input) {
      requests.push(input);
      return input.cursor === last.eventId ? { events: [old] } : { events: [last, first], nextCursor: last.eventId };
    },
    async ingest({ externalEventId }) {
      const replay = received.has(externalEventId);
      received.add(externalEventId);
      if (interrupt) {
        interrupt = false;
        f.setTime(new Date(+start + RECOVERY_TICK_BUDGET_MS));
      }
      return { kind: replay ? "replay" : "created", externalEventId };
    },
    async reconcile({ externalEventId }) {
      assert.ok(received.has(externalEventId));
      applied.push(externalEventId);
      return "settled";
    },
    async readIntent() { return { status: applied.includes(old.eventId) ? "settled" : "pending", feeConfirmed: true }; },
  };

  await runPatioRecoveryTick(deps, ["org-a"]);
  assert.equal(applied.length, 0);
  f.setTime(new Date(+start + 2 * minute));
  await runPatioRecoveryTick(deps, ["org-a"]);
  assert.deepEqual(applied, [old.eventId, first.eventId, last.eventId], "M-REC-TICK: o cursor antecipado perde os eventos da primeira página");
  assert.deepEqual(requests.map(request => request.cursor), [undefined, last.eventId]);
  assert.deepEqual(requests[0]?.through, requests[1]?.through);
  assert.deepEqual(f.finishes, [["a", { kind: "release" }], ["a", { kind: "close" }]]);
});

test("E1 · B vencida recebe backoff, A seguinte entra e Retry-After protege sua retomada", async () => {
  const b: RecoveryClaim = { ...candidate("org-a", "b"), kind: "B", settlementId: "act", providerChargeId: "ch_proved", providerIntentId: "pi_proved", provedAt: start };
  const a = candidate("org-a", "a");
  const f = fixture([b, a]);
  const result = await runPatioRecoveryTick({
    ...f.deps,
    async listEvents({ externalReference }) {
      assert.equal(externalReference, a.externalReference);
      throw new ProviderRateLimitedError(35 * minute);
    },
  }, ["org-a"]);
  assert.equal(result.claims, 2);
  assert.deepEqual(f.finishes, [["b", { kind: "retry" }], ["a", { kind: "retry", retryAfterMs: 35 * minute, scanPhase: "watch" }]]);
  assert.deepEqual(f.rows.map(row => row.due), [new Date(+start + 15 * minute), new Date(+start + 35 * minute)]);
});

test("T-1 · cotas e cursor circular estável a partir da última organização visitada", async () => {
  const tenants = ["e", "b", "c", "a", "d"];
  const f = fixture(tenants.flatMap(tenant => Array.from({ length: 6 }, (_, i) => candidate(tenant, tenant + i))));
  const first = await runPatioRecoveryTick(f.deps, tenants);
  assert.equal(first.claims, RECOVERY_PER_TICK);
  assert.deepEqual(f.visits, ["a", "b", "c", "d"]);
  assert.equal(f.finishes.filter(([id]) => id.startsWith("a")).length, RECOVERY_PER_TENANT);
  assert.equal(first.tenantCursor, "d");
  f.visits.length = 0;
  await runPatioRecoveryTick(f.deps, tenants, first.tenantCursor);
  assert.deepEqual(f.visits, ["e", "a", "b", "c", "d"]);
});

test("CA-5 · lista vazia sem prova deixa revisão ao vencer a janela", async () => {
  const f = fixture([{ ...candidate("org-a", "a"), watchUntil: start }]);
  await runPatioRecoveryTick(f.deps, ["org-a"]);
  assert.deepEqual(f.finishes, [["a", { kind: "review", reason: "event_unproven" }]]);
});

test("E2/E3 · handler carrega cursor e mantém as outras pernas com falha do pátio", async t => {
  const f = fixture([candidate("b", "b")]);
  const visited: string[] = [];
  const statements = new InMemoryStatementRepository();
  const service = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const events = new InMemoryWebhookEventRepository();
  const refs = new InMemoryStatementRefRepository();
  t.mock.method(events, "listStale", async () => { visited.push("órfãos"); return []; });
  t.mock.method(refs, "listWithCharge", async () => { visited.push("demonstrativos"); return []; });
  const deps: jobs.ChannelDeps = {
    events, refs, ports: {},
    outbox: new InMemoryOutboxRepository({ readStatement: async () => undefined }),
    charges: new InMemoryStatementChargeRepository(), statements,
    settlement: new StatementSettlementService(statements, service), invoiceRecovery: service,
    resolveCustomer: async () => { throw new Error("Desnecessário no poll"); },
    onAudit: async () => {},
    listTenantIds: async () => ["c", "b", "a"],
    now: f.deps.now,
    patioRecovery: {
      ...f.deps,
      async listEvents() {
        f.setTime(new Date(+start + RECOVERY_TICK_BUDGET_MS));
        throw Object.assign(new Error("Falha do provedor"), { code: "patio_test_offline" });
      },
    },
  };
  const scheduled: unknown[] = [];
  let round: Awaited<ReturnType<typeof jobs.runBillingPollPending>> | undefined;
  const handler = createBillingPollPendingJobHandler({
    enabled: () => true,
    load: async () => ({ deps, jobs: { ...jobs, runBillingPollPending: async (...args) => (round = await jobs.runBillingPollPending(...args)) } }),
    enqueue: async (_name, _delayMs, payload) => { scheduled.push(payload); },
  });
  await handler({ patioTenantCursor: "a" }, {} as never);
  assert.deepEqual(visited, ["órfãos", "demonstrativos"]);
  assert.deepEqual(f.visits, ["b"]);
  assert.deepEqual(round?.failures, [{ tenantId: "b", code: "patio_test_offline" }]);
  assert.deepEqual(scheduled, [{ patioTenantCursor: "b" }]);
});

test("CA-5 · B aguarda a leitura completa de A", () => {
  const stamp = new Date("2027-02-02T12:00:00Z");
  const repair = { settlementId: "act", providerChargeId: "ch_example", providerIntentId: "pi_example", provedAt: stamp };
  const settled = {
    status: "settled", intentChargeId: "pi_example", nextCheckAt: stamp, repair,
  };
  assert.deepEqual(recoveryCandidate(settled, stamp), { kind: "A", resourceId: "pi_example" });
  assert.deepEqual(recoveryCandidate({ ...settled, scanComplete: true }, stamp),
    { kind: "B", resourceId: "pi_example", ...repair });
  assert.equal(recoveryCandidate({ ...settled, scanComplete: true, repair: undefined }, stamp), null);
});

test("CA-5 · arranque pelo prazo mais antigo e retomada do cursor A após 429", async () => {
  const scan = { cursor: "evt_cursor", from: candidate("b", "b").createdAt, through: start };
  const f = fixture([candidate("a", "a"), { ...candidate("b", "b"), scan }]);
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: {
      ...f.deps.repo,
      async oldestDue(tenant) { return tenant === "b" ? new Date(+start - minute) : start; },
    },
    async listEvents(input) {
      if (input.externalReference === "patio:b") {
        assert.equal(input.cursor, scan.cursor);
        throw new ProviderRateLimitedError(30 * minute);
      }
      return { events: [] };
    },
  };
  await runPatioRecoveryTick(deps, ["a", "b"]);
  assert.deepEqual(f.visits, ["b", "a"]);
  assert.deepEqual(f.finishes[0], ["b", { kind: "retry", retryAfterMs: 30 * minute, scan, scanPhase: "watch" }]);
  assert.deepEqual(f.rows[1]?.scan, scan);
});

const points = ["beforeEffect", "afterEffect", "beforeCheckpoint", "afterCheckpoint"] as const;
for (const failedPage of [1, 2, 3]) {
  for (const point of points) {
    for (const feeConfirmed of [true, false]) {
      test(`G1 · página ${failedPage}, ${point}, tarifa ${feeConfirmed ? "completa" : "incompleta"}`, async () => {
        const a = candidate("org-a", "a");
        const f = fixture([a]);
        // O checkpoint durável agora fecha a leitura inteira. Exercite o fechamento após 1, 2 e 3 páginas.
        const ids = ["evt_one", "evt_two", "evt_three"].slice(0, point.endsWith("Checkpoint") ? failedPage : 3);
        const fetched = new Set<number>();
        const ingested = new Set<string>();
        const effects: string[] = [];
        let page = 0;
        let interrupted = false;
        let settled = false;
        let completed = false;
        const failAt = (at: typeof point) => {
          if (interrupted || page !== failedPage || point !== at) return;
          interrupted = true;
          throw new Error("tick interrompido");
        };
        const deps: PatioRecoveryTickDeps = {
          ...f.deps,
          repo: {
            ...f.deps.repo,
            async claimNext(tenantId) {
              const row = f.rows[0]!;
              const repair = settled && !feeConfirmed
                ? { settlementId: "act", providerChargeId: "ch_example", providerIntentId: a.resourceId, provedAt: start }
                : undefined;
              const eligible = recoveryCandidate({
                status: settled ? "settled" : "pending",
                nextCheckAt: row.due,
                intentChargeId: a.resourceId,
                closedAt: completed && feeConfirmed ? f.deps.now() : null,
                scanComplete: row.scan?.cursor === RECOVERY_SCAN_COMPLETE,
                repair,
              }, f.deps.now());
              return eligible?.kind === "A" ? f.deps.repo.claimNext(tenantId) : null;
            },
            async finish(claim, outcome) {
              const finalPage = outcome.kind === "close" || outcome.kind === "handoff";
              if (completed || ("scan" in outcome && outcome.scan &&
                  f.rows[0]?.scan?.cursor !== outcome.scan.cursor)) return false;
              if (finalPage) failAt("beforeCheckpoint");
              const saved = await f.deps.repo.finish(claim, outcome);
              if (finalPage && saved) {
                completed = true;
                failAt("afterCheckpoint");
              }
              return saved;
            },
          },
          async listEvents({ cursor }) {
            page = cursor ? ids.indexOf(cursor) + 2 : 1;
            const id = ids[page - 1];
            assert.ok(id, "a porta deve receber apenas cursores Stripe");
            fetched.add(page);
            return { events: [event(a, id, page - 4)], ...(page < ids.length ? { nextCursor: id } : {}) };
          },
          async ingest({ externalEventId }) {
            ingested.add(externalEventId);
            return { kind: "created", externalEventId };
          },
          async reconcile({ externalEventId }) {
            assert.ok(ingested.has(externalEventId));
            page = ids.indexOf(externalEventId) + 1;
            assert.equal(f.rows[0]?.scan?.cursor, RECOVERY_SCAN_READ, "leitura inteira gravada antes do efeito");
            assert.deepEqual(f.rows[0]?.scan?.events?.map(event => event.eventId), ids);
            failAt("beforeEffect");
            const replay = effects.includes(externalEventId);
            if (!replay) effects.push(externalEventId);
            settled = true;
            failAt("afterEffect");
            return replay ? "no_op" : "settled";
          },
          async readIntent() { return { status: settled ? "settled" : "pending", feeConfirmed }; },
        };

        const first = await runPatioRecoveryTick(deps, ["org-a"]);
        assert.equal(first.failures.length, 1);
        assert.ok(interrupted);
        f.setTime(new Date(+start + 31 * minute));
        const resumed = await runPatioRecoveryTick(deps, ["org-a"]);
        assert.deepEqual(resumed.failures, []);
        assert.deepEqual([...fetched], ids.map((_, index) => index + 1), "M-G1: a baixa parcial não pode suprimir páginas");
        assert.deepEqual(effects, ids, "reentrega não repete o efeito");
        assert.ok(completed);
        assert.equal(f.finishes.filter(([, outcome]) => outcome.kind === (feeConfirmed ? "close" : "handoff")).length, 1);
      });
    }
  }
}

for (const offset of [-1, 0, 1]) {
  for (const retained of [true, false]) {
    for (const available of [true, false]) {
      for (const pages of [1, 2]) {
        test(`G2 · prazo ${offset}, evento retido ${retained}, provedor responde ${available}, páginas ${pages}`, async () => {
          const day = 24 * 60 * minute;
          const a = {
            ...candidate("org-a", "a"), attempts: 20, createdAt: new Date(+start - 32 * day), watchUntil: start,
          };
          const f = fixture([a]);
          const fact = event(a, "evt_capture", -(retained ? 29 : 31) * day);
          const fetched: Array<string | undefined> = [];
          const windows: Date[] = [];
          const applied: string[] = [];
          const firstCursor = "evt_page_one";
          const deps: PatioRecoveryTickDeps = {
            ...f.deps,
            async listEvents({ cursor, from, through }) {
              fetched.push(cursor);
              windows.push(through);
              if (pages === 2 && !cursor) return { events: [], nextCursor: firstCursor };
              if (!available) throw new ProviderTimeoutError("listPatioEvents");
              const occurredAt = Date.parse(fact.occurredAt);
              return { events: occurredAt >= Math.max(+from, +deps.now() - RECOVERY_WINDOW_MS) && occurredAt <= +through ? [fact] : [] };
            },
            async reconcile({ externalEventId }) { applied.push(externalEventId); return "settled"; },
            async readIntent() { return { status: applied.length ? "settled" : "pending", feeConfirmed: true }; },
          };

          // A primeira execução pode ocorrer no último milissegundo antes do limite.
          // A fixture torna a referência elegível nesse instante.
          f.rows[0]!.due = new Date(+start + offset);
          f.setTime(f.rows[0]!.due!);
          await runPatioRecoveryTick(deps, ["org-a"]);
          assert.deepEqual(fetched, pages === 1 ? [undefined] : [undefined, firstCursor],
            "M-G2: vencer o prazo deve consultar todas as páginas disponíveis");
          if (offset < 0 && (!retained || !available)) {
            assert.equal(f.finishes.at(-1)?.[1].kind, "retry");
            assert.equal(+f.rows[0]!.due!, +start);
          }
          if (offset >= 0 && !available) {
            assert.equal(f.finishes.at(-1)?.[1].kind, "retry", "a primeira falha final ainda permite retentativa");
          }

          for (let retry = 0; retry < 4 && f.rows[0]!.due; retry++) {
            const next = f.rows[0]!.due!;
            if (f.finishes.at(-1)?.[1].kind === "retry") {
              assert.ok(next > deps.now(), "a retentativa do provedor usa backoff");
            }
            f.setTime(next);
            await runPatioRecoveryTick(deps, ["org-a"]);
          }

          if (available && retained) {
            assert.deepEqual(applied, [fact.eventId]);
            assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
          } else {
            assert.deepEqual(applied, []);
            assert.deepEqual(f.finishes.at(-1)?.[1], {
              kind: "review", reason: available ? "event_outside_retention" : "provider_unavailable",
            });
            assert.ok(windows.at(-1)! >= start);
          }
          assert.equal(f.rows[0]!.due, null);
          if (pages === 2 && !available && offset >= 0) {
            assert.deepEqual(fetched.slice(2), [firstCursor, firstCursor], "a retentativa preserva o checkpoint da última página");
          }
        });
      }
    }
  }
}

test("G2 · paginação antiga termina após o prazo e inicia a leitura final", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: new Date(+start + 1) };
  const f = fixture([a]);
  const requests: Array<[string | undefined, number]> = [];
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents({ cursor, through }) {
      requests.push([cursor, +through]);
      if (requests.length === 1) {
        f.setTime(a.watchUntil);
        return { events: [], nextCursor: "evt_cursor" };
      }
      return { events: [] };
    },
  };
  await runPatioRecoveryTick(deps, ["org-a"]);
  assert.deepEqual(requests, [[undefined, +start], ["evt_cursor", +start], [undefined, +a.watchUntil]]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "review", reason: "event_unproven" });
});

test("G2 · Retry-After da leitura final preserva a janela e permite confirmar", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const fact = event(a, "evt_capture", -minute);
  const requests: Date[] = [];
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents({ through }) {
      requests.push(through);
      if (requests.length === 1) throw new ProviderRateLimitedError(35 * minute);
      return { events: [fact] };
    },
    async readIntent() { return { status: "settled", feeConfirmed: true }; },
  };
  await runPatioRecoveryTick(deps, ["org-a"]);
  assert.equal(+f.rows[0]!.due!, +start + 35 * minute);
  f.setTime(f.rows[0]!.due!);
  await runPatioRecoveryTick(deps, ["org-a"]);
  assert.deepEqual(requests, [start, start]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
});

for (const capturePage of [1, 2]) {
  for (const needsIncrement of [false, true]) {
    for (const offset of [-1, 0, 1]) {
      for (const outage of [false, true]) {
        test(`G3 · captura p${capturePage}, incremento ${needsIncrement}, prazo ${offset}, queda ${outage}`, async () => {
          const a = { ...candidate("org-a", "a"), watchUntil: start };
          const f = fixture([a]);
          const capture = event(a, "evt_capture", -minute);
          const increment = event(a, "evt_increment", -2 * minute);
          const model = needsIncrement ? [increment.eventId, capture.eventId] : [capture.eventId];
          const applied: string[] = [];
          let offline = outage;
          let complete = false;
          const deps: PatioRecoveryTickDeps = {
            ...f.deps,
            async listEvents({ cursor }) {
              if (cursor && offline) throw new ProviderTimeoutError("listPatioEvents");
              complete = !!cursor;
              const events = capturePage === (cursor ? 2 : 1) ? [capture] : needsIncrement ? [increment] : [];
              return cursor ? { events } : { events, nextCursor: "evt_page" };
            },
            async reconcile({ externalEventId }) {
              if (externalEventId === capture.eventId && needsIncrement && !applied.includes(increment.eventId)) {
                return "pending_reconciliation";
              }
              applied.push(externalEventId);
              return "settled";
            },
            async readIntent() {
              return { status: applied.includes(capture.eventId) ? "settled" : "pending", feeConfirmed: true };
            },
          };
          f.rows[0]!.due = new Date(+start + offset);
          f.setTime(f.rows[0]!.due!);
          await runPatioRecoveryTick(deps, ["org-a"]);
          if (outage) {
            assert.deepEqual(applied, [], "leitura interrompida não aplica efeitos");
            assert.equal(f.finishes.at(-1)?.[1].kind, "retry");
            offline = false;
            f.setTime(f.rows[0]!.due!);
            await runPatioRecoveryTick(deps, ["org-a"]);
          }
          assert.equal(complete, true, 'G3: a leitura deve alcançar a segunda página');
          assert.deepEqual(applied, model);
          assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
        });
      }
    }
  }
}


for (const losesLease of [false, true]) {
  test(`T-G4 · 60 páginas, dois processos, posse perdida ${losesLease}`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: start };
    const f = fixture([a]);
    const capture = event(a, "evt_capture", -minute);
    const increment = event(a, "evt_increment", -2 * minute);
    const authorization = event(a, "evt_authorization", -3 * minute);
    const matches = new Map([[1, capture], [30, increment], [60, authorization]]);
    const pageCursors = Array.from({ length: 59 }, (_, index) => "evt_page_" + (index + 1));
    const visits: number[] = [];
    const applied: string[] = [];
    let displaced = false;
    let reachedEnd = false;
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      async listEvents({ cursor, through }) {
        assert.equal(+through, +start, "novos eventos não mudam o limite da leitura em andamento");
        const page = cursor ? pageCursors.indexOf(cursor) + 2 : 1;
        assert.ok(!cursor || page > 1, "somente um cursor do provedor segue para a porta");
        visits.push(page);
        f.setTime(new Date(+f.deps.now() + 5_000));
        if (losesLease && page === 28 && !displaced) {
          displaced = true;
          f.setTime(new Date(+f.rows[0]!.leaseUntil!));
          const replacement = await runPatioRecoveryTick({ ...deps }, [a.tenantId]);
          assert.deepEqual(replacement.failures, []);
        }
        reachedEnd ||= page === 60;
        const match = matches.get(page);
        return { events: match ? [match] : [], ...(page < 60 ? { nextCursor: pageCursors[page - 1] } : {}) };
      },
      async reconcile({ externalEventId }) {
        assert.equal(reachedEnd, true, "nenhum efeito antes da última página");
        applied.push(externalEventId);
        return "settled";
      },
      async readIntent() {
        return { status: applied.includes(capture.eventId) ? "settled" : "pending", feeConfirmed: true };
      },
    };
    const workers = [deps, { ...deps }];
    for (let tick = 0; tick < 16 && f.rows[0]!.due; tick++) {
      f.setTime(new Date(Math.max(+f.deps.now(), +f.rows[0]!.due!)));
      const result = await runPatioRecoveryTick(workers[tick % 2]!, [a.tenantId]);
      assert.deepEqual(result.failures, []);
    }
    assert.deepEqual(applied, [authorization.eventId, increment.eventId, capture.eventId],
      "M-G4: o cursor e os eventos sobrevivem juntos ao fim da batida");
    assert.equal(displaced, losesLease);
    const expected = Array.from({ length: 60 }, (_, index) => index + 1);
    if (losesLease) expected.splice(27, 0, 28);
    assert.deepEqual(visits, expected, "só a página da posse perdida pode ser relida");
    assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
  });
}
