import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { buildAccrualParams, computeDuePeriods } from "../src/modules/charging/charge.accrual.js";
import { resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundStatus } from "../src/modules/impound/impound.types.js";
import type { DailyModel } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { toReleaseViewDto } from "../src/modules/release/release.dto.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import type { ReleaseActorContext } from "../src/modules/release/release.types.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-LEG-M09-05 (05b): revogar a autorização DEPOIS que o veículo saiu, no repositório em memória (espelho do Prisma).
// A suíte de banco e de rota é tests/b-leg-m09-05b-revert-after-exit-db.test.ts.

const DAY = 86_400_000;
const TODAY = new Date("2026-06-20T18:00:00.000Z"); // 15:00 em São Paulo
const EXIT = new Date(TODAY.getTime() - 10 * DAY);
const impound = () => getMemoryImpoundRepositoryForTests();
const releases = () => getMemoryReleaseRepositoryForTests();

function actor(tenantId: string, userId: string = randomUUID(), create = true): ReleaseActorContext {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "release:revert", ...(create ? ["impound:create" as const] : [])],
  };
}
const body = () => ({ reason: "Documento falso", reference: "OF-1", client_action_id: randomUUID() });
const refuses = (statusCode: number, reason: string) => (error: unknown) => {
  const { statusCode: status, reason: code } = error as { statusCode?: number; reason?: string };
  assert.deepEqual([status, code], [statusCode, reason]);
  return true;
};

function reset(): string {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  return randomUUID();
}

const move = (tenantId: string, processId: string, from: ImpoundStatus, to: ImpoundStatus, occurredAt: Date) => impound().applyTransition({
  tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
  event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt, actorId: undefined },
});

type Approved = { readonly tenantId: string; readonly processId: string; readonly releaseId: string; readonly approverId: string };

/** Veículo no pátio com a liberação aberta e aprovada; `decided` liga a decisão da autoridade que a revogação aponta. */
async function approved(tenantId: string, decided = true): Promise<Approved> {
  const process = await impound().createProcess({
    tenantId, vehicleUnidentified: false, vehiclePlate: `R${randomUUID().slice(0, 6).toUpperCase()}`, yardId: randomUUID(), profileId: randomUUID(),
    originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: EXIT, actorId: undefined },
  });
  // Entrada agora: a abertura da liberação lança as diárias até o relógio real, e aqui a origem não deve nenhuma.
  await move(tenantId, process.id, "IN_REMOVAL", "RECEPTION", new Date());
  await move(tenantId, process.id, "RECEPTION", "ACTIVE_CUSTODY", new Date());
  const approverId = randomUUID();
  const who = actor(tenantId, approverId);
  const { release } = await createMemoryReleaseService().start(who, process.id, recipientForStart);
  await createMemoryReleaseService().approve(who, process.id, { authority_reference: "OF-1", ...(await attachReleaseDocument(who, process.id)) });
  if (decided) releases().seedAuthorityDecisionForTests(tenantId, release.id, randomUUID());
  return { tenantId, processId: process.id, releaseId: release.id, approverId };
}

async function leave(seed: Approved, exitAt = EXIT): Promise<void> {
  await releases().consumeReleaseAtomic({
    tenantId: seed.tenantId, processId: seed.processId, releaseId: seed.releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "0.00",
    overAccruedDailyIds: [], eventPayload: {}, occurredAt: exitAt, chargeBasis: { expectedDailyCount: 0 } as never,
  });
  // O consume em memória não informa a data de saída ao repositório de custódia (no banco ela vem de impound_releases).
  impound().seedReleaseForTests(seed.processId, exitAt);
}
async function released(tenantId: string, exitAt = EXIT, decided = true): Promise<Approved> {
  const seed = await approved(tenantId, decided);
  await leave(seed, exitAt);
  return seed;
}
const passages = async (tenantId: string) => (await impound().listProcesses({ tenantId, limit: 100, offset: 0 } as never)).items
  .filter((item) => (item as { originProcessId?: string }).originProcessId).length;

test("T-05B-MEM revoga depois da saída: a liberação segue concluída e nasce um processo de retorno sem data de entrada", async () => {
  const tenantId = reset();
  const seed = await released(tenantId);
  const before = await releases().findReleaseById(tenantId, seed.releaseId);

  const view = await createMemoryReleaseService().revert(actor(tenantId), seed.processId, body());

  assert.equal(view.release.status, "COMPLETED");
  assert.deepEqual(await releases().findReleaseById(tenantId, seed.releaseId), before, "a liberação não muda");
  assert.equal((await impound().findProcessById(tenantId, seed.processId))?.status, "RELEASED");
  assert.ok(view.returnProcessId);
  const returned = await impound().findProcessById(tenantId, view.returnProcessId);
  assert.deepEqual([returned?.status, returned?.originProcessId, returned?.enteredAt, returned?.declaredEnteredAt], ["IN_REMOVAL", seed.processId, undefined, undefined]);
  assert.equal(toReleaseViewDto(view).returnProcessId, view.returnProcessId);
  assert.equal(releases().readReversalsForTests().length, 1);
});

test("T-05B-MEM repetição devolve o mesmo processo; corpo diferente ou outro processo com a mesma chave → 409", async () => {
  const tenantId = reset();
  const seed = await released(tenantId);
  const other = await released(tenantId);
  const who = actor(tenantId);
  const request = body();
  const service = createMemoryReleaseService();
  const first = await service.revert(who, seed.processId, request);
  assert.equal((await service.revert(who, seed.processId, request)).returnProcessId, first.returnProcessId);
  await assert.rejects(service.revert(who, seed.processId, { ...request, reason: "Outro" }), refuses(409, "revert_client_action_payload_mismatch"));
  await assert.rejects(service.revert(who, other.processId, request), refuses(409, "revert_client_action_payload_mismatch"));
  await assert.rejects(service.revert(who, seed.processId, body()), refuses(409, "release_already_revoked"));
  assert.deepEqual([releases().readReversalsForTests().length, await passages(tenantId)], [1, 1]);
});

test("T-05B-MEM recusas: sem permissão de criar, mesmo aprovador, sem decisão, origem já com retorno; nada é gravado", async () => {
  const tenantId = reset();
  const service = createMemoryReleaseService();
  const seed = await released(tenantId);
  await assert.rejects(service.revert(actor(tenantId, randomUUID(), false), seed.processId, body()), refuses(403, "return_process_forbidden"));
  await assert.rejects(service.revert(actor(tenantId, seed.approverId), seed.processId, body()), refuses(409, "release_authority_self_revert"));
  await assert.rejects(service.revert(actor(randomUUID()), seed.processId, body()), refuses(404, "process_not_found"));
  const undecided = await released(tenantId, EXIT, false);
  await assert.rejects(service.revert(actor(tenantId), undecided.processId, body()), refuses(409, "release_authority_decision_missing"));
  assert.deepEqual([releases().readReversalsForTests().length, await passages(tenantId)], [0, 0]);

  const yardId = (await impound().findProcessById(tenantId, seed.processId))!.yardId!;
  await impound().reenterProcessAtomic({
    tenantId, originProcessId: seed.processId, actorId: randomUUID(), yardId, clientActionId: randomUUID(), requestHash: "a".repeat(64), reason: "NEW_REMOVAL", occurredAt: TODAY,
  });
  await assert.rejects(service.revert(actor(tenantId), seed.processId, body()), refuses(409, "reentry_origin_already_reentered"));
  assert.deepEqual([releases().readReversalsForTests().length, await passages(tenantId)], [0, 1], "a reentrada recusada não deixa reversão");
});

test("T-05B-REPLAY em memória: a chave usada antes da saída devolve a visão antiga e não cria processo", async () => {
  const tenantId = reset();
  const seed = await approved(tenantId);
  const service = createMemoryReleaseService();
  const who = actor(tenantId);
  const request = body();
  assert.equal((await service.revert(who, seed.processId, request)).release.status, "REVOKED");
  // Nova liberação do mesmo processo, desta vez com saída.
  const approver = actor(tenantId, seed.approverId);
  const { release } = await service.start(approver, seed.processId, recipientForStart);
  await service.approve(approver, seed.processId, { authority_reference: "OF-2", ...(await attachReleaseDocument(approver, seed.processId)) });
  releases().seedAuthorityDecisionForTests(tenantId, release.id, randomUUID());
  await leave({ ...seed, releaseId: release.id });

  const replay = await service.revert(who, seed.processId, request);
  assert.deepEqual([replay.release.id, replay.release.status, "returnProcessId" in toReleaseViewDto(replay)], [seed.releaseId, "REVOKED", false]);
  await assert.rejects(service.revert(who, seed.processId, { ...request, reason: "Outro" }), refuses(409, "revert_client_action_payload_mismatch"));
  assert.equal(await passages(tenantId), 0);
});

const dailies = (enteredAt: Date | undefined, model: DailyModel, asOf: Date) => computeDuePeriods(buildAccrualParams(
  { enteredAt, timezone: "America/Sao_Paulo", model, cap: "SIX_MONTHS", suspensions: [] }, asOf,
)).length;

test("T-05B-DIAS em memória: a entrada é a chegada; os 10 dias fora nunca são cobrados", async () => {
  const tenantId = reset();
  const seed = await released(tenantId);
  const { returnProcessId } = await createMemoryReleaseService().revert(actor(tenantId), seed.processId, body());
  const arrived = await move(tenantId, returnProcessId!, "IN_REMOVAL", "RECEPTION", TODAY);
  assert.equal(arrived.enteredAt?.toISOString(), TODAY.toISOString());
  const soon = new Date(TODAY.getTime() + 60_000);
  assert.deepEqual((["CALENDAR", "ROLLING_24H", "DATE_BASED"] as const).map((model) => dailies(arrived.enteredAt, model, soon)), [1, 0, 1]);
});

test("T-05B-DIAS em memória: volta no mesmo dia começa no dia seguinte à saída, e a reentrada comum não muda", async () => {
  const tenantId = reset();
  const nextDay = new Date(EXIT.getTime() + DAY); // o repositório em memória usa saída + 24 h como dia seguinte
  const seed = await released(tenantId);
  const { returnProcessId } = await createMemoryReleaseService().revert(actor(tenantId), seed.processId, body());
  const early = new Date(EXIT.getTime() + 3_600_000);
  const arrived = await move(tenantId, returnProcessId!, "IN_REMOVAL", "RECEPTION", early);
  assert.equal(arrived.enteredAt?.toISOString(), nextDay.toISOString());
  for (const model of ["CALENDAR", "ROLLING_24H", "DATE_BASED"] as const) assert.equal(dailies(arrived.enteredAt, model, early), 0, model);

  const common = await released(tenantId);
  const yardId = (await impound().findProcessById(tenantId, common.processId))!.yardId!;
  const { process } = await impound().reenterProcessAtomic({
    tenantId, originProcessId: common.processId, actorId: randomUUID(), yardId, clientActionId: randomUUID(), requestHash: "a".repeat(64), reason: "NEW_REMOVAL", occurredAt: TODAY,
  });
  assert.equal(process.declaredEnteredAt?.toISOString(), nextDay.toISOString());
  assert.equal((await move(tenantId, process.id, "IN_REMOVAL", "RECEPTION", TODAY)).enteredAt?.toISOString(), nextDay.toISOString());
});
