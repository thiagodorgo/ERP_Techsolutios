import assert from "node:assert/strict";
import test from "node:test";

import { runPatioRecoveryTick, type PatioRecoveryTickDeps } from "../src/modules/impound-payments/impound-payment.recovery-tick.js";
import {
  RECOVERY_LEASE_MS, RECOVERY_PER_TENANT, RECOVERY_PER_TICK, RECOVERY_SCAN_COMPLETE, RECOVERY_SCAN_READ, RECOVERY_TICK_BUDGET_MS, RECOVERY_WINDOW_MS, recoveryCandidate, recoverySchedule,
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
        row.attempts = claim.attempts;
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

// G5 · o tick real contra um modelo de uma linha: todo evento aplicável entra uma vez e o desfecho vem depois.
const troubles = [
  "nenhum", "queda na leitura", "queda na aplicação", "rede intermitente",
  "posse perdida na leitura", "posse perdida no ingresso", "posse perdida após o efeito",
  "pendente permanente", "erro permanente", "dependência no mesmo instante",
] as const;

async function exerciseG5(input: { volume: number; position: number; trouble: typeof troubles[number]; limit: number; instances: number }) {
  const { volume, position, trouble, limit, instances } = input;
  const a = { ...candidate("org-a", "a"), watchUntil: new Date(+start + limit) };
  const f = fixture([a]);
  const row = f.rows[0]!;
  const chained = trouble === "dependência no mesmo instante";
  const stuck = trouble === "pendente permanente" || trouble === "erro permanente";
  // Do mais novo ao mais antigo, como a Stripe lista. O impossível é o mais antigo e chega primeiro à fila.
  const events = Array.from({ length: volume }, (_, i) => event(a, "evt_" + i, -minute - (chained ? 0 : (volume - i) * 1_000)));
  const poison = event(a, "evt_poison", -10 * minute);
  const listed = [...events].reverse().concat(stuck ? [poison] : []);
  const pageSize = 10;
  const pages = Math.ceil(listed.length / pageSize);
  const target = events[position]!.eventId;
  const receipts = new Map<string, "received" | "processed">();
  const effects: string[] = [];
  let failures = trouble.startsWith("queda") ? 2 : 0;
  let calls = 0;
  let displaced = false;
  let lastPage = false;
  let readThrough = 0;

  const guarded = guardListed(f, eventId => effects.includes(eventId));
  const spend = async () => { f.setTime(new Date(+f.deps.now() + 3_000)); await Promise.resolve(); };
  const network = (here: boolean) => {
    calls++;
    if ((here && failures-- > 0) || (trouble === "rede intermitente" && calls % 7 === 0)) throw new ProviderTimeoutError("stripe");
  };
  const losePosse = async (at: typeof trouble) => {
    if (trouble !== at || displaced) return;
    displaced = true;
    f.setTime(row.leaseUntil!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  };
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: {
      ...guarded,
      async finish(claim, outcome) {
        if (outcome.kind === "review") {
          assert.ok(lastPage && readThrough >= +a.watchUntil, "I3: revisão só com a leitura final completa");
          assert.deepEqual(effects.length, volume, "I3: revisão só com a aplicação completa");
        }
        return guarded.finish(claim, outcome);
      },
    },
    async listEvents({ cursor, through }) {
      await spend();
      const from = cursor ? listed.findIndex(item => item.eventId === cursor) + 1 : 0;
      const rows = listed.slice(from, from + pageSize);
      const last = from + pageSize >= listed.length;
      network(trouble === "queda na leitura" && last);
      if (last) await losePosse("posse perdida na leitura");
      lastPage = last;
      readThrough = +through;
      return { events: rows, ...(last ? {} : { nextCursor: rows.at(-1)!.eventId }) };
    },
    async ingest({ externalEventId }) {
      await spend();
      network(false);
      const replay = receipts.has(externalEventId);
      if (!replay) receipts.set(externalEventId, "received");
      if (externalEventId === target) await losePosse("posse perdida no ingresso");
      return { kind: replay ? "replay" : "created", externalEventId };
    },
    async reconcile({ externalEventId }) {
      assert.ok(receipts.has(externalEventId), "o recibo da ingestão vem antes do efeito");
      if (receipts.get(externalEventId) === "processed") { await spend(); return "no_op"; }
      await spend();
      network(trouble === "queda na aplicação" && externalEventId === target);
      if (externalEventId === poison.eventId) {
        if (trouble === "erro permanente") throw new Error("evento ilegível");
        return "pending_reconciliation";
      }
      const index = events.findIndex(item => item.eventId === externalEventId);
      if (chained && index > 0 && !effects.includes(events[index - 1]!.eventId)) return "pending_reconciliation";
      // A trava do aplicador é atômica com o recibo.
      if (receipts.get(externalEventId) === "processed") return "no_op";
      receipts.set(externalEventId, "processed");
      effects.push(externalEventId);
      if (externalEventId === target) await losePosse("posse perdida após o efeito");
      return "settled";
    },
    async readIntent() { return { status: effects.includes(target) ? "settled" : "pending", feeConfirmed: true }; },
  };

  const state = () => JSON.stringify([row.scan, row.due, row.attempts]);
  // A cadeia inteira invertida é o pior caso: cada volta libera um evento. Os demais são lineares.
  const allowed = 40 + 4 * pages + (chained ? volume * volume : 3 * volume);
  let ticks = 0;
  while (row.due) {
    assert.ok(++ticks <= allowed, `I5: ${ticks} batidas para ${volume} eventos, ${effects.length} aplicados`);
    f.setTime(new Date(Math.max(+f.deps.now() + 1, +row.due, +(row.leaseUntil ?? 0))));
    const before = state();
    await Promise.all(Array.from({ length: instances }, () => runPatioRecoveryTick(deps, [a.tenantId])));
    assert.notEqual(state(), before, "I1: toda batida grava progresso ou nova tentativa");
  }

  assert.deepEqual([...effects].sort(), events.map(item => item.eventId).sort(), "I2/I4: cada evento uma única vez");
  if (trouble === "nenhum" || chained) assert.deepEqual(effects, events.map(item => item.eventId), "ordem cronológica");
  assert.deepEqual(f.finishes.at(-1)?.[1], stuck ? { kind: "review", reason: "event_unproven" } : { kind: "close" });
  if (trouble.startsWith("posse")) assert.ok(displaced);
  return ticks;
}

for (const trouble of troubles) {
  for (const [moment, limit] of [["antes", 10 * minute], ["no", 0], ["depois", -1]] as const) {
    test(`G5 · ${trouble}, ${moment} do limite: tudo aplicado uma vez em batidas finitas`, async () => {
      for (const volume of trouble === "dependência no mesmo instante" ? [1, 2, 25] : [1, 2, 31, 120]) {
        for (const position of new Set([0, volume >> 1, volume - 1])) {
          for (const instances of [1, 2]) {
            await exerciseG5({ volume, position, trouble, limit, instances });
          }
        }
      }
    });
  }
}

test("G5 · provedor fora do ar na aplicação final só vai à revisão depois de tentar cada evento", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const facts = Array.from({ length: 5 }, (_, i) => event(a, "evt_" + i, i * 1_000 - minute));
  const tried = new Set<string>();
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents() { return { events: facts }; },
    async ingest({ externalEventId }) { tried.add(externalEventId); throw new ProviderTimeoutError("readPatioEvent"); },
  };
  let ticks = 0;
  for (; f.rows[0]!.due && ticks < 20; ticks++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
    if (f.finishes.at(-1)?.[1].kind === "review") assert.equal(tried.size, facts.length);
  }
  assert.ok(ticks <= 8);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "review", reason: "provider_unavailable" });
});

test("G5 · evento que o ingresso não comprova não segura o pagamento dos seguintes", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const applied: string[] = [];
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents() { return { events: [event(a, "evt_capture", -1_000), event(a, "evt_conflict", -2_000)] }; },
    async ingest({ externalEventId }) {
      return externalEventId === "evt_conflict" ? { kind: "conflict" } : { kind: "created", externalEventId };
    },
    async reconcile({ externalEventId }) { applied.push(externalEventId); return "settled"; },
    async readIntent() { return { status: applied.length ? "settled" : "pending", feeConfirmed: true }; },
  };
  for (let tick = 0; f.rows[0]!.due && tick < 8; tick++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(applied, ["evt_capture"]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "review", reason: "event_unproven" }, "o evento sem prova fica para conferência");
});

test("G5 · posse obtida no fim do orçamento ainda grava um passo por batida", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const facts = Array.from({ length: 4 }, (_, i) => event(a, "evt_" + i, i * 1_000 - minute));
  const applied: string[] = [];
  const claimNext = f.deps.repo.claimNext.bind(f.deps.repo);
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: {
      ...f.deps.repo,
      async claimNext(tenantId) {
        const claim = await claimNext(tenantId);
        f.setTime(new Date(+f.deps.now() + RECOVERY_TICK_BUDGET_MS));
        return claim;
      },
    },
    async listEvents() { return { events: facts }; },
    async reconcile({ externalEventId }) { applied.push(externalEventId); return "settled"; },
    async readIntent() { return { status: applied.length ? "settled" : "pending", feeConfirmed: true }; },
  };
  let ticks = 0;
  for (; f.rows[0]!.due && ticks < 20; ticks++) {
    f.setTime(new Date(Math.max(+f.deps.now(), +f.rows[0]!.due!)));
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(applied, facts.map(fact => fact.eventId));
  assert.equal(ticks, 1 + facts.length + 1, "a batida da leitura grava os recibos, as seguintes reconciliam e decidem");
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
});

test("G5 · cada chamada cai uma vez e volta: o avanço renova as tentativas da leitura final", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const facts = Array.from({ length: 4 }, (_, i) => event(a, "evt_" + i, i * 1_000 - minute));
  const seen = new Set<string>();
  const applied: string[] = [];
  const flaky = (call: string) => {
    if (seen.has(call)) return;
    seen.add(call);
    throw new ProviderTimeoutError("stripe");
  };
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    async listEvents({ cursor }) {
      flaky("page " + cursor);
      const next = cursor ? facts.findIndex(fact => fact.eventId === cursor) + 1 : 0;
      return { events: [facts[next]!], ...(next + 1 < facts.length ? { nextCursor: facts[next]!.eventId } : {}) };
    },
    async ingest({ externalEventId }) { flaky("ingest " + externalEventId); return { kind: "created", externalEventId }; },
    async reconcile({ externalEventId }) {
      flaky("reconcile " + externalEventId);
      applied.push(externalEventId);
      return "settled";
    },
    async readIntent() { return { status: applied.length === facts.length ? "settled" : "pending", feeConfirmed: true }; },
  };
  for (let tick = 0; f.rows[0]!.due && tick < 40; tick++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(applied, facts.map(fact => fact.eventId), "quedas isoladas mantêm a ordem cronológica");
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
});

// I6 · confere no próprio registro, a cada gravação, que nenhum evento listado some antes de ser aplicado.
function guardListed(f: ReturnType<typeof fixture>, applied: (eventId: string) => boolean): PatioRecoveryTickDeps["repo"] {
  const row = f.rows[0]!;
  const listed = new Set<string>();
  const check = () => {
    if (!row.due) return;
    const kept = new Set(row.scan?.events?.map(item => item.eventId));
    for (const eventId of kept) listed.add(eventId);
    for (const eventId of listed) assert.ok(kept.has(eventId) || applied(eventId), `I6: ${eventId} esquecido antes de ser aplicado`);
  };
  return {
    ...f.deps.repo,
    async checkpointPage(...args) { const saved = await f.deps.repo.checkpointPage(...args); check(); return saved; },
    async finish(...args) { const saved = await f.deps.repo.finish(...args); check(); return saved; },
  };
}

const outages = [1, 2, 3, 6, Infinity];
for (const [moment, limit] of [["antes", 10 * minute], ["cruza na queda", 1], ["no", 0], ["depois", -1]] as const) {
  for (const outage of outages) {
    test(`G6 · provedor cai ${outage} vez(es) em cada página, prazo ${moment}: o que foi listado é aplicado`, async () => {
      for (const pages of [1, 2, 4, 7]) {
        for (let failing = 1; failing <= pages; failing++) {
          for (let capturePage = 1; capturePage <= pages; capturePage++) {
            for (const dependent of [false, true]) {
              for (const attempts of [0, 20]) {
                const listedBefore = capturePage < failing;
                // Sem a página da captura, uma queda longa termina em revisão legítima.
                if (!listedBefore && outage > 2) continue;
                if (dependent && (outage > 2 || !listedBefore)) continue;
                const label = JSON.stringify({ pages, failing, capturePage, dependent, attempts });
                const a = { ...candidate("org-a", "a"), attempts, watchUntil: new Date(+start + limit) };
                const f = fixture([a]);
                const capture = event(a, "evt_capture", -2_000);
                const increment = event(a, "evt_increment", -3_000);
                const effects: string[] = [];
                const shown = new Set<string>();
                let down = outage;
                let lookups = 0;
                const deps: PatioRecoveryTickDeps = {
                  ...f.deps,
                  repo: guardListed(f, eventId => effects.includes(eventId)),
                  async listEvents({ cursor }) {
                    lookups++;
                    const page = cursor ? Number(cursor.slice("evt_page_".length)) + 1 : 1;
                    if (page === failing && down > 0) {
                      down--;
                      f.setTime(new Date(+f.deps.now() + 1));
                      throw new ProviderTimeoutError("listPatioEvents");
                    }
                    // Pior caso da retenção: cada evento só aparece uma vez na listagem.
                    const facts = [...(page === capturePage ? [capture] : []), ...(dependent && page === failing ? [increment] : [])]
                      .filter(fact => !shown.has(fact.eventId));
                    for (const fact of facts) shown.add(fact.eventId);
                    return { events: facts, ...(page < pages ? { nextCursor: "evt_page_" + page } : {}) };
                  },
                  async reconcile({ externalEventId }) {
                    if (dependent && externalEventId === capture.eventId && !effects.includes(increment.eventId)) return "pending_reconciliation";
                    assert.ok(!effects.includes(externalEventId), label);
                    effects.push(externalEventId);
                    return "settled";
                  },
                  async readIntent() { return { status: effects.includes(capture.eventId) ? "settled" : "pending", feeConfirmed: true }; },
                };
                let ticks = 0;
                while (f.rows[0]!.due) {
                  assert.ok(++ticks <= 60, "batidas finitas " + label);
                  f.setTime(new Date(Math.max(+f.deps.now(), +f.rows[0]!.due)));
                  await runPatioRecoveryTick(deps, [a.tenantId]);
                }
                assert.deepEqual(effects, dependent ? [increment.eventId, capture.eventId] : [capture.eventId], label);
                const outcome = f.finishes.at(-1)?.[1];
                assert.deepEqual(outcome, outage === Infinity ? { kind: "review", reason: "provider_unavailable" }
                  // Uma queda de 6 pode esgotar a leitura final, mas nunca antes de aplicar a captura.
                  : outage === 6 && outcome?.kind === "review" ? { kind: "review", reason: "provider_unavailable" } : { kind: "close" }, label);
                assert.ok(lookups < 200, label);
              }
            }
          }
        }
      }
    });
  }
}

for (const limit of [60 * minute, 1, 0]) {
  test(`G6 · captura pendente sobrevive à leitura nova que já não a lista, prazo ${limit}`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: new Date(+start + limit) };
    const f = fixture([a]);
    const effects: string[] = [];
    const windows: number[] = [];
    let resolved = false;
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      repo: guardListed(f, eventId => effects.includes(eventId)),
      async listEvents({ from, through }) {
        assert.ok(from <= through);
        windows.push(+through);
        f.setTime(new Date(+f.deps.now() + 1));
        return { events: windows.length === 1 ? [event(a, "evt_capture", -1_000)] : [] };
      },
      async reconcile({ externalEventId }) {
        if (!resolved) { resolved = true; return "pending_reconciliation"; }
        effects.push(externalEventId);
        return "settled";
      },
      async readIntent() { return { status: effects.length ? "settled" : "pending", feeConfirmed: true }; },
    };
    for (let tick = 0; f.rows[0]!.due && tick < 10; tick++) {
      f.setTime(new Date(Math.max(+f.deps.now(), +f.rows[0]!.due!)));
      await runPatioRecoveryTick(deps, [a.tenantId]);
    }
    assert.deepEqual(effects, ["evt_capture"]);
    assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
    if (limit) assert.ok(windows.length === 2 && windows[1]! > windows[0]!, "a leitura nova usa a janela atual");
  });
}

test("G6 · 429 insistente na leitura não impede aplicar a captura já listada", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const effects: string[] = [];
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: guardListed(f, eventId => effects.includes(eventId)),
    async listEvents({ cursor }) {
      if (cursor) throw new ProviderRateLimitedError(35 * minute);
      return { events: [event(a, "evt_capture", -1_000)], nextCursor: "evt_page" };
    },
    async reconcile({ externalEventId }) { effects.push(externalEventId); return "settled"; },
    async readIntent() { return { status: "settled", feeConfirmed: true }; },
  };
  for (let tick = 0; f.rows[0]!.due && tick < 20; tick++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(effects, ["evt_capture"]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "review", reason: "provider_unavailable" });
});

for (const [retentionMinutes, retryMinutes] of [[10, 5], [20, 25]] as const) {
  test(`G9 · 429: aplica a captura antes de expirar em ${retentionMinutes} min`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: start, createdAt: new Date(+start - RECOVERY_WINDOW_MS) };
    const f = fixture([a]);
    const capture = event(a, "evt_capture", -RECOVERY_WINDOW_MS + retentionMinutes * minute);
    const laterCapture = event(a, "evt_later", -RECOVERY_WINDOW_MS + 40 * minute);
    const events = [capture, laterCapture];
    const requests: Array<string | undefined> = [];
    const receipts = new Set<string>();
    const settlements: string[] = [];
    const available = (eventId: string) =>
      +f.deps.now() < Date.parse(events.find(item => item.eventId === eventId)!.occurredAt) + RECOVERY_WINDOW_MS;
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      async listEvents({ cursor }) {
        requests.push(cursor);
        if (!cursor) return { events, nextCursor: "evt_page" };
        if (requests.length === 2) throw new ProviderRateLimitedError(retryMinutes * minute);
        return { events: [] };
      },
      async ingest({ externalEventId }) {
        if (!available(externalEventId)) return { kind: "unproven" };
        receipts.add(externalEventId);
        return { kind: "created", externalEventId };
      },
      async reconcile({ externalEventId }) {
        assert.ok(receipts.has(externalEventId));
        if (!available(externalEventId)) return "pending_reconciliation";
        settlements.push(externalEventId);
        return "settled";
      },
      async readIntent() { return { status: "settled", feeConfirmed: true }; },
    };

    const first = await runPatioRecoveryTick(deps, [a.tenantId]);
    assert.deepEqual(first.failures, []);
    assert.deepEqual(settlements, [capture.eventId], "M-AVISO-429: a prova que vence deve ser aplicada nesta posse");
    assert.deepEqual([...receipts], [capture.eventId]);
    assert.equal(f.rows[0]!.scan?.cursor, "evt_page");
    assert.equal(f.finishes.at(-1)?.[1].kind, "retry");
    assert.equal(+f.rows[0]!.due!, +start + Math.max(15, retryMinutes) * minute);

    f.setTime(f.rows[0]!.due!);
    const resumed = await runPatioRecoveryTick(deps, [a.tenantId]);
    assert.deepEqual(resumed.failures, []);
    assert.deepEqual(requests, [undefined, "evt_page", "evt_page"]);
    assert.deepEqual(settlements, [capture.eventId, laterCapture.eventId]);
    assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
  });
}

for (const [elapsedMs, applies] of [[95_000, true], [RECOVERY_LEASE_MS, false]] as const) {
  test(`G9 · 429 após ${elapsedMs} ms respeita a posse ao resgatar a captura`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: start, createdAt: new Date(+start - RECOVERY_WINDOW_MS) };
    const f = fixture([a]);
    const capture = event(a, "evt_capture", -RECOVERY_WINDOW_MS + 120_000);
    const ingested: string[] = [];
    const settled: string[] = [];
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      async listEvents({ cursor }) {
        if (!cursor) return { events: [capture], nextCursor: "evt_page" };
        f.setTime(new Date(+start + elapsedMs));
        throw new ProviderRateLimitedError(5 * minute);
      },
      async ingest({ externalEventId }) {
        assert.ok(+f.deps.now() < Date.parse(capture.occurredAt) + RECOVERY_WINDOW_MS);
        ingested.push(externalEventId);
        return { kind: "created", externalEventId };
      },
      async reconcile({ externalEventId }) {
        assert.deepEqual(ingested, [externalEventId]);
        settled.push(externalEventId);
        return "settled";
      },
    };

    assert.deepEqual((await runPatioRecoveryTick(deps, [a.tenantId])).failures, []);
    assert.deepEqual(ingested, applies ? [capture.eventId] : []);
    assert.deepEqual(settled, applies ? [capture.eventId] : []);
    assert.equal(f.rows[0]!.scan?.cursor, "evt_page");
    if (applies) {
      assert.equal(f.finishes.at(-1)?.[1].kind, "retry");
      assert.equal(+f.rows[0]!.due!, +start + elapsedMs + 15 * minute);
    } else {
      assert.deepEqual(f.finishes, []);
    }
  });
}

test("G6 · erro permanente ao aplicar o parcial não encerra a leitura", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const effects: string[] = [];
  let down = 2;
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: guardListed(f, eventId => effects.includes(eventId)),
    async listEvents({ cursor }) {
      if (!cursor) return { events: [event(a, "evt_poison", -1_000)], nextCursor: "evt_page" };
      if (down-- > 0) throw new ProviderTimeoutError("listPatioEvents");
      return { events: [event(a, "evt_capture", -2_000)] };
    },
    async ingest({ externalEventId }) {
      if (externalEventId === "evt_poison") throw new Error("evento ilegível");
      return { kind: "created", externalEventId };
    },
    async reconcile({ externalEventId }) { effects.push(externalEventId); return "settled"; },
    async readIntent() { return { status: effects.length ? "settled" : "pending", feeConfirmed: true }; },
  };
  for (let tick = 0; f.rows[0]!.due && tick < 30; tick++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(effects, ["evt_capture"]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "review", reason: "event_unproven" });
});

test("G6 · intenção revertida no meio da leitura continua elegível até aplicar o restante", () => {
  const reversed = { status: "reversed", intentChargeId: "pi_example", nextCheckAt: start };
  assert.deepEqual(recoveryCandidate({ ...reversed, scanOpen: true }, start), { kind: "A", resourceId: "pi_example" });
  assert.equal(recoveryCandidate(reversed, start), null, "sem leitura aberta, a reversão encerra a vigilância");
  assert.equal(recoveryCandidate({ ...reversed, scanOpen: true, scanComplete: true }, start), null);
});

for (const limit of [60 * minute, 0]) {
  test(`G6 · estorno integral no meio da aplicação: os eventos seguintes entram e a referência fecha, prazo ${limit}`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: new Date(+start + limit) };
    const f = fixture([a]);
    const effects: string[] = [];
    let down = true;
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      repo: guardListed(f, eventId => effects.includes(eventId)),
      async listEvents() { return { events: [event(a, "evt_refund", -1_000), event(a, "evt_capture", -2_000), event(a, "evt_dispute", -500)] }; },
      async reconcile({ externalEventId }) {
        if (externalEventId === "evt_dispute" && down) { down = false; throw new Error("banco fora"); }
        effects.push(externalEventId);
        return externalEventId === "evt_refund" ? "reversed" : "settled";
      },
      async readIntent() { return { status: effects.includes("evt_refund") ? "reversed" : "settled", feeConfirmed: false }; },
    };
    for (let tick = 0; f.rows[0]!.due && tick < 10; tick++) {
      f.setTime(new Date(Math.max(+f.deps.now(), +f.rows[0]!.due!)));
      await runPatioRecoveryTick(deps, [a.tenantId]);
    }
    assert.deepEqual(effects, ["evt_capture", "evt_refund", "evt_dispute"]);
    assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
  });
}

test("G6 · página que lista de novo um evento já aplicado não refaz o efeito nem perde a posição", async () => {
  const a = { ...candidate("org-a", "a"), watchUntil: start };
  const f = fixture([a]);
  const effects: string[] = [];
  let down = 2;
  const deps: PatioRecoveryTickDeps = {
    ...f.deps,
    repo: guardListed(f, eventId => effects.includes(eventId)),
    async listEvents({ cursor }) {
      if (!cursor) return { events: [event(a, "evt_capture", -2_000)], nextCursor: "evt_page" };
      if (down-- > 0) throw new ProviderTimeoutError("listPatioEvents");
      return { events: [event(a, "evt_capture", -2_000), event(a, "evt_increment", -1_000)] };
    },
    async reconcile({ externalEventId }) { effects.push(externalEventId); return "settled"; },
    async readIntent() { return { status: "settled", feeConfirmed: true }; },
  };
  for (let tick = 0; f.rows[0]!.due && tick < 20; tick++) {
    f.setTime(f.rows[0]!.due!);
    await runPatioRecoveryTick(deps, [a.tenantId]);
  }
  assert.deepEqual(effects, ["evt_capture", "evt_increment"]);
  assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
});

for (const pages of [5, 6, 11]) {
  test(`G8 · ${pages} páginas: autentica e aplica a captura antes de sair da retenção`, async () => {
    const a = { ...candidate("org-a", "a"), watchUntil: start, createdAt: new Date(+start - RECOVERY_WINDOW_MS) };
    const f = fixture([a]);
    const capture = event(a, "evt_capture_g8", -RECOVERY_WINDOW_MS + 15 * minute);
    const expires = +start + 15 * minute;
    const listed: number[] = [];
    const lookups: Array<{ operation: string; status: number }> = [];
    const receipts = new Set<string>();
    const settlements: string[] = [];
    const lookup = (operation: string) => {
      const status = +f.deps.now() < expires ? 200 : 404;
      lookups.push({ operation, status });
      return status;
    };
    const deps: PatioRecoveryTickDeps = {
      ...f.deps,
      async listEvents({ cursor }) {
        const page = cursor ? Number(cursor.slice("evt_page_".length)) + 1 : 1;
        listed.push(page);
        return {
          events: page === 1 ? [capture] : [],
          ...(page < pages ? { nextCursor: "evt_page_" + page } : {}),
        };
      },
      async ingest({ externalEventId }) {
        if (lookup("ingest") === 404) return { kind: "unproven" };
        assert.equal(externalEventId, capture.eventId);
        const replay = receipts.has(externalEventId);
        receipts.add(externalEventId);
        return { kind: replay ? "replay" : "created", externalEventId };
      },
      async reconcile({ externalEventId }) {
        assert.ok(receipts.has(externalEventId));
        if (lookup("reconcile") === 404) return "pending_reconciliation";
        settlements.push(externalEventId);
        return "settled";
      },
      async readIntent() {
        return { status: settlements.length ? "settled" : "pending", feeConfirmed: true };
      },
    };

    for (let tick = 0; f.rows[0]!.due && tick < 10; tick++) {
      f.setTime(f.rows[0]!.due!);
      const result = await runPatioRecoveryTick(deps, [a.tenantId]);
      assert.deepEqual(result.failures, []);
      if (tick === 0) {
        assert.equal(listed.length, 5);
        if (pages > 5) {
          assert.equal(f.rows[0]!.scan?.cursor, "evt_page_5");
          assert.equal(+f.rows[0]!.due!, expires);
          assert.equal(f.finishes.at(-1)?.[1].kind, "page", "a baixa não encerra a leitura");
        }
      }
    }

    assert.deepEqual(listed, Array.from({ length: pages }, (_, index) => index + 1));
    assert.deepEqual({ receipts: receipts.size, settlements: settlements.length },
      { receipts: 1, settlements: 1 }, JSON.stringify(lookups));
    assert.deepEqual(lookups, [{ operation: "ingest", status: 200 }, { operation: "reconcile", status: 200 }]);
    assert.deepEqual(f.finishes.at(-1)?.[1], { kind: "close" });
  });
}
