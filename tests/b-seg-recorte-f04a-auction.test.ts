import { localDateStr } from "../src/modules/charging/charge.accrual.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { env } from "../src/config/env.js";
import { AuctionService } from "../src/modules/auction/auction.service.js";
import { AuctionSettlementService } from "../src/modules/auction/auction.settlement.service.js";

// B-SEG-RECORTE-PATIO F04a corte 2 — o portão de processo das 14 ações de leilão. Reciclagem direta ligada:
// a trava global (assertDirectRecyclingEnabled, sem dado de processo) vem antes do portão e não vaza alcance.
env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;

const tenantId = randomUUID();
const processId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const actor = { tenantId, userId: randomUUID() };

test("T-F04a-SVC/eligibility: processo de outro pátio é recusado antes de consultar ou alterar o leilão", async () => {
  const calls: string[] = [];
  const process = { id: processId, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => { calls.push("process"); return process; } };
  const later = async () => { calls.push("later"); return undefined; };
  const notifications = async () => { calls.push("later"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "process_not_found");
  assert.deepEqual(calls, ["process"]);
});

test("T-F04a-SVC/eligibility sem leitor falha fechado antes de qualquer consulta", async () => {
  const calls: string[] = [];
  const spy = async () => { calls.push("called"); return undefined; };
  const service = new AuctionService({} as never, { findProcessById: spy } as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never, spy as never);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 503 && (error as { reason?: string }).reason === "scope_reader_unavailable");
  assert.deepEqual(calls, []);
});

test("T-F04a-SVC/eligibility: pátio concedido alcança as verificações de negócio", async () => {
  const calls: string[] = [];
  const process = { id: processId, tenantId, yardId: yardA, profileId: randomUUID(), status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => process };
  const later = async () => { calls.push("business"); return undefined; };
  const notifications = async () => { calls.push("business"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId));
  assert.ok(calls.includes("business"));
});

test("T-F04a-SVC/eligibility: alcance só da autoridade do processo não vale como pátio", async () => {
  const calls: string[] = [];
  const profileId = randomUUID();
  const process = { id: processId, tenantId, yardId: yardB, profileId, status: "ACTIVE_CUSTODY" };
  const impound = { findProcessById: async () => { calls.push("process"); return process; } };
  const later = async () => { calls.push("later"); return undefined; };
  const notifications = async () => { calls.push("later"); return []; };
  const reader = { listByUserForTenant: async () => [{ scope_type: "AUTHORITY", jurisdiction_profile_id: profileId }] };
  const service = new AuctionService({} as never, impound as never, later as never, notifications as never, later as never, later as never, later as never, later as never, later as never, later as never, undefined, reader);
  await assert.rejects(service.markEligible(actor, processId), (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "process_not_found");
  assert.deepEqual(calls, ["process"]);
});

// ── Corte 2: as 14 ações de leilão do processo ────────────────────────────────────────────────────────────────
// Arnês de serviço: o repositório é um Proxy que registra QUALQUER acesso pós-portão e lança; as portas registram
// e devolvem undefined. Assim "pátio B = 404 e zero escrita" vira calls == ["process"] (nenhum acesso de cobrança,
// notificação, evento ou repositório depois do portão), e "pátio A chega à regra de negócio" vira erro não-portão
// com toque pós-portão (ou 400/409/422 de validação/guarda de negócio).

const authorityProfileId = randomUUID();

type ErrorShape = { statusCode?: number; code?: string; reason?: string; message?: string };

const shapeOf = (error: unknown): ErrorShape => {
  const shape = error as ErrorShape;
  return { statusCode: shape.statusCode, code: shape.code, reason: shape.reason, message: shape.message };
};

const isGateShape = (shape: ErrorShape): boolean =>
  (shape.statusCode === 404 && shape.reason === "process_not_found") ||
  (shape.statusCode === 503 && shape.reason === "scope_reader_unavailable");

const rejectionShape = async (promise: Promise<unknown>): Promise<ErrorShape> => {
  try {
    await promise;
  } catch (error) {
    return shapeOf(error);
  }
  throw new Error("esperava-se uma recusa");
};

const makeProcess = (yardId: string, status: string) => ({
  id: processId,
  tenantId,
  yardId,
  profileId: authorityProfileId,
  status,
  custodySeqHead: 0,
  vehiclePlate: "AAA0A00",
  enteredAt: new Date("2026-01-05T10:00:00.000Z"),
});

const makeService = (calls: string[], process: unknown | null, scopeRows: readonly unknown[] | undefined): AuctionService => {
  const impound = {
    findProcessById: async () => { calls.push("process"); return process; },
    getIntakeState: async () => { calls.push("intake"); return undefined; },
  };
  const repository = new Proxy({}, {
    get: (_target, property) => () => { calls.push(`repo:${String(property)}`); throw new Error("business-reached"); },
  });
  const port = (name: string) => async () => { calls.push(`port:${name}`); return undefined; };
  const notifications = async () => { calls.push("port:notifications"); return [] as never[]; };
  const reader = scopeRows === undefined ? undefined : { listByUserForTenant: async () => scopeRows };
  return new AuctionService(
    repository as never,
    impound as never,
    port("profile") as never,
    notifications as never,
    port("chain") as never,
    port("release") as never,
    port("closeDailies") as never,
    port("chargeState") as never,
    port("inspection") as never,
    port("removal") as never,
    undefined,
    reader as never,
    port("ownerAr") as never,
  );
};

type ActorLike = { tenantId: string; userId?: string };
type ActionCase = {
  action: string;
  status: string;
  invoke: (service: AuctionService, act: ActorLike, id: string) => Promise<unknown>;
};

const edictBody = { round_number: 1, classification: "CONSERVED", edict_reference: "ED-0001", published_at: "2026-01-15T10:00:00.000Z", business_days: 15 };

const ACTIONS: readonly ActionCase[] = [
  { action: "registerEdict", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.registerEdict(a, id, edictBody) },
  { action: "reclassifyScrap", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.reclassifyScrap(a, id) },
  { action: "reclassifyUnrecoverable", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.reclassifyUnrecoverable(a, id, { classification: "SCRAP", reason: "laudo tecnico" }) },
  { action: "recordAttempt", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.recordAttempt(a, id, { round_number: 1 }) },
  { action: "setAppraisal", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.setAppraisal(a, id, { round_number: 1, appraisal_amount: "1000.00", min_bid_amount: "500.00" }) },
  { action: "prepareForAuction", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.prepareForAuction(a, id, { round_number: 1 }) },
  { action: "lotForAuction", status: "AUCTION_PREP", invoke: (s, a, id) => s.lotForAuction(a, id, { round_number: 1 }) },
  { action: "recordSale", status: "LOTTED", invoke: (s, a, id) => s.recordSale(a, id, { round_number: 1, winner_ref: "W-1", sold_amount: "1000.00", auction_on: localDateStr(new Date(), "America/Sao_Paulo"), sale_note_reference: "NF-1" }) },
  { action: "closeAuction", status: "AUCTIONED", invoke: (s, a, id) => s.closeAuction(a, id, { round_number: 1, payment_confirmed: true }) },
  { action: "defaultAuction", status: "AUCTIONED", invoke: (s, a, id) => s.defaultAuction(a, id, { round_number: 1 }) },
  { action: "reclaim", status: "LOTTED", invoke: (s, a, id) => s.reclaim(a, id, { reason: "reclamado pelo orgao", custody_seq: 0 }) },
  { action: "recordDesertedAfterLot", status: "LOTTED", invoke: (s, a, id) => s.recordDesertedAfterLot(a, id, { round_number: 1, custody_seq: 0 }) },
  { action: "relotForResale", status: "LOTTED", invoke: (s, a, id) => s.relotForResale(a, id, { round_number: 2, custody_seq: 0 }) },
  { action: "withdrawSettled", status: "AUCTION_ELIGIBLE", invoke: (s, a, id) => s.withdrawSettled(a, id, {}) },
];

const yardAGrant = [{ scope_type: "YARD", yard_id: yardA }];
const authorityGrant = [{ scope_type: "AUTHORITY", jurisdiction_profile_id: authorityProfileId }];
const organizationGrant = [{ scope_type: "ORGANIZATION" }];

const assertBusinessReached = async (promise: Promise<unknown>, calls: readonly string[], label: string): Promise<void> => {
  const shape = await rejectionShape(promise);
  assert.ok(!isGateShape(shape), `${label}: pátio autorizado recebeu erro de portão ${JSON.stringify(shape)}`);
  const touchedBusiness = calls.some((call) => call !== "process");
  const businessStatus = shape.statusCode === 400 || shape.statusCode === 409 || shape.statusCode === 422;
  assert.ok(touchedBusiness || businessStatus, `${label}: nenhuma regra de negócio alcançada depois do portão (calls=${JSON.stringify(calls)}, shape=${JSON.stringify(shape)})`);
};

for (const { action, status, invoke } of ACTIONS) {
  test(`T-F04a-SVC/${action} pátio B: 404 e zero leitura ou escrita`, async () => {
    const calls: string[] = [];
    const service = makeService(calls, makeProcess(yardB, status), yardAGrant);
    const shape = await rejectionShape(invoke(service, actor, processId));
    assert.equal(shape.statusCode, 404, JSON.stringify(shape));
    assert.equal(shape.reason, "process_not_found", JSON.stringify(shape));
    assert.deepEqual(calls, ["process"]);
  });

  test(`T-F04a-SVC/${action} id inexistente: 404 idêntico ao de fora do alcance`, async () => {
    const callsB: string[] = [];
    const shapeB = await rejectionShape(invoke(makeService(callsB, makeProcess(yardB, status), yardAGrant), actor, processId));
    assert.deepEqual(callsB, ["process"]);
    const callsMissing: string[] = [];
    const shapeMissing = await rejectionShape(invoke(makeService(callsMissing, null, yardAGrant), actor, processId));
    assert.deepEqual(callsMissing, ["process"]);
    assert.deepEqual(shapeMissing, shapeB);
    assert.equal(shapeMissing.statusCode, 404);
    assert.equal(shapeMissing.reason, "process_not_found");
  });

  test(`T-F04a-SVC/${action} sem leitor: 503 antes de qualquer consulta`, async () => {
    const calls: string[] = [];
    const service = makeService(calls, makeProcess(yardA, status), undefined);
    const shape = await rejectionShape(invoke(service, actor, processId));
    assert.equal(shape.statusCode, 503, JSON.stringify(shape));
    assert.equal(shape.reason, "scope_reader_unavailable", JSON.stringify(shape));
    assert.deepEqual(calls, []);
  });

  test(`T-F04a-SVC/${action} pátio A: alcança a regra de negócio`, async () => {
    const calls: string[] = [];
    const service = makeService(calls, makeProcess(yardA, status), yardAGrant);
    await assertBusinessReached(invoke(service, actor, processId), calls, action);
  });

  test(`T-F04a-SVC/${action} só autoridade: 404, alcance de autoridade não substitui o pátio`, async () => {
    const calls: string[] = [];
    const service = makeService(calls, makeProcess(yardB, status), authorityGrant);
    const shape = await rejectionShape(invoke(service, actor, processId));
    assert.equal(shape.statusCode, 404, JSON.stringify(shape));
    assert.equal(shape.reason, "process_not_found", JSON.stringify(shape));
    assert.deepEqual(calls, ["process"]);
  });

  test(`T-F04a-SVC/${action} ORGANIZATION: alcance da organização inteira não muda`, async () => {
    const calls: string[] = [];
    const service = makeService(calls, makeProcess(yardB, status), organizationGrant);
    await assertBusinessReached(invoke(service, actor, processId), calls, action);
  });
}

// ── Corte 3 (P-F04A-LIQUIDACAO-SEM-RECORTE): as QUATRO portas da liquidação usam a MESMA verificação (M04a-S). ──
// Portão ANTES de validar destinatário, calcular o saldo, ler a liquidação ou chamar qualquer transição; fora do
// alcance = o MESMO 404 de id inexistente (corpo idêntico); sem leitor = 503 do molde (auction.service.ts:272).
// Alcance das portas de saldo: assertAuctionPickupScope — pátio OU autoridade do processo; ORGANIZATION vê tudo.

const makeSettlementService = (calls: string[], process: unknown | null, scopeRows: readonly unknown[] | undefined): AuctionSettlementService => {
  const impound = { findProcessById: async () => { calls.push("process"); return process; } };
  const repository = new Proxy({}, {
    get: (_target, property) => async () => { calls.push(`repo:${String(property)}`); throw new Error("business-reached"); },
  });
  const auctionState = { getState: async () => { calls.push("port:auctionState"); return undefined; } };
  const cascadeClaim = async () => { calls.push("port:cascadeClaim"); return undefined; };
  const closeDailies = async () => { calls.push("port:closeDailies"); return { examined: 0, accrued: 0, errors: 0 } as never; };
  const chargeState = async () => { calls.push("port:chargeState"); return undefined; };
  const reader = scopeRows === undefined ? undefined : { listByUserForTenant: async () => scopeRows };
  return new AuctionSettlementService(
    repository as never,
    impound as never,
    auctionState as never,
    cascadeClaim as never,
    closeDailies as never,
    chargeState as never,
    reader as never,
  );
};

// claimBalance entra no laço com destinatário INVÁLIDO (>200 chars → 400): no pátio B prova que o portão precede a
// validação do destinatário (404, nunca 400); no pátio A prova que a validação é alcançada (400).
const invalidRecipientBody = { claim_recipient_ref: "R".repeat(201) };

const SETTLEMENT_DOORS: readonly ActionCase[] = [
  { action: "settlement-get", status: "AUCTION_CLOSED", invoke: (s, a, id) => (s as unknown as AuctionSettlementService).get(a, id) },
  { action: "settlement-distribute", status: "AUCTION_CLOSED", invoke: (s, a, id) => (s as unknown as AuctionSettlementService).distribute(a, id, {}) },
  { action: "settlement-claimBalance", status: "AUCTION_CLOSED", invoke: (s, a, id) => (s as unknown as AuctionSettlementService).claimBalance(a, id, invalidRecipientBody) },
  { action: "settlement-revertToFunset", status: "AUCTION_CLOSED", invoke: (s, a, id) => (s as unknown as AuctionSettlementService).revertToFunset(a, id) },
];

for (const { action, status, invoke } of SETTLEMENT_DOORS) {
  const call = (calls: string[], process: unknown | null, scopeRows: readonly unknown[] | undefined, act: ActorLike = actor, id: string = processId) =>
    invoke(makeSettlementService(calls, process, scopeRows) as never, act, id);

  test(`T-F04a-SVC/${action} pátio B: 404 e nenhuma leitura, cálculo de saldo ou transição`, async () => {
    const calls: string[] = [];
    const shape = await rejectionShape(call(calls, makeProcess(yardB, status), yardAGrant));
    assert.equal(shape.statusCode, 404, JSON.stringify(shape));
    assert.equal(shape.reason, "process_not_found", JSON.stringify(shape));
    assert.deepEqual(calls, ["process"], "o portão precede repositório, portas de saldo e validação de destinatário");
  });

  test(`T-F04a-SVC/${action} id inexistente: 404 idêntico ao de fora do alcance`, async () => {
    const callsB: string[] = [];
    const shapeB = await rejectionShape(call(callsB, makeProcess(yardB, status), yardAGrant));
    const callsMissing: string[] = [];
    const shapeMissing = await rejectionShape(call(callsMissing, null, yardAGrant));
    assert.deepEqual(callsMissing, ["process"]);
    assert.deepEqual(shapeMissing, shapeB, "fora do alcance e inexistente produzem o mesmo corpo");
    assert.equal(shapeMissing.statusCode, 404);
    assert.equal(shapeMissing.reason, "process_not_found");
  });

  test(`T-F04a-SVC/${action} sem leitor: 503 antes de qualquer consulta`, async () => {
    const calls: string[] = [];
    const shape = await rejectionShape(call(calls, makeProcess(yardA, status), undefined));
    assert.equal(shape.statusCode, 503, JSON.stringify(shape));
    assert.equal(shape.reason, "scope_reader_unavailable", JSON.stringify(shape));
    assert.deepEqual(calls, []);
  });

  test(`T-F04a-SVC/${action} pátio A: alcança a regra de negócio`, async () => {
    const calls: string[] = [];
    await assertBusinessReached(call(calls, makeProcess(yardA, status), yardAGrant), calls, action);
  });

  test(`T-F04a-SVC/${action} autoridade do processo: alcança a regra (pátio OU autoridade)`, async () => {
    const calls: string[] = [];
    await assertBusinessReached(call(calls, makeProcess(yardB, status), authorityGrant), calls, action);
  });

  test(`T-F04a-SVC/${action} autoridade de outro perfil: 404 do portão`, async () => {
    const calls: string[] = [];
    const otherAuthority = [{ scope_type: "AUTHORITY", jurisdiction_profile_id: randomUUID() }];
    const shape = await rejectionShape(call(calls, makeProcess(yardB, status), otherAuthority));
    assert.equal(shape.statusCode, 404, JSON.stringify(shape));
    assert.equal(shape.reason, "process_not_found", JSON.stringify(shape));
    assert.deepEqual(calls, ["process"]);
  });

  test(`T-F04a-SVC/${action} ORGANIZATION: alcance da organização inteira não muda`, async () => {
    const calls: string[] = [];
    await assertBusinessReached(call(calls, makeProcess(yardB, status), organizationGrant), calls, action);
  });
}

// Ordem explícita: no pátio autorizado, o destinatário inválido responde 400 DEPOIS do portão (a decisão de acesso
// precede a validação); no pátio B, o mesmo corpo inválido responde 404 do portão, nunca 400.
test("T-F04a-SVC/settlement-claimBalance: a decisão de acesso precede a validação do destinatário", async () => {
  const callsA: string[] = [];
  const shapeA = await rejectionShape(makeSettlementService(callsA, makeProcess(yardA, "AUCTION_CLOSED"), yardAGrant).claimBalance(actor, processId, invalidRecipientBody));
  assert.equal(shapeA.statusCode, 400, JSON.stringify(shapeA));
  assert.equal(shapeA.reason, "claim_recipient_ref_too_long", JSON.stringify(shapeA));
  assert.deepEqual(callsA, ["process"], "nenhuma transição: a validação do destinatário vem depois do portão e antes do repositório");
  const callsB: string[] = [];
  const shapeB = await rejectionShape(makeSettlementService(callsB, makeProcess(yardB, "AUCTION_CLOSED"), yardAGrant).claimBalance(actor, processId, invalidRecipientBody));
  assert.equal(shapeB.statusCode, 404, JSON.stringify(shapeB));
  assert.equal(shapeB.reason, "process_not_found", JSON.stringify(shapeB));
  assert.deepEqual(callsB, ["process"]);
});

// Ordem explícita: no pátio B, distribute não chega ao estado do leilão nem ao cálculo do saldo (nenhuma porta de
// saldo é tocada); no pátio A, chega (port:auctionState tocado ou erro de negócio distinto do portão).
test("T-F04a-SVC/settlement-distribute: a decisão de acesso precede o cálculo do saldo", async () => {
  const callsB: string[] = [];
  const shapeB = await rejectionShape(makeSettlementService(callsB, makeProcess(yardB, "AUCTION_CLOSED"), yardAGrant).distribute(actor, processId, {}));
  assert.equal(shapeB.statusCode, 404, JSON.stringify(shapeB));
  assert.deepEqual(callsB, ["process"], "nenhuma porta de saldo (estado, diárias, encargos, item I) é tocada fora do alcance");
  const callsA: string[] = [];
  const shapeA = await rejectionShape(makeSettlementService(callsA, makeProcess(yardA, "AUCTION_CLOSED"), yardAGrant).distribute(actor, processId, {}));
  assert.ok(callsA.includes("port:auctionState"), `pátio A alcança o cálculo do saldo (calls=${JSON.stringify(callsA)}, shape=${JSON.stringify(shapeA)})`);
});

// Fechamento: qualquer método público de AuctionService que recebe processId tem de passar por um portão de
// alcance (o portão comum das 14 ações, o portão embutido do markEligible/get ou o portão da retirada).
// Método novo sem portão = vermelho aqui.
test("T-F04a-SVC/closure: todo método público que recebe processId passa pelo portão de alcance", () => {
  const source = readFileSync(new URL("../src/modules/auction/auction.service.ts", import.meta.url), "utf8");
  const start = source.indexOf("export class AuctionService");
  const end = source.indexOf("export class AuctionEventService", start);
  assert.ok(start >= 0 && end > start, "classe AuctionService não encontrada no fonte");
  const classBody = source.slice(start, end);
  const signature = /^ {2}(?:(?:private|public|static)\s+)*(?:async\s+)?([A-Za-z][A-Za-z0-9_]*)\s*\(/gm;
  const keywords = new Set(["if", "for", "while", "switch", "catch", "try", "return", "constructor", "new", "do", "else"]);
  const gateMarkers = ["assertAuctionProcessScope(", "requirePickupProcess(", "assertAuctionPickupScope(", "canAccessRequiredYard("];
  const matches = [...classBody.matchAll(signature)].filter((match) => !keywords.has(match[1]!));
  const publicWithProcess: string[] = [];
  const ungated: string[] = [];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]!;
    const name = match[1]!;
    const declaration = match[0];
    const headerLine = classBody.slice(match.index, classBody.indexOf("\n", match.index!));
    if (declaration.trimStart().startsWith("private") || !headerLine.includes("processId")) continue;
    publicWithProcess.push(name);
    const segmentEnd = index + 1 < matches.length ? matches[index + 1]!.index! : classBody.length;
    const segment = classBody
      .slice(match.index!, segmentEnd)
      .split("\n")
      .filter((line) => !/^\s*\/\//.test(line))
      .join("\n");
    if (!gateMarkers.some((marker) => segment.includes(marker))) ungated.push(name);
  }
  const expected = [
    "get", "markEligible", "authorizePickup", "recordPickup", "replacePickupAuthorization",
    "registerEdict", "reclassifyScrap", "reclassifyUnrecoverable", "recordAttempt", "setAppraisal",
    "prepareForAuction", "lotForAuction", "recordSale", "closeAuction", "defaultAuction",
    "reclaim", "recordDesertedAfterLot", "relotForResale", "withdrawSettled",
  ];
  for (const name of expected) {
    assert.ok(publicWithProcess.includes(name), `método público com processId não enumerado: ${name} (encontrados: ${publicWithProcess.join(", ")})`);
  }
  assert.deepEqual(ungated, [], `métodos públicos com processId sem portão de alcance: ${ungated.join(", ")}`);
});
