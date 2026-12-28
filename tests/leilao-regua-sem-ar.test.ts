import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, after, type TestContext } from "node:test";

import { env, envSchema } from "../src/config/env.js";
import { auctionReferenceInstant, hasRegisteredOwnerNotice } from "../src/modules/auction/auction.eligibility.js";
import { InMemoryAuctionEventRepository, type AuctionRepository } from "../src/modules/auction/auction.repository.js";
import { AuctionEventService, AuctionService, type AuctionEligibilityCandidateData } from "../src/modules/auction/auction.service.js";
import type { ProcessNotification } from "../src/modules/impound/impound.notifications.types.js";

import { AuctionLotsNotEligibleError, type AuctionStateSnapshot } from "../src/modules/auction/auction.types.js";
import type { AccrueProcessResult, ReleaseChargeState } from "../src/modules/charging/charge.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { ImpoundRepository } from "../src/modules/impound/impound.repository.js";
import type { ImpoundProcess, ProcessLegalRestriction } from "../src/modules/impound/impound.types.js";

import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";

const DAY = 86_400_000;
const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
const auctionOn = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
const now = new Date();
// O teste trabalha com dias civis fixos no relógio do serviço, sem disputar a virada de segundo.
const reference = auctionReferenceInstant(auctionOn, now, "UTC");
before((t) => t.mock.timers.enable({ apis: ["Date"], now }));
after((t) => t.mock.timers.reset());

function notice(
  fields: Pick<ProcessNotification, "status" | "channel" | "reason">,
): ProcessNotification {
  return {
    id: randomUUID(), tenantId: actor.tenantId, processId: randomUUID(),
    kind: "OWNER_INITIAL", dueAt: reference, createdAt: reference, updatedAt: reference,
    ...fields,
  };
}

const registered = [
  notice({ status: "ISSUED", channel: "EDICT" }),
  notice({ status: "ISSUED", channel: "IN_PERSON" }),
  notice({ status: "WAIVED", reason: "Dispensa fundamentada" }),
];
const unregistered = [
  notice({ status: "ISSUED", channel: "PHONE_MESSAGE" }),
  notice({ status: "ISSUED", channel: "POSTAL" }),
  notice({ status: "DUE", channel: "EDICT" }),
  notice({ status: "WAIVED", reason: " " }),
];

function candidate(
  days: number,
  notifications: readonly ProcessNotification[],
  ownerArAt?: Date,
): AuctionEligibilityCandidateData & { notifications: readonly ProcessNotification[]; ownerArAt?: Date } {
  return {
    processId: randomUUID(), enteredAt: new Date(reference.getTime() - days * DAY),
    branchId: null, auctionEligibleDay: 60, plate: null, vehicleLabel: null, timezone: "UTC",
    restrictionAlerts: [], notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
    notifications, ownerArAt, registeredNotice: hasRegisteredOwnerNotice(notifications),
  };
}

async function listFixture(candidates: AuctionEligibilityCandidateData[]) {
  const repo = new InMemoryAuctionEventRepository(async () => true, async () => false, async () => true);
  const { event } = await repo.create(actor.tenantId, actor.userId, randomUUID(), {
    branchId: null, name: "Leilão", auctionOn: new Date(auctionOn), edictOn: null,
    classification: "SCRAP", legacyClassificationLabel: null,
  });
  const service = new AuctionEventService(repo, LEITOR_DA_EMPRESA_INTEIRA, async () => candidates, async () => null);
  return { event, service, async list(processId: string) {
    const { items } = await service.listEligible(actor, event.id, { process_id: processId, offset: 0, limit: 1 });
    assert.equal(items.length, 1);
    return items[0];
  } };
}

function withFlag(t: TestContext, enabled: boolean): void {
  const original = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
  env.AUCTION_TERM_FROM_ENTRY_ENABLED = enabled;
  t.after(() => { env.AUCTION_TERM_FROM_ENTRY_ENABLED = original; });
}

test("a chave da régua é desligada por padrão e rejeita valor inválido", () => {
  assert.equal(envSchema.parse({ ...process.env, AUCTION_TERM_FROM_ENTRY_ENABLED: undefined }).AUCTION_TERM_FROM_ENTRY_ENABLED, false);
  const result = envSchema.safeParse({ ...process.env, AUCTION_TERM_FROM_ENTRY_ENABLED: "indevido" });
  assert.equal(result.success, false);
  assert.ok(result.error?.issues.some((issue) => issue.path[0] === "AUCTION_TERM_FROM_ENTRY_ENABLED"));
});

for (const enabled of [true, false]) {
  test(`regua: sem AR com aviso registrado aos 59 e 60 dias (chave ${enabled})`, async (t) => {
    withFlag(t, enabled);
    const cases = registered.flatMap((row) => [candidate(59, [row]), candidate(60, [row])]);
    const { list } = await listFixture(cases);
    for (const [index, row] of cases.entries()) {
      const item = await list(row.processId);
      const eligible = enabled && index % 2 === 1;
      assert.deepEqual(item.reasons, eligible ? [] : ["deadline_not_reached"]);
      assert.equal(item.eligible, eligible);
    }
  });

  test(`regua: sem aviso válido nunca entra, nem por lote (chave ${enabled})`, async (t) => {
    withFlag(t, enabled);
    const cases = [candidate(60, []), candidate(59, []), ...unregistered.flatMap((row) => [candidate(60, [row]), candidate(59, [row])])];
    const { event, service, list } = await listFixture(cases);
    for (const row of cases) {
      const item = await list(row.processId);
      assert.deepEqual(item.reasons, ["owner_notice_missing"], row.notifications[0]?.channel ?? row.notifications[0]?.status);
      assert.equal(item.eligible, false);
    }
    const processIds = cases.map((row) => row.processId);
    await assert.rejects(service.addLots(actor, event.id, { process_ids: processIds }), (error: unknown) => {
      assert.ok(error instanceof AuctionLotsNotEligibleError);
      assert.equal(error.statusCode, 422);
      assert.equal(error.reason, "process_not_eligible");
      assert.deepEqual(error.items, processIds.map((process_id) => ({ process_id, reasons: ["owner_notice_missing"] })));
      return true;
    });
    assert.deepEqual((await service.listLots(actor, event.id, {})).items, []);
  });

  test(`regua: data do AR prevalece sobre a entrada (chave ${enabled})`, async (t) => {
    withFlag(t, enabled);
    const cases = [59, 60].map((days) => candidate(120, [unregistered[1]], new Date(reference.getTime() - days * DAY)));
    const { list } = await listFixture(cases);
    assert.deepEqual((await list(cases[0].processId)).reasons, ["deadline_not_reached"]);
    assert.equal((await list(cases[1].processId)).eligible, true);
  });
}


// Mantém os outros portões satisfeitos para medir a decisão antes de lançar diárias ou gravar o apto.
async function markFixture(days: number, notifications: readonly ProcessNotification[], restrictions: readonly ProcessLegalRestriction[] = []) {
  const processId = randomUUID();
  const yardId = randomUUID();
  const accessScopes = getMemoryUserAccessScopeStoreForTests();
  await accessScopes.replace({ tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const mark = async (): Promise<AuctionStateSnapshot> => ({ status: "AUCTION_ELIGIBLE", attempts: [], edicts: [] });
  const service = new AuctionService(
    { markEligibleAtomic: mark } as AuctionRepository,
    {
      findProcessById: async () => ({
        id: processId, tenantId: actor.tenantId, yardId, status: "ACTIVE_CUSTODY",
        enteredAt: new Date(now.getTime() - days * DAY),
      }) as ImpoundProcess,
      getIntakeState: async () => undefined,
      listActiveLegalRestrictions: async () => restrictions,
    } as Pick<ImpoundRepository, "findProcessById" | "getIntakeState" | "listActiveLegalRestrictions">,
    async () => ({ scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 0, auctionEligibleDay: 60 }),
    async () => notifications,
    async () => ({ processId, valid: true, eventCount: 0, headHash: null, checkedAt: now.toISOString() }),
    async () => false,
    async (): Promise<AccrueProcessResult> => ({ examined: true, accrued: 0, errors: 0 }),
    async () => ({ dailyShortfall: 0, debtsSettled: false }) as ReleaseChargeState,
    async () => true,
    async () => true,
    undefined,
    accessScopes,
  );
  return () => service.markEligible(actor, processId);
}

test("marcar apto aplica o prazo, a falta de aviso e as restrições antes de gravar", async (t) => {
  withFlag(t, true);
  await assert.rejects((await markFixture(59, [registered[0]]))(), { reason: "auction_deadline_not_reached" });
  assert.equal((await (await markFixture(60, [registered[0]]))()).status, "AUCTION_ELIGIBLE");
  await assert.rejects((await markFixture(60, [unregistered[0]]))(), { reason: "owner_notice_missing" });
  for (const [type, reason] of [["BLOCK", "block_restriction"], ["JUDICIAL_CASE", "judicial_case_restriction"], ["RENAJUD", undefined]] as const) {
    const restriction = { type } as ProcessLegalRestriction;
    const mark = await markFixture(60, [registered[0]], [restriction]);
    if (reason) await assert.rejects(mark(), { reason });
    else assert.equal((await mark()).status, "AUCTION_ELIGIBLE");
  }
});

test("regua: lista, avulsa, massa e apto mantêm a ordem dos motivos", async (t) => {
  withFlag(t, true);
  const restrictionAlerts = [
    { type: "JUDICIAL_CASE", label: "Processo judicial" },
    { type: "THEFT", label: "Furto" },
    { type: "BLOCK", label: "Bloqueio" },
  ];
  const row = { ...candidate(59, [registered[0]]), restrictionAlerts };
  const { event, service, list } = await listFixture([row]);
  const expected = ["deadline_not_reached", "theft_restriction", "block_restriction", "judicial_case_restriction"];
  const marks = await markFixture(59, [registered[0]], restrictionAlerts as ProcessLegalRestriction[]);
  const reject = async (operation: Promise<unknown>) => {
    const error = await operation.then(() => assert.fail("A porta aceitou o veículo"), (reason: unknown) => reason);
    assert.ok(error instanceof Error);
    return error;
  };
  const [listed, single, batch, marked] = await Promise.all([
    list(row.processId),
    reject(service.addLot(actor, event.id, { process_id: row.processId })),
    reject(service.addLots(actor, event.id, { process_ids: [row.processId] })),
    reject(marks()),
  ]);
  assert.deepEqual({
    list: listed.reasons,
    single: (single as AuctionLotsNotEligibleError).items?.[0]?.reasons,
    batch: (batch as AuctionLotsNotEligibleError).items?.[0]?.reasons,
    mark: (marked as AuctionLotsNotEligibleError).items?.[0]?.reasons,
  }, { list: expected, single: expected, batch: expected, mark: expected });
});
